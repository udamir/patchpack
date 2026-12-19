#nullable enable
using System;
using System.Collections;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.Globalization;

namespace PatchPack
{
    internal sealed class Declarations
    {
        internal static readonly Declarations Empty = new Declarations();
        internal readonly TypeDefinition[] Types;
        internal readonly string[] Strings;
        internal readonly Dictionary<string, int> StringIds = new Dictionary<string, int>(StringComparer.Ordinal);

        internal Declarations(IReadOnlyList<TypeDefinition>? types = null, IReadOnlyList<string>? strings = null)
        {
            Types = types == null ? Array.Empty<TypeDefinition>() : new List<TypeDefinition>(types).ToArray();
            if (Types.Length > 65536) throw Wire.Limit("Too many declared types.");
            Strings = strings == null ? Array.Empty<string>() : new List<string>(strings).ToArray();
            for (var i = 0; i < Strings.Length; i++)
            {
                var value = Strings[i] ?? throw new ArgumentException("Expected a declared string.");
                Strings[i] = Wire.Utf8.GetString(Wire.Utf8.GetBytes(value));
                StringIds[value] = i;
            }
        }

        internal int Classify(IReadOnlyDictionary<string, object?> map)
        {
            if (map.Count == 0) return -1;
            for (var i = 0; i < Types.Length; i++)
            {
                var type = Types[i];
                if (map.Count > type.Names.Length) continue;
                var match = true;
                foreach (var key in map.Keys)
                {
                    if (type.Index.ContainsKey(key)) continue;
                    match = false;
                    break;
                }
                if (match) return i;
            }
            return -1;
        }

        internal uint Fingerprint()
        {
            var writer = new WireWriter();
            WriteTypes(writer, false);
            WriteStrings(writer);
            var hash = 0x811C9DC5u;
            foreach (var b in writer.Span) hash = unchecked((hash ^ b) * 0x01000193u);
            return hash;
        }

        internal void WriteTypes(WireWriter writer, bool names)
        {
            writer.Uvar((ulong)Types.Length);
            foreach (var type in Types)
            {
                if (names) writer.InlineString(type.Name);
                writer.Uvar((ulong)type.Names.Length);
                foreach (var field in type.Names) writer.InlineString(field);
            }
        }

        internal void WriteStrings(WireWriter writer)
        {
            writer.Uvar((ulong)Strings.Length);
            foreach (var value in Strings) writer.InlineString(value);
        }
    }

    internal enum NodeKind { Map, Array, Typed }

    internal sealed class Slot
    {
        internal readonly string? Key;
        internal readonly int KeyId;
        internal int Index;
        internal object? Value = Undefined.Value;

        internal Slot(int index, string? key, int keyId) { Index = index; Key = key; KeyId = keyId; }
        internal string PathSegment => Key == null ? Index.ToString(CultureInfo.InvariantCulture) : Wire.Escape(Key);
    }

    internal sealed class Node : IReadOnlyDictionary<string, object?>
    {
        internal readonly int Id;
        private static long _generation;
        internal readonly long Generation = System.Threading.Interlocked.Increment(ref _generation);
        internal readonly NodeKind Kind;
        internal readonly int Type;
        internal readonly Node? Parent;
        internal readonly Slot? ParentSlot;
        internal readonly int Depth;
        internal readonly List<Slot> Slots;
        private readonly Dictionary<string, Slot>? _index;
        private readonly TypeDefinition? _definition;
        private readonly Dictionary<string, object?>? _map;
        private readonly List<object?>? _array;
        internal bool Released;
        private int _holes;
        private int _presentFields;
        internal object? View { get; }

        internal Node(int id, NodeKind kind, int type, Node? parent, Slot? parentSlot, int capacity, bool materialize, TypeDefinition? definition)
        {
            Id = id;
            Kind = kind;
            Type = type;
            _definition = definition;
            Parent = parent;
            ParentSlot = parentSlot;
            Depth = parent == null ? 1 : parent.Depth + 1;
            Slots = new List<Slot>(capacity);
            if (kind == NodeKind.Array)
            {
                if (materialize)
                {
                    _array = new List<object?>(capacity);
                    View = _array.AsReadOnly();
                }
            }
            else if (kind == NodeKind.Map)
            {
                _index = new Dictionary<string, Slot>(capacity, StringComparer.Ordinal);
                if (materialize)
                {
                    _map = new Dictionary<string, object?>(capacity, StringComparer.Ordinal);
                    View = new ReadOnlyDictionary<string, object?>(_map);
                }
            }
            else if (materialize) View = this;
        }

