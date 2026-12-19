import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PatchEncoder, PatchDecoder } from "patchpack";

const out = process.env.PP_BUILD ?? join(import.meta.dirname, ".build");
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
function js(file) {
  const test = new PatchEncoder();
  const source = { "a/b": [1, 2], n: 1 };
  const handles = new Map();
  test.bindState(source, (obj, loc) => handles.set(obj, loc));
  const mixed = test.beginBatch();
  mixed.replaceAt(handles.get(source["a/b"]), 0, -42.25);
  mixed.addAt(handles.get(source), "child", [8]);
  mixed.patch({ op: "remove", path: "/n", oldValue: 1 });
  assert.equal(
    Buffer.from(mixed.finish()).toString("hex"),
    "2001c7000029c260000c6368696c64b108b101",
  );
  const rows = readFileSync(file, "utf8").trim().split("\n");
  const world = JSON.parse(rows[1]);
  const writer = new PatchEncoder(JSON.parse(rows[0]));
  const locations = new Map();
  const snapshot = writer.bindState(world, (value, loc) => locations.set(value, loc));
  assert.equal(Buffer.from(snapshot).toString("hex"), rows[2]);
  const root = locations.get(world);
  const units = Object.values(world.units).map((value) => locations.get(value));
  const reader = new PatchDecoder();
  reader.decodeState(snapshot);
  const plan = reader.prepareBytePairs({
    paths: units.map((_, i) => "/units/u" + i),
    fields: ["x", "y"],
    prefix: "/tick",
  });
  const output = new Uint32Array(48);
  const batch = writer.beginBatch();
  const frames = rows.slice(6).map((row) => Buffer.from(row.split(" ")[0], "hex"));
  const pairs = rows.slice(6).map((row) => Int32Array.from(row.split(" ")[1].split(","), Number));
  function encode(i) {
    const row = pairs[i];
    batch.replaceAt(root, 1, row[1]);
    for (let j = 2; j < row.length; j += 4) {
      const loc = units[(row[j] - 1) / 2];
      batch.replaceAt(loc, 0, row[j + 1]);
      batch.replaceAt(loc, 1, row[j + 3]);
    }
    return batch.finish();
  }
  function decode(i) {
    return plan.decodeInto(frames[i], output);
  }
  for (let i = 0; i < 120; i++) {
    assert.ok(frames[i].equals(encode(i)));
    assert.equal(decode(i), 48);
    assert.equal(plan.prefixValue, i + 1);
    for (let j = 0; j < 48; j++) {
      const k = 2 + j * 4,
        row = pairs[i];
      assert.equal(output[j], (((row[k] - 1) / 2) | (row[k + 1] << 16) | (row[k + 3] << 24)) >>> 0);
    }
  }
  function measure(fn) {
    let sink = 0;
    for (let i = 0; i < 4000; i++) sink += fn(i % 120);
    const samples = new Float64Array(24000);
    for (let i = 0; i < samples.length; i++) {
      const start = performance.now();
      sink += fn(i % 120);
      samples[i] = (performance.now() - start) * 1000;
    }
    assert.ok(sink > 0);
    samples.sort();
    return [samples[12000], samples[22799]];
  }
  console.log(...measure((i) => encode(i).length), ...measure(decode));
}
if (process.argv[2]) js(process.argv[2]);
else {
  const tmp = mkdtempSync(join(tmpdir(), "pp-direct-"));
  try {
    const file = join(tmp, "world");
    run(process.execPath, "clients/dotnet/Tests/compare.mjs", "--worker", join(tmp, "wire"), file);
    const sizes = readFileSync(file, "utf8")
      .trim()
      .split("\n")
      .slice(6)
      .map((row) => row.indexOf(" ") / 2);
    console.log(
      "Bytes/frame (min, mean, max)",
      Math.min(...sizes),
      sizes.reduce((a, b) => a + b) / sizes.length,
      Math.max(...sizes),
    );
    const clients = {
      JS: [process.execPath, import.meta.filename, file],
      "C++": [join(out, "cpp"), file, "--direct"],
      Java: ["java", "-Djava.library.path=" + out, "-cp", out, "patchpack.Bench", file, "--direct"],
      Swift: [join(out, "swift"), file, "--direct"],
      Dart: [join(out, "dart"), file, join(out, "libpatchpack.dylib"), "--direct"],
      "C#": [
        "dotnet",
        "clients/dotnet/Tests/bin/Release/net10.0/Conformance.dll",
        "--direct",
        file,
      ],
    };
    const names = Object.keys(clients);
    const results = {};
    for (let r = 0; r < 3; r++) {
      for (const name of names) {
        const raw = run(...clients[name]);
        const values =
          name === "C#"
            ? raw.split("\n").flatMap((line) => line.split(/\s+/).slice(1, 3).map(Number))
            : raw.split(/\s+/).map(Number);
        if (name === "C#") assert.equal(Number(raw.split(/\s+/).at(-1)), 0);
        assert.ok(values.length === 4 && values.every((x) => x > 0));
        (results[name] ??= []).push(values);
      }
      names.push(names.shift());
    }
    console.log("Microseconds/frame, median of three runs. JS decode uses packed byte pairs.");
    console.table(
      Object.fromEntries(
        Object.entries(results).map(([name, runs]) => [
          name,
          Object.fromEntries(
            ["encode p50", "encode p95", "decode p50", "decode p95"].map((key, i) => [
              key,
              +runs
                .map((row) => row[i])
                .sort((a, b) => a - b)[1]
                .toFixed(3),
            ]),
          ),
        ]),
      ),
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
