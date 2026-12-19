#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace PatchPack
{
    /// <summary>Encodes snapshots and ordered patches. Keep one encoder per independent state stream.</summary>
    public sealed class PatchEncoder
    {
        private readonly Declarations _declarations;
        private readonly long _maxKeys;
        private readonly int _maxArrayLength;
        private readonly bool _sessionCheck;
        private readonly WireWriter _patch = new WireWriter();
        private Session? _session;
        private long _epoch;
        private bool _busy;

        public PatchEncoder(IReadOnlyList<TypeDefinition>? types = null, IReadOnlyList<string>? strings = null,
            bool sessionCheck = false, uint maxKeys = Wire.DefaultMaxKeys, int maxArrayLength = 1 << 28)
        {
            if (maxArrayLength < 0) throw new ArgumentOutOfRangeException(nameof(maxArrayLength));
            _declarations = new Declarations(types, strings);
            _maxKeys = maxKeys;
            _maxArrayLength = maxArrayLength;
            _sessionCheck = sessionCheck;
            if (sessionCheck)
            {
                Span<byte> seed = stackalloc byte[1];
                RandomNumberGenerator.Fill(seed);
                _epoch = seed[0];
            }
        }

        public bool NeedsSnapshot => _session == null || _session.Poisoned;

        public byte[] Reset(object? state, bool includeDeclarations = true) => BindState(state, null, includeDeclarations);

        public byte[] BindState(object? state, Action<object, Location>? onBind, bool includeDeclarations = true)
        {
            Enter();
            try
            {
                if (_sessionCheck && (++_epoch & 255) == Wire.Snapshot) _epoch++;
                var session = new Session(_declarations, _maxKeys, _sessionCheck ? _epoch : -1, false) { Poisoned = true, OnBind = onBind };
                _session = session;
                var body = new WireWriter();
                var pool = new StringBuilder();
                var values = new ValueWriter(body, _declarations, session, _maxArrayLength, pool);
                session.Root = values.Write(state, true, true);
                var result = SnapshotCodec.Assemble(session, true, includeDeclarations, body, pool, null);
                session.Poisoned = false;
                return result;
            }
            finally { _busy = false; }
        }

        /// <summary>Writes the current state for a new client without restarting the session.</summary>
        public byte[] Snapshot(bool includeDeclarations = true)
        {
            Enter();
            try
            {
                var session = Ready();
                var body = new WireWriter();
                var pool = new StringBuilder();
                var ids = new List<int>(session.LiveNodes);
                new ValueWriter(body, _declarations, session, _maxArrayLength, pool).Existing(session.Root, ids);
                return SnapshotCodec.Assemble(session, false, includeDeclarations, body, pool, ids);
            }
            finally { _busy = false; }
        }

        public byte[] EncodeValue(object? value)
        {
            var writer = new WireWriter();
            new ValueWriter(writer, _declarations, null, _maxArrayLength).Write(value, false, false);
            return writer.ToArray();
        }

        public byte[] Encode(Patch operation)
        {
            Enter();
            try
            {
                var session = BeginFrame();
                var values = new ValueWriter(_patch, _declarations, session, _maxArrayLength);
                var lastParent = -1;
                WritePatch(session, values, operation, ref lastParent);
                return EndFrame(session);
            }
            finally { _busy = false; }
        }

        public byte[] Encode(IReadOnlyList<Patch> operations)
        {
            if (operations == null) throw new ArgumentNullException(nameof(operations));
            Enter();
            try
            {
                var session = BeginFrame();
                var values = new ValueWriter(_patch, _declarations, session, _maxArrayLength);
                var lastParent = -1;
                for (var i = 0; i < operations.Count; i++) WritePatch(session, values, operations[i], ref lastParent);
                return EndFrame(session);
            }
            finally { _busy = false; }
        }

        /// <summary>Resolves an existing typed scalar field once for repeated writes.</summary>
        public PreparedField? PrepareField(string path)
        {
            Enter();
            try
            {
                var session = Ready();
                var (parent, slot, _) = Resolve(session, path, false);
                if (parent.Kind != NodeKind.Typed || slot == null || slot.Value is Undefined || slot.Value is Node ||
                    slot.Value is byte[] || slot.Value is WireDate)
                    return null;
                return new PreparedField(session, parent, slot);
            }
            finally { _busy = false; }
        }

        public byte[] EncodePrepared(PreparedField field, object? value)
        {
            if (field == null) throw new ArgumentNullException(nameof(field));
            Enter();
            try
            {
                var session = BeginFrame();
                var lastParent = -1;
                WritePrepared(session, new ValueWriter(_patch, _declarations, session, _maxArrayLength),
                    field, value, ref lastParent);
                return EndFrame(session);
            }
            finally { _busy = false; }
        }

        /// <summary>Encodes an ordered batch of prepared scalar replacements in one frame.</summary>
        public byte[] EncodePrepared(ReadOnlySpan<PreparedReplacement> operations)
        {
            Enter();
            try
            {
                var session = BeginFrame();
                var values = new ValueWriter(_patch, _declarations, session, _maxArrayLength);
                var lastParent = -1;
                // Emit runs of common integers into a single reservation. Flush before
                // the general writer, which may grow the backing array.
                while (!operations.IsEmpty)
                {
                    var bytes = _patch.Reserve(Math.Min(operations.Length, 256) * 6);
                    int n = 0, used = 0;
                    while (n < operations.Length && used <= bytes.Length - 6)
                    {
                        ref readonly var op = ref operations[n];
                        var field = op.Field;
                        if (field == null || !(op.Value is int number) || (uint)number >= 16384 ||
                            field.Slot.Index >= 15 || (uint)field.Parent.Id >= 16384) break;
                        Validate(session, field);
                        var id = field.Parent.Id;
                        if (lastParent == id) bytes[used++] = (byte)(48 | field.Slot.Index);
                        else
                        {
                            bytes[used++] = (byte)(32 | field.Slot.Index);
                            lastParent = id;
                            if (id >= 128) { bytes[used++] = (byte)(id | 128); id >>= 7; }
                            bytes[used++] = (byte)id;
                        }
                        if (number >= 128)
                        {
                            bytes[used++] = 0xC5;
                            bytes[used++] = (byte)(number | 128);
                            number >>= 7;
                        }
                        bytes[used++] = (byte)number;
                        field.Slot.Value = op.Value;
                        session.Poisoned = true;
                        n++;
                    }
                    _patch.Commit(used);
                    operations = operations.Slice(n);
                    if (!operations.IsEmpty && used <= bytes.Length - 6)
                    {
                        WritePrepared(session, values, operations[0].Field, operations[0].Value, ref lastParent);
                        operations = operations.Slice(1);
                    }
                }
                return EndFrame(session);
            }
            finally { _busy = false; }
        }

        public readonly struct PreparedReplacement
        {
            public PreparedField Field { get; }
            public object? Value { get; }
            public PreparedReplacement(PreparedField field, object? value)
            {
                Field = field ?? throw new ArgumentNullException(nameof(field));
                Value = value;
            }
        }

        private void WritePrepared(Session session, ValueWriter values, PreparedField? field, object? value, ref int lastParent)
        {
            if (field == null) throw new ArgumentNullException(nameof(field));
            Validate(session, field);
            var parent = field.Parent;
            var slot = field.Slot;
            if (!(value == null || value is string || value is bool || value is double || value is float ||
                value is int || value is uint || value is short || value is ushort || value is byte ||
                value is sbyte || value is long || value is ulong))
                throw new PatchPackException(PatchPackError.Unsupported, "Prepared fields accept only scalar replacements.");
            WriteHeader(1, parent.Id, slot.Index, ref lastParent);
            session.Poisoned = true;
            var encoded = values.Write(value, true, true);
            parent.Set(slot, encoded);
        }

        private static void Validate(Session session, PreparedField field)
        {
            var current = field.Slot.Value;
            if (field.Session != session || field.Parent.Released || (!(current is int) &&
                (current is Undefined || current is Node || current is byte[] || current is WireDate)))
                throw Wire.BadPath("stale prepared field");
        }

        public sealed class PreparedField
        {
            internal readonly Session Session;
            internal readonly Node Parent;
            internal readonly Slot Slot;
            internal PreparedField(Session session, Node parent, Slot slot) { Session = session; Parent = parent; Slot = slot; }
        }

        public readonly struct Location
        {
            // Retaining a stale handle must not retain an entire state tree.
            private readonly long _generation;
            public int Id { get; }
            internal Location(Node node) { Id = node.Id; _generation = node.Generation; }
            internal Node Validate(Session session) =>
                (uint)Id < (uint)session.Nodes.Length && session.Nodes[Id] is Node node && node.Generation == _generation
                    ? node : throw Wire.Missing("Stale or foreign location.");
        }

        public Location Locate(string path = "")
        {
            Enter();
            try
            {
                var session = Ready();
                var value = path.Length == 0 ? session.Root : Resolve(session, path, false).Slot?.Value;
                return value is Node node ? new Location(node) : throw Wire.BadPath(path);
            }
            finally { _busy = false; }
        }

        public Batch BeginBatch() => new Batch(this);

        public sealed class Batch
        {
            private readonly PatchEncoder _owner;
            private readonly List<(Location Parent, int Slot, double Number, Patch? Edit)> _items = new();
            private bool _writing;
            internal Batch(PatchEncoder owner) { _owner = owner; }
            private void Check() { if (_writing) throw Wire.Reentrant(); }
            public void Clear() { Check(); _items.Clear(); }
            public void ReplaceAt(Location parent, int slot, double number)
            {
                Check();
                if (slot < 0) throw new ArgumentOutOfRangeException(nameof(slot));
                _items.Add((parent, slot, number, null));
            }
            // For a direct edit Patch.Path is the raw field name or decimal array index.
            public void EditAt(Location parent, Patch edit)
            {
                Check();
                _items.Add((parent, -1, 0, edit ?? throw new ArgumentNullException(nameof(edit))));
            }
            public void Patch(Patch edit)
            {
                Check();
                _items.Add((default, -2, 0, edit ?? throw new ArgumentNullException(nameof(edit))));
            }
            public byte[] Finish()
            {
                _owner.Enter();
                _writing = true;
                try
                {
                    var session = _owner.BeginFrame();
                    var last = -1;
                    var values = new ValueWriter(_owner._patch, _owner._declarations, session, _owner._maxArrayLength);
                    foreach (var item in _items)
                    {
                        if (item.Slot == -2) { _owner.WritePatch(session, values, item.Edit!, ref last); continue; }
                        var parent = item.Parent.Validate(session);
                        if (item.Slot == -1)
                        {
                            var op = item.Edit!;
                            var key = op.Path;
                            var add = op.Operation == PatchOperation.Add;
                            Slot? target;
                            if (parent.Kind == NodeKind.Array)
                            {
                                if (!int.TryParse(key, NumberStyles.None, CultureInfo.InvariantCulture, out var i) ||
                                    i < 0 || i > parent.Slots.Count || key != i.ToString(CultureInfo.InvariantCulture))
                                    throw Wire.BadPath(key);
                                target = i == parent.Slots.Count ? null : parent.Slots[i];
                            }
                            else target = parent.Find(key);
                            if (target == null && !(add && parent.Kind != NodeKind.Typed) ||
                                !add && parent.Kind != NodeKind.Array && target?.Value is Undefined) throw Wire.BadPath(key);
                            _owner.WriteTarget(session, values, op, parent, target, key, ref last);
                            continue;
                        }
                        if (parent.Kind == NodeKind.Map || item.Slot >= parent.Slots.Count) throw Wire.Malformed();
                        var slot = parent.Slots[item.Slot];
                        if (!(slot.Value is double or int or float or uint or long or ulong or short or ushort or byte or sbyte))
                            throw Wire.Missing("Expected numeric field.");
                        var number = item.Number;
                        _owner.WriteHeader(1, parent.Id, item.Slot, ref last);
                        _owner._patch.Number(number);
                        session.Poisoned = true;
                        slot.Value = number >= -32 && number <= 255 && number == (int)number
                            ? Wire.SmallIntegers[(int)number + 32] : (object)number;
                    }
                    return _owner.EndFrame(session);
                }
                finally { _items.Clear(); _writing = false; _owner._busy = false; }
            }
        }

        private Session Ready() => NeedsSnapshot ? throw Wire.Poisoned() : _session!;

        private Session BeginFrame()
        {
            var session = Ready();
            _patch.Clear();
            if (session.Epoch >= 0) _patch.Byte((byte)session.Epoch);
            return session;
        }

        private byte[] EndFrame(Session session)
        {
            var bytes = _patch.ToArray();
            session.Poisoned = false;
            return bytes;
        }

        private void Enter()
        {
            if (_busy) throw Wire.Reentrant();
            _busy = true;
        }

        private void WritePatch(Session session, ValueWriter values, Patch operation, ref int lastParent)
        {
            if (operation == null) throw new ArgumentNullException(nameof(operation));
            var add = operation.Operation == PatchOperation.Add;
            var (parent, target, key) = Resolve(session, operation.Path, add);
            WriteTarget(session, values, operation, parent, target, key, ref lastParent);
        }

        private void WriteTarget(Session session, ValueWriter values, Patch operation, Node parent,
            Slot? target, string? key, ref int lastParent)
        {
            var add = operation.Operation == PatchOperation.Add;
            var position = target?.Index ?? parent.Slots.Count;
            var code = (int)operation.Operation + (operation.HasOldValue ? 3 : 0);
            if (parent.Kind == NodeKind.Map && target == null)
            {
                Wire.CheckKey(key!);
                WriteHeader(3, parent.Id, 0, ref lastParent);
                session.Poisoned = true;
                target = parent.Append(key, values.WriteKey(key!, true, true));
            }
            else
            {
                var insert = add && parent.Kind == NodeKind.Array;
                if (insert && parent.Slots.Count >= _maxArrayLength) throw Wire.Limit("Array exceeds the configured length limit.");
                WriteHeader(code, parent.Id, position, ref lastParent);
                session.Poisoned = true;
                if (insert) target = parent.Insert(position);
                else session.Release(target!.Value);
            }
            if (operation.Operation == PatchOperation.Remove)
            {
                session.ReleaseKey(target.KeyId);
                parent.Remove(target);
            }
            else parent.Set(target, values.Write(operation.Value, true, true, parent, target, parent.Depth));
            if (operation.HasOldValue) values.Write(operation.OldValue, false, true);
        }

        private void WriteHeader(int code, int parent, int position, ref int lastParent)
        {
            var same = parent == lastParent;
            _patch.Byte(code << 5 | (same ? 16 : 0) | Math.Min(position, 15));
            if (!same) _patch.Uvar((ulong)parent);
            if (position >= 15) _patch.Uvar((ulong)(position - 15));
            lastParent = parent;
        }

        private static (Node Parent, Slot? Slot, string? Key) Resolve(Session session, string path, bool add)
        {
            if (path.Length == 0 || path[0] != '/' || !(session.Root is Node parent)) throw Wire.BadPath(path);
            var start = 1;
            while (true)
            {
                var delimiter = path.IndexOf('/', start);
                var last = delimiter < 0;
                var segment = path.AsSpan(start, (last ? path.Length : delimiter) - start);
                Slot? slot;
                string? key = null;
                if (parent.Kind == NodeKind.Array)
                {
                    int index;
                    if (last && add && segment.Length == 1 && segment[0] == '-') index = parent.Slots.Count;
                    else if (segment.Length == 0 || (segment.Length > 1 && segment[0] == '0') ||
                        !int.TryParse(segment, NumberStyles.None, CultureInfo.InvariantCulture, out index) ||
                        index < 0)
                        throw Wire.BadPath(path);
                    if (index > parent.Slots.Count || (index == parent.Slots.Count && !(last && add))) throw Wire.BadPath(path);
                    slot = index == parent.Slots.Count ? null : parent.Slots[index];
                }
                else
                {
                    key = Wire.Unescape(segment.ToString());
                    slot = parent.Find(key);
                    if (slot == null && !(last && add && parent.Kind == NodeKind.Map)) throw Wire.BadPath(path);
                    if (last && !add && slot!.Value is Undefined) throw Wire.BadPath(path);
                }
                if (last) return (parent, slot, key);
                if (!(slot?.Value is Node child)) throw Wire.BadPath(path);
                parent = child;
                start = delimiter + 1;
            }
        }
    }
}
