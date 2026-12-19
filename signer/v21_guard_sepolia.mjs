// testnet-v2.1 upgrade guard on Sepolia: four checks the Cairo tests make, run by the real chain.
// TESTNET ONLY. Keys come from fresh words stored under .keys (never printed); the output holds
// transaction hashes, statuses, revert reasons and receipts only (release/testnet-v2.1-evidence.json).
//
//   PQ_KEYS_DIR=<keys dir> node v21_guard_sepolia.mjs        # rerun to resume (state in .keys)
//
// A: an OpenZeppelin account moved in one ECDSA-signed transaction to testnet-v2.1's V2 with a
//    Falcon-1024 key (57 felts), then, signed hybrid:
//    1. upgrade(testnet-v1 HybridMigratableAccount)  must revert (no upgrade guard mark)
//    2. upgrade(testnet-v2 V2, 0x7c7c9de0...)         must revert (no upgrade guard mark)
//    3. upgrade(testnet-v2.1 V2)                       must succeed
// D: testnet-v2.1's HybridDormantAccount, deployed through the UDC with a committed Falcon-1024
//    key, activated by the deployer, then, signed hybrid:
//    4. upgrade(testnet-v2.1 V2)                       must succeed
import { Account, CallData, RpcProvider, cairo, constants, hash, num, shortString } from "starknet";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { HybridSigner, deriveAccountKeys, hybridSignature, migrationArgs, prepareKeys } from "./pq_account_kit.mjs";
import { KEYS, RPC } from "./config.mjs";

const provider = new RpcProvider({ nodeUrl: RPC });
const STATE_FILE = `${KEYS}/v21-guard-state.json`;
const WORDS_FILE = `${KEYS}/v21-guard-words.txt`;
const OUT = process.env.V21_OUT || new URL("../release/testnet-v2.1-evidence.json", import.meta.url);
const VOYAGER = "https://sepolia.voyager.online";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const OZ_ACCOUNT_CLASS = "0x05b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564";
const UDC = "0x02ceed65a4bd731034c01113685c831b01c15d7d432f71afb1cf1634b53a2125";
const rel = (name) => JSON.parse(readFileSync(new URL(`../release/${name}.json`, import.meta.url), "utf8"));
const V21 = rel("testnet-v2.1").classes.HybridMigratableAccountV2.class_hash;
const DORMANT = rel("testnet-v2.1").classes.HybridDormantAccount.class_hash;
const F1024 = rel("testnet-v2.1").classes.HybridShakeVerifierFalcon1024.class_hash;
const V1 = rel("testnet-v1").classes.HybridMigratableAccount.class_hash;
const OLD_V2 = rel("testnet-v2").classes.HybridMigratableAccountV2.class_hash;
const ROOTS = JSON.parse(readFileSync(new URL("./falcon1024_ntt_roots.json", import.meta.url), "utf8"));

const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {};
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!existsSync(WORDS_FILE)) writeFileSync(WORDS_FILE, generateMnemonic(wordlist, 256));
const WORDS = readFileSync(WORDS_FILE, "utf8").trim();
const keysA = prepareKeys(deriveAccountKeys(WORDS, 0, "pq", "falcon-1024"), ROOTS);
const keysD = prepareKeys(deriveAccountKeys(WORDS, 1, "pq", "falcon-1024"), ROOTS);

const transferCall = (to, amount) => ({ contractAddress: STRK, entrypoint: "transfer", calldata: CallData.compile({ recipient: to, amount: cairo.uint256(amount) }) });
async function balance(a) {
  const r = await provider.callContract({ contractAddress: STRK, entrypoint: "balance_of", calldata: [a] }, "latest");
  return BigInt(r[0]) + (BigInt(r[1]) << 128n);
}
async function classAt(a) { try { return BigInt(await provider.getClassHashAt(a)); } catch { return null; } }
const tip = async () => (await provider.getEstimateTip("latest", { maxBlocks: 5 })).recommendedTip;
async function bounds(l2Max, dataMax) {
  const b = await provider.getBlockWithTxHashes("latest");
  return {
    l1_gas: { max_amount: 0n, max_price_per_unit: BigInt(b.l1_gas_price.price_in_fri) * 2n },
    l1_data_gas: { max_amount: dataMax, max_price_per_unit: BigInt(b.l1_data_gas_price.price_in_fri) * 2n },
    l2_gas: { max_amount: l2Max, max_price_per_unit: (BigInt(b.l2_gas_price.price_in_fri) * 3n) / 2n },
  };
}
// Sends without a fee estimate (explicit bounds), so a call that reverts in execution is still
// included and its receipt carries the revert reason.
async function send(acc, calls, l2Max, dataMax = 5000n) {
  const nonce = await provider.getNonceForAddress(acc.address, "latest");
  const r = await acc.execute(calls, { nonce, tip: await tip(), resourceBounds: await bounds(l2Max, dataMax) });
  const rc = await provider.waitForTransaction(r.transaction_hash);
  console.log(`  ${VOYAGER}/tx/${r.transaction_hash}  ${rc.execution_status}  l2 gas ${rc.execution_resources?.l2_gas}`);
  return { tx: r.transaction_hash, status: rc.execution_status, revert_reason: rc.revert_reason ?? null };
}
const must = (r, want) => { if (r.status !== want) throw new Error(`${r.tx}: ${r.status}, wanted ${want} ${r.revert_reason ?? ""}`); return r; };

