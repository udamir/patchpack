#include "patchpack.hpp"
#include <chrono>
#include <cstring>
#include <fstream>
#include <iostream>
using namespace patchpack;
using Moves = std::array<uint32_t, 48>;
using Buffer = std::array<uint8_t, 488>;
struct Replacement {
    std::string_view path;
    int value;
    bool operator==(const Replacement &) const = default;
};
using Paths = std::array<std::array<std::string, 2>, 4096>;
static_assert(std::endian::native == std::endian::little);

// Stable World and Unit declarations. A move contains node ID, X, Y.
struct Positions {
    Moves result;
    uint8_t decodedTick;
    // Up to 3 + 48*10 bytes plus three bytes of store padding.
    // Overlapping writes. Only the returned prefix belongs to the caller.
    size_t encode(Buffer &out, uint8_t tick, const Moves &moves) {
        require(tick < 128);
        out[0] = 33;
        out[1] = 0;
        out[2] = tick;
        int pos = 3;
        for (auto word : moves) {
            uint32_t id = word & 65535, x = word >> 16 & 255, y = word >> 24;
            require(id >= 2 && id < 4098);

            uint32_t header = 32 | (id < 128 ? id << 8 : ((id & 127) | 128) << 8 | (id >> 7) << 16);
            std::memcpy(out.data() + pos, &header, 4);
            pos += 2 + (id >= 128);
            uint32_t a = x < 128 ? x | 0x3100 : 0x310100c5 | (x << 8);
            std::memcpy(out.data() + pos, &a, 4);
            pos += 2 + ((x >> 6) & 2);
            uint32_t b = y < 128 ? y : 0x100c5 | (y << 8);
            std::memcpy(out.data() + pos, &b, 4);
            pos += 1 + ((y >> 6) & 2);
        }
        return pos;
    }
    static int coord(Input data, int &pos) {
        require(size_t(pos) < data.size());
        int v = data[pos++];
        if (v < 128)
            return v;
        require(v == 197 && size_t(pos + 2) <= data.size() && data[pos] >= 128 && data[pos + 1] == 1);
        pos += 2;
        return data[pos - 2];
    }

