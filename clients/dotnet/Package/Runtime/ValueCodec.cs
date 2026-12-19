#nullable enable
using System;
using System.Collections.Generic;
using System.Text;

namespace PatchPack
{
    internal struct ValueReader
    {
        private readonly Declarations _declarations;
        private readonly Session? _session;
        private readonly bool _intern;
        private readonly string? _pool;
        private readonly int[]? _ids;
        private int _poolPosition;
        private int _idPosition;

        internal ValueReader(Declarations declarations, Session? session = null, bool intern = false, string? pool = null, int[]? ids = null)
        {
            _declarations = declarations;
            _session = session;
            _intern = intern;
            _pool = pool;
            _ids = ids;
            _poolPosition = 0;
            _idPosition = 0;
        }

        internal void Finish()
        {
            if (_poolPosition != (_pool?.Length ?? 0) || _idPosition != (_ids?.Length ?? 0)) throw Wire.Malformed();
        }

        internal string ReadKey(ref WireReader reader, ulong token, bool attached, out int keyId)
        {
            keyId = -1;
            if (token == 0) throw Wire.Malformed();
            if ((token & 1) != 0)
            {
                if (_session == null || token / 2 >= int.MaxValue) throw Wire.Malformed();
                var id = (int)(token / 2);
                var entry = _session.GetKey(id, _pool != null);
                if (attached)
                {
                    entry.References++;
                    keyId = id;
                }
                return entry.Text;
            }
            var length = token / 2 - 1;
            if (length > int.MaxValue) throw Wire.Malformed();
            var text = _pool == null ? reader.Text((int)length) : PoolText((int)length);
            if (attached && _intern) keyId = _session!.InternKey(text);
            return text;
        }

        private string PoolText(int length)
        {
            if (_pool == null || length > _pool.Length - _poolPosition) throw Wire.Malformed();
            var text = _pool.Substring(_poolPosition, length);
            _poolPosition += length;
            return text;
        }

        internal object? Read(ref WireReader reader, bool attached, Node? parent = null, Slot? slot = null, int depth = 0)
        {
            var tag = reader.Byte();
            if (tag < 0x80) return Wire.BoxedInteger(tag);
            if (tag < 0xA0) return _pool == null ? reader.Units(tag & 31) : PoolText(tag & 31);
            if (tag < 0xB0) return Container(ref reader, NodeKind.Typed, tag & 15, attached, parent, slot, depth);
            if (tag < 0xC0) return Container(ref reader, NodeKind.Array, tag & 15, attached, parent, slot, depth);
            if (tag >= 0xE0) return Wire.BoxedInteger(tag - 256);
            if (tag >= 0xD0) return Container(ref reader, NodeKind.Map, tag & 15, attached, parent, slot, depth);
            switch (tag)
            {
                case 0xC0: return null;
                case 0xC1: return Undefined.Value;
                case 0xC2: return false;
                case 0xC3: return true;
                case 0xC4: return _pool == null ? reader.Text(reader.Count()) : PoolText(reader.Count());
                case 0xC5: return Wire.BoxedInteger((long)reader.Uvar());
                case 0xC6: return Wire.BoxedInteger(-(long)reader.Uvar() - 1);
                case 0xC7: return reader.Float32();
                case 0xC8: return reader.Float64();
                case 0xC9: return Container(ref reader, NodeKind.Typed, reader.Count(), attached, parent, slot, depth);
                case 0xCA: return Container(ref reader, NodeKind.Array, reader.Count(), attached, parent, slot, depth);
                case 0xCB: return Container(ref reader, NodeKind.Map, reader.Count(), attached, parent, slot, depth);
                case 0xCC: return new WireDate(reader.Float64());
                case 0xCD: return reader.Take(reader.Count()).ToArray();
                case 0xCE:
                    var index = reader.Count();
                    if (index >= _declarations.Strings.Length) throw Wire.Missing("Unknown declared string.");
                    return _declarations.Strings[index];
                default: throw Wire.Malformed();
            }
        }

