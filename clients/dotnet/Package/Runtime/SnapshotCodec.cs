#nullable enable
using System;
using System.Collections.Generic;
using System.Text;

namespace PatchPack
{
    internal static class SnapshotCodec
    {
        internal static object? Install(ReadOnlySpan<byte> message, Declarations own, ref Session? current)
        {
            var reader = new WireReader(message);
            if (reader.Byte() != Wire.Snapshot) throw Wire.Malformed();
            var flags = reader.Count();
            if (flags > 511) throw Wire.Malformed();
            var sections = flags & (Wire.Ids | Wire.Pool);
            var bodyLength = sections != 0 ? reader.Count() : 0;
            var trailerLength = sections == (Wire.Ids | Wire.Pool) ? reader.Count() : 0;
            var fingerprint = (flags & Wire.Fingerprint) != 0 ? reader.UInt32() : 0u;
            var epoch = (flags & Wire.Epoch) != 0 ? (long)reader.Uvar() : -1;
            var types = (flags & Wire.Types) != 0 ? ReadTypes(ref reader) : null;
            var strings = (flags & Wire.Strings) != 0 ? ReadStrings(ref reader) : null;
            var declarations = types == null && strings == null ? Declarations.Empty : new Declarations(types, strings);
            if ((flags & Wire.Fingerprint) != 0)
            {
                if (own.Fingerprint() != fingerprint) throw Wire.Missing("Snapshot declarations do not match this decoder.");
                declarations = own;
            }
            var maxKeys = (flags & Wire.MaxKeys) != 0 ? reader.Uvar() : Wire.DefaultMaxKeys;
            if (maxKeys > uint.MaxValue) throw Wire.Malformed();
            var session = new Session(declarations, (long)maxKeys, epoch) { Poisoned = true };
            var allowance = Math.Max(65536, message.Length);
            if ((flags & Wire.Keys) != 0) ReadKeys(ref reader, session, allowance);
            var body = reader.Take(sections != 0 ? bodyLength : reader.Remaining);
            int[]? ids = null;
            if ((flags & Wire.Ids) != 0)
            {
                var trailer = new WireReader(reader.Take((flags & Wire.Pool) != 0 ? trailerLength : reader.Remaining));
                session.NextNode = trailer.Count();
                ids = ReadIds(ref trailer, session.NextNode, body.Length, allowance);
            }
            var pool = (flags & Wire.Pool) != 0 ? reader.Text(reader.Remaining) : "";
            reader.Finish();

            // Header, key section and ID trailer checks precede replacing a working session.
            current = session;
            var bodyReader = new WireReader(body);
            var values = new ValueReader(declarations, session, (flags & Wire.AddKeys) != 0, pool, ids);
            session.Root = values.Read(ref bodyReader, true);
            bodyReader.Finish();
            values.Finish();
            session.RebuildFreeIds();
            session.Poisoned = false;
            return Node.ViewOf(session.Root);
        }

        private static TypeDefinition[] ReadTypes(ref WireReader reader)
        {
            var count = reader.BoundedCount();
            if (count > 65536) throw Wire.Malformed();
            var types = new TypeDefinition[count];
            for (var i = 0; i < count; i++)
            {
                var name = reader.InlineString();
                try { types[i] = new TypeDefinition(name, ReadStrings(ref reader)); }
                catch (ArgumentException) { throw Wire.Malformed(); }
            }
            return types;
        }

        private static string[] ReadStrings(ref WireReader reader)
        {
            var count = reader.BoundedCount();
            var strings = new string[count];
            for (var i = 0; i < count; i++) strings[i] = reader.InlineString();
            return strings;
        }

        private static void ReadKeys(ref WireReader reader, Session session, int allowance)
        {
            var count = reader.BoundedCount();
            if (count > session.MaxKeys) throw Wire.Malformed();
            var runs = reader.Count();
            if (runs > reader.Remaining / 2) throw Wire.Malformed();
            var ids = new int[count];
            var previous = 0;
            var position = 0;
            for (var i = 0; i < runs; i++)
            {
                var start = (long)previous + reader.Count();
                var length = reader.Count();
                var end = start + length;
                if (length == 0 || length > count - position || end > session.MaxKeys || end > int.MaxValue)
                    throw Wire.Malformed();
                for (var id = (int)start; id < end; id++) ids[position++] = id;
                previous = (int)end;
            }
            if (position != count || previous - count > allowance) throw Wire.Malformed();
            foreach (var id in ids) session.Keys.Add(id, new Session.KeyEntry(reader.InlineString(), 0));
            session.NextKey = previous;
        }

