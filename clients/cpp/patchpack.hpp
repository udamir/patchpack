#pragma once
#include "wire.hpp"
#include <atomic>
#include <cstring>
namespace patchpack {
// Nodes are indexed by wire ID. Slots own scalar values or reference a child ID.
class Codec {
    struct Slot {
        std::string key;
        int kid = -1, child = -1;
        Json value = absent;
        bool hole = false;
    };
    static bool isNumeric(const Slot &s) {
        return s.value.is_number() ||
               (s.value.is_object() && s.value.contains("$wire") && s.value.at("$wire") == "number");
    }
    struct Node {
        int type = -1, depth = 0, holes = 0; // -1 map, -2 array
        uint64_t generation = 0;
        std::vector<Slot> slots;
        std::unordered_map<std::string, int> index;
        void reindex() {
            index.clear();
            for (size_t i = 0; i < slots.size(); i++)
                if (!slots[i].hole)
                    require(index.emplace(slots[i].key, i).second);
        }
    };
    struct Key {
        std::string name;
        int refs = 0;
    };
    struct Handle {
        int id, pos;
        uint64_t generation;
    };
    std::vector<Handle> handles;
    int handleBase = 0;
    inline static std::atomic<uint64_t> nextGeneration{1};
    std::vector<std::unique_ptr<Node>> nodes;
    std::map<int, Key> keys;
    std::unordered_map<std::string, int> keyIds;
    int freeKey = 0, freeNode = 0, maxKeys = 4096;
    int64_t epoch = -1;
    Schema own, schema;
    bool ready = false, intern = true;
    Slot root;
    Node &node(int id) {
        require(unsigned(id) < nodes.size() && nodes[id]);
        return *nodes[id];
    }
    void clear() {
        handleBase = count(handleBase + handles.size());
        handles.clear();
        nodes.clear();
        keys.clear();
        keyIds.clear();
        freeNode = freeKey = 0;
        maxKeys = 4096;
        epoch = -1;
        root = Slot{};
        ready = false;
        intern = true;
        schema = {};
    }
    void dropKey(int id) {
        if (id < 0)
            return;
        auto &k = keys.at(id);
        if (!--k.refs) {
            keyIds.erase(k.name);
            keys.erase(id);
            freeKey = std::min(id, freeKey);
        }
    }
    void release(Slot &s) {
        if (s.child >= 0) {
            auto id = s.child;
            for (auto &v : node(id).slots) {
                release(v);
                dropKey(v.kid);
            }
            nodes[id].reset();
            freeNode = std::min(id, freeNode);
            s.child = -1;
        }
        s.value = absent;
    }
    Json exportValue(const Slot &s) const {
        if (s.child < 0)
            return s.value;
        auto &n = *nodes.at(s.child);
        bool arr = n.type == -2;
        auto j = arr ? Json::array() : Json::object();
        for (auto &v : n.slots)
            if (!v.hole) {
                if (arr)
                    j.push_back(exportValue(v));
                else if (v.child >= 0 || v.value != absent)
                    j[v.key] = exportValue(v);
            }
        return j;
    }
    struct Body {
        Reader data, pool;
        bool pooled = false, explicitIds = false;
        std::vector<int> ids;
        size_t cursor = 0;
        std::string slice(size_t n) { return pooled ? pool.slice(n) : data.slice(n); }
    };
    void key(Body &b, Slot &s, uint64_t token, bool attach, bool standalone) {
        require(token != 0);
        if (token & 1) {
            require(!standalone);
            int id = count(token >> 1);
            auto &k = keys.at(id);
            s.key = k.name;
            if (attach) {
                s.kid = id;
                k.refs++;
            }
            return;
        }
        size_t n = (token >> 1) - 1;
        s.key = b.pooled ? b.pool.slice(n) : b.data.text(n);
        if (attach && intern && units(s.key) <= 64 && keys.size() < size_t(maxKeys)) {
            while (keys.contains(freeKey))
                freeKey++;
            require(keyIds.emplace(s.key, freeKey).second);
            keys.emplace(freeKey, Key{s.key, 1});
            s.kid = freeKey++;
        }
    }
    void read(Body &b, Slot &s, int depth, bool attach = true, bool standalone = false) {
        auto &r = b.data;
        int t = r.byte();
        if (t < 128) {
            s.value = t;
            return;
        }
        if (t >= 224) {
            s.value = t - 256;
            return;
        }
        if (t < 160) {
            s.value = b.slice(t - 128);
            return;
        }
        switch (t) {
        case 192:
            s.value = nullptr;
            return;
        case 193:
            s.value = absent;
            return;
        case 194:
        case 195:
            s.value = t == 195;
            return;
        case 196:
            s.value = b.pooled ? b.pool.slice(r.index()) : r.text(r.index());
            return;
        case 197:
            s.value = r.var();
            return;
        case 198:
            s.value = -1 - int64_t(r.var());
            return;
        case 199:
            s.value = numeric(r.fixed<float>());
            return;
        case 200:
            s.value = numeric(r.fixed<double>());
            return;
        case 204: {
            auto n = r.fixed<double>();
            s.value = {{"$wire", "date"}, {"ms", std::isfinite(n) ? Json(n) : Json(nullptr)}};
            return;
        }
        case 205: {
            std::string hex;
            for (auto c : r.take(r.index())) {
                const char *d = "0123456789abcdef";
                hex += d[c >> 4];
                hex += d[c & 15];
            }
            s.value = {{"$wire", "bytes"}, {"hex", hex}};
            return;
        }
        case 206:
            s.value = schema.strings.at(r.index());
            return;
        case 207:
            require(false);
            return;
        }
        require(depth < 500);
        int type = t < 176 ? t - 160 : t == 201 ? r.index() : t < 192 || t == 202 ? -2 : -1;
        int size = type >= 0              ? count(schema.fields.at(type).size())
                   : t == 202 || t == 203 ? r.index()
                                          : t & 15;
        require(size_t(size) <= r.data.size());
        Node temp;
        Node *p = &temp;
        if (attach) {
            int id;
            if (b.explicitIds)
                id = b.ids.at(b.cursor++);
            else {
                while (size_t(freeNode) < nodes.size() && nodes[freeNode])
                    freeNode++;
                id = freeNode++;
            }
            if (size_t(id) >= nodes.size())
                nodes.resize(size_t(id) + 1);
            require(!nodes[id]);
            nodes[id] = std::make_unique<Node>();
            p = nodes[id].get();
            s.child = id;
            p->generation = nextGeneration.fetch_add(1, std::memory_order_relaxed);
        }
        auto &n = *p;
        n.type = type;
        n.depth = depth + 1;
        n.slots.reserve(size);
        if (!attach)
            s.value = type == -2 ? Json::array() : Json::object();
        for (int i = 0; i < size; i++) {
            auto &v = n.slots.emplace_back();
            if (type == -1) {
                auto tok = r.var();
                if (!tok) {
                    require(attach && b.pooled);
                    v.hole = true;
                    n.holes++;
                    continue;
                }
                key(b, v, tok, attach, standalone);
            } else if (type >= 0)
                v.key = schema.fields[type][i];
            read(b, v, depth + 1, attach, standalone);
            if (!attach) {
                if (type == -2)
                    s.value.push_back(v.value);
                else if (v.value != absent)
                    s.value[v.key] = v.value;
            }
        }
        if (type != -2)
            n.reindex();
    }
    // Predict IDs during a write. The reader installs them when consuming the emitted subtree.
    std::unordered_map<std::string, int> pending;
    int cursor = 0;
    void putKey(Writer &w, const std::string &k, std::string *pool, bool standalone) {
        if (!standalone && keyIds.contains(k)) {
            w.var(2ull * keyIds.at(k) + 1);
            return;
        }
        if (!standalone && pending.contains(k)) {
            w.var(2ull * pending.at(k) + 1);
            return;
        }
        if (!standalone && cursor < maxKeys && units(k) <= 64 &&
            keys.size() + pending.size() < size_t(maxKeys)) {
            while (keys.contains(cursor))
                cursor++;
            pending.emplace(k, cursor++);
        }
        w.var(((pool ? units(k) : k.size()) + 1) * 2);
        if (pool)
            *pool += k;
        else
            w.text(k);
    }
    void write(Writer &w, const Json &j, std::string *pool = nullptr, bool standalone = false,
               int depth = 0) {
        if (j.is_null()) {
            w.byte(192);
            return;
        }
        if (j.is_boolean()) {
            w.byte(194 + j.get<bool>());
            return;
        }
        if (j.is_number()) {
            w.number(j.get<double>());
            return;
        }
        if (j.is_string()) {
            auto &s = j.get_ref<const std::string &>();
            auto it = std::find(schema.strings.begin(), schema.strings.end(), s);
            if (it != schema.strings.end()) {
                w.byte(206);
                w.var(it - schema.strings.begin());
                return;
            }
            size_t len = units(s);
            if (len < 32)
                w.byte(128 + len);
            else {
                w.byte(196);
                w.var(pool ? len : s.size());
            }
            if (pool)
                *pool += s;
            else
                w.text(s);
            return;
        }
        if (j.contains("$wire")) {
            auto marker = j.at("$wire");
            if (marker == "undefined")
                w.byte(193);
            else if (marker == "date") {
                w.byte(204);
                w.fixed(j.at("ms").is_null() ? std::numeric_limits<double>::quiet_NaN()
                                             : j.at("ms").get<double>());
            } else if (marker == "number") {
                auto v = j.at("value");
                require(v == "NaN" || v == "Infinity" || v == "-Infinity");
                w.number(v == "NaN"        ? std::numeric_limits<double>::quiet_NaN()
                         : v == "Infinity" ? INFINITY
                                           : -INFINITY);
            } else {
                require(marker == "bytes");
                auto hex = j.at("hex").get<std::string>();
                require(hex.size() % 2 == 0);
                w.byte(205);
                w.var(hex.size() / 2);
                for (size_t i = 0; i < hex.size(); i += 2) {
                    unsigned x;
                    auto start = hex.data() + i;
                    auto result = std::from_chars(start, start + 2, x, 16);
                    require(result.ptr == start + 2);
                    w.byte(x);
                }
            }
            return;
        }
        require(depth < 500);
        if (j.is_array()) {
            w.sizeTag(176, 202, j.size());
            for (auto &v : j)
                write(w, v, pool, standalone, depth + 1);
            return;
        }
        int type = schema.classify(j);
        if (type >= 0) {
            w.sizeTag(160, 201, type);
            for (auto &f : schema.fields[type])
                write(w, j.contains(f) ? j.at(f) : absent, pool, standalone, depth + 1);
        } else {
            w.sizeTag(208, 203, j.size());
            for (auto &[k, v] : j.items()) {
                putKey(w, k, pool, standalone);
                write(w, v, pool, standalone, depth + 1);
            }
        }
    }
    static std::vector<int> runs(Reader &r, bool zigzag, int limit, size_t cap) {
        int countRuns = r.index();
        int64_t end = 0;
        std::vector<int> out;
        while (countRuns--) {
            int64_t d = r.var();
            if (zigzag)
                d = (d & 1) ? -1 - (d >> 1) : d >> 1;
            int64_t start = end + d;
            int len = r.index();
            end = start + len;
            require(start >= 0 && len > 0 && end <= limit && out.size() + len <= cap);
            for (int64_t i = start; i < end; i++)
                out.push_back(i);
        }
        return out;
    }
    struct Target {
        int id, pos;
        std::string key;
    };
    Target resolve(const std::string &path, bool add) {
        require(!path.empty() && path[0] == '/');
        int id = root.child;
        for (size_t start = 1;;) {
            auto &n = node(id);
            std::string k;
            while (start < path.size() && path[start] != '/') {
                char c = path[start++];
                if (c == '~') {
                    require(start < path.size() && (path[start] == '0' || path[start] == '1'));
                    c = path[start++] == '0' ? '~' : '/';
                }
                k += c;
            }
            bool last = start == path.size();
            int pos = -1;
            if (n.type == -2) {
                if (k == "-" && last && add)
                    pos = count(n.slots.size());
                else {
                    auto result = std::from_chars(k.data(), k.data() + k.size(), pos);
                    require(result.ec == std::errc{} && result.ptr == k.data() + k.size() &&
                            k == std::to_string(pos) && pos >= 0);
                }
            } else if (n.index.contains(k))
                pos = n.index.at(k);
            if (last) {
                require(pos >= 0 || (add && n.type == -1));
                return {id, pos, k};
            }
            id = n.slots.at(pos).child;
            start++;
        }
    }
    static void header(Writer &w, int &last, int code, int id, int pos) {
        w.byte((code << 5) | (id == last ? 16 : 0) | std::min(pos, 15));
        if (id != last)
            w.var(id);
        if (pos >= 15)
            w.var(pos - 15);
        last = id;
    }
    // Mutate the same slot table in both directions, including free-ID and key reuse.
    void operation(Body &b, int code, int id, int pos, Writer *out = nullptr, const Json *patch = nullptr,
                   const std::string &name = {}) {
        auto &n = node(id);
        int op = code == 3 ? 0 : code >= 4 ? code - 3 : code;
        if (code == 3) {
            require(n.type == -1 && pos == 0);
            Slot v;
            if (out) {
                auto start = out->data.size();
                pending.clear();
                cursor = freeKey;
                putKey(*out, name, nullptr, false);
                b.data.data = Input(out->data).subspan(start);
            }
            key(b, v, b.data.var(), true, false);
            pos = count(n.slots.size());
            require(n.index.emplace(v.key, pos).second);
            n.slots.push_back(std::move(v));
        } else if (n.type == -2 && op == 0) {
            require(size_t(pos) <= n.slots.size());
            n.slots.insert(n.slots.begin() + pos, Slot{});
        } else {
            auto &s = n.slots.at(pos);
            require(!s.hole && (n.type == -2 || op == 0 || s.child >= 0 || s.value != absent));
            release(s);
        }
        if (op == 2) {
            auto &s = n.slots.at(pos);
            if (n.type == -2)
                n.slots.erase(n.slots.begin() + pos);
            else if (n.type == -1) {
                dropKey(s.kid);
                n.index.erase(s.key);
                s = Slot{};
                s.hole = true;
                if (++n.holes >= 16 && size_t(n.holes) > n.slots.size() / 2) {
                    std::erase_if(n.slots, [](auto &v) { return v.hole; });
                    n.holes = 0;
                    n.reindex();
                }
            }
        } else {
            auto &s = n.slots.at(pos);
            if (out) {
                auto start = out->data.size();
                pending.clear();
                cursor = freeKey;
                write(*out, patch->at("value"), nullptr, false, n.depth);
                b.data.data = Input(out->data).subspan(start);
            }
            read(b, s, n.depth);
        }
        if (code >= 4) {
            if (out) {
                pending.clear();
                cursor = maxKeys;
                write(*out, patch->at("oldValue"));
            } else {
                Slot old;
                read(b, old, 0, false);
            }
        }
    }

