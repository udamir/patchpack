#nullable enable
using System;
using System.Buffers;
using System.Buffers.Binary;
using System.Text;

namespace PatchPack
{
    internal static class Wire
    {
        internal const byte Snapshot = 0xF0;
        internal const int Types = 1, Strings = 2, Keys = 4, Ids = 8, Pool = 16, MaxKeys = 32,
            AddKeys = 64, Fingerprint = 128, Epoch = 256;
        internal const int DefaultMaxKeys = 4096, MaxDepth = 500, MaxNodeId = int.MaxValue;
        internal const long SafeInteger = 9007199254740991L;
        internal static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
        private static readonly UTF8Encoding StrictUtf8 = new UTF8Encoding(false, true);
        internal static readonly object[] SmallIntegers = CreateSmallIntegers();

        // Replicas expose boxed doubles. Share the immutable boxes for common position and health values.
        private static object[] CreateSmallIntegers()
        {
            var boxes = new object[288];
            for (var index = 0; index < boxes.Length; index++) boxes[index] = (double)(index - 32);
            return boxes;
        }

        internal static object BoxedInteger(long value) => (ulong)(value + 32) < (ulong)SmallIntegers.Length
            ? SmallIntegers[(int)value + 32] : (object)(double)value;

        internal static PatchPackException Malformed() => new PatchPackException(PatchPackError.Malformed, "Malformed PatchPack message.");
        internal static PatchPackException Missing(string what) => new PatchPackException(PatchPackError.OutOfSync, what);
        internal static PatchPackException Limit(string what) => new PatchPackException(PatchPackError.Limit, what);
        internal static PatchPackException BadPath(string path) => new PatchPackException(PatchPackError.BadPath, "Invalid patch path: " + path);
        internal static PatchPackException Poisoned() => new PatchPackException(PatchPackError.Poisoned, "Install a fresh snapshot before processing patches.");
        internal static PatchPackException Reentrant() => new PatchPackException(PatchPackError.Reentrant, "The decoder is already applying a patch frame.");

        internal static void CheckKey(string key)
        {
            if (key == null) throw new ArgumentNullException(nameof(key));
            try { StrictUtf8.GetByteCount(key); }
            catch (EncoderFallbackException) { throw new PatchPackException(PatchPackError.Unsupported, "A key or declaration name contains an unpaired surrogate."); }
        }

        internal static string Escape(string key) => key.Replace("~", "~0").Replace("/", "~1");

        internal static string Unescape(string key)
        {
            for (var position = key.IndexOf('~'); position >= 0; position = key.IndexOf('~', position + 2))
            {
                if (position + 1 == key.Length || (key[position + 1] != '0' && key[position + 1] != '1'))
                    throw BadPath(key);
                if (position + 2 == key.Length) break;
            }
            return key.Replace("~1", "/").Replace("~0", "~");
        }
    }

    internal ref struct WireReader
    {
        private readonly ReadOnlySpan<byte> _data;
        internal int Position { get; private set; }
        internal void Advance(int count) => Position += count;
        internal int Remaining => _data.Length - Position;
        internal WireReader(ReadOnlySpan<byte> data) { _data = data; Position = 0; }

        internal byte Byte()
        {
            if ((uint)Position >= (uint)_data.Length) throw Wire.Malformed();
            return _data[Position++];
        }

        internal ReadOnlySpan<byte> Take(int length)
        {
            Need(length);
            var result = _data.Slice(Position, length);
            Position += length;
            return result;
        }

        internal void Need(int length)
        {
            if ((uint)length > (uint)Remaining) throw Wire.Malformed();
        }

        internal ulong Uvar()
        {
            var first = Byte();
            if (first < 128) return first;
            ulong value = (ulong)(first & 127);
            for (var shift = 7; shift <= 49; shift += 7)
            {
                var b = Byte();
                if (shift == 49 && b >= 16) throw Wire.Malformed();
                value |= (ulong)(b & 127) << shift;
                if (b < 128)
                {
                    if (b == 0) throw Wire.Malformed();
                    return value;
                }
            }
            throw Wire.Malformed();
        }

        internal int Count()
        {
            var value = Uvar();
            if (value > int.MaxValue) throw Wire.Malformed();
            return (int)value;
        }

        internal int BoundedCount()
        {
            var count = Count();
            Need(count);
            return count;
        }

        internal uint UInt32() => BinaryPrimitives.ReadUInt32LittleEndian(Take(4));
        internal double Float32() => BitConverter.Int32BitsToSingle(unchecked((int)UInt32()));
        internal double Float64() => BitConverter.Int64BitsToDouble(BinaryPrimitives.ReadInt64LittleEndian(Take(8)));
        internal string Text(int bytes) => Wire.Utf8.GetString(Take(bytes));

        internal string InlineString()
        {
            var tag = Byte();
            if (tag >= 0x80 && tag < 0xA0) return Units(tag & 31);
            if (tag == 0xC4) return Text(Count());
            throw Wire.Malformed();
        }

        // Scan to the exact UTF-16 boundary before decoding the bytes in one pass.
        internal string Units(int units)
        {
            Need(units);
            var start = Position;
            var cursor = start;
            while (units > 0)
            {
                if (cursor >= _data.Length) throw Wire.Malformed();
                var lead = _data[cursor++];
                units--;
                var trailing = lead >= 0xC2 && lead <= 0xDF ? 1 :
                    lead >= 0xE0 && lead <= 0xEF ? 2 : lead >= 0xF0 && lead <= 0xF4 ? 3 : 0;
                var lower = lead == 0xE0 ? 0xA0 : lead == 0xF0 ? 0x90 : 0x80;
                var upper = lead == 0xED ? 0x9F : lead == 0xF4 ? 0x8F : 0xBF;
                var remaining = trailing;
                while (remaining > 0 && cursor < _data.Length && _data[cursor] >= lower && _data[cursor] <= upper)
                {
                    cursor++;
                    remaining--;
                    lower = 0x80;
                    upper = 0xBF;
                }
                if (trailing == 3 && remaining == 0 && --units < 0) throw Wire.Malformed();
            }
            return Text(cursor - start);
        }

        internal void Finish()
        {
            if (Remaining != 0) throw Wire.Malformed();
        }
    }

