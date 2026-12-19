using System.Text.Json;
using System.Text.Json.Nodes;
using PatchPack;
using PatchPackDemo;

if (args.Length == 2 && args[0] == "--direct")
{
    CodecBench.Run(null, args[1]);
    return;
}

if (args.Length != 0 && args[0] == "--bench")
{
    CodecBench.Run(args.Length == 2 ? args[1] : null);
    return;
}

if (args.Length == 2 && args[0] == "--stream")
{
    var updates = 0;
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    using var http = new HttpClient();
    await GameStreamClient.RunAsync(http, new Uri(args[1]), (value, received) =>
    {
        var world = (IReadOnlyDictionary<string, object?>)value!;
        var units = (IReadOnlyDictionary<string, object?>)world["units"]!;
        var alpha = (IReadOnlyDictionary<string, object?>)units["alpha"]!;
        Assert((double)world["tick"]! == received, "server tick");
        Assert((double)alpha["x"]! == received % 14, "server movement");
        Assert(units.ContainsKey("scout") == (received % 12 >= 4 && received % 12 < 8), "server object churn");
        updates = received;
    }, timeout.Token);
    Assert(updates == 24, "received all 24 server patches");
    Console.WriteLine("TypeScript server → C# replay passed (snapshot and 24 ordered frames).");
    return;
}

using var fixtures = JsonDocument.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures.json")));
var root = fixtures.RootElement;
Assert(root.GetProperty("fixtureVersion").GetInt32() == 1, "fixture version");
var checks = 0;
foreach (var fixture in root.GetProperty("values").EnumerateArray())
{
    var name = fixture.GetProperty("name").GetString()!;
    var wire = Hex(fixture, "hex");
    Equal(fixture.GetProperty("expected"), new PatchDecoder().DecodeValue(wire), name);
    Bytes(wire, new PatchEncoder().EncodeValue(Unpack(fixture.GetProperty("value"))), name + " encode");
    checks++;
}

foreach (var fixture in root.GetProperty("sessions").EnumerateArray())
{
    var name = fixture.GetProperty("name").GetString()!;
    var options = fixture.GetProperty("options");
    var types = options.TryGetProperty("types", out var defs) ? defs.EnumerateObject()
        .Select(property => new TypeDefinition(property.Name, property.Value.EnumerateArray().Select(value => value.GetString()!).ToArray())).ToArray() : null;
    var strings = options.TryGetProperty("strings", out var choices) ? choices.EnumerateArray().Select(value => value.GetString()!).ToArray() : null;
    var maxKeys = options.TryGetProperty("maxKeys", out var capacity) ? capacity.GetUInt32() : 4096;
    var includeDeclarations = !(options.TryGetProperty("omitDeclarations", out var omit) && omit.GetBoolean());
    var encoder = new PatchEncoder(types, strings, maxKeys: maxKeys);
    var replica = new PatchDecoder(types, strings);
    var operations = new PatchDecoder(types, strings);
    var lateJoin = new PatchDecoder(types, strings);
    var snapshot = Hex(fixture, "snapshot");
    var live = replica.BindState(snapshot);
    operations.DecodeState(snapshot);
    Equal(fixture.GetProperty("expectedInitial"), live, name + " initial state");
    Bytes(snapshot, encoder.Reset(Unpack(fixture.GetProperty("initial")), includeDeclarations), name + " snapshot");
    foreach (var frame in fixture.GetProperty("frames").EnumerateArray())
    {
        var wire = Hex(frame, "hex");
        var patches = frame.GetProperty("patches").EnumerateArray().Select(ReadPatch).ToArray();
        Bytes(wire, encoder.Encode(patches), name + " frame");
        replica.ApplyBound(wire);
        Assert(ReferenceEquals(live, replica.Replica), name + " replica identity");
        Equal(frame.GetProperty("expected"), replica.Replica, name + " replay");
        Equal(frame.GetProperty("decoded"), operations.Decode(wire).Select(PackPatch).ToArray(), name + " operations");
        if (!lateJoin.NeedsSnapshot)
        {
            lateJoin.ApplyBound(wire);
            Equal(frame.GetProperty("expected"), lateJoin.Replica, name + " late join replay");
        }
        if (frame.TryGetProperty("lateSnapshot", out var frozen))
        {
            var late = Convert.FromHexString(frozen.GetString()!);
            Bytes(late, encoder.Snapshot(includeDeclarations), name + " late snapshot");
            Equal(frame.GetProperty("expected"), lateJoin.BindState(late), name + " late join");
        }
        checks++;
    }
}

