// Tests for pqhd.mjs (copied pqhd module) and pqhd_falcon.mjs (Starknet Falcon-512 profile).
// Run from signer/: node --test test/pqhd_falcon.test.mjs
// Only public BIP-39 test phrases are used; no real seed appears here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { HDKey } from "@scure/bip32";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { derivePqhd, pqhdPath, validatePqhdMnemonic, PqhdError } from "../pqhd.mjs";
import {
  deriveFalconKeys,
  deriveFalconSeed,
  falconPath,
  publicKeySha256,
  SCHEME_FALCON_512,
  SLIP44_STARKNET,
  FALCON_512_PUBLIC_KEY_BYTES,
  FALCON_512_PUBLIC_KEY_FELTS,
  PQHD_SPEC_VERSION,
} from "../pqhd_falcon.mjs";
import { deriveAccountKeys } from "../pq_keys.mjs";

const here = (p) => new URL(p, import.meta.url);
const registry = JSON.parse(readFileSync(here("./vectors/pqhd-200.json"), "utf8"));
const starknet = JSON.parse(readFileSync(here("./vectors/pqhd-starknet-falcon.json"), "utf8"));

// 1. pqhd registry vectors (scheme 200, ML-DSA-44): the copied module reproduces every case,
//    including the SHA-256 of the ML-DSA-44 public key built from the derived xi.
test("pqhd-200 vector file is the registry file for scheme 200", () => {
  assert.equal(registry.scheme, 200);
  assert.equal(registry.registry_version, PQHD_SPEC_VERSION);
  assert.equal(registry.cases.length, 9);
});
for (const c of registry.cases) {
  test(`pqhd-200 ${c.path} passphrase=${JSON.stringify(c.passphrase)}`, () => {
    const d = derivePqhd({
      mnemonic: c.mnemonic,
      passphrase: c.passphrase,
      coinType: c.coin_type,
      scheme: registry.scheme,
      account: c.account,
      index: c.index,
      outputBytes: 32,
    });
    assert.equal(d.path, c.path);
    assert.equal(bytesToHex(d.seed), c.seed);
    assert.equal(bytesToHex(d.entropy), c.bip85_entropy);
    assert.equal(bytesToHex(d.output), c.output);
    assert.equal(bytesToHex(d.output), c.inputs.xi);
    const { publicKey } = ml_dsa44.keygen(d.output);
    assert.equal(bytesToHex(sha256(publicKey)), c.public_key_sha256);
  });
}

// 2. Starknet Falcon-512 vectors: path, pqhd intermediates, public key hash, felt count.
test("starknet vector file header matches the module constants", () => {
  assert.equal(starknet.coin_type, SLIP44_STARKNET);
  assert.equal(starknet.scheme, SCHEME_FALCON_512);
  assert.equal(starknet.pqhd_version, PQHD_SPEC_VERSION);
  assert.ok(starknet.cases.length >= 4);
});
for (const c of starknet.cases) {
  test(`starknet-falcon ${c.path} passphrase=${JSON.stringify(c.passphrase)}`, () => {
    const d = deriveFalconSeed({ mnemonic: c.mnemonic, passphrase: c.passphrase, account: c.account, index: c.index });
    assert.equal(d.path, c.path);
    assert.equal(d.path, falconPath({ account: c.account, index: c.index }));
    assert.equal(bytesToHex(d.seed), c.seed);
    assert.equal(bytesToHex(d.entropy), c.bip85_entropy);
    assert.equal(bytesToHex(d.output), c.output);
    const k = deriveFalconKeys({ mnemonic: c.mnemonic, passphrase: c.passphrase, account: c.account, index: c.index });
    assert.equal(k.path, c.path);
    assert.equal(k.publicKey.length, FALCON_512_PUBLIC_KEY_BYTES);
    assert.equal(publicKeySha256(k.publicKey), c.public_key_sha256);
    assert.equal(k.felts.length, c.public_key_felts);
    assert.equal(k.felts.length, FALCON_512_PUBLIC_KEY_FELTS);
    assert.ok(k.felts.every((f) => typeof f === "bigint" && f >= 0n));
  });
}

// 3. Determinism: the same inputs derived twice give the same key pair and felts.
test("same inputs twice give the same Falcon-512 key pair", () => {
  const c = starknet.cases[0];
  const a = deriveFalconKeys({ mnemonic: c.mnemonic, passphrase: c.passphrase, account: c.account, index: c.index });
  const b = deriveFalconKeys({ mnemonic: c.mnemonic, passphrase: c.passphrase, account: c.account, index: c.index });
  assert.equal(bytesToHex(a.publicKey), bytesToHex(b.publicKey));
  assert.equal(bytesToHex(a.secretKey), bytesToHex(b.secretKey));
  assert.deepEqual(a.felts, b.felts);
});

// 4. Profile v0.1 (pq_keys.mjs, HKDF salt "starknet-pq-backup-v0.1") is not compatible: the same
//    words give a different Falcon key. The v0.1 hash is recorded in the vector file.
test("profile v0.1 gives a different Falcon key from the same words (not compatible)", () => {
  const c = starknet.cases.find((x) => x.account === 0 && x.index === 0 && x.passphrase === "");
  const v01 = deriveAccountKeys(c.mnemonic, 0, "pq");
  const v01Hash = bytesToHex(sha256(v01.falconPublicKey));
  assert.equal(v01Hash, starknet.v0_1.account0_index0_public_key_sha256);
  assert.notEqual(v01Hash, c.public_key_sha256);
});

