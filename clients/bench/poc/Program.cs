using System.Diagnostics;
using System.Runtime.CompilerServices;
using System.Globalization;
using System.Runtime.InteropServices;
using PatchPack;
using static PatchPack.PatchEncoder;

CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
var lines = File.ReadAllLines(args.Single());
var snapshot = Convert.FromHexString(lines[0]);
var writer = new PatchEncoder(new[] { new TypeDefinition("World", "units", "tick"), new TypeDefinition("Unit", "x", "y", "hp") });
var units = new Dictionary<string, object?>();
for (int i = 0; i < 4096; i++)
    units.Add("u" + i, new Dictionary<string, object?> { ["x"] = i % 256, ["y"] = i / 256, ["hp"] = 100 });
Check(writer.Reset(new Dictionary<string, object?> { ["units"] = units, ["tick"] = 0 }).AsSpan().SequenceEqual(snapshot));
var tick = writer.PrepareField("/tick")!;
var handles = Enumerable.Range(0, 4096).Select(i =>
    (X: writer.PrepareField($"/units/u{i}/x")!, Y: writer.PrepareField($"/units/u{i}/y")!)).ToArray();
var batches = new PreparedReplacement[120][];
var moves = new uint[120][];
var packets = new byte[120][];
var packed = new byte[120][];
var buffer = new byte[488];
var enc = new Positions();
var dec = new Positions();
var fast = new Positions();
var compact = new Positions();
var expanded = new Positions();
var paths = Enumerable.Range(0, 4096).Select(i => (X: $"/units/u{i}/x", Y: $"/units/u{i}/y")).ToArray();
void Check(bool ok) { if (!ok) throw new InvalidDataException(); }
for (int i = 0; i < 120; i++)
{
    var parts = lines[i + 1].Split(' ');
    packets[i] = Convert.FromHexString(parts[0]);
    moves[i] = parts[1].Split(',').Select(uint.Parse).ToArray();
    var batch = new List<PreparedReplacement> { new(tick, i + 1) };

    foreach (var word in moves[i])
    {
        int id = (ushort)word;

        batch.Add(new(handles[id - 2].X, (int)(word >> 16 & 255)));
        batch.Add(new(handles[id - 2].Y, (int)(word >> 24)));
    }
    batches[i] = batch.ToArray();
    Check(writer.EncodePrepared(batches[i]).AsSpan().SequenceEqual(packets[i]));

    int n = enc.Encode(buffer, (byte)(i + 1), moves[i]);
    Check(buffer.AsSpan(0, n).SequenceEqual(packets[i]));
    dec.Decode(packets[i]);
    fast.Decode(packets[i], true);
    n = compact.Fixed(buffer, (byte)(i + 1), moves[i]);
    packed[i] = buffer[..n];
    expanded.ReadFixed(packed[i]);
    foreach (var codec in new[] { dec, expanded, fast })
        Check(codec.Tick == i + 1 && codec.Result.AsSpan().SequenceEqual(moves[i]));
    var ops = fast.Patches(packets[i], paths);
    Check(ops.SequenceEqual(dec.Patches(packets[i], paths, false)));
    Check(ops.Length == 97 && ops[0] == new Replacement("/tick", i + 1));
    for (int k = 0; k < 48; k++)
    {
        uint word = moves[i][k];
        var names = paths[(ushort)word - 2];
        Check(ops[2 * k + 1] == new Replacement(names.X, (byte)(word >> 16)));
        Check(ops[2 * k + 2] == new Replacement(names.Y, (byte)(word >> 24)));
    }
}
var wide = Enumerable.Range(200, 48).Select(n => 0xffff0000u | (uint)n).ToArray();
Check(enc.Encode(buffer, 1, wide) == 483);
fast.Decode(buffer[..483], true);
Check(fast.Result.AsSpan().SequenceEqual(wide));
void Invalid(byte[] data)
{
    try { fast.Decode(data, true); }
    catch (InvalidDataException) { return; }
    catch (IndexOutOfRangeException) { return; }
    throw new Exception("Invalid packet accepted");
}
for (int len = 0; len < 483; len++) Invalid(buffer[..len]);
foreach (int offset in new[] { 3, 5, 6, 8, 9, 10, 12 })
{
    var corrupt = buffer[..483];
    corrupt[offset] = 0;
    Invalid(corrupt);
}
if (Environment.GetEnvironmentVariable("PP_PROFILE") is string mode)
{
    long sum = 0;
    for (int round = 0; round < (mode == "encode" ? 25000 : 50000); round++)
        for (int i = 0; i < 120; i++)
            sum += mode == "encode" ? writer.EncodePrepared(batches[i]).Length : fast.Patches(packets[i], paths).Length;
    Console.WriteLine(sum);
    return;
}
// Promote ordinary managed encoder methods before measuring.
for (int j = 0; j < 60000; j++) writer.EncodePrepared(batches[j % 120]);
Thread.Sleep(400);
Measure("encode", i => writer.EncodePrepared(batches[i]).Length);
Measure("decode", i => fast.Patches(packets[i], paths).Length);
Measure("scalarNamed", i => dec.Patches(packets[i], paths, false).Length);
Measure("pairEncode", i => enc.Encode(buffer, (byte)(i + 1), moves[i]));
Measure("pairDecode", i => { dec.Decode(packets[i]); return dec.Tick; });
Measure("blockDecode", i => { fast.Decode(packets[i], true); return fast.Tick; });
Measure("ownedEncode", i => buffer[..enc.Encode(buffer, (byte)(i + 1), moves[i])].Length);
Measure("fixedEncode", i => compact.Fixed(buffer, (byte)(i + 1), moves[i]));
Measure("fixedDecode", i => { expanded.ReadFixed(packed[i]); return expanded.Tick; });
foreach (var codec in new[] { dec, fast, expanded }) Check(codec.Result.AsSpan().SequenceEqual(moves[^1]));

