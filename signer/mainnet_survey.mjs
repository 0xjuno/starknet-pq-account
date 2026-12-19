// Read-only mainnet survey: of the accounts that recently sent transactions, how many could this
// kit migrate today? Collects unique INVOKE senders, runs inspectAccount on each, and prints and
// saves aggregate counts only (no key material is involved).
//
//   node mainnet_survey.mjs --hours 24 [--blocks 2000] [--cap 400]
//     Fixed window: the 24 hours that end at the latest block. The window is sampled at --blocks
//     evenly spaced blocks (2000 is one block in every 25 or 26, about every 43 seconds, close to
//     the 1,954 consecutive blocks of the 2026-11-16 sample); senders are collected from every
//     sampled block, then at most --cap of them are inspected, picked at an even stride over the
//     senders in order of first appearance, so the inspected set spans the whole window. This is
//     the definition the weekly coverage board uses (docs/coverage). Fewer sample blocks catch
//     fewer one-time senders and lean further toward frequent senders (bots): a 288-block pass on
//     2026-11-21 saw 191 senders, 74.3% migratable.
//   node mainnet_survey.mjs [unique_senders=400]
//     Older definition: walk back from the latest block over consecutive blocks until that many
//     unique senders are seen (the 2026-10-19 and 2026-11-16 samples, under one hour each).
//   node mainnet_survey.mjs --from <saved survey json> [--errors-only]
//     Re-inspect the same senders (the per-account file under KEYS). With --errors-only, keep the
//     rows that were classified and inspect only those that failed with an RPC error; the result
//     replaces that date's aggregate instead of getting a "-reinspect" stamp.
import { RpcProvider } from "starknet";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { inspectAccount } from "./pq_account_kit.mjs";
import { KEYS, SURVEY_DIR } from "./config.mjs";

const RPC = process.env.PQ_MAINNET_RPC || "https://api.zan.top/public/starknet-mainnet/rpc/v0_10";
// Classes on which wallet_migrate_demo.mjs deployed fresh test accounts on Sepolia and migrated them.
const SEPOLIA_TESTED = new Set([
  "0x1a736d6ed154502257f02b1ccdf4d9d1089f80811cd6acad48e6b6a9d1f2003", // Argent 0.3.0
  "0x29927c8af6bccf3f6fda035981e765a7bdbf18a2dc0d630494f8758aa908e2b", // Argent 0.3.1
  "0x36078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f", // Argent 0.4.0
  "0x73414441639dcd11d1846f287650a00c60c416b9d3ba45d31c651672125b2c2", // Argent 0.5.0
  "0x816dd0297efc55dc1e7559020a3a825e81ef734b558f03c83325d4da7e6253", // Braavos 1.0.0
  "0x2c8c7e6fbcfb3e8e15a46648e8914c6aa1fc506fc1e7fb3d1e19630716174bc", // Braavos 1.1.0
  "0x3957f9f5a1cbfe918cedc2015c85200ca51a5f7506ecb6de98a5207b759bf8a", // Braavos 1.2.0
  "0x5b4b537eaa2399e3aa99c4e2e0208ebd6c71bc1467938cd52c798c601e43564", // OpenZeppelin
  "0xe2eb8f5672af4e6a4e8a8f1b44989685e668489b0a25437733756c5a34a1d6", // OpenZeppelin
  "0x663fc01a0dbe1bacc4cd2a4c856eb9784b255a20988aa33d4d52b6fc20bd024", // Xverse (ArgentAccountXverse)
  "0x1c0bb51e2ce73dc007601a1e7725453627254016c28f118251a71bbb0507fcb", // OKX (OkxAccount)
].map((h) => BigInt(h)));
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const FROM = args[0] === "--from" ? JSON.parse(readFileSync(args[1], "utf8")) : null;
const ERRORS_ONLY = Boolean(FROM) && args.includes("--errors-only");
const HOURS = args.includes("--hours") ? Number(opt("--hours")) : 0;
const SAMPLE_BLOCKS = Number(opt("--blocks", 2000));
const CAP = Number(opt("--cap", 400));
const TARGET = FROM || HOURS ? 0 : Number(args[0] || 400);
if (!(HOURS >= 0) || !(SAMPLE_BLOCKS >= 2) || !(CAP >= 1)) throw new Error("bad --hours, --blocks or --cap");
const provider = new RpcProvider({ nodeUrl: RPC });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ts) => new Date(ts * 1000).toISOString();

