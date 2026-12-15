// node --test test/krusty_falcon.test.mjs (offline). The Krusty KMS Falcon-512 vectors
// (test/vectors/krusty-falcon-512.json) were produced by test/krusty-ref/compare.mjs and kept only
// where c-fn-dsa and the Krusty KMS 4.1.0 wasm agreed. Here, without a C compiler: the SLIP-0021
// example of the SLIP itself, and the seeds of every vector recomputed from the words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bytesToHex } from "@noble/hashes/utils";
import { CASES, krustyFalconSeeds, slip21SelfTest } from "./krusty-ref/krusty_derive.mjs";

const vectors = JSON.parse(readFileSync(new URL("./vectors/krusty-falcon-512.json", import.meta.url), "utf8"));

test("SLIP-0021 example keys (satoshilabs/slips slip-0021.md)", () => {
  assert.doesNotThrow(slip21SelfTest);
});
test("every case of the comparison matched Krusty KMS and is in the vector file", () => {
  assert.equal(vectors.cases.length, CASES.length);
});
for (const c of vectors.cases) {
  test(`krusty falcon seeds: ${c.mnemonic.split(" ").length} words, passphrase ${JSON.stringify(c.passphrase)}, account ${c.account}`, () => {
    const d = krustyFalconSeeds(c);
    assert.equal(bytesToHex(d.keygenSeed), c.keygen_seed);
    assert.equal(bytesToHex(d.fndsaSeed), c.fn_dsa_seed);
    assert.equal(c.public_key_felts.length, 29);
  });
}
