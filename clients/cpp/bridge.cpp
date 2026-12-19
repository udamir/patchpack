#include "bridge.h"
#include "patchpack.hpp"
using namespace patchpack;
struct pp_session {
    Codec codec;
    int capacity = 4096;
    bool omit = false;
    Bytes output;
    std::vector<int32_t> input;
    int text(const Json &j) {
        auto s = j.dump();
        output.assign(s.begin(), s.end());
        return count(output.size());
    }
};
pp_session *pp_create() {
    try {
        return new pp_session;
    } catch (...) {
        return nullptr;
    }
}
void pp_destroy(pp_session *s) { delete s; }
int32_t *pp_input(pp_session *s, int32_t n) {
    if (!s || n <= 0)
        return nullptr;
    try {
        if (size_t(n) > s->input.size())
            s->input.resize(n);
        return s->input.data();
    } catch (...) {
        return nullptr;
    }
}
const uint8_t *pp_data(pp_session *s) { return s ? s->output.data() : nullptr; }
int32_t pp_call(pp_session *s, int32_t op, const uint8_t *ptr, int32_t len) {
    try {
        require(s && len >= 0 && (ptr || !len));
        Input data(ptr, size_t(len));
        auto &c = s->codec;
        auto json = [&]() { return Json::parse(data.begin(), data.end()); };
        switch (op) {
        case PP_CONFIG: {
            auto options = json();
            require(options.is_object());
            s->capacity = options.value("maxKeys", 4096);
            s->omit = options.value("omitDeclarations", false);
            c = Codec(options);
            return 0;
        }
        case PP_LOCATION: {
            auto loc = c.location(std::string(data.begin(), data.end()));
            Writer w;
            w.fixed<int32_t>(loc.id);
            w.fixed(loc.generation);
            s->output = std::move(w.data);
            break;
        }
        case PP_DIRECT:
            s->output = c.direct(data);
            break;
        case PP_NUMBERS: {
            // Reuse the session buffer. Bindings copy the finished records before returning.
            Writer w;
            w.data.swap(s->output);
            w.data.clear();
            c.decodeNumbers(data, [&](Codec::NumericChange change) {
                if constexpr (std::endian::native == std::endian::little) {
                    auto offset = w.data.size();
                    w.data.resize(offset + 16);
                    auto dst = w.data.data() + offset;
                    int32_t id = change.parent, slot = change.slot;
                    std::memcpy(dst, &id, 4);
                    std::memcpy(dst + 4, &slot, 4);
                    std::memcpy(dst + 8, &change.value, 8);
                } else {
                    w.fixed<int32_t>(change.parent);
                    w.fixed<int32_t>(change.slot);
                    w.fixed(change.value);
                }
            });
            s->output.swap(w.data);
            break;
        }
        case PP_SNAPSHOT:
            s->output = c.snapshot(s->omit);
            break;
        case PP_RESET:
            s->output = c.reset(json(), s->capacity, s->omit);
            break;
        case PP_BIND:
            c.bind(data);
            return 0;
        case PP_ENCODE:
            s->output = c.encode(json());
            break;
        case PP_APPLY:
            c.apply(data);
            return 0;
        case PP_STATE:
            return s->text(c.state());
        case PP_PREPARE: {
            auto paths = json();
            require(paths.is_array());
            Json list = Json::array();
            for (auto &path : paths)
                list.push_back(c.prepare(path.get<std::string>()));
            return s->text(list);
        }
        case PP_VALUE:
            s->output = c.encodeValue(json());
            break;
        case PP_READ_VALUE:
            return s->text(c.decodeValue(data));
        default:
            return -1;
        }
        return count(s->output.size());
    } catch (...) {
        return -1;
    }
}
int32_t pp_batch(pp_session *s, const int32_t *pairs, int32_t len) {
    try {
        require(s && len >= 0 && (pairs || !len));
        s->output = s->codec.prepared({pairs, size_t(len)});
        return count(s->output.size());
    } catch (...) {
        return -1;
    }
}
