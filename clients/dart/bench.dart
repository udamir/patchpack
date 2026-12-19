import 'dart:ffi';
import 'dart:io';
import 'dart:typed_data';

import 'patchpack.dart';

void check(bool ok) {
  if (!ok) throw StateError('Parity failed');
}

Uint8List hex(String s) => Uint8List.fromList([
  for (int i = 0; i < s.length; i += 2)
    int.parse(s.substring(i, i + 2), radix: 16),
]);
bool equal(Uint8List a, Uint8List b) {
  if (a.length != b.length) return false;
  for (int i = 0; i < a.length; i++) {
    if (a[i] != b[i]) return false;
  }
  return true;
}

void measure(void Function(int) fn) {
  for (int i = 0; i < 4000; i++) {
    fn(i % 120);
  }
  final times = Int64List(24000);
  final clock = Stopwatch()..start();
  for (int i = 0; i < times.length; i++) {
    final start = clock.elapsedTicks;
    fn(i % 120);
    times[i] = clock.elapsedTicks - start;
  }
  times.sort();
  final us = 1e6 / clock.frequency;
  print('${times[12000] * us} ${times[22799] * us}');
}

void main(List<String> args) {
  final rows = File(args[0]).readAsLinesSync();
  final lib = DynamicLibrary.open(args[1]);
  final writer = PatchPack(lib, options: rows[0]), reader = PatchPack(lib);
  try {
    final snapshot = hex(rows[2]);
    check(equal(writer.reset(rows[1]), snapshot));
    reader.bind(snapshot);
    check(writer.prepare(rows[3]) == rows[4]);
    final pairs = <Int32List>[], frames = <Uint8List>[];
    for (final row in rows.skip(6)) {
      final parts = row.split(' ');
      frames.add(hex(parts[0]));
      pairs.add(
        Int32List.fromList(parts[1].split(',').map(int.parse).toList()),
      );
      check(equal(writer.prepared(pairs.last), frames.last));
      reader.apply(frames.last);
    }
    check(writer.state() == rows[5] && reader.state() == rows[5]);
    reader.bind(writer.snapshot());
    check(reader.state() == rows[5]);
    check(writer.decodeValue(writer.encodeValue('[1,true]')) == '[1,true]');
    reader.apply(
      writer.encode('[{"op":"replace","path":"/tick","value":120}]'),
    );
    if (args.length > 2) {
      final test = PatchPack(lib);
      try {
        test.reset('{"a/b":[1,2],"n":1}');
        final mixed = test.beginBatch();
        mixed.replaceAt(test.location('/a~1b'), 0, -42.25);
        mixed.editAt(
          test.location(''),
          '{"op":"add","key":"child","value":[8]}',
        );
        mixed.patch('{"op":"remove","path":"/n","oldValue":1}');
        check(
          equal(mixed.finish(), hex('2001c7000029c260000c6368696c64b108b101')),
        );
      } finally {
        test.close();
      }
      final root = writer.location('');
      final units = List.generate(4096, (i) => writer.location('/units/u$i'));
      final batch = writer.beginBatch();
      Uint8List encode(int i) {
        final row = pairs[i];
        batch.replaceAt(root, 1, row[1].toDouble());
        for (int j = 2; j < row.length; j += 4) {
          final loc = units[(row[j] - 1) ~/ 2];
          batch.replaceAt(loc, 0, row[j + 1].toDouble());
          batch.replaceAt(loc, 1, row[j + 3].toDouble());
        }
        return batch.finish();
      }

      for (int i = 0; i < 120; i++) {
        check(equal(encode(i), frames[i]));
        final out = reader.decodeNumbers(frames[i]);
        check(out.length == 97 && out.parent(0) == root.id && out.slot(0) == 1);
        for (int j = 0; j < 97; j++) check(out.value(j) == pairs[i][2 * j + 1]);
      }
      check(writer.state() == rows[5] && reader.state() == rows[5]);
      measure(encode);
      measure((i) => reader.decodeNumbers(frames[i]));
      return;
    }
    measure((i) => writer.prepared(pairs[i]));
    measure((i) => reader.apply(frames[i]));
    check(reader.state() == rows[5]);
  } finally {
    writer.close();
    reader.close();
  }
}
