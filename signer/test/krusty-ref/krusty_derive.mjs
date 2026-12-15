// krusty_derive.mjs: the Krusty KMS Falcon-512 seed derivation (BIP-39, SLIP-0021, HMAC-SHA512,
// SHAKE256 tag), written independently from github.com/starknet-innovation/krusty-kms
// crates/kms/src/pq_account.rs, pq_account/falcon/signer.rs and zeroizing_hmac.rs (v4.1.0; the
// key generation part moved to pq_account/falcon/keygen.rs after v4.1.0, unchanged).
// Key generation itself is not here: see keygen_seeded.c (c-fn-dsa) and compare.mjs.
import { mnemonicToSeedSync } from "@scure/bip39";
import { hmac } from "@noble/hashes/hmac";
import { sha512 } from "@noble/hashes/sha2";
import { shake256 } from "@noble/hashes/sha3";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils";

export const enc = (s) => new TextEncoder().encode(s);
export const ROOT_LABEL = "Starknet post-quantum account";
export const FALCON_LABEL = "Falcon-512";
const ART = Array(23).fill("abandon").concat("art").join(" ");
const ABOUT = Array(11).fill("abandon").concat("about").join(" ");
// Cases: public BIP-39 test phrases (BIP-39 reference vectors and the pqhd registry phrase).
export const CASES = [
  { mnemonic: ART, passphrase: "", account: 0 },
  { mnemonic: ART, passphrase: "", account: 1 },
  { mnemonic: ART, passphrase: "", account: 2 },
  { mnemonic: ART, passphrase: "", account: 2 ** 31 - 1 },
  { mnemonic: ART, passphrase: "TREZOR", account: 0 },
  { mnemonic: ABOUT, passphrase: "", account: 0 },
  { mnemonic: ABOUT, passphrase: "TREZOR", account: 1 },
  { mnemonic: "legal winner thank year wave sausage worth useful legal winner thank yellow", passphrase: "TREZOR", account: 0 },
  { mnemonic: "letter advice cage absurd amount doctor acoustic avoid letter advice cage above", passphrase: "TREZOR", account: 0 },
  { mnemonic: "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong", passphrase: "TREZOR", account: 0 },
  { mnemonic: "void come effort suffer camp survey warrior heavy shoot primary clutch crush open amazing screen patrol group space point ten exist slush involve unfold", passphrase: "TREZOR", account: 0 },
];

export function slip21(seed, labels) {
  let node = hmac(sha512, enc("Symmetric key seed"), seed);
  for (const label of labels) {
    node = hmac(sha512, node.slice(0, 32), Uint8Array.from([0, ...label]));
  }
  return node.slice(32);
}
// SLIP-0021 "Example" section (satoshilabs/slips slip-0021.md): seed of "all" x 12, empty passphrase.
export function slip21SelfTest() {
  const S = hexToBytes("c76c4ac4f4e4a00d6b274d5c39c700bb4a7ddc04fbc6f78e85ca75007b5b495f74a9043eeb77bdd53aa6fc3a0e31462270316fa04b8c19114c8798706cd02ac8");
  if (bytesToHex(mnemonicToSeedSync(Array(12).fill("all").join(" "), "")) !== bytesToHex(S)) throw new Error("SLIP-0021 example seed");
  const want = [
    [[], "dbf12b44133eaab506a740f6565cc117228cbf1dd70635cfa8ddfdc9af734756"],
    [["SLIP-0021"], "1d065e3ac1bbe5c7fad32cf2305f7d709dc070d672044a19e610c77cdf33de0d"],
    [["SLIP-0021", "Master encryption key"], "ea163130e35bbafdf5ddee97a17b39cef2be4b4f390180d65b54cf05c6a82fde"],
    [["SLIP-0021", "Authentication key"], "47194e938ab24cc82bfa25f6486ed54bebe79c40ae2a5a32ea6db294d81861a6"],
  ];
  for (const [labels, key] of want) {
    if (bytesToHex(slip21(S, labels.map(enc))) !== key) throw new Error(`SLIP-0021 example ${labels.join("/")}`);
  }
}
function u32be(i) {
  return Uint8Array.from([(i >>> 24) & 255, (i >>> 16) & 255, (i >>> 8) & 255, i & 255]);
}
export function krustyFalconSeeds({ mnemonic, passphrase, account }) {
  const S = mnemonicToSeedSync(mnemonic, passphrase);
  const K = slip21(S, [enc(ROOT_LABEL), enc(FALCON_LABEL), u32be(account)]);
  const keygenSeed = hmac(sha512, K, enc("Falcon-512 keygen")).slice(0, 32);
  const fndsaSeed = shake256(Uint8Array.from([...enc("Falcon-512 keygen randomness"), ...keygenSeed]), { dkLen: 32 });
  return { keygenSeed, fndsaSeed };
}

