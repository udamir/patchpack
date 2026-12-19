import 'dart:convert';
import 'dart:ffi';
import 'dart:typed_data';

/// One ordered stream, owned by a single isolate.
final class PatchPack implements Finalizable {
  final DynamicLibrary library;
  late final _create = library
      .lookupFunction<Pointer<Void> Function(), Pointer<Void> Function()>(
        'pp_create',
      );
  late final _destroy = library
      .lookupFunction<
        Void Function(Pointer<Void>),
        void Function(Pointer<Void>)
      >('pp_destroy');
  late final _call = library
      .lookupFunction<
        Int32 Function(Pointer<Void>, Int32, Pointer<Uint8>, Int32),
        int Function(Pointer<Void>, int, Pointer<Uint8>, int)
      >('pp_call');
  late final _batch = library
      .lookupFunction<
        Int32 Function(Pointer<Void>, Pointer<Int32>, Int32),
        int Function(Pointer<Void>, Pointer<Int32>, int)
      >('pp_batch');
  late final _data = library
      .lookupFunction<
        Pointer<Uint8> Function(Pointer<Void>),
        Pointer<Uint8> Function(Pointer<Void>)
      >('pp_data');
  late final _input = library
      .lookupFunction<
        Pointer<Int32> Function(Pointer<Void>, Int32),
        Pointer<Int32> Function(Pointer<Void>, int)
      >('pp_input');
  late final _finalizer = NativeFinalizer(library.lookup('pp_destroy'));
  late Pointer<Void> _ptr;
  PatchPack(this.library, {String options = '{}'}) {
    _ptr = _create();
    if (_ptr == nullptr) throw StateError('Cannot create PatchPack session');
    _finalizer.attach(this, _ptr, detach: this);
    try {
      _json(0, options);
    } catch (_) {
      close();
      rethrow;
    }
  }
  void close() {
    if (_ptr == nullptr) return;
    _finalizer.detach(this);
    _destroy(_ptr);
    _ptr = nullptr;
  }

  Pointer<Int32> _buffer(int n) {
    if (_ptr == nullptr || n > 0x7fffffff)
      throw StateError('Closed stream or oversized input');
    final p = _input(_ptr, n == 0 ? 1 : n);
    if (p == nullptr) throw StateError('Buffer allocation failed');
    return p;
  }

  static final _empty = Uint8List(0);
  Uint8List _result(int size) {
    if (size < 0) throw FormatException('Invalid PatchPack data or session');
    return size == 0
        ? _empty
        : Uint8List.fromList(_data(_ptr).asTypedList(size));
  }

  Uint8List _run(int op, Uint8List input) {
    if (input.length > 0x7fffffff) throw ArgumentError('Oversized input');
    final p = _buffer((input.length + 3) ~/ 4).cast<Uint8>();
    p.asTypedList(input.length).setAll(0, input);
    return _result(_call(_ptr, op, p, input.length));
  }

  Uint8List _json(int op, String value) => _run(op, utf8.encode(value));
  Uint8List reset(String state) => _json(1, state);
  Uint8List snapshot() => _run(9, _empty);
  void bind(Uint8List snapshot) => _run(2, snapshot);
  Uint8List encode(String patches) => _json(3, patches);
  void apply(Uint8List frame) => _run(4, frame);
  String state() => utf8.decode(_run(5, _empty));
  String prepare(String paths) => utf8.decode(_json(6, paths));
  Uint8List encodeValue(String value) => _json(7, value);
  String decodeValue(Uint8List data) => utf8.decode(_run(8, data));
  Uint8List prepared(Int32List pairs) {
    final p = _buffer(pairs.length);
    p.asTypedList(pairs.length).setAll(0, pairs);
    return _result(_batch(_ptr, p, pairs.length));
  }

  Location location(String path) {
    final b = ByteData.sublistView(_json(11, path));
    return Location._(
      b.getInt32(0, Endian.little),
      b.getUint64(4, Endian.little),
    );
  }

  Batch beginBatch() => Batch._(this);
  Numbers decodeNumbers(Uint8List frame) =>
      Numbers._(ByteData.sublistView(_run(13, frame)));
}

final class Location {
  final int id, _generation;
  Location._(this.id, this._generation);
}

final class Batch {
  final PatchPack _owner;
  Batch._(this._owner);
  ByteData _data = ByteData(1024);
  int _length = 0;
  void _reserve(int n) {
    if (_length + n <= _data.lengthInBytes) return;
    final next = Uint8List(_length * 2 + n);
    next.setAll(0, Uint8List.sublistView(_data, 0, _length));
    _data = ByteData.sublistView(next);
  }

  void replaceAt(Location loc, int slot, double value) {
    if (slot < 0 || slot > 0x7fffffff) throw RangeError.value(slot);
    _record(loc, slot, value, 0);
  }

  void _record(Location loc, int slot, double value, int extra) {
    _reserve(24 + extra);
    _data
      ..setInt32(_length, loc.id, Endian.little)
      ..setUint64(_length + 4, loc._generation, Endian.little)
      ..setInt32(_length + 12, slot, Endian.little)
      ..setFloat64(_length + 16, value, Endian.little);
    _length += 24;
  }

  void editAt(Location loc, String operation) {
    final bytes = utf8.encode(operation);
    _record(loc, -1, 0, bytes.length + 4);
    _data.setUint32(_length, bytes.length, Endian.little);
    Uint8List.sublistView(_data, _length + 4).setAll(0, bytes);
    _length += 4 + bytes.length;
  }

  void patch(String operation) => editAt(Location._(-1, 0), operation);
  void clear() {
    _length = 0;
  }

  Uint8List finish() {
    try {
      return _owner._run(12, Uint8List.sublistView(_data, 0, _length));
    } finally {
      clear();
    }
  }
}

final class Numbers {
  final ByteData _data;
  Numbers._(this._data);
  int get length => _data.lengthInBytes ~/ 16;
  int parent(int i) => _data.getInt32(i * 16, Endian.little);
  int slot(int i) => _data.getInt32(i * 16 + 4, Endian.little);
  double value(int i) => _data.getFloat64(i * 16 + 8, Endian.little);
}