// 5. pqhd rules carried over: path layout, 24-word requirement, separation by passphrase/account/index.
test("path layout for Starknet", () => {
  assert.equal(
    falconPath({ account: 0, index: 0 }),
    `m/83696968'/505153'/${SLIP44_STARKNET}'/${SCHEME_FALCON_512}'/0'/0'`,
  );
  assert.equal(falconPath({ account: 1, index: 0 }), pqhdPath({ coinType: 9004, scheme: SCHEME_FALCON_512, account: 1, index: 0 }));
  assert.throws(() => falconPath({ account: 2 ** 31 }), PqhdError);
});
const M12 = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
test("12 words are rejected and there is no override", () => {
  assert.throws(() => validatePqhdMnemonic(M12), /24-word/);
  assert.throws(() => deriveFalconSeed({ mnemonic: M12 }), PqhdError);
  // The former non-conforming switch is gone: passing it changes nothing.
  assert.throws(() => deriveFalconSeed({ mnemonic: M12, strict: false }), PqhdError);
});
test("passphrase, account and index each change the Falcon seed", () => {
  const m = starknet.cases[0].mnemonic;
  const base = bytesToHex(deriveFalconSeed({ mnemonic: m }).output);
  assert.notEqual(bytesToHex(deriveFalconSeed({ mnemonic: m, passphrase: "x" }).output), base);
  assert.notEqual(bytesToHex(deriveFalconSeed({ mnemonic: m, account: 1 }).output), base);
  assert.notEqual(bytesToHex(deriveFalconSeed({ mnemonic: m, index: 1 }).output), base);
});

// 6. Hygiene and pqhd Step 2 inside the BIP-32 walk (pqhd.mjs deriveHardened).
function withDeriveChild(wrap, fn) {
  const orig = HDKey.prototype.deriveChild;
  HDKey.prototype.deriveChild = function (index) {
    return wrap.call(this, orig, index);
  };
  try {
    return fn();
  } finally {
    HDKey.prototype.deriveChild = orig;
  }
}
test("an invalid BIP-32 child makes derivation fail instead of skipping to the next index", () => {
  const c = starknet.cases[0];
  const leaf = 2 ** 31 + c.index;
  // Simulate what @scure/bip32 does for a zero child key: it returns the child at index + 1.
  assert.throws(
    () =>
      withDeriveChild(
        function (orig, index) {
          return orig.call(this, index === leaf && this.depth === 5 ? index + 1 : index);
        },
        () => deriveFalconSeed({ mnemonic: c.mnemonic, account: c.account, index: c.index }),
      ),
    /forbids skipping/,
  );
});
test("every BIP-32 node on the path has its private key and chain code zeroed", () => {
  const c = starknet.cases[0];
  const nodes = new Set();
  const d = withDeriveChild(
    function (orig, index) {
      const child = orig.call(this, index);
      nodes.add(this);
      nodes.add(child);
      return child;
    },
    () => deriveFalconSeed({ mnemonic: c.mnemonic, account: c.account, index: c.index }),
  );
  assert.equal(bytesToHex(d.output), c.output); // the walk does not change the result
  assert.equal(nodes.size, 7); // master + six hardened levels
  for (const n of nodes) {
    assert.equal(n.privateKey, null);
    assert.ok(n.chainCode.every((b) => b === 0));
  }
});

// 7. Command line: words on standard input, warnings for argv secrets and --secret.
const cli = fileURLToPath(new URL("../pqhd_falcon.mjs", import.meta.url));
const runCli = (args, input) => spawnSync(process.execPath, [cli, ...args], { input, encoding: "utf8" });
test("CLI reads the words from standard input and prints the vector key hash", () => {
  const c = starknet.cases[0];
  const r = runCli([], `${c.mnemonic}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(c.public_key_sha256));
  assert.doesNotMatch(r.stdout, /secret key/);
  assert.equal(r.stderr, "");
});
test("CLI reads an optional passphrase from the second line", () => {
  const c = starknet.cases.find((x) => x.passphrase === "TREZOR");
  const r = runCli(["--account", String(c.account), "--index", String(c.index)], `${c.mnemonic}\n${c.passphrase}\n`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(c.public_key_sha256));
});
test("CLI warns when the words come from the command line, and on --secret", () => {
  const c = starknet.cases[0];
  const r = runCli(["--mnemonic", c.mnemonic, "--secret"], "");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, new RegExp(c.public_key_sha256));
  assert.match(r.stdout, /secret key/);
  assert.match(r.stderr, /warning: --mnemonic and --passphrase/);
  assert.match(r.stderr, /warning: --secret prints/);
});
test("CLI refuses 12 words and no longer knows --allow-short", () => {
  const r = runCli([], `${M12}\n`);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /24-word/);
  const r2 = runCli(["--allow-short"], `${M12}\n`);
  assert.notEqual(r2.status, 0);
  assert.match(r2.stderr, /allow-short/);
});
