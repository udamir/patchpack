using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using PatchPack;

internal static class CodecBench
{
    internal static void Run(string? wireFile, string? directFile = null)
    {
        CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
        const int worldSize = 4096;
        const int frames = 120;
        const int movers = 48;
        var types = new[]
        {
            new TypeDefinition("World", "units", "tick"),
            new TypeDefinition("Unit", "x", "y", "hp"),
        };
        var units = new Dictionary<string, object?>(worldSize);
        for (var i = 0; i < worldSize; i++)
            units.Add("u" + i, new Dictionary<string, object?> { ["x"] = i % 256, ["y"] = i / 256, ["hp"] = 100 });
        var world = new Dictionary<string, object?> { ["units"] = units, ["tick"] = 0 };
        var encoder = new PatchEncoder(types);
        var snapshot = encoder.Reset(world);
        var batches = new Patch[frames][];
        var packets = new byte[frames][];
        for (var tick = 0; tick < frames; tick++)
        {
            var patches = new Patch[movers * 2 + 1];
            patches[0] = Patch.Replace("/tick", tick + 1);
            for (var n = 0; n < movers; n++)
            {
                var id = (tick * movers + n) % worldSize;
                patches[n * 2 + 1] = Patch.Replace($"/units/u{id}/x", (id + tick) % 256);
                patches[n * 2 + 2] = Patch.Replace($"/units/u{id}/y", (id / 256 + tick) % 256);
            }
            batches[tick] = patches;
            packets[tick] = encoder.Encode(patches);
        }

        if (directFile != null)
        {
            var rows = File.ReadAllLines(directFile);
            var locations = new Dictionary<object, PatchEncoder.Location>();
            var initial = encoder.BindState(world, (value, loc) => locations[value] = loc);
            if (!initial.AsSpan().SequenceEqual(Convert.FromHexString(rows[2]))) throw new InvalidDataException();
            var root = locations[world];
            var actors = units.Values.Select(value => locations[value!]).ToArray();
            var batch = encoder.BeginBatch();
            var reader = new PatchDecoder();
            reader.BindState(initial);
            var output = new PatchDecoder.NumericChange[97];
            var data = rows.Skip(6).Select(row => row.Split(' ')[1].Split(',').Select(int.Parse).ToArray()).ToArray();
            byte[] Encode(int i)
            {
                var row = data[i];
                batch.ReplaceAt(root, 1, row[1]);
                for (int j = 2; j < row.Length; j += 4)
                {
                    var loc = actors[(row[j] - 1) / 2];
                    batch.ReplaceAt(loc, 0, row[j + 1]);
                    batch.ReplaceAt(loc, 1, row[j + 3]);
                }
                return batch.Finish();
            }
            for (int i = 0; i < frames; i++)
            {
                if (!Encode(i).AsSpan().SequenceEqual(Convert.FromHexString(rows[i + 6].Split(' ')[0])) ||
                    reader.DecodeNumbers(packets[i], output) != 97) throw new InvalidDataException();
                for (int j = 0; j < 97; j++)
                    if (output[j].Value != data[i][2*j+1]) throw new InvalidDataException();
                reader.ApplyBound(packets[i]);
            }
            Measure("encode", 24000, () => { }, i => Encode(i % frames));
            Measure("decode", 24000, () => { }, i => reader.DecodeNumbers(packets[i % frames], output));
            return;
        }

        if (wireFile != null)
        {
            var check = new PatchDecoder();
            var replica = (IReadOnlyDictionary<string, object?>)check.BindState(snapshot)!;
            var entities = (IReadOnlyDictionary<string, object?>)replica["units"]!;
            using var output = File.CreateText(wireFile);
            output.WriteLine(Convert.ToBase64String(snapshot));
            for (var tick = 0; tick < frames; tick++)
            {
                var batch = batches[tick];
                var handles = batch.Select(p => new PatchEncoder.PreparedReplacement(
                    encoder.PrepareField(p.Path)!, p.Value)).ToArray();
                if (!encoder.EncodePrepared(handles).AsSpan().SequenceEqual(packets[tick]))
                    throw new InvalidDataException("Prepared bytes differ");
                output.WriteLine(Convert.ToBase64String(packets[tick]));
                check.ApplyBound(packets[tick]);
                if ((double)replica["tick"]! != tick + 1) throw new InvalidDataException("Wrong tick");
                for (var n = 0; n < movers; n++)
                {
                    var unit = (IReadOnlyDictionary<string, object?>)entities["u" + ((tick * movers + n) % worldSize)]!;
                    if ((double)unit["x"]! != (int)batch[n * 2 + 1].Value! ||
                        (double)unit["y"]! != (int)batch[n * 2 + 2].Value!)
                        throw new InvalidDataException("Wrong position");
                }
            }
        }

        Console.WriteLine($"{RuntimeInformation.FrameworkDescription} · {RuntimeInformation.OSDescription} · {RuntimeInformation.ProcessArchitecture}");
        Console.WriteLine($"{worldSize} units · {movers} moving per update · {frames} frames · {snapshot.Length:N0} B snapshot · {packets.Average(packet => packet.Length):F1} B/update");
        Console.WriteLine($"{"Operation",-26} {"p50 µs",10} {"p95 µs",10} {"alloc B/op",14}");

        var writer = new PatchEncoder(types);
        var direct = new PatchDecoder();
        var materializing = new PatchDecoder();
        Measure("Snapshot encode", 140, () => { }, _ => writer.Reset(world));
        Measure("Snapshot decode", 140, () => { }, _ => direct.BindState(snapshot));
        Measure("World update encode", 24000, () => writer.Reset(world), i => writer.Encode(batches[i % frames]));
        var prepared = batches.Select(batch => batch.Select(patch =>
            new PatchEncoder.PreparedReplacement(writer.PrepareField(patch.Path)!, patch.Value)).ToArray()).ToArray();
        Measure("Prepared world encode", 24000, () => { }, i => writer.EncodePrepared(prepared[i % frames]));
        Measure("World update apply", 24000, () => direct.BindState(snapshot), i => direct.ApplyBound(packets[i % frames]));
        Measure("World decode to patches", 12000, () => materializing.BindState(snapshot), i => materializing.Decode(packets[i % frames]));

        var scalars = new[] { Patch.Replace("/units/u0/x", 1), Patch.Replace("/units/u0/x", 2) };
        var inputs = new object[] { 1, 2 };
        writer.Reset(world);
        var field = writer.PrepareField("/units/u0/x")!;
        Measure("Scalar encode", 100000, () => { }, i => writer.Encode(scalars[i & 1]));
        Measure("Prepared scalar encode", 100000, () => { }, i => writer.EncodePrepared(field, inputs[i & 1]));
    }

    private static void Measure(string name, int count, Action setup, Action<int> operation)
    {
        setup();
        for (var i = 0; i < Math.Min(count, 4000); i++) operation(i);
        setup();
        var elapsed = new long[count];
        var bytesBefore = GC.GetAllocatedBytesForCurrentThread();
        for (var i = 0; i < count; i++)
        {
            var start = Stopwatch.GetTimestamp();
            operation(i);
            elapsed[i] = Stopwatch.GetTimestamp() - start;
        }
        var bytesPerOp = (GC.GetAllocatedBytesForCurrentThread() - bytesBefore) / (double)count;
        Array.Sort(elapsed);
        var scale = 1e6 / Stopwatch.Frequency;
        Console.WriteLine($"{name,-26} {elapsed[count / 2] * scale,10:F2} {elapsed[(int)Math.Ceiling(count * .95) - 1] * scale,10:F2} {bytesPerOp,14:F0}");
    }
}
