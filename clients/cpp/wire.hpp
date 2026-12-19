#pragma once
#include <algorithm>
#include <array>
#include <bit>
#include <charconv>
#include <cmath>
#include <json.hpp>
#include <limits>
#include <map>
#include <memory>
#include <span>
#include <unordered_map>

namespace patchpack {
using Json = nlohmann::ordered_json;
using Bytes = std::vector<uint8_t>;
using Input = std::span<const uint8_t>;
inline void require(bool ok) {
    if (!ok)
        throw std::invalid_argument("Invalid PatchPack data or session");
}
inline const Json absent = {{"$wire", "undefined"}};
inline int count(uint64_t n) {
    require(n < INT32_MAX);
    return int(n);
}
inline size_t units(std::string_view s) {
    size_t n = 0;
    for (unsigned char c : s)
        if ((c & 192) != 128)
            n += 1 + (c >= 240);
    return n;
}
struct Writer {
    Bytes data;
    void byte(int n) { data.push_back(uint8_t(n)); }
    void var(uint64_t n) {
        while (n >= 128) {
            byte((n & 127) | 128);
            n >>= 7;
        }
        byte(n);
    }
    template <class T> void fixed(T n) {
        auto bits = std::bit_cast<std::array<uint8_t, sizeof(T)>>(n);
        if constexpr (std::endian::native == std::endian::big)
            std::reverse(bits.begin(), bits.end());
        data.insert(data.end(), bits.begin(), bits.end());
    }
    void text(std::string_view s) { data.insert(data.end(), s.begin(), s.end()); }
    void utf(std::string_view s) {
        auto n = units(s);
        if (n <= 31)
            byte(128 + n);
        else {
            byte(196);
            var(s.size());
        }
        text(s);
    }
    void sizeTag(int base, int ext, size_t n) {
        if (n < 16)
            byte(base + n);
        else {
            byte(ext);
            var(n);
        }
    }
    void number(double n) {
        bool integral = std::trunc(n) == n;
        if (integral && n >= -32 && n <= 127)
            byte(int(n));
        else if (float(n) == n && (!integral || n >= 268435456 || n < -268435456)) {
            byte(199);
            fixed(float(n));
        } else if (integral && std::abs(n) <= 9007199254740991.) {
            byte(n < 0 ? 198 : 197);
            var(uint64_t(n < 0 ? -n - 1 : n));
        } else {
            byte(200);
            fixed(n);
        }
    }
};
struct Reader {
    Input data;
    Input take(size_t n) {
        require(n <= data.size());
        auto part = data.first(n);
        data = data.subspan(n);
        return part;
    }
    int byte() { return take(1)[0]; }
    uint64_t var() {
        uint64_t v = 0;
        for (int i = 0; i < 8; i++) {
            int b = byte();
            require(i < 7 || b < 16);
            v |= uint64_t(b & 127) << (7 * i);
            if (b < 128) {
                require(!i || b);
                return v;
            }
        }
        throw std::invalid_argument("varint");
    }
    int index() { return count(var()); }
    template <class T> T fixed() {
        std::array<uint8_t, sizeof(T)> bits;
        auto s = take(sizeof(T));
        std::copy(s.begin(), s.end(), bits.begin());
        if constexpr (std::endian::native == std::endian::big)
            std::reverse(bits.begin(), bits.end());
        return std::bit_cast<T>(bits);
    }
    std::string text(size_t n) {
        auto s = take(n);
        return {s.begin(), s.end()};
    }
    std::string utf() {
        auto t = byte();
        if (t == 196)
            return text(index());
        require(t >= 128 && t < 160);
        return slice(t - 128);
    }
    std::string slice(size_t n) {
        size_t i = 0;
        while (n) {
            require(i < data.size());
            int c = data[i];
            int width = c < 128 ? 1 : c < 224 ? 2 : c < 240 ? 3 : 4;
            require((width != 4 || n > 1) && i + width <= data.size() && (c < 128 || (c >= 194 && c <= 244)));
            for (int j = 1; j < width; j++)
                require((data[i + j] & 192) == 128);
            if (width >= 3)
                require(!(c == 224 && data[i + 1] < 160) && !(c == 237 && data[i + 1] >= 160) &&
                        !(c == 240 && data[i + 1] < 144) && !(c == 244 && data[i + 1] >= 144));
            n -= 1 + (width == 4);
            i += width;
        }
        return text(i);
    }
    void end() { require(data.empty()); }
};
struct Schema {
    std::vector<std::string> names, strings;
    std::vector<std::vector<std::string>> fields;
    void declarations(Writer &w, int flags) const {
        if (flags & 1) {
            w.var(fields.size());
            for (size_t i = 0; i < fields.size(); i++) {
                if (!(flags & 128))
                    w.utf(names[i]);
                w.var(fields[i].size());
                for (auto &f : fields[i])
                    w.utf(f);
            }
        }
        if (flags & 2) {
            w.var(strings.size());
            for (auto &s : strings)
                w.utf(s);
        }
    }
    uint32_t fingerprint() const {
        Writer w;
        declarations(w, 131);
        uint32_t h = 2166136261;
        for (auto b : w.data)
            h = (h ^ b) * 16777619;
        return h;
    }
    void read(Reader &r, int flags) {
        if (flags & 1) {
            int n = r.index();
            require(n <= 65536);
            while (n--) {
                names.push_back(r.utf());
                fields.emplace_back();
                int m = r.index();
                while (m--)
                    fields.back().push_back(r.utf());
            }
        }
        if (flags & 2) {
            int n = r.index();
            while (n--)
                strings.push_back(r.utf());
        }
    }
    int classify(const Json &j) const {
        if (!j.empty())
            for (size_t i = 0; i < fields.size(); i++) {
                auto &f = fields[i];
                if (f.size() < j.size())
                    continue;
                bool match = true;
                for (auto it = j.begin(); it != j.end(); ++it)
                    if (std::find(f.begin(), f.end(), it.key()) == f.end()) {
                        match = false;
                        break;
                    }
                if (match)
                    return int(i);
            }
        return -1;
    }
};
inline Json numeric(double n) {
    if (std::isfinite(n))
        return n;
    return Json{{"$wire", "number"}, {"value", std::isnan(n) ? "NaN" : n < 0 ? "-Infinity" : "Infinity"}};
}
inline std::string escape(std::string_view s) {
    std::string t;
    for (char c : s)
        if (c == '~')
            t += "~0";
        else if (c == '/')
            t += "~1";
        else
            t += c;
    return t;
}
} // namespace patchpack