    // The dominant forms have two ID bytes and a short Y. Validate
    // each entire record with one mask before taking a constant stride.
    template <bool Wide> bool block(Input data, int &pos, int index) {
        constexpr int stride = Wide ? 8 : 6;
        constexpr uint64_t mask = Wide ? 0x80ffff80ff0080ffULL : 0x80ff800080ffULL;
        constexpr uint64_t bits = Wide ? 0x00310180c5008020ULL : 0x003100008020ULL;
        if (size_t(pos + stride * 3 + 8) > data.size())
            return false;
        uint64_t lanes[4];
        uint64_t errors = 0;
        for (int k = 0; k < 4; k++) {
            std::memcpy(&lanes[k], data.data() + pos + stride * k, 8);
            errors |= lanes[k] ^ bits;
        }
        if (errors & mask)
            return false;
        for (auto lane : lanes) {
            unsigned id = unsigned((lane >> 8) & 127) | unsigned((lane >> 16) & 255) << 7;
            require(id >= 128 && id < 4098);
            result[index++] =
                id | (((lane >> (Wide ? 32 : 24)) & 255) << 16) | (((lane >> (Wide ? 56 : 40)) & 255) << 24);
        }
        pos += stride * 4;
        return true;
    }
    template <bool Blocks = false, bool Mixed = false> void decode(Input data) {
        require(data.size() >= 3 && data[0] == 33 && data[1] == 0 && data[2] < 128);
        decodedTick = data[2];
        int pos = 3;
        for (int i = 0; i < 48; i++) {
            if constexpr (Blocks) {
                if (i <= 44 && (block<false>(data, pos, i) || block<true>(data, pos, i))) {
                    i += 3;
                    continue;
                }
            }
            // Two-byte node IDs with mixed X and Y widths. Length depends on
            // the high bits. Check the tags and minimal varints before accepting.
            if constexpr (Mixed) {
                if (size_t(pos + 11) <= data.size() && data[pos + 1] >= 128) {
                    const auto *p = data.data() + pos;
                    unsigned id = (p[1] & 127) | (unsigned(p[2]) << 7);
                    unsigned a = p[3] >> 7;
                    unsigned b = (p[5] >> 7) | (a & (p[7] >> 7));
                    uint32_t first, second;
                    std::memcpy(&first, p + 3, 4);
                    std::memcpy(&second, p + 5 + 2 * a, 4);
                    auto err = ((first ^ (a ? 0x310180c5u : 0x3100u)) & (a ? 0xffff80ffu : 0xff80u)) |
                               ((second ^ (b ? 0x180c5u : 0u)) & (b ? 0xff80ffu : 0x80u));
                    require(!err && p[0] == 32 && id >= 128 && id < 4098);
                    result[i] = id | (unsigned(p[3 + a]) << 16) | (unsigned(p[5 + 2 * a + b]) << 24);
                    pos += 6 + 2 * (a + b);
                    continue;
                }
            }
            require(size_t(pos + 5) <= data.size() && data[pos] == 32);
            int id = data[pos + 1];
            pos += 2;
            if (id >= 128) {
                int hi = data[pos++];
                require(hi > 0 && hi <= 32);
                id += ((hi - 1) << 7);
            }
            require(id >= 2 && size_t(id) < 4098);
            auto x = coord(data, pos);
            require(size_t(pos) < data.size() && data[pos++] == 49);
            auto y = coord(data, pos);
            result[i] = unsigned(id) | unsigned(x) << 16 | unsigned(y) << 24;
        }
        require(size_t(pos) == data.size());
    }
    // Separate experimental protocol, never interpreted as PatchPack.
    size_t fixed(Buffer &out, uint8_t tick, const Moves &moves) {
        out[0] = tick;
        for (auto word : moves) {
            unsigned id = word & 65535;
            require(id >= 2 && id < 4098);
        }
        std::memcpy(out.data() + 1, moves.data(), sizeof(moves));
        return 1 + sizeof(moves);
    }
    void readFixed(Input data) {
        require(data.size() == 1 + sizeof(Moves));
        decodedTick = data[0];
        for (size_t p = 1; p < data.size(); p += 4) {
            uint32_t word;
            std::memcpy(&word, data.data() + p, 4);
            unsigned id = word & 65535;
            require(id >= 2 && id < 4098);
            result[(p - 1) / 4] = word;
        }
    }
    template <bool Mixed = false> std::vector<Replacement> patches(Input data, const Paths &paths) {
        decode<!Mixed, Mixed>(data);
        std::vector<Replacement> out;
        out.reserve(97);
        out.push_back({"/tick", decodedTick});
        for (auto word : result) {
            auto &pair = paths[(word & 65535) - 2];
            out.push_back({pair[0], int(word >> 16 & 255)});
            out.push_back({pair[1], int(word >> 24)});
        }
        return out;
    }
};
template <class F> void measure(std::string name, F fn) {
    using Clock = std::chrono::steady_clock;
    std::array<double, 500> times;
    size_t sink = 0;
    for (int round = -100; round < 500; round++) {
        auto start = Clock::now();
        for (int i = 0; i < 120; i++) {
            sink += fn(i);
            asm volatile("" ::: "memory");
        }
        if (round >= 0)
            times[round] = std::chrono::duration<double, std::nano>(Clock::now() - start).count() / 120;
    }
    std::sort(times.begin(), times.end());
    std::cout << name << " " << times[249] << " " << times[474] << " " << sink << "\n";
}
Bytes hex(std::string s) {
    Bytes b;
    for (size_t i = 0; i < s.size(); i += 2)
        b.push_back(std::stoi(s.substr(i, 2), nullptr, 16));
    return b;
}
int main(int argc, char **argv) {
    require(argc == 2);
    std::ifstream input(argv[1]);
    std::string line;
    input >> line;
    auto snap = hex(line);
    Codec writer;
    writer.bind(snap);
    Paths paths;
    std::array<Bytes, 120> packets, packed;
    std::array<Moves, 120> moves;
    std::array<std::vector<int32_t>, 120> batches;
    std::vector<std::array<int, 2>> handles;
    int tick = writer.prepare("/tick");
    for (int i = 0; i < 4096; i++) {
        auto path = "/units/u" + std::to_string(i);
        paths[i] = {path + "/x", path + "/y"};
        handles.push_back({writer.prepare(path + "/x"), writer.prepare(path + "/y")});
    }
    Buffer out;
    Positions enc, dec, compact, expanded, fast, mixed;
    for (int i = 0; i < 120; i++) {
        input >> line;
        packets[i] = hex(line);
        input >> line;
        moves[i] = Json::parse("[" + line + "]").get<Moves>();
        auto &batch = batches[i];
        batch = {tick, i + 1};
        for (auto word : moves[i]) {
            int id = word & 65535;
            auto h = handles.at(id - 2);
            batch.insert(batch.end(), {h[0], int(word >> 16 & 255), h[1], int(word >> 24)});
        }
        require(writer.prepared(batch) == packets[i]);
        auto length = enc.encode(out, i + 1, moves[i]);
        require(Bytes(out.begin(), out.begin() + length) == packets[i]);
        dec.decode(packets[i]);
        fast.decode<true>(packets[i]);
        mixed.decode<false, true>(packets[i]);
        auto n = compact.fixed(out, i + 1, moves[i]);
        packed[i].assign(out.begin(), out.begin() + n);
        expanded.readFixed(packed[i]);
        for (auto *codec : {&dec, &expanded, &fast, &mixed})
            require(codec->decodedTick == i + 1 && codec->result == moves[i]);
        auto ops = fast.patches(packets[i], paths);
        auto other = mixed.patches<true>(packets[i], paths);
        require(other == ops);
        require(ops.size() == 97 && ops[0].value == i + 1 && ops[0].path == "/tick");
        for (int k = 0; k < 48; k++) {
            auto word = moves[i][k];
            auto &names = paths[(word & 65535) - 2];
            require(ops[2 * k + 1].path == names[0] && ops[2 * k + 1].value == int(word >> 16 & 255));
            require(ops[2 * k + 2].path == names[1] && ops[2 * k + 2].value == int(word >> 24));
        }
    }
    // All-wide records exercise the last overlapping store. Reject corrupt
    // headers, noncanonical numbers and truncated input before measuring.
    Moves wide;
    for (size_t k = 0; k < wide.size(); k++)
        wide[k] = 0xffff0000u | (200 + k);
    auto n = enc.encode(out, 1, wide);
    require(n == 483);
    Input full(out.data(), n);
    fast.decode<true>(full);
    mixed.decode<false, true>(full);
    require(fast.result == wide && mixed.result == wide);
    auto invalid = [&](Input data) {
        bool bad = false;
        try {
            fast.decode<true>(data);
        } catch (const std::exception &) {
            bad = true;
        }
        require(bad);
        bad = false;
        try {
            mixed.decode<false, true>(data);
        } catch (const std::exception &) {
            bad = true;
        }
        require(bad);
    };
    for (size_t len = 0; len < n; len++)
        invalid(full.first(len));
    for (int offset : {3, 5, 6, 8, 9, 10, 12}) {
        auto old = out[offset];
        out[offset] = 0;
        invalid(full);
        out[offset] = old;
    }
    if (const char *mode = std::getenv("PP_PROFILE")) {
        bool encode = std::string_view(mode) == "encode";
        size_t sum = 0;
        for (int round = 0; round < (encode ? 50000 : 240000); round++)
            for (int i = 0; i < 120; i++) {
                if (encode)
                    sum += writer.prepared(batches[i]).size();
                else {
                    auto ops = fast.patches(packets[i], paths);
                    asm volatile("" ::"r"(ops.data()) : "memory");
                    sum += ops.size();
                }
            }
        std::cout << sum;
        return 0;
    }
    // Escape result buffers so all intermediate stores are observable.
    asm volatile("" ::"r"(&dec), "r"(&fast), "r"(&mixed), "r"(&expanded), "r"(&out) : "memory");
    measure("encode", [&](int i) { return writer.prepared(batches[i]).size(); });
    measure("decode", [&](int i) {
        auto ops = fast.patches(packets[i], paths);
        asm volatile("" ::"r"(ops.data()) : "memory");
        return ops.size();
    });
    measure("mixedNamed", [&](int i) {
        auto ops = mixed.patches<true>(packets[i], paths);
        asm volatile("" ::"r"(ops.data()) : "memory");
        return ops.size();
    });
    measure("pairEncode", [&](int i) { return enc.encode(out, i + 1, moves[i]); });
    measure("pairDecode", [&](int i) {
        dec.decode(packets[i]);
        return dec.decodedTick;
    });
    measure("blockDecode", [&](int i) {
        fast.decode<true>(packets[i]);
        return fast.decodedTick;
    });
    measure("mixedDecode", [&](int i) {
        mixed.decode<false, true>(packets[i]);
        return mixed.decodedTick;
    });
    measure("ownedEncode", [&](int i) {
        auto n = enc.encode(out, i + 1, moves[i]);
        Bytes owned(out.begin(), out.begin() + n);
        asm volatile("" ::"r"(owned.data()) : "memory");
        return owned.size();
    });
    measure("fixedEncode", [&](int i) { return compact.fixed(out, i + 1, moves[i]); });
    measure("fixedDecode", [&](int i) {
        expanded.readFixed(packed[i]);
        return expanded.decodedTick;
    });
    require(dec.result == moves.back() && fast.result == moves.back() && expanded.result == moves.back());
}
