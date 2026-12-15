#!/bin/sh
# Build keygen_seed against the official Falcon implementation.
#   Source: https://falcon-sign.info/Falcon-impl-20211101.zip
#   (SHA-256 of the zip as downloaded 2026-12-15: d9f982bd825b9903b57b686d6d26018dac173a1dff09f224cc39302f9d85a595;
#    the site does not publish a checksum.)
# Usage: FALCON_SRC=/path/to/Falcon-impl-20211101 sh build.sh   (writes ./keygen_seed)
set -e
I="${FALCON_SRC:?set FALCON_SRC to the unzipped Falcon-impl-20211101 folder}"
gcc -O2 -std=c99 -I"$I" -o keygen_seed "$(dirname "$0")/keygen_seed.c" \
  "$I/codec.c" "$I/common.c" "$I/falcon.c" "$I/fft.c" "$I/fpr.c" "$I/keygen.c" \
  "$I/rng.c" "$I/shake.c" "$I/sign.c" "$I/vrfy.c"