static void Measure(string name, Func<int, int> fn)
{
    var samples = new double[500];
    // Allow background tier promotion before timing hot methods.
    for (int j = 0; j < 60000; j++) fn(j % 120);

    int sink = 0;
    long allocated = 0;
    for (int round = -100; round < 500; round++)
    {
        if (round == 0) allocated = GC.GetAllocatedBytesForCurrentThread();
        var start = Stopwatch.GetTimestamp();
        for (int i = 0; i < 120; i++) sink += fn(i);
        if (round >= 0) samples[round] = (Stopwatch.GetTimestamp() - start) * 1e9 / Stopwatch.Frequency / 120;
    }
    allocated = GC.GetAllocatedBytesForCurrentThread() - allocated;
    Array.Sort(samples);
    Console.WriteLine($"{name} {samples[249]} {samples[474]} {sink} {allocated}");
}

readonly record struct Replacement(string Path, int Value);

// Ordered decoded replacements only. No replica is attached to the decoder.
sealed class Positions
{
    internal readonly uint[] Result = new uint[48];
    internal byte Tick;
    internal Positions()
    {
        if (!BitConverter.IsLittleEndian) throw new PlatformNotSupportedException();
    }

    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    internal Replacement[] Patches(byte[] data, (string X, string Y)[] paths, bool blocks = true)
    {
        Decode(data, blocks);
        var ops = new Replacement[97];
        ops[0] = new("/tick", Tick);
        for (int k = 0; k < 48; k++)
        {
            uint word = Result[k];
            var names = paths[(ushort)word - 2];
            ops[k * 2 + 1] = new(names.X, (byte)(word >> 16));
            ops[k * 2 + 2] = new(names.Y, (byte)(word >> 24));
        }
        return ops;
    }

    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    internal int Encode(byte[] data, byte tick, uint[] moves)
    {
        if (tick >= 128 || moves.Length != 48 || data.Length < 488) throw new InvalidDataException();
        data[0] = 33; data[1] = 0; data[2] = tick;
        // Each record advances at most ten bytes. 3 + 48*10 + 3 bytes
        // covers the final overlapping store even for all-wide inputs.
        int pos = 3;
        foreach (var word in moves)
        {
            uint id = (ushort)word, x = (word >> 16) & 255, y = word >> 24;
            if (id < 2 || id >= 4098) throw new InvalidDataException();

            uint header = 32 | (id < 128 ? id << 8 : ((id & 127) | 128) << 8 | (id >> 7) << 16);
            Unsafe.WriteUnaligned(ref data[pos], header);
            pos += 2 + (id >= 128 ? 1 : 0);
            uint a = x < 128 ? x | 0x3100 : 0x310100c5 | (x << 8);
            Unsafe.WriteUnaligned(ref data[pos], a);
            pos += 2 + (int)((x >> 6) & 2);
            uint b = y < 128 ? y : 0x100c5 | (y << 8);
            Unsafe.WriteUnaligned(ref data[pos], b);
            pos += 1 + (int)((y >> 6) & 2);
        }
        return pos;
    }