    internal sealed class WireWriter
    {
        private readonly ArrayBufferWriter<byte> _bytes = new ArrayBufferWriter<byte>();
        internal ReadOnlySpan<byte> Span => _bytes.WrittenSpan;
        internal int Length => _bytes.WrittenCount;
        internal Span<byte> Reserve(int count) => _bytes.GetSpan(count);
        internal void Commit(int count) => _bytes.Advance(count);
        internal void Clear() => _bytes.Clear();
        internal byte[] ToArray() => Span.ToArray();

        internal void Byte(int value)
        {
            _bytes.GetSpan(1)[0] = (byte)value;
            _bytes.Advance(1);
        }

        internal void Bytes(ReadOnlySpan<byte> value)
        {
            value.CopyTo(_bytes.GetSpan(value.Length));
            _bytes.Advance(value.Length);
        }

        internal void Uvar(ulong value)
        {
            var span = _bytes.GetSpan(8);
            var length = 0;
            while (value >= 128)
            {
                span[length++] = (byte)(value | 128);
                value >>= 7;
            }
            span[length++] = (byte)value;
            _bytes.Advance(length);
        }

        internal void UInt32(uint value)
        {
            BinaryPrimitives.WriteUInt32LittleEndian(_bytes.GetSpan(4), value);
            _bytes.Advance(4);
        }

        internal void Float64(double value)
        {
            var bits = double.IsNaN(value) ? 0x7FF8000000000000L : BitConverter.DoubleToInt64Bits(value);
            BinaryPrimitives.WriteInt64LittleEndian(_bytes.GetSpan(8), bits);
            _bytes.Advance(8);
        }

        internal void Text(string value)
        {
            var length = Wire.Utf8.GetByteCount(value);
            _bytes.Advance(Wire.Utf8.GetBytes(value.AsSpan(), _bytes.GetSpan(length)));
        }

        internal void InlineString(string value)
        {
            if (value.Length <= 31) Byte(0x80 | value.Length);
            else { Byte(0xC4); Uvar((ulong)Wire.Utf8.GetByteCount(value)); }
            Text(value);
        }

        internal void CountTag(int count, int smallTag, int longTag)
        {
            if (count < 16) Byte(smallTag | count);
            else { Byte(longTag); Uvar((ulong)count); }
        }

        internal void Number(double value)
        {
            if (value >= -32 && value <= 127 && value == Math.Truncate(value))
            {
                Byte((int)value);
            }
            else if ((float)value == value && (value >= 0x10000000 || value < -0x10000000 ||
                value != Math.Truncate(value)))
            {
                Byte(0xC7);
                UInt32(unchecked((uint)BitConverter.SingleToInt32Bits((float)value)));
            }
            else if (value >= -Wire.SafeInteger && value <= Wire.SafeInteger && value == Math.Truncate(value))
            {
                Byte(value < 0 ? 0xC6 : 0xC5);
                Uvar((ulong)(value < 0 ? -value - 1 : value));
            }
            else
            {
                Byte(0xC8);
                Float64(value);
            }
        }
    }
}
