package patchpack;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.function.IntConsumer;

public class Bench {
    static void check(boolean ok) { if (!ok) throw new AssertionError(); }
    static void measure(IntConsumer fn) {
        for (int i=0;i<4000;i++) fn.accept(i%120);
        long[] times = new long[24000];
        for (int i=0;i<times.length;i++) {
            long start = System.nanoTime();
            fn.accept(i%120);
            times[i] = System.nanoTime()-start;
        }
        Arrays.sort(times);
        System.out.print(times[12000]/1000.0+" "+times[22799]/1000.0+" ");
    }
    public static void main(String[] args) throws Exception {
        var lines = Files.readAllLines(Path.of(args[0]));
        var hex = HexFormat.of();
        try (var writer = new PatchPack(lines.get(0)); var reader = new PatchPack()) {
            var snapshot = hex.parseHex(lines.get(2));
            check(Arrays.equals(writer.reset(lines.get(1)), snapshot));
            reader.bind(snapshot);
            check(writer.prepare(lines.get(3)).equals(lines.get(4)));
            int[][] pairs = new int[120][];
            byte[][] frames = new byte[120][];
            for (int i=0;i<120;i++) {
                String[] row = lines.get(i+6).split(" ");
                frames[i] = hex.parseHex(row[0]);
                pairs[i] = Arrays.stream(row[1].split(",")).mapToInt(Integer::parseInt).toArray();
                check(Arrays.equals(writer.prepared(pairs[i]), frames[i]));
                reader.apply(frames[i]);
            }
            check(writer.state().equals(lines.get(5)) && reader.state().equals(lines.get(5)));
            reader.bind(writer.snapshot());
            check(reader.state().equals(lines.get(5)));
            check(writer.decodeValue(writer.encodeValue("[1,true]")).equals("[1,true]"));
            reader.apply(writer.encode("[{\"op\":\"replace\",\"path\":\"/tick\",\"value\":120}]"));
            if (args.length > 1) {
                try (var test = new PatchPack()) {
                    test.reset("{\"a/b\":[1,2],\"n\":1}");
                    var mixed = test.beginBatch();
                    mixed.replaceAt(test.location("/a~1b"), 0, -42.25);
                    mixed.editAt(test.location(""), "{\"op\":\"add\",\"key\":\"child\",\"value\":[8]}");
                    mixed.patch("{\"op\":\"remove\",\"path\":\"/n\",\"oldValue\":1}");
                    check(Arrays.equals(mixed.finish(), hex.parseHex("2001c7000029c260000c6368696c64b108b101")));
                }
                var root = writer.location("");
                var units = new PatchPack.Location[4096];
                for (int i=0;i<4096;i++) units[i] = writer.location("/units/u"+i);
                var batch = writer.beginBatch();
                java.util.function.IntFunction<byte[]> encode = i -> {
                    int[] row = pairs[i];
                    batch.replaceAt(root, 1, row[1]);
                    for (int j=2;j<row.length;j+=4) {
                        var loc = units[(row[j]-1)/2];
                        batch.replaceAt(loc, 0, row[j+1]);
                        batch.replaceAt(loc, 1, row[j+3]);
                    }
                    return batch.finish();
                };
                for (int i=0;i<120;i++) {
                    check(Arrays.equals(encode.apply(i), frames[i]));
                    var output = reader.decodeNumbers(frames[i]);
                    check(output.size()==97 && output.parent(0)==root.id() && output.slot(0)==1);
                    for (int j=0;j<97;j++) check(output.value(j)==pairs[i][2*j+1]);
                }
                check(writer.state().equals(lines.get(5)) && reader.state().equals(lines.get(5)));
                measure(i -> encode.apply(i));
                measure(i -> reader.decodeNumbers(frames[i]));
                return;
            }
            measure(i -> writer.prepared(pairs[i]));
            measure(i -> reader.apply(frames[i]));
            check(reader.state().equals(lines.get(5)));
        }
    }
}