foreach (var malformed in root.GetProperty("invalidValues").EnumerateArray())
{
    Throws(PatchPackError.Malformed, () => new PatchDecoder().DecodeValue(Convert.FromHexString(malformed.GetString()!)));
    checks++;
}

var epoch = root.GetProperty("epoch");
var checkedDecoder = new PatchDecoder();
checkedDecoder.BindState(Hex(epoch, "snapshot"));
Throws(PatchPackError.OutOfSync, () => checkedDecoder.ApplyBound(Hex(epoch, "stale")));
checkedDecoder.ApplyBound(Hex(epoch, "frame"));
Equal(epoch.GetProperty("expected"), checkedDecoder.Replica, "snapshot epoch");

var checkedEncoder = new PatchEncoder(sessionCheck: true);
checkedDecoder.BindState(checkedEncoder.Reset(new Dictionary<string, object?> { ["hp"] = 7 }));
checkedDecoder.ApplyBound(checkedEncoder.Encode(Patch.Replace("/hp", 8)));
Equal(epoch.GetProperty("expected"), checkedDecoder.Replica, "native epoch");

var small = new PatchEncoder();
var decoder = new PatchDecoder();
var state = new Dictionary<string, object?> { ["a"] = 0, ["b"] = 0 };
var initial = small.Reset(state);
var replicaState = decoder.BindState(initial);
var frameBytes = small.Encode(new[] { Patch.Replace("/a", 1), Patch.Replace("/b", 2) });
var notified = new List<string>();
try
{
    decoder.ApplyBound(frameBytes, change =>
    {
        Assert(ReferenceEquals(change.Container, replicaState), "callback target");
        Assert((double)((IReadOnlyDictionary<string, object?>)change.Container)["b"]! == 2, "callbacks see final frame");
        notified.Add((string)change.Key);
        if (notified.Count == 1) throw new InvalidOperationException("listener");
    });
    throw new Exception("Expected listener failure.");
}
catch (InvalidOperationException failure) when (failure.Message == "listener") { }
Assert(notified.SequenceEqual(new[] { "a", "b" }) && !decoder.NeedsSnapshot, "callback order and isolation");

Throws(PatchPackError.Malformed, () => decoder.BindState(new byte[] { 0xF0 }));
Assert(ReferenceEquals(decoder.Replica, replicaState), "header failure preserves replica");
notified.Clear();
Throws(PatchPackError.Malformed, () => decoder.ApplyBound(frameBytes.AsSpan(0, frameBytes.Length - 1), _ => notified.Add("?")));
Assert(decoder.NeedsSnapshot && notified.Count == 0, "partial replay requires a snapshot and emits no callbacks");
Throws(PatchPackError.Poisoned, () => decoder.ApplyBound(frameBytes));
decoder.BindState(initial);
decoder.ApplyBound(frameBytes);

Throws(PatchPackError.BadPath, () => small.Encode(Patch.Replace("/missing", 1)));
Assert(!small.NeedsSnapshot, "unapplied bad path preserves the session");
Throws(PatchPackError.BadPath, () => small.Encode(new[] { Patch.Replace("/a", 0), Patch.Remove("/missing") }));
Assert(small.NeedsSnapshot, "failed encoding after a valid operation requires reset");

var typed = new PatchEncoder(new[] { new TypeDefinition("Root", "a", "b") });
var regular = new PatchEncoder(new[] { new TypeDefinition("Root", "a", "b") });
typed.Reset(state);
regular.Reset(state);
var field = typed.PrepareField("/a")!;
Bytes(regular.Encode(Patch.Replace("/a", 1)), typed.EncodePrepared(field, 1), "prepared field bytes");
var otherField = typed.PrepareField("/b")!;
var batch = new[]
{
    new PatchEncoder.PreparedReplacement(field, 3),
    new PatchEncoder.PreparedReplacement(otherField, 4),
};
Bytes(regular.Encode(new[] { Patch.Replace("/a", 3), Patch.Replace("/b", 4) }),
    typed.EncodePrepared(batch), "prepared batch order and bytes");
typed.Reset(state);
Throws(PatchPackError.BadPath, () => typed.EncodePrepared(field, 2));
Assert(!typed.NeedsSnapshot, "stale handle preserves new session");

