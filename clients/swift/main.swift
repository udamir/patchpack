import Foundation
func check(_ value: Bool) { precondition(value) }
func hex(_ s: Substring) -> [UInt8] {
    var bytes = [UInt8]()
    var i = s.startIndex
    while i < s.endIndex {
        let next = s.index(i, offsetBy: 2)
        bytes.append(UInt8(s[i..<next], radix: 16)!)
        i = next
    }
    return bytes
}
func measure(_ fn: (Int) throws -> Void) rethrows {
    for i in 0..<4000 { try fn(i % 120) }
    var times = [UInt64](repeating: 0, count: 24000)
    for i in times.indices {
        let start = DispatchTime.now().uptimeNanoseconds
        try fn(i % 120)
        times[i] = DispatchTime.now().uptimeNanoseconds - start
    }
    times.sort()
    print(Double(times[12000])/1000, Double(times[22799])/1000)
}
let rows = try String(contentsOfFile: CommandLine.arguments[1], encoding: .utf8).split(separator: "\n")
let writer = try PatchPack(options: String(rows[0]))
let reader = try PatchPack()
let snapshot = hex(rows[2])
check(try writer.reset(String(rows[1])) == snapshot)
try reader.bind(snapshot)
check(try writer.prepare(String(rows[3])) == rows[4])
var pairs = [[Int32]](), frames = [[UInt8]]()
for row in rows.dropFirst(6) {
    let parts = row.split(separator: " ")
    frames.append(hex(parts[0]))
    pairs.append(parts[1].split(separator: ",").map { Int32($0)! })
    check(try writer.prepared(pairs.last!) == frames.last!)
    try reader.apply(frames.last!)
}
check(try writer.state() == rows[5] && reader.state() == rows[5])
try reader.bind(writer.snapshot())
check(try reader.state() == rows[5])
check(try writer.decodeValue(writer.encodeValue("[1,true]")) == "[1,true]")
try reader.apply(writer.encode(#"[{"op":"replace","path":"/tick","value":120}]"#))
if CommandLine.arguments.count > 2 {
    let test = try PatchPack()
    _ = try test.reset(#"{"a/b":[1,2],"n":1}"#)
    let mixed = test.beginBatch()
    try mixed.replaceAt(test.location("/a~1b"), 0, -42.25)
    try mixed.editAt(test.location(""), #"{"op":"add","key":"child","value":[8]}"#)
    try mixed.patch(#"{"op":"remove","path":"/n","oldValue":1}"#)
    check(try mixed.finish() == hex("2001c7000029c260000c6368696c64b108b101"))
    let root = try writer.location("")
    let units = try (0..<4096).map { try writer.location("/units/u" + String($0)) }
    let batch = writer.beginBatch()
    func encode(_ i: Int) throws -> [UInt8] {
        let row = pairs[i]
        try batch.replaceAt(root, 1, Double(row[1]))
        for j in stride(from: 2, to: row.count, by: 4) {
            let loc = units[(Int(row[j])-1)/2]
            try batch.replaceAt(loc, 0, Double(row[j+1]))
            try batch.replaceAt(loc, 1, Double(row[j+3]))
        }
        return try batch.finish()
    }
    for i in 0..<120 {
        check(try encode(i) == frames[i])
        let out = try reader.decodeNumbers(frames[i])
        check(out.count == 97 && out.parent(0) == root.id && out.slot(0) == 1)
        for j in 0..<97 { check(out.value(j) == Double(pairs[i][2*j+1])) }
    }
    check(try writer.state() == rows[5] && reader.state() == rows[5])
    try measure { _ = try encode($0) }
    try measure { _ = try reader.decodeNumbers(frames[$0]) }
    exit(0)
}
try measure { _ = try writer.prepared(pairs[$0]) }
try measure { try reader.apply(frames[$0]) }
check(try reader.state() == rows[5])