        private object Container(ref WireReader reader, NodeKind kind, int countOrType, bool attached,
            Node? parent, Slot? slot, int depth)
        {
            if (depth >= Wire.MaxDepth) throw Wire.Limit("Value nesting exceeds 500 containers.");
            var type = -1;
            string[]? fields = null;
            var count = countOrType;
            if (kind == NodeKind.Typed)
            {
                type = countOrType;
                if (type >= _declarations.Types.Length) throw Wire.Missing("Unknown declared type.");
                fields = _declarations.Types[type].Names;
                count = fields.Length;
            }
            reader.Need(count);
            int? explicitId = null;
            if (attached && _ids != null)
            {
                if (_idPosition >= _ids.Length) throw Wire.Malformed();
                explicitId = _ids[_idPosition++];
            }
            var node = attached ? _session!.NewNode(kind, type, parent, slot, count, explicitId) :
                new Node(-1, kind, type, parent, slot, count, true, type < 0 ? null : _declarations.Types[type]);
            for (var i = 0; i < count; i++)
            {
                Slot position;
                if (kind == NodeKind.Map)
                {
                    var token = reader.Uvar();
                    if (token == 0 && _pool != null) { node.Append(); continue; }
                    var key = ReadKey(ref reader, token, attached, out var keyId);
                    position = node.Append(key, keyId);
                }
                else position = node.Append(fields?[i]);
                var value = Read(ref reader, attached, node, position, depth + 1);
                node.Set(position, value);
            }
            return node;
        }
    }