  public:
    explicit Codec(const Json &options = Json::object()) {
        if (options.contains("types"))
            for (auto &[name, fields] : options.at("types").items()) {
                own.names.push_back(name);
                own.fields.push_back(fields.get<std::vector<std::string>>());
            }
        if (options.contains("strings"))
            own.strings = options.at("strings").get<std::vector<std::string>>();
        schema = own;
    }
    Bytes encodeValue(const Json &j) const {
        Codec tmp;
        tmp.schema = own;
        Writer w;
        tmp.write(w, j, nullptr, true);
        return std::move(w.data);
    }
    Json decodeValue(Input data) const {
        Codec tmp;
        tmp.schema = own;
        Body b{};
        b.data.data = data;
        Slot s;
        tmp.read(b, s, 0, false, true);
        b.data.end();
        return s.value;
    }
    Json state() const {
        require(ready);
        return exportValue(root);
    }

  private:
    // The trailer follows traversal order, which can move backwards after a subtree is replaced.
    static void writeRuns(Writer &w, const std::vector<int> &ids, bool zigzag) {
        std::vector<std::pair<int, int>> spans;
        for (int id : ids) {
            if (!spans.empty() && spans.back().first + spans.back().second == id)
                spans.back().second++;
            else
                spans.emplace_back(id, 1);
        }
        w.var(spans.size());
        int64_t previous = 0;
        for (auto [start, len] : spans) {
            int64_t d = start - previous;
            w.var(zigzag ? (d < 0 ? -2 * d - 1 : 2 * d) : d);
            w.var(len);
            previous = int64_t(start) + len;
        }
    }
    void existing(Writer &w, std::string &pool, const Slot &s, std::vector<int> &ids) {
        if (s.child < 0) {
            write(w, s.value, &pool, true);
            return;
        }
        ids.push_back(s.child);
        auto &n = node(s.child);
        if (n.type >= 0)
            w.sizeTag(160, 201, n.type);
        else if (n.type == -2)
            w.sizeTag(176, 202, n.slots.size());
        else
            w.sizeTag(208, 203, n.slots.size());
        for (auto &v : n.slots) {
            if (v.hole) {
                w.byte(0);
                continue;
            }
            if (n.type == -1) {
                if (v.kid >= 0)
                    w.var(uint64_t(v.kid) * 2 + 1);
                else
                    putKey(w, v.key, &pool, true);
            }
            existing(w, pool, v, ids);
        }
    }
    Bytes assemble(Writer &body, const std::string &pool, bool omit, const std::vector<int> *ids) {
        Writer w, trailer;
        size_t holes = 0;
        int flags = (!schema.fields.empty() ? 1 : 0) | (!schema.strings.empty() ? 2 : 0);
        if (omit && flags)
            flags = 128;
        if (!pool.empty())
            flags |= 16;
        if (maxKeys != 4096)
            flags |= 32;
        if (epoch >= 0)
            flags |= 256;
        if (ids) {
            if (!keys.empty())
                flags |= 4;
            for (size_t i = 0; i < ids->size(); i++)
                if (size_t((*ids)[i]) != i) {
                    flags |= 8;
                    int next = *std::max_element(ids->begin(), ids->end()) + 1;
                    trailer.var(next);
                    writeRuns(trailer, *ids, true);
                    holes = next - ids->size();
                    break;
                }
        } else if (!pending.empty())
            flags |= 64;
        w.byte(240);
        w.var(flags);
        if (flags & 24)
            w.var(body.data.size());
        if ((flags & 24) == 24)
            w.var(trailer.data.size());
        if (flags & 128)
            w.fixed(schema.fingerprint());
        if (epoch >= 0)
            w.var(epoch);
        schema.declarations(w, flags);
        if (flags & 32)
            w.var(maxKeys);
        if (flags & 4) {
            std::vector<int> live;
            for (auto &[id, key] : keys)
                live.push_back(id);
            w.var(live.size());
            writeRuns(w, live, false);
            holes = std::max(holes, live.back() + 1 - live.size());
            for (auto &[id, key] : keys)
                w.utf(key.name);
        }
        w.data.insert(w.data.end(), body.data.begin(), body.data.end());
        w.data.insert(w.data.end(), trailer.data.begin(), trailer.data.end());
        w.text(pool);
        require(holes <= std::max<size_t>(65536, w.data.size()));
        return std::move(w.data);
    }

