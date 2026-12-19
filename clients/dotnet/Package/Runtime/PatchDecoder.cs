#nullable enable
using System;
using System.Collections.Generic;
using System.Runtime.ExceptionServices;

namespace PatchPack
{
    /// <summary>Decodes one ordered PatchPack stream. Use a separate decoder for each stream.</summary>
    public sealed class PatchDecoder
    {
        private readonly Declarations _declarations;
        private Session? _session;
        private bool _busy;

        public PatchDecoder(IReadOnlyList<TypeDefinition>? types = null, IReadOnlyList<string>? strings = null)
        {
            _declarations = new Declarations(types, strings);
        }

        public bool NeedsSnapshot => _session == null || _session.Poisoned;
        public object? Replica => NeedsSnapshot ? throw Wire.Poisoned() : Node.ViewOf(_session!.Root);

        /// <summary>Installs a snapshot and returns its live read-only replica.</summary>
        public object? BindState(ReadOnlySpan<byte> snapshot)
        {
            Enter();
            try { return SnapshotCodec.Install(snapshot, _declarations, ref _session); }
            finally { _busy = false; }
        }

        public object? DecodeState(ReadOnlySpan<byte> snapshot) => BindState(snapshot);

        /// <summary>Updates the replica without materializing JSON Patch paths or operations.</summary>
        public void ApplyBound(ReadOnlySpan<byte> frame, Action<ReplicaChange>? onChange = null)
        {
            Enter();
            try
            {
                var changes = onChange == null ? null : new List<ReplicaChange>();
                Replay(frame, null, changes);
                if (changes == null) return;
                ExceptionDispatchInfo? first = null;
                foreach (var change in changes)
                {
                    try { onChange!(change); }
                    catch (Exception error) { if (first == null) first = ExceptionDispatchInfo.Capture(error); }
                }
                first?.Throw();
            }
            finally { _busy = false; }
        }

        /// <summary>Updates the replica and returns detached operations in wire order.</summary>
        public IReadOnlyList<Patch> Decode(ReadOnlySpan<byte> frame)
        {
            Enter();
            try
            {
                var operations = new List<Patch>();
                Replay(frame, operations, null);
                return operations;
            }
            finally { _busy = false; }
        }

        public object? DecodeValue(ReadOnlySpan<byte> bytes)
        {
            Enter();
            try
            {
                var reader = new WireReader(bytes);
                var values = new ValueReader(_declarations);
                var value = values.Read(ref reader, false);
                reader.Finish();
                return Node.ViewOf(value);
            }
            finally { _busy = false; }
        }

        public readonly struct NumericChange
        {
            public readonly int Parent, Slot;
            public readonly double Value;
            internal NumericChange(int parent, int slot, double value) { Parent = parent; Slot = slot; Value = value; }
        }

        /// <summary>Reads numeric replacements without changing the replica. Discard output on failure.</summary>
        public int DecodeNumbers(ReadOnlySpan<byte> frame, Span<NumericChange> output)
        {
            Enter();
            try
            {
                if (NeedsSnapshot) throw Wire.Poisoned();
                var session = _session!;
                var reader = new WireReader(frame);
                if (session.Epoch >= 0 && reader.Byte() != (byte)session.Epoch) throw Wire.Malformed();
                int id = -1, count = 0;
                while (reader.Remaining != 0)
                {
                    int tag = reader.Byte(), slot = tag & 15;
                    if ((tag >> 5) != 1) throw Wire.Malformed();
                    if ((tag & 16) == 0) id = reader.Count();
                    if (slot == 15)
                    {
                        var extra = reader.Count();
                        if (extra > int.MaxValue - 15) throw Wire.Malformed();
                        slot += extra;
                    }
                    if ((uint)id >= (uint)session.Nodes.Length || !(session.Nodes[id] is Node parent) ||
                        parent.Kind == NodeKind.Map || slot >= parent.Slots.Count || !(parent.Slots[slot].Value is double))
                        throw Wire.Malformed();
                    int t = reader.Byte();
                    double value = t switch
                    {
                        < 128 => t, >= 224 => t - 256, 197 => reader.Uvar(), 198 => -1.0 - reader.Uvar(),
                        199 => reader.Float32(), 200 => reader.Float64(), _ => throw Wire.Malformed()
                    };
                    if (count == output.Length) throw new ArgumentException("Destination is too short.", nameof(output));
                    output[count++] = new NumericChange(id, slot, value);
                }
                return count;
            }
            finally { _busy = false; }
        }

        private void Enter()
        {
            if (_busy) throw Wire.Reentrant();
            _busy = true;
        }

