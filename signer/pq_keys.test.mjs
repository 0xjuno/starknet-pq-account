// node --test pq_keys.test.mjs (offline). The account index is written into the BIP32 path, which
// reads "01" as 1, and into the Falcon HKDF info, which does not; any input other than an integer
// number from 0 to 2^31 - 1 is refused before either key is derived, and numeric indices keep
// the keys they had before that check existed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { argentStarkKeyFromSecret, deriveAccountKeys, ECDSA_PROFILES } from "./pq_keys.mjs";

const WORDS = "test test test test test test test test test test test junk"; // Hardhat's public test words
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Public keys only, recorded at b92ee9c (before the index check). Index 0 of "pq" and "argentx"
// equals recovery/src/tests.cairo. Columns: ECDSA public key, sha256 of the Falcon public key.
const VECTORS = {
  "pq/0": ["0x7f0ecd1ec6159e6a7c70084aaa7d693d9113149b80ab72618602a185e2c1f2b", "c021d48b30a6780880602211868a2af6a5e64e8a95cbf57d601dc2d0c3ad3b90"],
  "pq/1": ["0x370cbcf48ceb847543c5cae6ddbf285f03c6bb9833afa70645328d6a4906b4f", "dfc919ac679e3e5e66b92f3d56807c83c6486613d3728ada47e197922e42bda6"],
  "pq/2147483647": ["0x247fb699cc8b8445fee4ecfd284e4659c78a1c2dc62c31e8dde98a8ca239e95", "e63795f88c38aa544ee6e6b83110b06859853c390f5033b00fe0c3c619e1b62a"],
  "argentx/0": ["0x2b4201ec5ba569ff110cb1b4bc615a44c09e30dd9d5ed28b64be7721bb6fc0b", "c021d48b30a6780880602211868a2af6a5e64e8a95cbf57d601dc2d0c3ad3b90"],
  "argentx/1": ["0x75864c245f432117df2bbe87abba5826bcf34d9b53b36bdba0b1873ba0a683", "dfc919ac679e3e5e66b92f3d56807c83c6486613d3728ada47e197922e42bda6"],
  "argentx/2147483647": ["0x7845fafcdc53976f6f7a19ca9804b4ff96bd743afd0de703a048774b1fcfb22", "e63795f88c38aa544ee6e6b83110b06859853c390f5033b00fe0c3c619e1b62a"],
  "braavos/0": ["0x7f0ecd1ec6159e6a7c70084aaa7d693d9113149b80ab72618602a185e2c1f2b", "c021d48b30a6780880602211868a2af6a5e64e8a95cbf57d601dc2d0c3ad3b90"],
  "braavos/1": ["0x370cbcf48ceb847543c5cae6ddbf285f03c6bb9833afa70645328d6a4906b4f", "dfc919ac679e3e5e66b92f3d56807c83c6486613d3728ada47e197922e42bda6"],
  "braavos/2147483647": ["0x247fb699cc8b8445fee4ecfd284e4659c78a1c2dc62c31e8dde98a8ca239e95", "e63795f88c38aa544ee6e6b83110b06859853c390f5033b00fe0c3c619e1b62a"],
};

// Inputs that are not an integer number in range. The first three derived the same ECDSA key as a
// numeric index with a different Falcon key; the path fragments derived keys off the profile path.
const REFUSED = ["01", "001", "1", "0/1", "00/01", "1'", " 1", "+1", "0x1", 1n, -1, 1.5, 2 ** 31, NaN, Infinity, null,
  { toString: () => "01" }, [1]];
const label = (v) => (typeof v === "bigint" ? `${v}n` : typeof v === "object" && v !== null ? `object ${JSON.stringify(String(v))}` : JSON.stringify(v) ?? String(v));

test("numeric indices keep their public keys (9 vectors, 3 profiles)", () => {
  for (const [name, [ecdsa, falcon]] of Object.entries(VECTORS)) {
    const [profile, index] = name.split("/");
    const k = deriveAccountKeys(WORDS, Number(index), profile);
    assert.equal(k.ecdsaPublicKey, ecdsa, `${name} ECDSA`);
    assert.equal(sha256(k.falconPublicKey), falcon, `${name} Falcon`);
  }
});

test("the default index is 0", () => {
  for (const profile of ECDSA_PROFILES) {
    assert.equal(deriveAccountKeys(WORDS, undefined, profile).ecdsaPublicKey, VECTORS[`${profile}/0`][0]);
  }
  assert.equal(deriveAccountKeys(WORDS).ecdsaPublicKey, VECTORS["pq/0"][0]);
});

test("deriveAccountKeys refuses every non-integer or out-of-range index, for every profile", () => {
  for (const profile of ECDSA_PROFILES) {
    for (const v of REFUSED) {
      assert.throws(() => deriveAccountKeys(WORDS, v, profile), RangeError, `${profile} ${label(v)}`);
    }
  }
});

test('the reported alias: 1 derives, "01" is refused instead of giving another Falcon key', () => {
  for (const profile of ECDSA_PROFILES) {
    assert.equal(deriveAccountKeys(WORDS, 1, profile).ecdsaPublicKey, VECTORS[`${profile}/1`][0]);
    assert.throws(() => deriveAccountKeys(WORDS, "01", profile), RangeError);
  }
});

test("argentStarkKeyFromSecret takes the same index rule", () => {
  const secret = "0x" + "11".repeat(32); // arbitrary test value, not a wallet secret
  const k0 = argentStarkKeyFromSecret(secret, 0).ecdsaPublicKey;
  assert.equal(argentStarkKeyFromSecret(secret).ecdsaPublicKey, k0);
  assert.notEqual(argentStarkKeyFromSecret(secret, 2147483647).ecdsaPublicKey, k0);
  for (const v of REFUSED) assert.throws(() => argentStarkKeyFromSecret(secret, v), RangeError, label(v));
});

test("the mnemonic and profile checks still come first", () => {
  assert.throws(() => deriveAccountKeys("not a mnemonic", "01"), /invalid mnemonic/);
  assert.throws(() => deriveAccountKeys(WORDS, "01", "nope"), /unknown ECDSA profile/);
});