    internal readonly struct ValueWriter
    {
        private readonly Declarations _declarations;
        private readonly Session? _session;
        private readonly WireWriter _writer;
        private readonly StringBuilder? _pool;
        private readonly int _maxArrayLength;

        internal ValueWriter(WireWriter writer, Declarations declarations, Session? session, int maxArrayLength,
            StringBuilder? pool = null)
        {
            _writer = writer;
            _declarations = declarations;
            _session = session;
            _maxArrayLength = maxArrayLength;
            _pool = pool;
        }

        internal int WriteKey(string key, bool attach, bool referenceKeys)
        {
            if (referenceKeys && _session!.KeyIds.TryGetValue(key, out var id))
            {
                _writer.Uvar((ulong)id * 2 + 1);
                if (attach) _session.Keys[id].References++;
                return id;
            }
            WriteLiteralKey(key);
            return attach ? _session!.InternKey(key) : -1;
        }

        private void WriteLiteralKey(string key)
        {
            Wire.CheckKey(key);
            if (_pool == null)
            {
                _writer.Uvar(((ulong)Wire.Utf8.GetByteCount(key) + 1) * 2);
                _writer.Text(key);
            }
            else
            {
                _writer.Uvar(((ulong)key.Length + 1) * 2);
                _pool.Append(key);
            }
        }

        private void String(string value)
        {
            if (_declarations.StringIds.TryGetValue(value, out var id))
            {
                _writer.Byte(0xCE);
                _writer.Uvar((ulong)id);
            }
            else if (_pool == null) _writer.InlineString(value);
            else
            {
                if (value.Length <= 31) _writer.Byte(0x80 | value.Length);
                else { _writer.Byte(0xC4); _writer.Uvar((ulong)value.Length); }
                if (value.Length != 0 && char.IsHighSurrogate(value[value.Length - 1]))
                    _pool.Append(value, 0, value.Length - 1).Append('\uFFFD');
                else _pool.Append(value);
            }
        }

        internal object? Write(object? value, bool attach, bool referenceKeys, Node? parent = null, Slot? slot = null, int depth = 0)
        {
            switch (value)
            {
                case null: _writer.Byte(0xC0); return null;
                case Undefined _: _writer.Byte(0xC1); return value;
                case bool flag: _writer.Byte(flag ? 0xC3 : 0xC2); return flag;
                case string text: String(text); return text;
                case byte[] bytes:
                    _writer.Byte(0xCD);
                    _writer.Uvar((ulong)bytes.Length);
                    _writer.Bytes(bytes);
                    return attach ? bytes.Clone() : bytes;
                case WireDate date:
                    _writer.Byte(0xCC);
                    _writer.Float64(date.Milliseconds);
                    return date;
                case DateTimeOffset dateTime: return Write(new WireDate(dateTime.ToUnixTimeMilliseconds()), attach, referenceKeys);
                case double number: return WriteNumber(number, value);
                case float number: return WriteNumber(number, value);
                case int number: return WriteNumber(number, value);
                case uint number: return WriteNumber(number, value);
                case short number: return WriteNumber(number, value);
                case ushort number: return WriteNumber(number, value);
                case byte number: return WriteNumber(number, value);
                case sbyte number: return WriteNumber(number, value);
                case long number when number >= -Wire.SafeInteger && number <= Wire.SafeInteger: return WriteNumber(number, value);
                case ulong number when number <= (ulong)Wire.SafeInteger: return WriteNumber(number, value);
                case IReadOnlyDictionary<string, object?> map:
                    return Map(map, attach, referenceKeys, parent, slot, depth);
                case IReadOnlyList<object?> list:
                    return Array(list, attach, referenceKeys, parent, slot, depth);
                default:
                    throw new PatchPackException(PatchPackError.Unsupported, "Unsupported value: " + value.GetType().Name);
            }
        }

        private object WriteNumber(double number, object value)
        {
            _writer.Number(number);
            return value;
        }

        private Node? Array(IReadOnlyList<object?> values, bool attach, bool referenceKeys, Node? parent, Slot? slot, int depth)
        {
            CheckDepth(depth);
            if (values.Count > _maxArrayLength) throw Wire.Limit("Array exceeds the configured length limit.");
            var node = attach ? _session!.NewNode(NodeKind.Array, -1, parent, slot, values.Count) : null;
            if (node != null) _session!.Bound(values, node);
            _writer.CountTag(values.Count, 0xB0, 0xCA);
            for (var i = 0; i < values.Count; i++)
            {
                var item = node?.Append();
                var value = Write(values[i], attach, referenceKeys, node, item, depth + 1);
                if (item != null) node!.Set(item, value);
            }
            return node;
        }

        private Node? Map(IReadOnlyDictionary<string, object?> values, bool attach, bool referenceKeys,
            Node? parent, Slot? slot, int depth)
        {
            CheckDepth(depth);
            var type = _declarations.Classify(values);
            if (type >= 0)
            {
                var fields = _declarations.Types[type].Names;
                var typed = attach ? _session!.NewNode(NodeKind.Typed, type, parent, slot, fields.Length) : null;
                if (typed != null) _session!.Bound(values, typed);
                _writer.CountTag(type, 0xA0, 0xC9);
                foreach (var name in fields)
                {
                    var item = typed?.Append(name);
                    var value = Write(values.TryGetValue(name, out var data) ? data : Undefined.Value,
                        attach, referenceKeys, typed, item, depth + 1);
                    if (item != null) typed!.Set(item, value);
                }
                return typed;
            }
            var map = attach ? _session!.NewNode(NodeKind.Map, -1, parent, slot, values.Count) : null;
            if (map != null) _session!.Bound(values, map);
            _writer.CountTag(values.Count, 0xD0, 0xCB);
            foreach (var pair in values)
            {
                var id = WriteKey(pair.Key, attach, referenceKeys);
                var item = map?.Append(pair.Key, id);
                var value = Write(pair.Value, attach, referenceKeys, map, item, depth + 1);
                if (item != null) map!.Set(item, value);
            }
            return map;
        }

        internal void Existing(object? value, List<int> nodeIds)
        {
            if (!(value is Node node))
            {
                Write(value, false, false);
                return;
            }
            nodeIds.Add(node.Id);
            if (node.Kind == NodeKind.Typed) _writer.CountTag(node.Type, 0xA0, 0xC9);
            else _writer.CountTag(node.Slots.Count, node.Kind == NodeKind.Array ? 0xB0 : 0xD0,
                node.Kind == NodeKind.Array ? 0xCA : 0xCB);
            foreach (var slot in node.Slots)
            {
                if (node.Kind == NodeKind.Map)
                {
                    if (slot.Key == null) { _writer.Byte(0); continue; }
                    if (slot.KeyId >= 0) _writer.Uvar((ulong)slot.KeyId * 2 + 1);
                    else WriteLiteralKey(slot.Key);
                }
                Existing(slot.Value, nodeIds);
            }
        }

        private static void CheckDepth(int depth)
        {
            if (depth >= Wire.MaxDepth) throw Wire.Limit("Value nesting exceeds 500 containers.");
        }
    }
}
