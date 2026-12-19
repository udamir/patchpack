import CPatchPack

/// One ordered stream. Confine each instance to one thread.
public final class PatchPack {
    public enum Failure: Error { case invalidDataOrSession }
    private let session: OpaquePointer

    public init(options: String = "{}") throws {
        guard let ptr = pp_create() else { throw Failure.invalidDataOrSession }
        session = ptr
        _ = try json(0, options)
    }
    deinit { pp_destroy(session) }

    private func result(_ length: Int32) throws -> [UInt8] {
        guard length >= 0 else { throw Failure.invalidDataOrSession }
        if length == 0 { return [] }
        return Array(UnsafeBufferPointer(start: pp_data(session), count: Int(length)))
    }
    private func call(_ op: Int32, _ data: [UInt8]) throws -> [UInt8] {
        guard let count = Int32(exactly: data.count) else { throw Failure.invalidDataOrSession }
        return try data.withUnsafeBufferPointer { try result(pp_call(session, op, $0.baseAddress, count)) }
    }
    private func json(_ op: Int32, _ value: String) throws -> [UInt8] {
        try call(op, Array(value.utf8))
    }
    public func reset(_ state: String) throws -> [UInt8] { try json(1, state) }
    public func snapshot() throws -> [UInt8] { try call(9, []) }
    public func bind(_ snapshot: [UInt8]) throws { _ = try call(2, snapshot) }
    public func encode(_ patches: String) throws -> [UInt8] { try json(3, patches) }
    public func apply(_ data: [UInt8]) throws { _ = try call(4, data) }
    public func state() throws -> String { String(decoding: try call(5, []), as: UTF8.self) }
    public func prepare(_ paths: String) throws -> String { String(decoding: try json(6, paths), as: UTF8.self) }
    public func encodeValue(_ value: String) throws -> [UInt8] { try json(7, value) }
    public func decodeValue(_ data: [UInt8]) throws -> String { String(decoding: try call(8, data), as: UTF8.self) }
    public func prepared(_ pairs: [Int32]) throws -> [UInt8] {
        guard let count = Int32(exactly: pairs.count) else { throw Failure.invalidDataOrSession }
        return try pairs.withUnsafeBufferPointer { try result(pp_batch(session, $0.baseAddress, count)) }
    }

    public struct Location {
        public let id: Int32
        fileprivate let generation: UInt64
    }
    public func location(_ path: String) throws -> Location {
        try json(11, path).withUnsafeBytes {
            Location(id: Int32(littleEndian: $0.loadUnaligned(as: Int32.self)),
                     generation: UInt64(littleEndian: $0.loadUnaligned(fromByteOffset: 4, as: UInt64.self)))
        }
    }
    public func beginBatch() -> Batch { Batch(self) }
    public final class Batch {
        private let owner: PatchPack
        private var data = [UInt8]()
        fileprivate init(_ owner: PatchPack) { self.owner = owner }
        private func put<T: FixedWidthInteger>(_ x: T) {
            withUnsafeBytes(of: x.littleEndian) { data.append(contentsOf: $0) }
        }
        private func record(_ loc: Location, _ slot: Int32, _ value: Double) {
            // Emit one contiguous record, including the unaligned generation token.
            let first = UInt64(UInt32(bitPattern: loc.id)) | (loc.generation << 32)
            let second = (loc.generation >> 32) | (UInt64(UInt32(bitPattern: slot)) << 32)
            let words = (first.littleEndian, second.littleEndian, value.bitPattern.littleEndian)
            withUnsafeBytes(of: words) { data.append(contentsOf: $0) }
        }
        public func replaceAt(_ loc: Location, _ slot: Int32, _ value: Double) throws {
            guard slot >= 0 else { throw Failure.invalidDataOrSession }
            record(loc, slot, value)
        }
        public func editAt(_ loc: Location, _ operation: String) throws {
            guard let count = UInt32(exactly: operation.utf8.count) else { throw Failure.invalidDataOrSession }
            record(loc, -1, 0)
            put(count)
            data.append(contentsOf: operation.utf8)
        }
        public func patch(_ operation: String) throws {
            try editAt(Location(id: -1, generation: 0), operation)
        }
        public func clear() { data.removeAll(keepingCapacity: true) }
        public func finish() throws -> [UInt8] {
            defer { clear() }
            return try owner.call(12, data)
        }
    }
    public struct Numbers {
        fileprivate let data: [UInt8]
        public var count: Int { data.count / 16 }
        private func read<T: FixedWidthInteger>(_ i: Int, _ offset: Int) -> T {
            precondition(i >= 0 && i < count)
            return data.withUnsafeBytes { T(littleEndian: $0.loadUnaligned(fromByteOffset: i * 16 + offset, as: T.self)) }
        }
        public func parent(_ i: Int) -> Int32 { read(i, 0) }
        public func slot(_ i: Int) -> Int32 { read(i, 4) }
        public func value(_ i: Int) -> Double { Double(bitPattern: read(i, 8)) }
    }
    public func decodeNumbers(_ frame: [UInt8]) throws -> Numbers { Numbers(data: try call(13, frame)) }
}