        internal Slot Append(string? key = null, int keyId = -1)
        {
            var slot = new Slot(Slots.Count, key, keyId);
            Slots.Add(slot);
            if (Kind == NodeKind.Array) _array?.Add(Undefined.Value);
            else if (key == null) _holes++;
            else if (_index != null && !_index.TryAdd(key, slot)) throw Wire.Malformed();
            return slot;
        }

        internal Slot? Find(string key)
        {
            if (_definition != null) return _definition.Index.TryGetValue(key, out var field) ? Slots[field] : null;
            return _index!.TryGetValue(key, out var slot) ? slot : null;
        }

        internal Slot Insert(int index)
        {
            if (index == Slots.Count) return Append();
            var slot = new Slot(index, null, -1);
            Slots.Insert(index, slot);
            _array?.Insert(index, Undefined.Value);
            UpdateIndexes(index + 1);
            return slot;
        }

        internal void Set(Slot slot, object? value)
        {
            if (Kind == NodeKind.Typed && View != null)
            {
                if (slot.Value is Undefined && !(value is Undefined)) _presentFields++;
                else if (!(slot.Value is Undefined) && value is Undefined) _presentFields--;
            }
            slot.Value = value;
            if (_array != null) _array[slot.Index] = ViewOf(value);
            else if (_map != null)
            {
                if (value is Undefined) _map.Remove(slot.Key!);
                else _map[slot.Key!] = ViewOf(value);
            }
        }

        internal void Remove(Slot slot)
        {
            if (Kind == NodeKind.Array)
            {
                Slots.RemoveAt(slot.Index);
                _array?.RemoveAt(slot.Index);
                UpdateIndexes(slot.Index);
            }
            else if (Kind == NodeKind.Typed)
            {
                Set(slot, Undefined.Value);
            }
            else
            {
                _map?.Remove(slot.Key!);
                _index!.Remove(slot.Key!);
                Slots[slot.Index] = new Slot(slot.Index, null, -1);
                _holes++;
                if (_holes >= 16 && _holes > Slots.Count / 2)
                {
                    Slots.RemoveAll(item => item.Key == null);
                    UpdateIndexes(0);
                    _holes = 0;
                }
            }
        }

        private void UpdateIndexes(int start)
        {
            for (var i = start; i < Slots.Count; i++) Slots[i].Index = i;
        }

        internal string PathTo(Slot slot) => (Parent == null ? "" : Parent.PathTo(ParentSlot!)) + "/" + slot.PathSegment;
        internal static object? ViewOf(object? value) => value is Node node ? node.View : value;

        // The typed replica reads directly from its ordered field slots.
        int IReadOnlyCollection<KeyValuePair<string, object?>>.Count => _presentFields;
        IEnumerable<string> IReadOnlyDictionary<string, object?>.Keys
        {
            get { foreach (var pair in Pairs()) yield return pair.Key; }
        }
        IEnumerable<object?> IReadOnlyDictionary<string, object?>.Values
        {
            get { foreach (var pair in Pairs()) yield return pair.Value; }
        }
        object? IReadOnlyDictionary<string, object?>.this[string key] => TryValue(key, out var value)
            ? value : throw new KeyNotFoundException(key);
        bool IReadOnlyDictionary<string, object?>.ContainsKey(string key) => TryValue(key, out _);
        bool IReadOnlyDictionary<string, object?>.TryGetValue(string key, out object? value) => TryValue(key, out value);
        IEnumerator<KeyValuePair<string, object?>> IEnumerable<KeyValuePair<string, object?>>.GetEnumerator() => Pairs().GetEnumerator();
        IEnumerator IEnumerable.GetEnumerator() => Pairs().GetEnumerator();

        private bool TryValue(string key, out object? value)
        {
            var slot = Find(key);
            if (slot == null || slot.Value is Undefined) { value = null; return false; }
            value = ViewOf(slot.Value);
            return true;
        }

        private IEnumerable<KeyValuePair<string, object?>> Pairs()
        {
            foreach (var slot in Slots)
                if (!(slot.Value is Undefined)) yield return new KeyValuePair<string, object?>(slot.Key!, ViewOf(slot.Value));
        }

