// Builds docs/coverage/data/history.json, the one file the coverage board (docs/coverage/index.html)
// reads, from the aggregate JSON files under signer/survey:
//   btc-staking-coverage-<date>.json  -> "btc" series (share of delegated BTC in migratable accounts)
//   mainnet-summary-<date>.json       -> "senders" series (share of recent mainnet senders)
//
//   node scripts/coverage_data.mjs           # write docs/coverage/data/history.json
//   node scripts/coverage_data.mjs --check   # exit 1 if that file is not what this builds
//
// Every number on the board comes from those files; nothing is typed into the page.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SURVEY = resolve(REPO, "signer/survey");
const OUT = resolve(REPO, "docs/coverage/data/history.json");
const pctNum = (s) => Number(String(s).replace("%", ""));
const files = readdirSync(SURVEY).sort();
const load = (f) => JSON.parse(readFileSync(resolve(SURVEY, f), "utf8"));

const btc = files.filter((f) => /^btc-staking-coverage-\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => {
  const s = load(f);
  return {
    date: f.slice(21, 31), takenAt: s.takenAt, file: `signer/survey/${f}`,
    share: pctNum(s.migratableShare), migratableBtc: s.migratableBtc, stakedBtc: s.stakedBtcInPools,
    pools: s.pools, delegatorAccounts: s.delegatorAccounts, migratableAccounts: s.migratableAccounts, positions: s.positions,
    blockAtScan: s.blockAtScan ?? null, byToken: s.btcByToken, byKind: s.btcByAccountKind, notMigratable: s.btcNotMigratableByReason,
  };
});
const senders = files.filter((f) => /^mainnet-summary-\d{4}-\d{2}-\d{2}\.json$/.test(f)).map((f) => {
  const s = load(f);
  return {
    date: f.slice(16, 26), takenAt: s.takenAt, file: `signer/survey/${f}`,
    method: s.method || "consecutive-walk", definition: s.definition || null,
    share: pctNum(s.migratableShare), migratable: s.migratable, inspected: s.uniqueSenders, invokeTxs: s.invokeTxs,
    txShare: pctNum(s.migratableTxShare), blocks: s.blocks, hours: s.hours,
    windowHours: s.windowHours ?? null, window: s.window ?? null, sampledBlocks: s.sampledBlocks ?? null, senderCap: s.senderCap ?? null,
    inspectErrors: s.inspectErrors ?? null, byKind: s.byKind, notMigratable: Object.fromEntries(Object.entries(s.notMigratableReasons).filter(([k]) => k !== "(migratable)")),
  };
});
const history = { generatedFrom: "signer/survey", btc, senders };
const text = JSON.stringify(history, null, 2) + "\n";

if (process.argv.includes("--check")) {
  let current = "";
  try { current = readFileSync(OUT, "utf8"); } catch {}
  if (current !== text) { console.error("docs/coverage/data/history.json is out of date: run node scripts/coverage_data.mjs"); process.exit(1); }
  console.log(`docs/coverage/data/history.json matches signer/survey (${btc.length} BTC points, ${senders.length} sender points)`);
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, text);
  console.log(`wrote ${OUT} (${btc.length} BTC points, ${senders.length} sender points)`);
}
