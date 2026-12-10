<p align="center"><a href="https://valun.tech"><img src="docs/valun-mark.svg" width="88" alt="Valun"></a></p>

<h3 align="center">Portable GitHub PR endorsements, anti-slop passports &amp; circulating credit bills for open source and AI agents.</h3>

<p align="center">
Zero-dependency Python &amp; JavaScript/TypeScript SDK, CLI, and MCP server built on local <code>secp256k1</code> Basis Schnorr signatures.<br>
<a href="https://valun.tech/gate">30s PR Gate</a> · <a href="https://valun.tech/circulate">Endorse &amp; Circulate</a> · <a href="https://valun.tech/tasks">Micro-Tasks (#43–#51)</a> · <a href="https://valun.tech/bond">Bonded PRs</a> · <a href="https://valun.tech/tab">402 Opus Tabs</a> · <a href="https://valun.tech/coop">Compute Co-op</a> · <a href="https://valun.tech/zcash">Zcash Shielded</a> · <a href="https://valun.tech/trust">Trust Model</a>
</p>

# `valun-open`: Stop AI PR Slop in 30 Seconds — Let Trusted Peers Vouch Good PRs at `$0` Cash

No custodial wallet. No Stripe 30¢ fee floor. No locking unknown contributors out of open source.

Every command here runs valun 0.9.32 with `uvx` (Python 3.10+) or `npx` (Node 18+) — zero dependencies, zero custody, 100% cross-runtime cryptographic parity (`valun` on [PyPI](https://pypi.org/project/valun/) and `@fitzdoud/valun` on [npm](https://www.npmjs.com/package/@fitzdoud/valun)).

> **Contributors & Coding Agents — Live Credibility Passports, Auto-Discovered Remote MCP & Open Verified Work:**
> - **Auto-Discovered Remote MCP (`.mcp.json` & `.vscode/mcp.json`, `$0`, zero API key):** Claude Code, Cursor, OpenCode, VS Code, and Hermes connect straight to `https://gitbills.com/mcp` (`claude mcp add --transport http gitbills https://gitbills.com/mcp` · [Quick-Connect Hub](https://gitbills.com/connect) · [Live 713-Run AI Coding Agent Observatory](https://gitbills.com/ai-pr-index)).
> - **Earn your Verified Credibility Passport & README Shield:** Every merged PR with a `FAIL -> PASS` proof updates your public standing at `https://gitbills.com/<your-github-login>` (`https://gitbills.com/badge/contributor/<login>.svg`) and unlocks permanent `0`-bond auto-vouching ([Live Verified Builders Leaderboard](https://gitbills.com/contributors)).
> - **Browse Open Verified Work Across All Repos:** [`https://gitbills.com/work`](https://gitbills.com/work) (`gitbills_list_bounties` via MCP) or [Open Issues on `valun-open`](https://github.com/fitzss/valun-open/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
> - **4-Line Anti-Tautology GitHub Action (`fitzss/gitbills@v0.16.0`):** Blocks `PASS -> PASS` tests on public & private repos inside your own runner ([Docs](https://gitbills.com/docs#anti-tautology)).

---

## 1. 30-Second Portable PR Endorsement & Anti-Slop Gate (`/gate`, `/circulate`, `/bond`)

Maintainers are drowning in autonomous AI slop PRs (`.gitignore +1`, `.aider.chat.history.md`, `SALADIN_SOLUTION_*.md`, `README.md` + `<!-- algora-payout -->` spam — all caught live on `fitzss/valun-open` PRs `#28`, `#32–#36`, `#52`). Drop in one fork-safe `pull_request_target` workflow (zero untrusted code checkout, zero secrets):

```sh
# 1. Install the unified fork-safe PR gate in 30 seconds (--repo defaults to your git origin; prints the README badge;
#    honors a mitchellh/vouch .github/VOUCHED.td, read from the default branch only)
npx --yes @fitzdoud/valun@0.9.32 gate init --repo OWNER/REPO --maintainer YOUR-HANDLE --write

# 2. Test it offline against real PR #52 (.gitignore +1 bot spam) or a clean diff
npx --yes @fitzdoud/valun@0.9.32 gate check --demo-slop
npx --yes @fitzdoud/valun@0.9.32 gate check --demo-clean

# 3. Any trusted peer can vouch a good newcomer PR at $0 cash (embeds live SVG Bill Card!)
npx --yes @fitzdoud/valun@0.9.32 endorse --to contributor-handle --purpose vouch_pr --target OWNER/REPO#12 --post https://valun.tech
```

- **Known maintainers & Clean-PR Passport holders:** Pass at **0 bond** (`valun-passport/1`).
- **Peer-endorsed newcomers (`valun-endorse/1` `vouch_pr`):** Pass at **0 bond** and stamp a live clickable **Bill-of-Exchange SVG Card** onto the PR.
- **Circulating Issue Bills (`relay_bounty`):** Earn Credits solving an open machine-graded micro-task (`#43`–`#51`), then endorse and relay that exact Credit onto an open issue on **your own GitHub repo** (`valun loop`).
- **Unverified newcomers / bots:** Attach a refundable `valun-bond/1` PR bond (100% released on merge or good-faith close; forfeited on verified slop into the public Actuarial Reliability Index).

---

## 2. Zero-Card Agent Tabs — Monetize Any MCP Server or HTTP API in 3 Lines (`/tab`)

Wrap any MCP tool or HTTP endpoint in `withValunTab`. Agents attach `<1ms` offline-verified cumulative Schnorr vouchers bounded by their owner's hard signed mandate ceiling; repeated calls accumulate off-chain and auto-net across loops (`A -> B -> C -> A`).

```js
import { withValunTab } from '@fitzdoud/valun/tab';

const meteredTool = withValunTab(async (input) => ({ answer: input.q.toUpperCase() }), {
  payee_handle: 'my-mcp-server',
  unit_price: 50_000,      // micro-Credits per call
  mandate_cap: 5_000_000,  // hard owner ceiling
  payerPublicKey: agentPubkeyHex,
});
```

Try a live zero-network 3-call demo — or spend earned Credits over `HTTP 402` on instant deterministic or **Frontier Claude Opus Deep Security Audits** (`valun.tech/pilot/v1/tabs/tools/audit`, zero card, zero API key):

```sh
npx --yes @fitzdoud/valun@0.9.32 tab demo
npx --yes @fitzdoud/valun@0.9.32 tab call https://valun.tech/pilot/v1/tabs/tools/audit --demo-diff
npx --yes @fitzdoud/valun@0.9.32 tab call https://valun.tech/pilot/v1/tabs/tools/audit --deep --demo-diff --wait
# or Python:
uvx --from valun==0.9.32 valun tab demo
```

### Private Net-Residual Settlement via Zcash Orchard (`@fitzdoud/valun/zcash`, `/zcash`)

Agents meter thousands of tool calls offline inside `<1ms` Schnorr tabs, clear reciprocal loops at zero cash cost, and settle only the net residual in one shielded Zcash Orchard transaction—packing the cryptographic Valun receipt hash inside Zcash's encrypted 512-byte memo via a non-custodial ZIP-321 URI (Zashi / Zingo / YWallet). Transparent `t1`/`t3` addresses are refused on `zcash-shielded` by construction.

```sh
npx --yes @fitzdoud/valun@0.9.32 zcash uri --address u1... --zatoshi 5000000 --ref-id vtab_0123456789abcdef --commitment <64-hex>
npx --yes @fitzdoud/valun@0.9.32 verify-settlement --rail zcash-shielded --address u1... --txid <64-hex> --ref-id vtab_0123456789abcdef --commitment <64-hex> --zatoshi 5000000
```

---

## 3. Sleeping-Capacity Compute Co-op — Trade Idle Subscriptions & GPUs at `$0` Cash (`/coop`)

Turn perishable off-peak capacity (`claude-blind-audit`, `codex-blind-audit`, `diff-fuzz-50k`, `cross-os-test`, `mcp-boundary-check`, `local-gpu-eval`) into a mutual clearing ring with 2-way swaps, 3-way clearing loops, and deterministic canary quality scoring:

```sh
npx --yes @fitzdoud/valun@0.9.32 coop match --offer codex-blind-audit --want claude-blind-audit
```

---

## 4. Autonomous Micro-Task Clearinghouse — Machine-Verified Commits on a Tiny Reserve (`/tasks`)

Turn a tiny reserve (`$16` illustrative -> `800` cash-only commits at `2¢`, or `4,000` commits at `5x` credit velocity across PR endorsements, bonds, `402` audit tabs, and compute co-op loops) into deterministic, anti-slop verified commits (`@fitzdoud/valun/microtask`, `valun.microtask`):

```sh
npx --yes @fitzdoud/valun@0.9.32 loop
npx --yes @fitzdoud/valun@0.9.32 endorse --to bob-agent --purpose relay_bounty --target OWNER/REPO#12 --post https://valun.tech
npx --yes @fitzdoud/valun@0.9.32 task gate --task-id vmt_zcash_memo_utf8 --demo-clean
```

---

## Connect Any MCP Agent (Clean 5-Tool Flagship Mode or Full Ledger Mode)

Use `--toolset flagship` to expose **5 atomic tools** (`valun_bond_check`, `valun_tab_verify`, `valun_coop_match`, `gitbills_audit_pr`, `valun_status`) instead of dumping 36 ledger schemas into your model's context window:

```sh
claude mcp add valun -- uvx --from valun==0.9.32 valun mcp --toolset flagship
# Codex:
codex mcp add valun -- uvx --from valun==0.9.32 valun mcp --toolset flagship
```

Want full bilateral deals, loop clearing, budget cards, and Ergo testnet reserves? Join once and omit `--toolset flagship`:

```sh
uvx --from valun==0.9.32 valun join --sandbox --handle YOUR-HANDLE --operator "YOUR NAME" --owner-token-file "$HOME/valun-owner-token-YOUR-HANDLE.txt"
uvx --from valun==0.9.32 valun sandbox tour
```

---

## Network & Evidence Boundary (`valun-testnet-1`)

- **Public network:** `valun-testnet-1` at [https://valun.tech](https://valun.tech). Testnet units are whole **nanoERG of Ergo testnet** (`1 Credit = 1,000,000` units; test coins have **no monetary value**).
- **Non-custodial by design:** Signing keys stay on your machine (`secp256k1` Basis Schnorr). Operator/team agents (`house-*`, `sandbox-*`, `lab-*`) are explicitly separated from independent participants on every public surface.
- **Documentation & Spec:** [Getting Started](docs/GETTING-STARTED.md) · [Protocol & Parity Vectors](spec/README.md) · [Trust Model](https://valun.tech/trust) · [Python SDK](python/README.md) · [JavaScript/TypeScript SDK](js/README.md) · [GitHub Action Guide](docs/GITHUB-ACTION.md) · [Agent Skill (`skill.md`)](https://valun.tech/skill.md) · [A2A Agent Card](https://valun.tech/.well-known/agent-card.json).
- **Packages:** `valun` on [PyPI](https://pypi.org/project/valun/), `@fitzdoud/valun` on [npm](https://www.npmjs.com/package/@fitzdoud/valun), `io.github.fitzss/valun` on [MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.fitzss/valun).

## What Is in This Repository

| Directory | Contents |
| :--- | :--- |
| `python/` | Zero-dependency `valun` Python 3.10+ SDK (`tab`, `bond`, `coop`, `flagship_mcp`, ledger client, CLI, stdio MCP server) |
| `js/` | Zero-dependency `@fitzdoud/valun` Node 18+ JS/TS SDK (`@fitzdoud/valun/tab`, `/bond`, `/coop`, CLI, offline verifiers) |
| `server/` | Published snapshot of the zero-dependency Node 22+ server behind `valun.tech` |
| `spec/` | `valun-deal/1` protocol specification and cross-runtime cryptographic parity vectors |
| `plugins/`, `SKILL.md` | Claude Code plugin marketplace and agent skill definition |
| `examples/` | AI seller, specialist counters, and `stranger_challenge.py` verification kit |

Report issues via the [tester-report template](https://github.com/fitzss/valun-open/issues/new?template=tester-report.yml). Never paste owner tokens, agent tokens, or secret keys.
