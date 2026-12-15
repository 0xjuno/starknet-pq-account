// Declare a release's classes on Sepolia from contracts/target/dev, one transaction each. TESTNET ONLY.
//   PQ_KEYS_DIR=<keys dir> node declare_release.mjs --release testnet-v1.1 [--only A,B] [--skip C]
//     [--max-l2-price-gfri 25] [--max-total-strk 400] [--min-balance-strk 1300] [--dry-run]
// Before sending, each built artifact must match the manifest (class hash, compiled class hash,
// Sierra and CASM SHA-256), so only the bytes the manifest pins get declared. A class already
// declared is recorded, not sent again. It stops without sending when the latest block's L2 gas
// price is above --max-l2-price-gfri, when the fees so far plus the next fee bound would pass
// --max-total-strk, or when the deployer's balance minus that bound would fall below
// --min-balance-strk. Receipts go to .keys/declare-<release>-state.json (resumable) and to the
// "declares" section of release/<release>-evidence.json; release_manifest.mjs keeps the transaction hashes.
import { Account, RpcProvider, config, hash } from "starknet";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { KEYS, RPC, TARGET } from "./config.mjs";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const RELEASE = opt("--release");
if (!RELEASE) { console.error("usage: declare_release.mjs --release NAME [--only A,B] [--skip C] [--max-l2-price-gfri N] [--max-total-strk N] [--min-balance-strk N] [--dry-run]"); process.exit(2); }
const DRY = args.includes("--dry-run");
const ONLY = opt("--only")?.split(",");
const SKIP = opt("--skip")?.split(",") ?? [];
const MAX_PRICE = opt("--max-l2-price-gfri") ? BigInt(opt("--max-l2-price-gfri")) * 10n ** 9n : null;
const STRK_UNIT = 10n ** 18n;
const MAX_TOTAL = BigInt(opt("--max-total-strk") ?? "400") * STRK_UNIT;
const MIN_BALANCE = BigInt(opt("--min-balance-strk") ?? "0") * STRK_UNIT;
const REPO = resolve(TARGET, "../../..");
const MANIFEST = resolve(REPO, `release/${RELEASE}.json`);
const EVIDENCE = resolve(REPO, `release/${RELEASE}-evidence.json`);
const STATE_FILE = `${KEYS}/declare-${RELEASE}-state.json`;
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const strk = (fri) => (Number(fri) / 1e18).toFixed(4);

const m = JSON.parse(readFileSync(MANIFEST, "utf8"));
if (m.network !== "SN_SEPOLIA") throw new Error(`${MANIFEST} is not a Sepolia release`);
const provider = new RpcProvider({ nodeUrl: RPC });
const chainId = await provider.getChainId();
if (BigInt(chainId) !== BigInt("0x534e5f5345504f4c4941")) throw new Error(`RPC is on ${chainId}, not SN_SEPOLIA`);
const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : { release: RELEASE, declares: {} };
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

async function retry(fn, tries = 6) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const msg = String(e?.message || e);
      if (i + 1 >= tries || !/429|rate|limit|too many|fetch failed|ECONNRESET|timeout|503|502/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
}
const sha256 = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const same = (a, b) => a != null && b != null && BigInt(a) === BigInt(b);
async function balance(a) { return BigInt((await retry(() => provider.callContract({ contractAddress: STRK, entrypoint: "balance_of", calldata: [a] })))[0]); }
async function declared(h) { try { await retry(() => provider.getClassByHash(h)); return true; } catch (e) { if (/not found|28|Class hash not found/i.test(String(e?.message))) return false; throw e; } }

const deployer = JSON.parse(readFileSync(`${KEYS}/deployer-ecdsa.json`, "utf8"));
const deployerAddress = readFileSync(`${KEYS}/deployer-address.txt`, "utf8").trim();
const acc = new Account({ provider, address: deployerAddress, signer: deployer.privateKey });
// A smaller margin than starknet.js's default 50% on amount and price: the account must hold the
// whole bound, and a verifier class bound is on the order of 100+ STRK (pf04_sepolia.mjs).
const margin = { max_amount: 10, max_price_per_unit: 25 };
config.set("resourceBoundsOverhead", { l1_gas: margin, l2_gas: margin, l1_data_gas: margin });

state.deployerStart ??= (await balance(deployerAddress)).toString(); save();
const spent = () => Object.values(state.declares).reduce((s, d) => s + BigInt(d.fee_fri ?? 0), 0n);