// Public nodes throttle in several dialects (HTTP 429, "cu limit", zan.top's -32007 "method requested
// busy; too many requests per second"); all of them are worth waiting out.
const THROTTLED = /cu limit|429|rate|too fast|too many requests|busy|-32007|ECONNRESET|fetch failed|timeout/i;
async function retry(fn, tries = 8) {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const msg = e?.message || "";
      if (i + 1 >= tries || !THROTTLED.test(msg)) throw e;
      await sleep(2000 * (i + 1));
    }
  }
}
// First block in [lo, hi] whose timestamp is at or after ts (hi's timestamp must be).
async function firstBlockAtOrAfter(ts, lo, hi) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const b = await retry(() => provider.getBlockWithTxHashes(mid));
    if (b.timestamp >= ts) hi = mid; else lo = mid + 1;
    await sleep(100);
  }
  return lo;
}

const senders = new Map(FROM ? FROM.rows.map((r) => [r.address, r.txs]) : []); // address -> tx count
let latest = FROM ? FROM.summary.blocks[1] : await retry(() => provider.getBlockNumber());
let first = FROM ? FROM.summary.blocks[0] : latest, blocks = 0, windowInfo = null, sampleInfo = null;

if (HOURS) {
  // 1. the window: [first block with timestamp >= latest.timestamp - HOURS*3600, latest]
  const last = await retry(() => provider.getBlockWithTxHashes(latest));
  const probe = await retry(() => provider.getBlockWithTxHashes(latest - 1000));
  const secPerBlock = (last.timestamp - probe.timestamp) / 1000;
  const fromTs = last.timestamp - HOURS * 3600;
  let lo = Math.max(0, latest - Math.ceil((HOURS * 3600) / secPerBlock * 1.5));
  while (lo > 0 && (await retry(() => provider.getBlockWithTxHashes(lo))).timestamp >= fromTs) lo = Math.max(0, lo - 5000);
  first = await firstBlockAtOrAfter(fromTs, lo, latest);
  const firstBlock = await retry(() => provider.getBlockWithTxHashes(first));
  windowInfo = { fromBlock: first, toBlock: latest, fromTime: iso(firstBlock.timestamp), toTime: iso(last.timestamp), secondsPerBlock: Number(secPerBlock.toFixed(2)) };
  console.log(`window ${first}..${latest}: ${windowInfo.fromTime} .. ${windowInfo.toTime}`);

  // 2. evenly spaced sample blocks across the window; senders in order of first appearance
  const span = latest - first;
  const planned = [...new Set(Array.from({ length: SAMPLE_BLOCKS }, (_, i) => first + Math.round((i * span) / (SAMPLE_BLOCKS - 1))))];
  const failed = [];
  let invokeTxs = 0;
  for (const n of planned) {
    let b;
    try { b = await retry(() => provider.getBlockWithTxs(n)); } catch (e) { failed.push(n); console.log(`  block ${n} failed: ${(e?.message || "").slice(0, 80)}`); continue; }
    for (const tx of b.transactions) if (tx.type === "INVOKE" && tx.sender_address) { invokeTxs++; senders.set(tx.sender_address, (senders.get(tx.sender_address) || 0) + 1); }
    blocks++;
    if (blocks % 50 === 0) console.log(`  sampled ${blocks}/${planned.length} blocks, unique senders ${senders.size}`);
    await sleep(250);
  }
  sampleInfo = { planned: planned.length, read: blocks, failed: failed.length, failedBlocks: failed, blockStride: Number((span / (SAMPLE_BLOCKS - 1)).toFixed(1)), invokeTxs, uniqueSenders: senders.size };
  console.log(`sampled ${blocks} of ${planned.length} blocks, ${invokeTxs} INVOKE transactions, ${senders.size} unique senders`);

  // 3. at most CAP senders, at an even stride over first appearance
  if (senders.size > CAP) {
    const all = [...senders.entries()];
    const picked = Array.from({ length: CAP }, (_, i) => all[Math.floor((i * all.length) / CAP)]);
    senders.clear();
    for (const [a, t] of picked) senders.set(a, t);
  }
} else {
  // Older definition: consecutive blocks back from the latest until TARGET unique senders.
  let block = FROM ? first - 1 : latest;
  while (senders.size < TARGET) {
    const b = await retry(() => provider.getBlockWithTxs(block));
    for (const tx of b.transactions) if (tx.type === "INVOKE" && tx.sender_address) senders.set(tx.sender_address, (senders.get(tx.sender_address) || 0) + 1);
    blocks++; block--;
    await sleep(250);
  }
  if (!FROM) first = block + 1;
}
const [firstB, lastB] = await Promise.all([first, latest].map((n) => retry(() => provider.getBlockWithTxHashes(n))));
const hours = ((lastB.timestamp - firstB.timestamp) / 3600).toFixed(1);
console.log(`blocks ${first}..${latest} (${hours} h), inspecting ${senders.size} senders`);