    static int Coord(byte[] data, ref int pos)
    {
        int v = data[pos++];
        if (v < 128) return v;
        if (v != 197 || data[pos] < 128 || data[pos + 1] != 1) throw new InvalidDataException();
        pos += 2;
        return data[pos - 2];
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    static ulong Load(byte[] data, int offset) => Unsafe.ReadUnaligned<ulong>(ref data[offset]);

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    void Store(int index, ulong word, bool wide)
    {
        int id = (int)(word >> 8 & 127 | (word >> 16 & 255) << 7);
        if (id < 128 || id >= 4098) throw new InvalidDataException();
        Result[index] = (uint)id | ((uint)(word >> (wide ? 32 : 24) & 255) << 16) | ((uint)(word >> (wide ? 56 : 40)) << 24);
    }

    // Only read four full lanes when the final eight-byte load is in bounds.
    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    bool Block(byte[] data, ref int pos, int i, bool wide)
    {
        int stride = wide ? 8 : 6;
        if (pos + stride * 3 + 8 > data.Length) return false;
        ulong mask = wide ? 0x80ffff80ff0080ffUL : 0x80ff800080ffUL;
        ulong bits = wide ? 0x00310180c5008020UL : 0x003100008020UL;
        ulong a = Load(data, pos), b = Load(data, pos + stride), c = Load(data, pos + 2 * stride), d = Load(data, pos + 3 * stride);
        if ((((a ^ bits) | (b ^ bits) | (c ^ bits) | (d ^ bits)) & mask) != 0) return false;
        Store(i, a, wide); Store(i + 1, b, wide); Store(i + 2, c, wide); Store(i + 3, d, wide);
        pos += stride * 4;
        return true;
    }

    [MethodImpl(MethodImplOptions.AggressiveOptimization)]
    internal void Decode(byte[] data, bool blocks = false)
    {
        if (data.Length < 3 || data[0] != 33 || data[1] != 0 || data[2] >= 128) throw new InvalidDataException();
        Tick = data[2];
        int pos = 3;
        for (int i = 0; i < 48; i++)
        {
            if (blocks && i <= 44 && (Block(data, ref pos, i, false) || Block(data, ref pos, i, true)))
            {
                i += 3;
                continue;
            }
            if (data[pos] != 32) throw new InvalidDataException();
            int id = data[pos + 1]; pos += 2;
            if (id >= 128)
            {
                int hi = data[pos++];
                if (hi == 0 || hi > 32) throw new InvalidDataException();
                id += (hi - 1) << 7;
            }
            if (id < 2 || id >= 4098) throw new InvalidDataException();
            int x = Coord(data, ref pos);
            if (data[pos++] != 49) throw new InvalidDataException();
            int y = Coord(data, ref pos);
            Result[i] = (uint)(id | x << 16 | y << 24);
        }
        if (pos != data.Length) throw new InvalidDataException();
    }

    // Alternative protocol. The sender and receiver must agree on fixed records.
    internal int Fixed(byte[] data, byte tick, uint[] moves)
    {
        if (moves.Length != 48) throw new InvalidDataException();
        data[0] = tick;
        foreach (var word in moves)
        {
            int id = (ushort)word;
            if (id < 2 || id >= 4098) throw new InvalidDataException();

        }
        MemoryMarshal.AsBytes(moves.AsSpan()).CopyTo(data.AsSpan(1));
        return 193;
    }
    internal void ReadFixed(byte[] data)
    {
        if (data.Length != 193) throw new InvalidDataException();
        Tick = data[0];
        int index = 0;
        foreach (var word in MemoryMarshal.Cast<byte, uint>(data.AsSpan(1)))
        {
            int id = (ushort)word;
            if (id < 2 || id >= 4098) throw new InvalidDataException();
            Result[index++] = word;
        }
    }
}