for (const [name, h] of Object.entries({ V21, DORMANT, F1024, V1, OLD_V2 })) {
  try { await provider.getClassByHash(h); } catch { console.error(`${name} ${h} is not declared on Sepolia`); process.exit(1); }
}
const deployer = JSON.parse(readFileSync(`${KEYS}/deployer-ecdsa.json`, "utf8"));
const deployerAddress = readFileSync(`${KEYS}/deployer-address.txt`, "utf8").trim();
const deployerAcc = new Account({ provider, address: deployerAddress, signer: deployer.privateKey });
state.deployerStart ??= (await balance(deployerAddress)).toString(); save();

// A. OpenZeppelin account -> testnet-v2.1 V2 with Falcon-1024
const A = hash.calculateContractAddressFromHash(keysA.ecdsaPublicKey, OZ_ACCOUNT_CLASS, [keysA.ecdsaPublicKey], 0);
state.A = A; save();
console.log("account A", A);
if ((await classAt(A)) === null) {
  if ((await balance(A)) < 20n * 10n ** 18n) state.fundA = must(await send(deployerAcc, transferCall(A, 40n * 10n ** 18n), 10000000n), "SUCCEEDED");
  save();
  const oz = new Account({ provider, address: A, signer: keysA.ecdsaPrivateKey });
  const r = await oz.deployAccount({ classHash: OZ_ACCOUNT_CLASS, constructorCalldata: [keysA.ecdsaPublicKey], addressSalt: keysA.ecdsaPublicKey, contractAddress: A }, { tip: await tip() });
  await provider.waitForTransaction(r.transaction_hash);
  state.deployA = r.transaction_hash; save();
  await sleep(2000);
}
if ((await classAt(A)) === BigInt(OZ_ACCOUNT_CLASS)) {
  const oz = new Account({ provider, address: A, signer: keysA.ecdsaPrivateKey });
  state.migrateA = must(await send(oz, [
    { contractAddress: A, entrypoint: "upgrade", calldata: [V21] },
    { contractAddress: A, entrypoint: "migrate", calldata: migrationArgs(keysA, F1024, "0x0") },
  ], 600000000n, 20000n), "SUCCEEDED");
  save();
  await sleep(2000);
}
if ((await classAt(A)) !== BigInt(V21)) throw new Error("account A is not on testnet-v2.1 V2");
const hybridA = new Account({ provider, address: A, signer: new HybridSigner(keysA, { selfCalls: "owner" }) });
const upgradeA = (to) => [{ contractAddress: A, entrypoint: "upgrade", calldata: [to] }];
if (!state.t1) { console.log("1. V2.1 (57 felts) -> testnet-v1 class, must revert"); state.t1 = must(await send(hybridA, upgradeA(V1), 250000000n), "REVERTED"); save(); await sleep(2000); }
if (!state.t2) { console.log("2. V2.1 -> testnet-v2 V2, must revert"); state.t2 = must(await send(hybridA, upgradeA(OLD_V2), 250000000n), "REVERTED"); save(); await sleep(2000); }
if (!state.t3) { console.log("3. V2.1 -> V2.1, must succeed"); state.t3 = must(await send(hybridA, upgradeA(V21), 250000000n), "SUCCEEDED"); save(); await sleep(2000); }
if ((await classAt(A)) !== BigInt(V21)) throw new Error("account A left testnet-v2.1 V2");

