# Security

Experimental, not yet audited, Sepolia only. Do not hold real funds in accounts that run these
classes. The known risks are in the README: [Threat model](README.md#threat-model) and
[Security notes](README.md#security-notes). The full threat model is in
[`contracts/docs/threat-model.md`](contracts/docs/threat-model.md), and the invariants with the
tests that check each one in [`contracts/docs/invariants.md`](contracts/docs/invariants.md).

## Reporting a vulnerability

Please report privately, not in a public issue:

- GitHub: the repository's **Security** tab, "Report a vulnerability" (private advisory), or
- Telegram [@oxjuno](https://t.me/oxjuno).

You will get an answer within three days. Fixes are credited in the commit and the README unless
you ask otherwise. There is no bounty: nothing here is deployed on mainnet.

## Review history

| Date | Who | Scope | Result |
| --- | --- | --- | --- |
| 2026-10-27 | Carlos ([Zealynx](https://zealynx.io)), [forum](https://community.starknet.io/t/116448/2) | `HybridMigratableAccount` at `1345ece` | Two findings: key rotation without a possession proof, verifier switch without a validity check. Both fixed in `5a1269f`, retested on Sepolia. |
| 2026-11-16 | maintainer, while merging the `testnet-v1` work | `set_verifier_class_hash` with the guard tests | A candidate verifier runs in the account's storage, so it could rewrite a key or the pointer while passing the signature check. The switch now re-reads both keys and the pointer (`4832ddd`). |
| 2026-12-07 | [cloudtrain16](https://github.com/cloudtrain16), private advisories | `signer/pq_keys.mjs` and `signer/pq_account_kit.mjs` at `b92ee9c` | Two low findings: an account index given as text (`"01"`) gave the ECDSA key of index 1 with a different Falcon key, and `inspectAccount` read a failed settings call as the permissive default. Fixed in `ab17186` and `a0748ba`, tests in CI (`6fd73a0`). |

## Scope proposed for an independent review

**In scope**

| Component | File | Size |
| --- | --- | --- |
| Migratable account: the three migration paths, the key-possession proof, key rotation, the verifier switch and its state check, `__validate__`, `__execute__`, `is_valid_signature`, `upgrade` | `contracts/src/migratable.cairo` | 456 lines |
| Guarded verifier switch for accounts on earlier classes | `contracts/src/guard.cairo` | 75 lines |
| Hybrid check: how the ECDSA and Falcon-512 results combine, and the verifier entry points (not the Falcon arithmetic) | `contracts/src/hybrid.cairo` | 560 lines |
| Wallet kit: account classification, the refusal rules, the calls it builds, the verifier allow list | `signer/pq_account_kit.mjs` | 687 lines |
| Key derivation profiles | `signer/pq_keys.mjs` | 84 lines |

Assets, actors, trust boundaries and the code that answers each threat in this scope:
[threat model](contracts/docs/threat-model.md). What the three contracts must keep true, and the
test for each: [invariants](contracts/docs/invariants.md).

**Out of scope here**, each needing its own review: the Falcon-512 verifier arithmetic
(OpenZeppelin cairo-pq-verifiers, pinned at `bece5c07`) and the Provably Fast patches; the browser
demo page; `recovery/` (research code).

Static analysis results, test coverage and the two release builds of these files (Scarb 2.18.0
for `testnet-v1` as declared, Scarb 2.22.0 for any new declaration):
[`contracts/docs/audit-prep.md`](contracts/docs/audit-prep.md).

**Questions the review should answer**

1. Can any migration path leave an account with keys its owner cannot sign with, or without a
   working signature check between `upgrade` and `migrate`?
2. After the class is replaced, can storage left by an Argent, Braavos or OpenZeppelin account
   collide with what this class reads or writes?
3. Can anyone other than the account itself trigger a rotation, a verifier switch or an upgrade?
4. The proofs commit to the keys and a domain string, not to the account address or chain. Can
   replaying a proof elsewhere ever hurt the owner?
5. Can a verifier class, running by library call in the account's storage, change state in a way
   the account does not detect?
6. Can `inspectAccount` report an account as migratable when the migration would fail or drop a
   protection without listing it?

### Freezing the scope

No commit is frozen yet; the tag is made once a reviewer is chosen, on a commit agreed with them.

- Candidate commit: on `main`, every required CI check green, the static analysis workflow green,
  and no open pull request that touches a file in scope.
- Tag: `review-<reviewer>-<YYYY-MM-DD>` (for example `review-examplefirm-2027-01-15`), annotated, on
  that commit. The tag message lists each file in scope with its line count and SHA-256, the
  Scarb version, and the class hash of every class built from the scope with that toolchain.
- Build under review: named in the tag message. The recommendation in `audit-prep.md` section 3 is
  the Scarb 2.22.0 build, declared on Sepolia and run through the migration and switch checks
  first.
- Changes after the tag: none to a file in scope while the review runs. A fix found by the review
  goes to a branch named after the finding, and the reviewer confirms it before merge. Any other
  change to a file in scope, or a different toolchain, means a new tag and asking the reviewer
  whether the scope still holds.
- Out of the freeze: documentation, scripts outside the scope and tests may change; the tag
  message says which test count the review started from.

Files in scope at `main` `e1ec601` (2026-12-12), for comparison when the tag is made:

| File | Lines | SHA-256 |
| --- | ---: | --- |
| `contracts/src/migratable.cairo` | 456 | `f473a683db702c8876716145e93b0091d68a8167cbba64478c6ff601f509785e` |
| `contracts/src/guard.cairo` | 75 | `f5deec4c87f26d24d9aba84baa1f4acc999ba791f156aed6b37ed4b712013864` |
| `contracts/src/hybrid.cairo` | 560 | `6b6d19a3efc1639c2945328fe8b2e56ec5cc42ebb43d1fc29252b2a0426dc5cd` |
| `signer/pq_account_kit.mjs` | 687 | `127bace98ac6ee66816eb95e5d56ff86e74f11e177c2fe9f45a8346463d2d36e` |
| `signer/pq_keys.mjs` | 84 | `ef9b7b99f0b76adf121547bcea218511f10ad3a4bebb368883ea15afa2321408` |
