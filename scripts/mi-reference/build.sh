#!/usr/bin/env bash
# Compiles each reference driver against the pinned Mutable Instruments sources
# and writes its fixture to crates/modular_mi_dsp/tests/fixtures/mi/.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
src="$("$here/fetch.sh")"
out="$here/../../crates/modular_mi_dsp/tests/fixtures/mi"
mkdir -p "$here/build" "$out"

for driver in "$here"/drivers/*.cc; do
  name="$(basename "$driver" .cc)"
  # A driver lists any sources it needs beyond Plaits' resources on a
  # `// build:` line, relative to the eurorack checkout.
  extra=()
  for path in $(sed -n 's|^// build: ||p' "$driver"); do extra+=("$src/$path"); done
  c++ -std=c++11 -O2 -ffp-contract=off -DTEST -include initializer_list \
    -I"$src" -o "$here/build/$name" "$driver" "$src/plaits/resources.cc" \
    ${extra[@]+"${extra[@]}"}
  "$here/build/$name" "$out/$name.f32"
done