// D. dormant account with a committed Falcon-1024 key -> activate -> testnet-v2.1 V2
const enc = shortString.encodeShortString;
const commitment = hash.computePoseidonHashOnElements([enc("starknet-pq-dormant-commit-v1"), F1024, "0x0", ...keysD.falconFelts]);
const salt = keysD.ecdsaPublicKey;
const D = hash.calculateContractAddressFromHash(salt, DORMANT, [keysD.ecdsaPublicKey, commitment], 0);
state.D = D; save();
console.log("dormant account D", D);
if ((await classAt(D)) === null) {
  const r = await deployerAcc.execute([{ contractAddress: UDC, entrypoint: "deployContract", calldata: CallData.compile({ classHash: DORMANT, salt, notFromZero: 0, calldata: [keysD.ecdsaPublicKey, commitment] }) }],
    { tip: await tip(), resourceBounds: await bounds(30000000n, 5000n) });
  const rc = await provider.waitForTransaction(r.transaction_hash);
  if (rc.execution_status !== "SUCCEEDED") throw new Error(`deploy D ${r.transaction_hash} ${rc.execution_status} ${rc.revert_reason ?? ""}`);
  state.deployD = r.transaction_hash; save();
  await sleep(2000);
}
if ((await classAt(D)) !== BigInt(DORMANT)) throw new Error(`D runs ${await classAt(D)}, not the dormant class`);
if ((await balance(D)) < 10n * 10n ** 18n) { state.fundD = must(await send(deployerAcc, transferCall(D, 20n * 10n ** 18n), 10000000n), "SUCCEEDED"); save(); }
const registered = async (a) => BigInt((await provider.callContract({ contractAddress: a, entrypoint: "is_falcon_registered", calldata: [] }, "latest"))[0]) === 1n;
if (!(await registered(D))) {
  const msg = hash.computePoseidonHashOnElements([enc("starknet-pq-dormant-activate-v1"), constants.StarknetChainId.SN_SEPOLIA, D, keysD.ecdsaPublicKey, ...keysD.falconFelts]);
  const proof = hybridSignature(msg, keysD);
  const calldata = [num.toHex(keysD.falconFelts.length), ...keysD.falconFelts, F1024, "0x0", num.toHex(proof.length), ...proof];
  console.log("activating D (sent by the deployer)");
  state.activateD = must(await send(deployerAcc, [{ contractAddress: D, entrypoint: "activate", calldata }], 400000000n, 20000n), "SUCCEEDED");
  save();
  await sleep(2000);
}
if (!state.t4) {
  console.log("4. dormant -> V2.1, must succeed");
  const hybridD = new Account({ provider, address: D, signer: new HybridSigner(keysD, { selfCalls: "owner" }) });
  state.t4 = must(await send(hybridD, [{ contractAddress: D, entrypoint: "upgrade", calldata: [V21] }], 250000000n), "SUCCEEDED");
  save();
}
if ((await classAt(D)) !== BigInt(V21) || !(await registered(D))) throw new Error("D is not a registered testnet-v2.1 V2 account");

const receipt = async (r) => {
  if (!r) return null;
  const tx = typeof r === "string" ? r : r.tx;
  const rc = await provider.getTransactionReceipt(tx);
  return { tx, status: rc.execution_status, revert_reason: rc.revert_reason ?? null, l2_gas: Number(rc.execution_resources?.l2_gas ?? 0), fee_fri: BigInt(rc.actual_fee.amount).toString() };
};
const out = {
  description: "testnet-v2.1 upgrade guard on Sepolia (signer/v21_guard_sepolia.mjs); transaction hashes and receipts only",
  classes: { V21, DORMANT, F1024, V1, OLD_V2 },
  account_a: A, dormant_account: D,
  setup: { fundA: await receipt(state.fundA), deployA: await receipt(state.deployA), migrateA: await receipt(state.migrateA), deployD: await receipt(state.deployD), fundD: await receipt(state.fundD), activateD: await receipt(state.activateD) },
  checks: {
    "1 V2.1 (57 felts) -> testnet-v1 class": await receipt(state.t1),
    "2 V2.1 -> testnet-v2 V2": await receipt(state.t2),
    "3 V2.1 -> V2.1": await receipt(state.t3),
    "4 dormant -> V2.1": await receipt(state.t4),
  },
  deployer_spent_strk: Number(BigInt(state.deployerStart) - (await balance(deployerAddress))) / 1e18,
};
writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log("wrote", OUT);