        private static int[] ReadIds(ref WireReader reader, int next, int bodyLength, int allowance)
        {
            var runCount = reader.Count();
            if (runCount > reader.Remaining / 2) throw Wire.Malformed();
            var ids = new List<int>();
            long previous = 0;
            for (var i = 0; i < runCount; i++)
            {
                var delta = (long)reader.Uvar();
                var start = previous + ((delta & 1) == 1 ? -(delta + 1) / 2 : delta / 2);
                var length = reader.Count();
                var end = start + length;
                if (start < 0 || length == 0 || end > next || length > bodyLength - ids.Count) throw Wire.Malformed();
                for (var id = (int)start; id < end; id++) ids.Add(id);
                previous = end;
            }
            reader.Finish();
            if (next - ids.Count > allowance) throw Wire.Malformed();
            return ids.ToArray();
        }

        internal static byte[] Assemble(Session session, bool fresh, bool includeDeclarations, WireWriter body,
            StringBuilder pool, List<int>? nodeIds)
        {
            var flags = 0;
            var declarations = session.Declarations;
            if (includeDeclarations)
            {
                if (declarations.Types.Length != 0) flags |= Wire.Types;
                if (declarations.Strings.Length != 0) flags |= Wire.Strings;
            }
            else if (declarations.Types.Length != 0 || declarations.Strings.Length != 0)
                flags |= Wire.Fingerprint;

            if (session.Epoch >= 0) flags |= Wire.Epoch;
            if (session.MaxKeys != Wire.DefaultMaxKeys) flags |= Wire.MaxKeys;
            if (session.Keys.Count != 0) flags |= fresh ? Wire.AddKeys : Wire.Keys;
            if (pool.Length != 0) flags |= Wire.Pool;

            WireWriter? trailer = null;
            var nodeHoles = 0;
            if (nodeIds != null)
            {
                var needsIds = false;
                var highest = -1;
                for (var index = 0; index < nodeIds.Count; index++)
                {
                    if (nodeIds[index] != index) needsIds = true;
                    highest = Math.Max(highest, nodeIds[index]);
                }
                if (needsIds)
                {
                    flags |= Wire.Ids;
                    trailer = new WireWriter();
                    trailer.Uvar((ulong)highest + 1);
                    WriteRuns(trailer, Runs(nodeIds), true);
                    nodeHoles = highest + 1 - nodeIds.Count;
                }
            }
            var output = new WireWriter();
            output.Byte(Wire.Snapshot);
            output.Uvar((ulong)flags);
            if ((flags & (Wire.Ids | Wire.Pool)) != 0) output.Uvar((ulong)body.Length);
            if (trailer != null && (flags & Wire.Pool) != 0) output.Uvar((ulong)trailer.Length);
            if ((flags & Wire.Fingerprint) != 0) output.UInt32(declarations.Fingerprint());
            if ((flags & Wire.Epoch) != 0) output.Uvar((ulong)session.Epoch);
            if ((flags & Wire.Types) != 0) declarations.WriteTypes(output, true);
            if ((flags & Wire.Strings) != 0) declarations.WriteStrings(output);
            if ((flags & Wire.MaxKeys) != 0) output.Uvar((ulong)session.MaxKeys);
            var keyHoles = 0;
            if ((flags & Wire.Keys) != 0)
            {
                output.Uvar((ulong)session.Keys.Count);
                var runs = Runs(session.Keys.Keys);
                WriteRuns(output, runs, false);
                var last = runs[runs.Count - 1];
                keyHoles = last.Start + last.Length - session.Keys.Count;
                foreach (var entry in session.Keys.Values) output.InlineString(entry.Text);
            }
            output.Bytes(body.Span);
            if (trailer != null) output.Bytes(trailer.Span);
            if (pool.Length != 0) output.Text(pool.ToString());
            if (Math.Max(nodeHoles, keyHoles) > Math.Max(65536, output.Length))
                throw Wire.Limit("Too many free IDs. Reset the encoder to compact the session.");
            return output.ToArray();
        }

        private static List<(int Start, int Length)> Runs(IEnumerable<int> ids)
        {
            var runs = new List<(int Start, int Length)>();
            foreach (var id in ids)
            {
                if (runs.Count != 0)
                {
                    var last = runs[runs.Count - 1];
                    if (last.Start + last.Length == id)
                    {
                        runs[runs.Count - 1] = (last.Start, last.Length + 1);
                        continue;
                    }
                }
                runs.Add((id, 1));
            }
            return runs;
        }

        private static void WriteRuns(WireWriter writer, List<(int Start, int Length)> runs, bool zigzag)
        {
            writer.Uvar((ulong)runs.Count);
            long previous = 0;
            foreach (var (start, length) in runs)
            {
                var delta = start - previous;
                writer.Uvar((ulong)(zigzag ? delta >= 0 ? delta * 2 : -delta * 2 - 1 : delta));
                writer.Uvar((ulong)length);
                previous = (long)start + length;
            }
        }
    }
}