for (const [name, c] of Object.entries(m.classes)) {
  if (!c.declarable || (ONLY && !ONLY.includes(name)) || SKIP.includes(name)) continue;
  const sierraPath = resolve(TARGET, `pq_hybrid_${name}.contract_class.json`);
  const casmPath = resolve(TARGET, `pq_hybrid_${name}.compiled_contract_class.json`);
  const contract = JSON.parse(readFileSync(sierraPath, "utf8"));
  const casm = JSON.parse(readFileSync(casmPath, "utf8"));
  const built = {
    class_hash: hash.computeContractClassHash(contract),
    compiled_class_hash: hash.computeCompiledClassHashBlake(casm),
    sierra_sha256: sha256(sierraPath),
    casm_sha256: sha256(casmPath),
  };
  for (const f of ["class_hash", "compiled_class_hash"]) if (!same(built[f], c[f])) throw new Error(`${name}: built ${f} ${built[f]} != manifest ${c[f]}; not sending`);
  for (const f of ["sierra_sha256", "casm_sha256"]) if (built[f] !== c[f]) throw new Error(`${name}: built ${f} differs from the manifest; not sending`);
  if (state.declares[name]?.status === "SUCCEEDED") { console.log(`${name}: declared earlier by ${state.declares[name].tx}`); continue; }
  if (await declared(c.class_hash)) { console.log(`${name}: ${c.class_hash} is already declared on Sepolia (not by this run); nothing sent`); continue; }

  const blk = await retry(() => provider.getBlockWithTxHashes("latest"));
  const price = BigInt(blk.l2_gas_price.price_in_fri);
  console.log(`${name}: latest block ${blk.block_number}, L2 gas price ${Number(price) / 1e9} Gfri`);
  if (MAX_PRICE !== null && price > MAX_PRICE) { console.log(`  L2 gas price above ${Number(MAX_PRICE) / 1e9} Gfri: not sending ${name}`); continue; }
  const est = await retry(() => acc.estimateDeclareFee({ contract, casm }, { skipValidate: false }));
  const bound = BigInt(est.overall_fee);
  const bal = await balance(deployerAddress);
  console.log(`  fee bound ${strk(bound)} STRK, spent so far ${strk(spent())}, deployer ${strk(bal)}`);
  if (spent() + bound > MAX_TOTAL) { console.log(`  stop: spent + bound above --max-total-strk ${strk(MAX_TOTAL)}`); break; }
  if (bal - bound < MIN_BALANCE) { console.log(`  stop: deployer would fall below --min-balance-strk ${strk(MIN_BALANCE)}`); break; }
  if (DRY) continue;
  // Sepolia evicts zero-tip transactions from the mempool, and on 2026-12-12 also evicted a declare
  // with the 0.1 Gfri tip recent blocks paid: use twice that tip, at least 1 Gfri.
  const { recommendedTip } = await retry(() => provider.getEstimateTip("latest", { maxBlocks: 5 }));
  const tip = recommendedTip * 2n > 10n ** 9n ? recommendedTip * 2n : 10n ** 9n;
  const d = await acc.declare({ contract, casm }, { tip, resourceBounds: est.resourceBounds });
  state.declares[name] = { tx: d.transaction_hash, class_hash: c.class_hash, status: "SENT" }; save();
  console.log(`  sent ${d.transaction_hash} (tip ${Number(tip) / 1e9} Gfri)`);
  let rc;
  try {
    rc = await retry(() => provider.waitForTransaction(d.transaction_hash, { retryInterval: 5000 }));
  } catch (e) {
    // An evicted transaction used no nonce and no fee; a rerun sends the class again.
    state.declares[name] = { ...state.declares[name], status: "NOT_INCLUDED", error: String(e?.message || e).split("\n")[0] }; save();
    console.log(`  not included: ${state.declares[name].error}; rerun to send it again`);
    break;
  }
  const b = await retry(() => provider.getBlockWithTxHashes(rc.block_number));
  state.declares[name] = {
    tx: d.transaction_hash, class_hash: c.class_hash, compiled_class_hash: c.compiled_class_hash,
    status: rc.execution_status, block: rc.block_number, timestamp: b.timestamp,
    l2_gas: Number(rc.execution_resources.l2_gas), l1_data_gas: Number(rc.execution_resources.l1_data_gas),
    fee_fri: BigInt(rc.actual_fee.amount).toString(), l2_gas_price_fri: BigInt(b.l2_gas_price.price_in_fri).toString(),
    tip: tip.toString(),
  };
  save();
  console.log(`  ${rc.execution_status} block ${rc.block_number}, L2 gas ${rc.execution_resources.l2_gas}, fee ${strk(rc.actual_fee.amount)} STRK`);
  if (rc.execution_status !== "SUCCEEDED") break;
}

state.deployerEnd = (await balance(deployerAddress)).toString(); save();
console.log(`declare fees this release ${strk(spent())} STRK; deployer ${strk(state.deployerStart)} -> ${strk(state.deployerEnd)}`);
if (!DRY) {
  const ev = existsSync(EVIDENCE) ? JSON.parse(readFileSync(EVIDENCE, "utf8")) : { description: `${RELEASE} on Sepolia; transaction hashes and receipts only` };
  ev.declares = Object.fromEntries(Object.entries(state.declares).filter(([, d]) => d.status === "SUCCEEDED"));
  ev.declare_fees_strk = Number(spent()) / 1e18;
  writeFileSync(EVIDENCE, JSON.stringify(ev, null, 2) + "\n");
  console.log(`wrote ${EVIDENCE}`);
}