  public:
    Bytes snapshot(bool omit = false) {
        require(ready);
        Writer body;
        std::string pool;
        std::vector<int> ids;
        existing(body, pool, root, ids);
        return assemble(body, pool, omit, &ids);
    }
    Bytes reset(const Json &j, int capacity = 4096, bool omit = false) {
        clear();
        schema = own;
        require(capacity >= 0);
        maxKeys = capacity;
        Writer body;
        std::string pool;
        pending.clear();
        cursor = 0;
        write(body, j, &pool);
        auto data = assemble(body, pool, omit, nullptr);
        bind(data);
        return data;
    }
    void bind(Input data) {
        clear();
        Reader r{data};
        require(r.byte() == 240);
        int flags = r.index();
        require(flags < 512);
        int len = flags & 24 ? r.index() : 0;
        int trailer = (flags & 24) == 24 ? r.index() : 0;
        if (flags & 128)
            require(r.fixed<uint32_t>() == own.fingerprint());
        if (flags & 256)
            epoch = r.var();
        schema.read(r, flags);
        if (flags & 128)
            schema = own;
        if (flags & 32)
            maxKeys = r.index();
        auto allowance = std::max<size_t>(65536, data.size());
        if (flags & 4) {
            int k = r.index();
            auto ids = runs(r, false, maxKeys, data.size());
            require(size_t(k) == ids.size() && (ids.empty() || size_t(ids.back() + 1 - k) <= allowance));
            for (auto id : ids) {
                auto name = r.utf();
                keys.emplace(id, Key{name});
                keyIds[name] = id;
            }
        }
        Body b{};
        b.data.data = r.take(flags & 24 ? size_t(len) : r.data.size());
        b.pooled = true;
        if (flags & 8) {
            Reader tr{r.take(flags & 16 ? size_t(trailer) : r.data.size())};
            int next = tr.index();
            b.ids = runs(tr, true, next, b.data.data.size());
            tr.end();
            require(b.ids.size() <= size_t(next) && size_t(next) - b.ids.size() <= allowance);
            b.explicitIds = true;
        }
        if (!(flags & 16))
            r.end();
        b.pool = r;
        intern = flags & 64;
        read(b, root, 0);
        b.data.end();
        b.pool.end();
        for (auto &[id, key] : keys)
            require(key.refs > 0);
        require(b.cursor == b.ids.size());
        intern = true;
        ready = true;
    }