        // Consume a typed integer prefix. Unsupported or incomplete operations
        // resume at their tag so the full parser retains all error semantics.
        private static int ReplayIntegers(Session session, ReadOnlySpan<byte> data, ref int lastParent)
        {
            var nodes = session.Nodes;
            int offset = 0;
            Node? parent = null;
            while (offset < data.Length)
            {
                int i = offset;
                int tag = data[i++];
                int index = tag & 15;
                if ((tag >> 5) != 1 || index == 15) break;
                int id = lastParent;
                if ((tag & 16) == 0)
                {
                    if (i >= data.Length) break;
                    id = data[i++];
                    if (id >= 128)
                    {
                        if (i >= data.Length || (uint)(data[i] - 1) >= 127) break;
                        id = (id & 127) | (data[i++] << 7);
                    }
                    if ((uint)id >= (uint)nodes.Length || (parent = nodes[id]) == null || parent.Kind != NodeKind.Typed) break;
                }
                if (parent == null || index >= parent.Slots.Count || i >= data.Length) break;
                var slot = parent.Slots[index];
                if (!(slot.Value is double)) break;
                int number = data[i++];
                if (number >= 224) number -= 256;
                else if (number >= 128)
                {
                    if (number != 0xC5 || i + 1 >= data.Length || data[i] < 128 || data[i + 1] != 1) break;
                    number = data[i];
                    i += 2;
                }
                slot.Value = Wire.SmallIntegers[number + 32];
                lastParent = id;
                offset = i;
            }
            if (offset > 0) session.Poisoned = true;
            return offset;
        }

        private void Replay(ReadOnlySpan<byte> frame, List<Patch>? operations, List<ReplicaChange>? changes)
        {
            if (NeedsSnapshot) throw Wire.Poisoned();
            var session = _session!;
            var reader = new WireReader(frame);
            if (session.Epoch >= 0 && reader.Byte() != (byte)session.Epoch)
            {
                if (frame[0] == Wire.Snapshot) throw Wire.Malformed();
                throw Wire.Missing("Patch frame belongs to another snapshot session.");
            }
            var values = new ValueReader(session.Declarations, session, true);
            var detached = new ValueReader(session.Declarations, session);
            var lastParent = -1;
            while (reader.Remaining != 0)
            {
                // Resume after structural edits, strings and wider tick counters.
                if (operations == null && changes == null)
                {
                    reader.Advance(ReplayIntegers(session, frame.Slice(reader.Position), ref lastParent));
                    if (reader.Remaining == 0) break;
                }
                var tag = reader.Byte();
                var code = tag >> 5;
                if (code > 5) throw Wire.Malformed();
                if ((tag & 16) == 0) lastParent = reader.Count();
                else if (lastParent < 0) throw Wire.Malformed();
                if ((uint)lastParent >= (uint)session.Nodes.Length || !(session.Nodes[lastParent] is Node parent)) throw Wire.Missing("Unknown patch node.");
                var position = tag & 15;
                if (position == 15)
                {
                    var extra = reader.Count();
                    if (extra > int.MaxValue - position) throw Wire.Malformed();
                    position += extra;
                }
                var operation = (PatchOperation)(code == 3 ? 0 : code > 3 ? code - 3 : code);
                Slot slot;
                if (code == 3)
                {
                    if (position != 0) throw Wire.Malformed();
                    if (parent.Kind != NodeKind.Map) throw Wire.Missing("New map key targets a non-map node.");
                    var token = reader.Uvar();
                    if (token == 0) throw Wire.Malformed();
                    session.Poisoned = true;
                    var key = values.ReadKey(ref reader, token, true, out var keyId);
                    slot = parent.Append(key, keyId);
                }
                else
                {
                    var inserting = operation == PatchOperation.Add && parent.Kind == NodeKind.Array;
                    if (position > parent.Slots.Count || (position == parent.Slots.Count && !inserting))
                        throw Wire.Missing("Patch position does not exist.");
                    if (inserting)
                    {
                        session.Poisoned = true;
                        slot = parent.Insert(position);
                    }
                    else
                    {
                        slot = parent.Slots[position];
                        if (parent.Kind == NodeKind.Map && slot.Key == null ||
                            parent.Kind != NodeKind.Array && operation != PatchOperation.Add && slot.Value is Undefined)
                            throw Wire.Missing("Patch target does not exist.");
                        session.Poisoned = true;
                        session.Release(slot.Value);
                    }
                }
                var path = operations == null ? null : parent.PathTo(slot);
                object? value = null;
                if (operation == PatchOperation.Remove)
                {
                    session.ReleaseKey(slot.KeyId);
                    parent.Remove(slot);
                }
                else
                {
                    value = values.Read(ref reader, true, parent, slot);
                    parent.Set(slot, value);
                }
                var oldValue = code >= 4 ? detached.Read(ref reader, false) : null;
                if (operations != null)
                {
                    var decoded = Node.Detach(value);
                    var old = Node.ViewOf(oldValue);
                    operations.Add(operation == PatchOperation.Add ? Patch.Add(path!, decoded) :
                        operation == PatchOperation.Replace ? code == 4 ? Patch.Replace(path!, decoded, old) : Patch.Replace(path!, decoded) :
                        code == 5 ? Patch.Remove(path!, old) : Patch.Remove(path!));
                }
                if (changes != null) changes.Add(new ReplicaChange(parent.View!, (object?)slot.Key ?? position));
            }
            session.Poisoned = false;
        }
    }
}
