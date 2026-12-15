#!/bin/sh
# Build keygen_seeded against Thomas Pornin's c-fn-dsa.
#   Source: https://github.com/pornin/c-fn-dsa at commit 1b858880dcac091b5e5f84f0e4d8617c35ba1392
#   (2026-09-21; the GitHub tarball of that commit had SHA-256
#    474e1b7e638d96612505bc03080026917246275e870b034232d968c839e14cc2 on 2026-12-15).
# Usage: CFNDSA_SRC=/path/to/c-fn-dsa sh build.sh   (writes ./keygen_seeded)
set -e
S="${CFNDSA_SRC:?set CFNDSA_SRC to the c-fn-dsa source folder}"
gcc -O2 -I"$S" -o keygen_seeded "$(dirname "$0")/keygen_seeded.c" \
  "$S/codec.c" "$S/mq.c" "$S/sha3.c" "$S/sysrng.c" "$S/util.c" \
  "$S/kgen.c" "$S/kgen_fxp.c" "$S/kgen_gauss.c" "$S/kgen_mp31.c" "$S/kgen_ntru.c" \
  "$S/kgen_poly.c" "$S/kgen_zint31.c"