  private:
    void edit(Body &b, Writer &w, int &last, const Json &p, int id) {
        auto &op = p.at("op");
        int code = op == "replace" ? 1 : op == "remove" ? 2 : op == "add" ? 0 : -1;
        require(code >= 0);
        Target t;
        if (id < 0)
            t = resolve(p.at("path").get<std::string>(), code == 0);
        else {
            auto &n = node(id);
            auto &key = p.at("key");
            t = {id, -1, {}};
            if (key.is_string()) {
                require(n.type != -2);
                t.key = key.get<std::string>();
                if (n.index.contains(t.key))
                    t.pos = n.index.at(t.key);
                else
                    require(code == 0 && n.type == -1);
            } else {
                require(n.type != -1 && key.is_number_integer() && key >= 0 && key <= INT_MAX);
                t.pos = key.get<int>();
            }
        }
        if (p.contains("oldValue")) {
            require(code != 0);
            code += 3;
        }
        if (t.pos < 0) {
            code = 3;
            t.pos = 0;
        }
        header(w, last, code, t.id, t.pos);
        operation(b, code, t.id, t.pos, &w, &p, t.key);
    }

  public:
    struct Location {
        int id;
        uint64_t generation;
    };
    Location location(const std::string &path = "") {
        require(ready);
        int id = root.child;
        if (!path.empty()) {
            auto t = resolve(path, false);
            id = node(t.id).slots.at(t.pos).child;
        }
        return {id, node(id).generation};
    }
    // Private bridge records. Only the result of finish() goes on the wire.
    class Batch {
        Codec &codec;
        Writer commands;
        void record(Location loc, int slot, double value) {
            if constexpr (std::endian::native == std::endian::little) {
                auto offset = commands.data.size();
                commands.data.resize(offset + 24);
                auto dst = commands.data.data() + offset;
                int32_t id = loc.id, pos = slot;
                std::memcpy(dst, &id, 4);
                std::memcpy(dst + 4, &loc.generation, 8);
                std::memcpy(dst + 12, &pos, 4);
                std::memcpy(dst + 16, &value, 8);
                return;
            }
            commands.fixed<int32_t>(loc.id);
            commands.fixed(loc.generation);
            commands.fixed<int32_t>(slot);
            commands.fixed(value);
        }

