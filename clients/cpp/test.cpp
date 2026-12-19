#include "patchpack.hpp"
#include <fstream>
#include <iostream>
using namespace patchpack;
Bytes hex(std::string s) {
    Bytes b;
    for (size_t i = 0; i < s.size(); i += 2)
        b.push_back(std::stoi(s.substr(i, 2), nullptr, 16));
    return b;
}
template <class F> void reject(F f) {
    try {
        f();
    } catch (const std::exception &) {
        return;
    }
    throw std::runtime_error("expected rejection");
}
int main() {
    {
        Codec a, b;
        auto snapshot = a.reset(Json::parse(R"({"a/b":[1,2],"n":1})"));
        b.bind(snapshot);
        auto root = a.location(), loc = a.location("/a~1b");
        auto batch = a.beginBatch();
        batch.replaceAt(loc, 0, -42.25);
        batch.editAt(root, Json::parse(R"({"op":"add","key":"child","value":[8]})"));
        batch.patch(Json::parse(R"({"op":"remove","path":"/n","oldValue":1})"));
        auto mixed = batch.finish();
        require(mixed == hex("2001c7000029c260000c6368696c64b108b101"));
        reject([&] { b.decodeNumbers(mixed, [](auto) {}); });
        b.apply(mixed);
        require(a.state() == b.state());
        auto child = a.location("/child");
        for (double v : {-1., -128., 0.1, 10000000., 1.5}) {
            batch.replaceAt(child, 0, v);
            auto packet = batch.finish();
            auto prev = b.state();
            b.decodeNumbers(packet,
                            [&](auto x) { require(x.value == v && x.parent == child.id && x.slot == 0); });
            require(b.state() == prev);
            b.apply(packet);
            require(a.state() == b.state());
        }
        batch.editAt(root, Json::parse(R"({"op":"replace","key":"child","value":[3]})"));
        b.apply(batch.finish());
        batch.replaceAt(child, 0, 9);
        reject([&] { batch.finish(); });
        a.bind(snapshot);
        batch.replaceAt(loc, 0, 9);
        reject([&] { batch.finish(); });
        a.bind(snapshot);
        batch.replaceAt(b.location("/a~1b"), 0, 2);
        reject([&] { batch.finish(); });
    }
    auto fixtures = Json::parse(std::ifstream("conformance/fixtures.json"));
    Codec c;
    for (auto &v : fixtures["values"]) {
        std::cerr << v["name"] << "\n";
        auto data = hex(v["hex"]);
        require(c.encodeValue(v["value"]) == data);
        require(c.decodeValue(data) == v["expected"]);
    }
    for (auto &v : fixtures["invalidValues"])
        reject([&] { c.decodeValue(hex(v)); });
    for (auto &v : fixtures["sessions"]) {
        std::cerr << v["name"] << "\n";
        auto &o = v["options"];
        Codec enc(o), dec(o);
        auto snapshot = hex(v["snapshot"]);
        require(enc.reset(v["initial"], o.value("maxKeys", 4096), o.value("omitDeclarations", false)) ==
                snapshot);
        dec.bind(snapshot);
        require(dec.state() == v["expectedInitial"]);
        for (auto &f : v["frames"]) {
            auto bytes = hex(f["hex"]);
            require(enc.encode(f["patches"]) == bytes);
            dec.apply(bytes);
            require(dec.state() == f["expected"]);
            require(enc.state() == f["expected"]);
            if (f.contains("lateSnapshot")) {
                require(enc.snapshot(o.value("omitDeclarations", false)) == hex(f["lateSnapshot"]));
                dec.bind(hex(f["lateSnapshot"]));
                require(dec.state() == f["expected"]);
            }
        }
    }
    Codec typed(Json::parse(R"({"types":{"Unit":["x"]}})"));
    auto snap = typed.reset(Json::parse(R"({"x":1})"));
    auto stale = typed.prepare("/x");
    typed.bind(snap);
    reject([&] { typed.prepared(std::array<int32_t, 2>{stale, 7}); });
    typed.bind(snap);
    auto h = typed.prepare("/x");
    require(typed.prepared(std::array<int32_t, 2>{h, -33}) == hex("2000c620"));
    reject([&] { typed.apply(hex("2000c580")); });
    reject([&] { typed.state(); });
    typed.bind(snap);
    require(typed.state().at("x") == 1);
    auto &e = fixtures["epoch"];
    c.bind(hex(e["snapshot"]));
    reject([&] { c.apply(hex(e["stale"])); });
    c.apply(hex(e["frame"]));
    require(c.state() == e["expected"]);
}