// Exercise fast integers, fallback values, same-parent transitions and writer growth.
var packed = new PatchEncoder(new[] { new TypeDefinition("Root", "a", "b") });
var packedReader = new PatchDecoder();
var packedState = (IReadOnlyDictionary<string, object?>)packedReader.BindState(packed.Reset(state))!;
regular.Reset(state);
var handles = new[] { packed.PrepareField("/a")!, packed.PrepareField("/b")! };
object[] numbers = { 0, 127, 128, 255, 256, 16383, 16384, -1, 0.125, "text", 3, 1 };
var mixed = Enumerable.Range(0, 800).Select(i => new PatchEncoder.PreparedReplacement(
    handles[i % 2], numbers[i % numbers.Length])).ToArray();
var reference = mixed.Select((item, i) => Patch.Replace(i % 2 == 0 ? "/a" : "/b", item.Value)).ToArray();
var encoded = packed.EncodePrepared(mixed);
Bytes(regular.Encode(reference), encoded, "mixed scalar batch");
packedReader.ApplyBound(encoded);
Assert((double)packedState["a"]! == 16384 && (double)packedState["b"]! == -1, "fallback state");
var ints = packed.EncodePrepared(new[] {
    new PatchEncoder.PreparedReplacement(handles[0], 128),
    new PatchEncoder.PreparedReplacement(handles[1], 255)
});
for (int i = 0; i < 100; i++) packedReader.ApplyBound(ints);
var startAllocated = GC.GetAllocatedBytesForCurrentThread();
for (int i = 0; i < 1000; i++) packedReader.ApplyBound(ints);
Assert(GC.GetAllocatedBytesForCurrentThread() == startAllocated, "integer replay allocated");
Assert((double)packedState["a"]! == 128 && (double)packedState["b"]! == 255, "integer replay");
Throws(PatchPackError.Malformed, () => packedReader.ApplyBound(ints.AsSpan(0, ints.Length - 1)));
Assert(packedReader.NeedsSnapshot, "truncated fast batch must poison");
packed.Reset(new Dictionary<string, object?> { ["child"] = state });
var removed = packed.PrepareField("/child/a")!;
packed.Encode(Patch.Replace("/child", state));
Throws(PatchPackError.BadPath, () => packed.EncodePrepared(new[] { new PatchEncoder.PreparedReplacement(removed, 5) }));
Assert(!packed.NeedsSnapshot, "recycled node ID rejects stale handle before mutation");

CheckDirect();
static void CheckDirect()
{
    var sender = new PatchEncoder();
    var receiver = new PatchDecoder();
    var locations = new Dictionary<object, PatchEncoder.Location>();
    var array = new object?[] { 1, 2 };
    var initial = new Dictionary<string, object?> { ["a/b"] = array, ["n"] = 1 };
    var snapshotDirect = sender.BindState(initial, (source, location) => locations[source] = location);
    receiver.BindState(snapshotDirect);
    var rootLoc = locations[initial];
    var batch = sender.BeginBatch();
    var child = new object?[] { 8 };
    batch.ReplaceAt(locations[array], 0, -42.25);
    batch.EditAt(rootLoc, Patch.Add("child", child));
    batch.Patch(Patch.Remove("/n", 1));
    var mixed = batch.Finish();
    Bytes(Convert.FromHexString("2001c7000029c260000c6368696c64b108b101"), mixed, "direct mixed batch");
    var output = new PatchDecoder.NumericChange[1];
    Throws(PatchPackError.Malformed, () => receiver.DecodeNumbers(mixed, output));
    receiver.ApplyBound(mixed);
    var target = locations[child];
    Assert(target.Id == sender.Locate("/child").Id, "incremental registration");
    var replica = (IReadOnlyList<object?>)((IReadOnlyDictionary<string, object?>)receiver.Replica!)["child"]!;
    foreach (var number in new[] { -1d, -128, 0.1, 10000000, 1.5 })
    {
        batch.ReplaceAt(target, 0, number);
        var packet = batch.Finish();
        var before = replica[0];
        Assert(receiver.DecodeNumbers(packet, output) == 1 && output[0].Parent == target.Id &&
            output[0].Slot == 0 && output[0].Value == number && Equals(before, replica[0]), "decode without apply");
        receiver.ApplyBound(packet);
        Assert(Equals(replica[0], number), "direct replay");
    }
    batch.EditAt(rootLoc, Patch.Replace("child", new object?[] { 3 }));
    receiver.ApplyBound(batch.Finish());
    batch.ReplaceAt(target, 0, 9);
    Throws(PatchPackError.OutOfSync, () => batch.Finish());
    sender.Reset(initial);
    batch.ReplaceAt(locations[array], 0, 9);
    Throws(PatchPackError.OutOfSync, () => batch.Finish());
}