      public:
        explicit Batch(Codec &owner) : codec(owner) {}
        void replaceAt(Location loc, int slot, double value) {
            require(loc.id >= 0 && slot >= 0);
            record(loc, slot, value);
        }
        void editAt(Location loc, const Json &edit) {
            auto text = edit.dump();
            int length = count(text.size());
            record(loc, -1, 0);
            commands.fixed<int32_t>(length);
            commands.data.insert(commands.data.end(), text.begin(), text.end());
        }
        void patch(const Json &p) { editAt({-1, 0}, p); }
        void clear() { commands.data.clear(); }
        Bytes finish() {
            auto data = Input(commands.data);
            try {
                auto result = codec.direct(data);
                clear();
                return result;
            } catch (...) {
                clear();
                throw;
            }
        }
    };
    Batch beginBatch() { return Batch(*this); }
    Bytes direct(Input commands) {
        require(ready);
        Reader r{commands};
        Writer w;
        w.data.reserve(commands.size() / 6 + 1);
        if (epoch >= 0)
            w.byte(epoch);
        Body b{};
        int last = -1;
        ready = false;
        while (!r.data.empty()) {
            int id = r.fixed<int32_t>();
            auto token = r.fixed<uint64_t>();
            int slot = r.fixed<int32_t>();
            double value = r.fixed<double>();
            if (id >= 0)
                require(node(id).generation == token);
            else
                require(id == -1 && token == 0 && slot == -1);
            if (slot == -1) {
                auto src = r.take(r.fixed<uint32_t>());
                edit(b, w, last, Json::parse(src.begin(), src.end()), id);
            } else {
                auto &n = node(id);
                require(n.type != -1 && slot >= 0);
                auto &s = n.slots.at(slot);
                require(isNumeric(s));
                header(w, last, 1, id, slot);
                if (value >= -32 && value < 16384 && value == int(value)) {
                    int v = int(value);
                    if (v < 128)
                        w.byte(v);
                    else {
                        w.byte(197);
                        w.var(v);
                    }
                    s.value = v;
                } else {
                    w.number(value);
                    s.value = numeric(value);
                }
            }
        }
        ready = true;
        return std::move(w.data);
    }
    struct NumericChange {
        int parent, slot;
        double value;
    };
    template <class Emit> void decodeNumbers(Input data, Emit emit) {
        require(ready);
        Reader r{data};
        if (epoch >= 0)
            require(r.byte() == (epoch & 255));
        int last = -1;
        while (!r.data.empty()) {
            int tag = r.byte(), pos = tag & 15;
            require(tag >> 5 == 1);
            if (!(tag & 16))
                last = r.index();
            if (pos == 15)
                pos = count(r.var() + 15);
            auto &n = node(last);
            require(n.type != -1 && isNumeric(n.slots.at(pos)));
            int t = r.byte();
            double v;
            if (t < 128)
                v = t;
            else if (t >= 224)
                v = t - 256;
            else if (t == 197)
                v = r.var();
            else if (t == 198)
                v = -1. - double(r.var());
            else if (t == 199)
                v = r.fixed<float>();
            else if (t == 200)
                v = r.fixed<double>();
            else
                throw std::invalid_argument("expected numeric replacement");
            emit(NumericChange{last, pos, v});
        }
    }
    Bytes encode(const Json &patches) {
        require(ready && patches.is_array());
        ready = false;
        Writer w;
        if (epoch >= 0)
            w.byte(epoch);
        int last = -1;
        Body b{};
        for (auto &p : patches)
            edit(b, w, last, p, -1);
        ready = true;
        return std::move(w.data);
    }
    void apply(Input data) {
        require(ready);
        Body b{};
        auto &r = b.data;
        r.data = data;
        if (epoch >= 0)
            require(r.byte() == (epoch & 255));
        ready = false;
        int last = -1;
        while (!r.data.empty()) {
            int tag = r.byte(), code = tag >> 5, pos = tag & 15;
            require(code <= 5);
            if (!(tag & 16))
                last = r.index();
            if (pos == 15)
                pos = count(r.var() + 15);
            if (code == 1) {
                auto &n = node(last);
                auto &s = n.slots.at(pos);
                if (s.value.is_number() && !r.data.empty() &&
                    (r.data.front() < 128 || r.data.front() == 197)) {
                    uint64_t v = r.byte();
                    if (v == 197)
                        v = r.var();
                    s.value = v;
                    continue;
                }
            }
            operation(b, code, last, pos);
        }
        ready = true;
    }
    // Handles are local to this instance. Generation checks prevent reuse after ID recycling.
    int prepare(const std::string &path) {
        require(ready);
        auto t = resolve(path, false);
        auto &n = node(t.id);
        require(n.type >= 0 && n.slots.at(t.pos).value.is_number());
        int index = count(handleBase + handles.size());
        handles.push_back({t.id, t.pos, n.generation});
        return index;
    }
    Bytes prepared(std::span<const int32_t> pairs) {
        require(ready && pairs.size() % 2 == 0);
        Writer w;
        w.data.reserve(pairs.size() * 2 + 1);
        if (epoch >= 0)
            w.byte(epoch);
        ready = false;
        int last = -1;
        for (size_t i = 0; i < pairs.size(); i += 2) {
            auto &h = handles.at(size_t(pairs[i]) - handleBase);
            auto &n = node(h.id);
            require(h.generation == n.generation);
            auto &s = n.slots.at(h.pos);
            require(s.value.is_number());
            header(w, last, 1, h.id, h.pos);
            int v = pairs[i + 1];
            if (unsigned(v) < 128)
                w.byte(v);
            else if (unsigned(v) < 16384) {
                w.byte(197);
                w.var(v);
            } else
                w.number(v);
            s.value = v;
        }
        ready = true;
        return std::move(w.data);
    }
};
} // namespace patchpack
