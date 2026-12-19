#include "patchpack.hpp"
#include <chrono>
#include <fstream>
#include <iostream>
using namespace patchpack;
Bytes unhex(std::string s) {
    Bytes b;
    for (size_t i = 0; i < s.size(); i += 2)
        b.push_back(std::stoi(s.substr(i, 2), nullptr, 16));
    return b;
}
template <class F> void measure(F fn) {
    using Clock = std::chrono::steady_clock;
    for (int i = 0; i < 4000; i++)
        fn(i % 120);
    std::vector<double> samples(24000);
    for (int i = 0; i < 24000; i++) {
        auto start = Clock::now();
        fn(i % 120);
        samples[i] = std::chrono::duration<double, std::micro>(Clock::now() - start).count();
    }
    std::sort(samples.begin(), samples.end());
    std::cout << samples[12000] << " " << samples[22799] << " ";
}
int main(int argc, char **argv) {
    require(argc == 2 || argc == 3);
    std::ifstream input(argv[1]);
    auto line = [&]() {
        std::string value;
        require(bool(std::getline(input, value)));
        return value;
    };
    Codec c(Json::parse(line())), d;
    auto world = Json::parse(line());
    auto snapshot = unhex(line());
    require(c.reset(world) == snapshot);
    d.bind(snapshot);
    auto paths = Json::parse(line());
    Json handles = Json::array();
    for (auto &path : paths)
        handles.push_back(c.prepare(path));
    require(handles.dump() == line());
    auto expected = line();
    std::vector<Bytes> packets;
    std::vector<std::vector<int32_t>> pairs;
    for (int i = 0; i < 120; i++) {
        auto row = line();
        auto pos = row.find(' ');
        packets.push_back(unhex(row.substr(0, pos)));
        pairs.push_back(Json::parse("[" + row.substr(pos + 1) + "]").get<std::vector<int32_t>>());
        require(c.prepared(pairs.back()) == packets.back());
        d.apply(packets.back());
    }
    require(c.state().dump() == expected && d.state().dump() == expected);
    d.bind(c.snapshot());
    require(d.state().dump() == expected);
    if (argc == 3) {
        auto root = c.location();
        std::vector<Codec::Location> units;
        for (int i = 0; i < 4096; i++)
            units.push_back(c.location("/units/u" + std::to_string(i)));
        auto batch = c.beginBatch();
        auto encode = [&](int i) {
            auto &row = pairs[i];
            batch.replaceAt(root, 1, row[1]);
            for (size_t j = 2; j < row.size(); j += 4) {
                auto loc = units.at((row[j] - 1) / 2);
                batch.replaceAt(loc, 0, row[j + 1]);
                batch.replaceAt(loc, 1, row[j + 3]);
            }
            return batch.finish();
        };
        std::array<Codec::NumericChange, 97> out;
        auto decode = [&](int i) {
            size_t k = 0;
            d.decodeNumbers(packets[i], [&](auto v) { out.at(k++) = v; });
            require(k == 97);
        };
        for (int i = 0; i < 120; i++) {
            require(encode(i) == packets[i]);
            decode(i);
            for (int j = 0; j < 97; j++)
                require(out[j].value == pairs[i][2 * j + 1]);
        }
        require(c.state().dump() == expected);
        measure([&](int i) { require(!encode(i).empty()); });
        measure(decode);
        require(out[0].value == 120 && d.state().dump() == expected);
        return 0;
    }
    size_t size = 0;
    measure([&](int i) { size += c.prepared(pairs[i]).size(); });
    require(size > 0);
    measure([&](int i) { d.apply(packets[i]); });
    require(d.state().dump() == expected);
}