Console.WriteLine($"Passed {checks} shared cases plus native session, callback, and prepared-field checks.");

static void Assert(bool condition, string label)
{
    if (!condition) throw new Exception(label);
}

static void Throws(PatchPackError expected, Action action)
{
    try { action(); }
    catch (PatchPackException error) when (error.Code == expected) { return; }
    throw new Exception("Expected " + expected);
}

static byte[] Hex(JsonElement source, string key) => Convert.FromHexString(source.GetProperty(key).GetString()!);

static void Bytes(byte[] expected, byte[] actual, string label) =>
    Assert(expected.AsSpan().SequenceEqual(actual), $"{label}\nExpected {Convert.ToHexString(expected)}\nActual   {Convert.ToHexString(actual)}");

static void Equal(JsonElement expected, object? actual, string label)
{
    var got = JsonSerializer.SerializeToNode(Pack(actual));
    Assert(JsonNode.DeepEquals(JsonNode.Parse(expected.GetRawText()), got), $"{label}\nExpected {expected}\nActual {got}");
}

static object? Unpack(JsonElement value)
{
    switch (value.ValueKind)
    {
        case JsonValueKind.Null: return null;
        case JsonValueKind.True:
        case JsonValueKind.False: return value.GetBoolean();
        case JsonValueKind.String: return value.GetString();
        case JsonValueKind.Number: return value.GetDouble();
        case JsonValueKind.Array: return value.EnumerateArray().Select(Unpack).ToArray();
        case JsonValueKind.Object:
            if (value.TryGetProperty("$wire", out var marker))
            {
                return marker.GetString() switch
                {
                    "undefined" => Undefined.Value,
                    "bytes" => Hex(value, "hex"),
                    "date" => new WireDate(value.GetProperty("ms").ValueKind == JsonValueKind.Null ? double.NaN : value.GetProperty("ms").GetDouble()),
                    "number" => value.GetProperty("value").GetString() switch
                    {
                        "NaN" => double.NaN,
                        "Infinity" => double.PositiveInfinity,
                        "-Infinity" => double.NegativeInfinity,
                        _ => throw new Exception("Unexpected special number."),
                    },
                    _ => throw new Exception("Unexpected wire marker."),
                };
            }
            return value.EnumerateObject().ToDictionary(property => property.Name, property => Unpack(property.Value), StringComparer.Ordinal);
        default: throw new Exception("Invalid fixture value.");
    }
}

static object? Pack(object? value) => value switch
{
    Undefined => new Dictionary<string, object?> { ["$wire"] = "undefined" },
    WireDate date => new Dictionary<string, object?> { ["$wire"] = "date", ["ms"] = double.IsNaN(date.Milliseconds) ? null : date.Milliseconds },
    byte[] bytes => new Dictionary<string, object?> { ["$wire"] = "bytes", ["hex"] = Convert.ToHexStringLower(bytes) },
    double number when !double.IsFinite(number) => new Dictionary<string, object?> { ["$wire"] = "number", ["value"] = number.ToString(System.Globalization.CultureInfo.InvariantCulture) },
    IReadOnlyDictionary<string, object?> map => map.ToDictionary(pair => pair.Key, pair => Pack(pair.Value), StringComparer.Ordinal),
    IReadOnlyList<object?> list => list.Select(Pack).ToArray(),
    _ => value,
};

static Patch ReadPatch(JsonElement value)
{
    var path = value.GetProperty("path").GetString()!;
    var hasOld = value.TryGetProperty("oldValue", out var old);
    return value.GetProperty("op").GetString() switch
    {
        "add" => Patch.Add(path, Unpack(value.GetProperty("value"))),
        "replace" => hasOld ? Patch.Replace(path, Unpack(value.GetProperty("value")), Unpack(old)) : Patch.Replace(path, Unpack(value.GetProperty("value"))),
        "remove" => hasOld ? Patch.Remove(path, Unpack(old)) : Patch.Remove(path),
        _ => throw new Exception("Invalid operation."),
    };
}

static Dictionary<string, object?> PackPatch(Patch patch)
{
    var result = new Dictionary<string, object?> { ["path"] = patch.Path, ["op"] = patch.Operation.ToString().ToLowerInvariant() };
    if (patch.Operation != PatchOperation.Remove) result["value"] = patch.Value;
    if (patch.HasOldValue) result["oldValue"] = patch.OldValue;
    return result;
}
