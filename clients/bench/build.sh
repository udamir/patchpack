#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
out=${PP_BUILD:-$PWD/clients/bench/.build}
mkdir -p "$out"
if [ ! -f "$out/json.hpp" ]; then
  curl -fsSL https://raw.githubusercontent.com/nlohmann/json/v3.12.0/single_include/nlohmann/json.hpp -o "$out/json.hpp"
fi
echo "aaf127c04cb31c406e5b04a63f1ae89369fccde6d8fa7cdda1ed4f32dfc5de63  $out/json.hpp" | shasum -a 256 -c -
: "${JAVA_HOME:?Set JAVA_HOME to the JDK root}"
cxx=(clang++ -std=c++20 -O3 -I"$out")
"${cxx[@]}" -dynamiclib clients/cpp/bridge.cpp clients/java/bridge.cpp -I"$JAVA_HOME/include" -I"$JAVA_HOME/include/darwin" -o "$out/libpatchpack.dylib"
"${cxx[@]}" clients/cpp/test.cpp -o "$out/test"
"$out/test"
"${cxx[@]}" clients/cpp/bench.cpp -o "$out/cpp"
javac -d "$out" clients/java/*.java
swiftc -O -module-cache-path "$out/cache" -Iclients/swift -L"$out" clients/swift/*.swift -o "$out/swift"
dart compile exe clients/dart/bench.dart -o "$out/dart"