        internal static object? Detach(object? value)
        {
            if (value is byte[] bytes) return bytes.Clone();
            if (!(value is Node node)) return value;
            if (node.Kind == NodeKind.Array)
            {
                var list = new List<object?>(node.Slots.Count);
                foreach (var item in node.Slots) list.Add(Detach(item.Value));
                return list.AsReadOnly();
            }
            var map = new Dictionary<string, object?>(StringComparer.Ordinal);
            foreach (var item in node.Slots)
                if (item.Key != null && !(item.Value is Undefined)) map.Add(item.Key, Detach(item.Value));
            return new ReadOnlyDictionary<string, object?>(map);
        }
    }

    internal sealed class Session
    {
        internal Action<object, PatchEncoder.Location>? OnBind;
        internal void Bound(object source, Node node) => OnBind?.Invoke(source, new PatchEncoder.Location(node));
        internal sealed class KeyEntry
        {
            internal readonly string Text;
            internal int References;
            internal KeyEntry(string text, int references) { Text = text; References = references; }
        }

        internal readonly Declarations Declarations;
        internal Node?[] Nodes = Array.Empty<Node?>();
        internal int LiveNodes;
        internal readonly SortedDictionary<int, KeyEntry> Keys = new SortedDictionary<int, KeyEntry>();
        internal readonly Dictionary<string, int> KeyIds = new Dictionary<string, int>(StringComparer.Ordinal);
        internal readonly long MaxKeys;
        internal readonly long Epoch;
        internal readonly bool Materialize;
        internal object? Root;
        internal bool Poisoned;
        internal int NextNode;
        internal int NextKey;
        private readonly SortedSet<int> _freeNodes = new SortedSet<int>();
        private readonly SortedSet<int> _freeKeys = new SortedSet<int>();

        internal Session(Declarations declarations, long maxKeys = Wire.DefaultMaxKeys, long epoch = -1, bool materialize = true)
        {
            Declarations = declarations;
            MaxKeys = maxKeys;
            Epoch = epoch;
            Materialize = materialize;
        }

        internal Node NewNode(NodeKind kind, int type, Node? parent, Slot? slot, int capacity, int? explicitId = null)
        {
            if (parent?.Depth >= Wire.MaxDepth) throw Wire.Limit("Value nesting exceeds 500 containers.");
            var id = explicitId ?? Allocate(_freeNodes, ref NextNode);
            var node = new Node(id, kind, type, parent, slot, capacity, Materialize, type < 0 ? null : Declarations.Types[type]);
            if (id >= Nodes.Length)
                Array.Resize(ref Nodes, Math.Max(id + 1, Math.Max(8, Nodes.Length * 2)));
            if (Nodes[id] != null) throw Wire.Malformed();
            Nodes[id] = node;
            LiveNodes++;
            return node;
        }

        internal KeyEntry GetKey(int id, bool snapshot)
        {
            if (Keys.TryGetValue(id, out var key)) return key;
            throw snapshot ? Wire.Malformed() : Wire.Missing("Unknown session key.");
        }

        internal int InternKey(string key)
        {
            if (key.Length > 64 || Keys.Count >= MaxKeys) return -1;
            var id = Allocate(_freeKeys, ref NextKey);
            Keys.Add(id, new KeyEntry(key, 1));
            KeyIds[key] = id;
            return id;
        }

        internal void ReleaseKey(int id)
        {
            if (id < 0 || --Keys[id].References > 0) return;
            KeyIds.Remove(Keys[id].Text);
            Keys.Remove(id);
            _freeKeys.Add(id);
        }

        internal void Release(object? value)
        {
            if (!(value is Node node)) return;
            foreach (var slot in node.Slots)
            {
                Release(slot.Value);
                ReleaseKey(slot.KeyId);
            }
            node.Released = true;
            Nodes[node.Id] = null;
            LiveNodes--;
            _freeNodes.Add(node.Id);
        }

        internal void RebuildFreeIds()
        {
            for (var id = 0; id < NextNode; id++)
                if (id >= Nodes.Length || Nodes[id] == null) _freeNodes.Add(id);
            for (var id = 0; id < NextKey; id++)
            {
                if (!Keys.TryGetValue(id, out var key)) _freeKeys.Add(id);
                else if (key.References == 0) throw Wire.Malformed();
            }
        }

        private static int Allocate(SortedSet<int> free, ref int next)
        {
            if (free.Count != 0)
            {
                var id = free.Min;
                free.Remove(id);
                return id;
            }
            if (next == int.MaxValue) throw Wire.Limit("Session ID space exhausted.");
            return next++;
        }
    }
}
