// compare.mjs: cross-check @noble/post-quantum falcon512.keygen(seed48) against the official Falcon
// implementation (falcon-sign.info, Falcon-impl-20211101.zip: shake256_init_prng_from_seed +
// falcon_keygen_make, logn 9), byte for byte, on the public pqhd Starknet vectors.
//
//   node test/falcon-ref/compare.mjs --seeds [--extra 100] > seeds.txt   (one 48-byte seed per line)
//   ./keygen_seed < seeds.txt > c_out.txt                                  (built by build.sh)
//   node test/falcon-ref/compare.mjs c_out.txt [--extra 100]               (exit 0 only if all match)
//
// The 5 vector seeds are the pqhd outputs in test/vectors/pqhd-starknet-falcon.json. --extra N adds
// N more seeds SHA-512(counter)[0..48] so the check is not limited to five inputs. Public data only.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { sha256, sha512 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";
import { falcon512 } from "@noble/post-quantum/falcon.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { seeds: { type: "boolean", default: false }, extra: { type: "string", default: "0" } },
});
const vectors = JSON.parse(readFileSync(new URL("../vectors/pqhd-starknet-falcon.json", import.meta.url), "utf8"));
const seeds = vectors.cases.map((c) => ({ label: `vector ${c.account}/${c.index}${c.passphrase ? " passphrase" : ""}`, hex: c.output, pkSha: c.public_key_sha256 }));
for (let i = 0; i < Number(values.extra); i++) {
  const s = sha512(new TextEncoder().encode(`pqhd-falcon-refcheck-${i}`)).slice(0, 48);
  seeds.push({ label: `extra ${i}`, hex: bytesToHex(s) });
}

if (values.seeds) {
  for (const s of seeds) console.log(s.hex);
  process.exit(0);
}

const lines = readFileSync(positionals[0], "utf8").split(/\r?\n/).filter(Boolean);
if (lines.length !== seeds.length) {
  console.error(`expected ${seeds.length} lines from keygen_seed, got ${lines.length}`);
  process.exit(1);
}
let ok = 0;
seeds.forEach((s, i) => {
  const [cPk, cSk] = lines[i].split(" ");
  const { publicKey, secretKey } = falcon512.keygen(hexToBytes(s.hex));
  const pkMatch = bytesToHex(publicKey) === cPk;
  const skMatch = bytesToHex(secretKey) === cSk;
  const vecMatch = s.pkSha ? bytesToHex(sha256(hexToBytes(cPk))) === s.pkSha : true;
  const pass = pkMatch && skMatch && vecMatch;
  if (pass) ok++;
  if (s.pkSha || !pass) {
    console.log(`${pass ? "ok  " : "FAIL"} ${s.label}  pk ${pkMatch ? "=" : "!="}  sk ${skMatch ? "=" : "!="}  vector pk sha256 ${vecMatch ? "=" : "!="}`);
  }
});
console.log(`${ok}/${seeds.length} match (public key ${falcon512.lengths?.publicKey ?? 897} bytes, secret key ${falcon512.lengths?.secretKey ?? 1281} bytes)`);
process.exit(ok === seeds.length ? 0 : 1);
