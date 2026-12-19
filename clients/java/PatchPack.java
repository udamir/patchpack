package patchpack;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/** One stream per instance. JSON strings preserve field order and the conformance markers. */
public final class PatchPack implements AutoCloseable {
    static { System.loadLibrary("patchpack"); }
    private long handle;
    private static native long create();
    private static native void destroy(long handle);
    private static native byte[] run(long handle, int operation, byte[] input, int[] pairs);

    public PatchPack(String options) {
        handle = create();
        if (handle == 0) throw new OutOfMemoryError();
        try { json(0, options); }
        catch (Throwable t) { close(); throw t; }
    }
    public PatchPack() { this("{}"); }
    @Override public synchronized void close() {
        destroy(handle);
        handle = 0;
    }
    private synchronized byte[] call(int op, byte[] input, int[] pairs) {
        if (handle == 0) throw new IllegalStateException("Closed stream");
        return run(handle, op, input, pairs);
    }
    private byte[] json(int op, String value) {
        return call(op, value.getBytes(StandardCharsets.UTF_8), null);
    }
    private static String text(byte[] bytes) { return new String(bytes, StandardCharsets.UTF_8); }
    public byte[] reset(String state) { return json(1, state); }
    public byte[] snapshot() { return call(9, null, null); }
    public void bind(byte[] snapshot) { call(2, snapshot, null); }
    public byte[] encode(String patches) { return json(3, patches); }
    public void apply(byte[] packet) { call(4, packet, null); }
    public String state() { return text(call(5, null, null)); }
    public String prepare(String paths) { return text(json(6, paths)); }
    public byte[] encodeValue(String value) { return json(7, value); }
    public String decodeValue(byte[] bytes) { return text(call(8, bytes, null)); }
    public byte[] prepared(int[] pairs) { return call(10, null, java.util.Objects.requireNonNull(pairs)); }

    public record Location(int id, long generation) {}
    public Location location(String path) {
        var b = ByteBuffer.wrap(json(11, path)).order(ByteOrder.LITTLE_ENDIAN);
        return new Location(b.getInt(), b.getLong());
    }
    public Batch beginBatch() { return new Batch(); }
    public final class Batch {
        private ByteBuffer data = ByteBuffer.allocate(1024).order(ByteOrder.LITTLE_ENDIAN);
        private Batch() {}
        private void reserve(int n) {
            if (data.remaining() >= n) return;
            int capacity = Math.max(Math.addExact(data.position(), n), data.capacity() * 2);
            data = ByteBuffer.allocate(capacity).order(ByteOrder.LITTLE_ENDIAN).put(data.flip());
        }
        public void replaceAt(Location loc, int slot, double value) {
            if (slot < 0) throw new IllegalArgumentException("Invalid slot");
            reserve(24);
            data.putInt(loc.id()).putLong(loc.generation()).putInt(slot).putDouble(value);
        }
        public void editAt(Location loc, String operation) {
            byte[] bytes = operation.getBytes(StandardCharsets.UTF_8);
            reserve(Math.addExact(28, bytes.length));
            data.putInt(loc.id()).putLong(loc.generation()).putInt(-1).putDouble(0)
                .putInt(bytes.length).put(bytes);
        }
        public void patch(String operation) { editAt(new Location(-1, 0), operation); }
        public void clear() { data.clear(); }
        public byte[] finish() {
            try { return call(12, java.util.Arrays.copyOf(data.array(), data.position()), null); }
            finally { clear(); }
        }
    }
    public static final class Numbers {
        private final ByteBuffer data;
        private Numbers(byte[] bytes) { data = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN); }
        public int size() { return data.capacity() / 16; }
        private int offset(int i) { return java.util.Objects.checkIndex(i, size()) * 16; }
        public int parent(int i) { return data.getInt(offset(i)); }
        public int slot(int i) { return data.getInt(offset(i) + 4); }
        public double value(int i) { return data.getDouble(offset(i) + 8); }
    }
    public Numbers decodeNumbers(byte[] frame) { return new Numbers(call(13, frame, null)); }
}