const rows = ERRORS_ONLY ? FROM.rows.filter((r) => r.kind !== "error") : [];
const todo = ERRORS_ONLY ? FROM.rows.filter((r) => r.kind === "error").map((r) => [r.address, r.txs]) : [...senders];
if (ERRORS_ONLY) console.log(`keeping ${rows.length} classified rows, re-inspecting ${todo.length} that failed`);
let i = 0;
for (const [address, txs] of todo) {
  let info;
  try { info = await retry(() => inspectAccount(provider, address)); } catch (e) { info = { address, kind: "error", migratable: false, needs: [], reason: (e?.message || "").replace(/\s+/g, " ").slice(0, 160) }; }
  rows.push({ ...info, txs });
  if (++i % 50 === 0) console.log(`  inspected ${i}/${todo.length}`);
  await sleep(300);
}

const tally = (key) => rows.reduce((m, r) => ((m[key(r)] = (m[key(r)] || 0) + 1), m), {});
const pct = (n) => `${((100 * n) / rows.length).toFixed(1)}%`;
const migratable = rows.filter((r) => r.migratable);
const noExtra = migratable.filter((r) => r.needs.length === 0);
const tested = migratable.filter((r) => r.classHash && SEPOLIA_TESTED.has(BigInt(r.classHash)));
const txTotal = rows.reduce((s, r) => s + r.txs, 0);
// A re-inspection keeps the saved window and sample description; only the classification is new.
const carried = FROM ? Object.fromEntries(["method", "definition", "windowHours", "window", "sampledBlocks", "senderCap", "blocksRead", "takenAt"].filter((k) => k in FROM.summary).map((k) => [k, FROM.summary[k]])) : {};
const summary = {
  network: "starknet-mainnet", rpc: RPC,
  method: HOURS ? "window-sampled" : "consecutive-walk",
  definition: HOURS
    ? `Unique INVOKE senders in ${SAMPLE_BLOCKS} evenly spaced blocks of the ${HOURS} h window ending at the latest block; at most ${CAP} of them inspected, at an even stride over first appearance.`
    : `Unique INVOKE senders in consecutive blocks back from the latest block until ${TARGET || rows.length} were seen.`,
  blocks: [first, latest], hours: Number(hours),
  ...(windowInfo ? { windowHours: HOURS, window: windowInfo, sampledBlocks: sampleInfo, senderCap: CAP } : FROM ? {} : { blocksRead: blocks }),
  ...carried,
  uniqueSenders: rows.length, invokeTxs: txTotal,
  byKind: tally((r) => (r.version ? `${r.kind} ${r.version}` : r.kind)),
  notMigratableReasons: tally((r) => (r.migratable ? "(migratable)" : r.kind === "error" ? "inspect error (RPC)" : r.reason || r.kind)),
  inspectErrors: rows.filter((r) => r.kind === "error").length,
  migratable: migratable.length, migratableShare: pct(migratable.length),
  migratableWithoutExtraSignatures: noExtra.length, migratableWithoutExtraSignaturesShare: pct(noExtra.length),
  needsGuardian: migratable.length - noExtra.length,
  migratableOnSepoliaTestedClasses: tested.length, migratableOnSepoliaTestedClassesShare: pct(tested.length),
  migratableTxShare: `${((100 * migratable.reduce((s, r) => s + r.txs, 0)) / txTotal).toFixed(1)}%`,
  ...(FROM ? { reinspect: { from: args[1].replace(/\\/g, "/").split("/").pop(), errorsOnly: ERRORS_ONLY, reinspected: todo.length, at: new Date().toISOString() } } : {}),
  takenAt: FROM?.summary?.takenAt || new Date().toISOString(),
};
console.log(JSON.stringify(summary, null, 2));
// Per-account rows stay next to the (gitignored) keys; only the aggregate is published.
mkdirSync(SURVEY_DIR, { recursive: true });
mkdirSync(KEYS, { recursive: true });
const stamp = summary.takenAt.slice(0, 10) + (FROM && !ERRORS_ONLY ? "-reinspect" : "");
writeFileSync(`${KEYS}/mainnet-accounts-${stamp}.json`, JSON.stringify({ summary, rows }, null, 2));
writeFileSync(`${SURVEY_DIR}/mainnet-summary-${stamp}.json`, JSON.stringify(summary, null, 2));
console.log("aggregate saved under", SURVEY_DIR);
