#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {Client, PAYOUT_PAID_STATES} from './client.js';
import {FileStore} from './file-store.js';
import {
  buildRepoInitFiles, huntOpenBounties, gateDoctorReport, formatGateDoctorTerminal, GATE_DOCTOR_WORKFLOWS_MAX,
  GATE_DOCTOR_WORKFLOW_MAX_BYTES, GATE_DOCTOR_VOUCHED_TD_PATHS, GATE_DOCTOR_CODEOWNERS_PATHS, GATE_DOCTOR_CODEOWNERS_MAX_BYTES,
} from './gh.js';
import {BILL_ID_RE, billBodyOf, formatCredits, repoOk, verifyBill, verifyBillAward} from './presentment.js';
import {doctorRepository, reportJson} from './gh_doctor.js';
import {scoutRepository, reportJson as scoutReportJson} from './gh_scout.js';
import {runPatchAudit} from './harness.js';
import {toSarif, toJunitXml, toGithubAnnotations} from './audit_formats.js';
import {previewProbe} from './probe_preview.js';
import {analyzeStackXray, detectManifestKind, DEFAULT_XRAY_ORIGIN, MAX_MANIFEST_CHARS} from './stack_xray.js';
import {dispatchGitbillsMcpTool} from './gitbills_mcp.js';
import {generateSecret, publicKey} from './basis.js';
import {renderBondWorkflowYaml, evaluateBondGate} from './bond.js';
import {createTabChallenge, withValunTab, TabClient, signTabVoucher, encodeTabHeader, signClaimSpend, encodeClaimHeader, normalizePrRef, cleanTabAuditFocus, tabAuditRequestSha256} from './tab.js';
import {COOP_CAPABILITIES, OFF_PEAK_WINDOWS, matchCoopCycles} from './coop.js';
import {dispatchFlagshipMcpTool, fetchHousesScorecard, HousesScorecardError} from './flagship_mcp.js';
import {buildZcashZip321Uri, parseZcashZip321Uri, verifyZcashShieldedSettlement} from './zcash.js';
import {verifyBolt11Settlement, Bolt11Error} from './bolt11.js';
import {CURATED_VALUN_MICROTASKS, evaluateReputationTier, simulateMicrotaskEconomy, gradeMicrotaskSubmission, evaluateMicrotaskPrGate, renderMicrotaskGateWorkflow, buildRepoMicrotaskStarter} from './microtask.js';
import {signEndorsementHop, endorseHopDigest, signPrOutcome, prOutcomeDigest, HOUSES_DEFAULT_SERVER, housesServerOrigin, underwriterBadgeMarkdown, formatScorecardSummary} from './endorse.js';
import {evaluateUnifiedPrGate, renderUnifiedGateWorkflow, renderUnifiedGateActionWorkflow, gateReadmeBadgeMarkdown, cleanVouchFilePath, parseGitConfigOriginUrl, parseGithubRemoteUrl, gateActionReleasePin, gateActionReleaseOf, VOUCH_TD_MAX_BYTES} from './gate.js';
import {cleanGateOrigin} from './slop_gate.js';
import {checkDiffLocal, formatDiffCheckTerminal} from './security_scan.js';
import {triageGithubRepo, formatTriageTerminal, formatTriageMarkdown, TriageError, TRIAGE_MAX_LIMIT, triageDisplayText} from './triage.js';
import {
  evaluatePrPreflight, formatPreflightTerminal, renderClaudePreflightRule, cleanPreflightRepo, PreflightError,
  PREFLIGHT_MAX_DIFF_BYTES,
} from './preflight.js';
import {
  AgentsPolicyError, parseAgentsMdPolicy, evaluatePrAgainstAgentsPolicy, renderAgentsMdSnippet, summarizeDiffForAgentsPolicy,
  formatAgentsPolicyTerminal, agentsPolicyMarkdownLine, AGENTS_POLICY_SNIPPET_HEADING, AGENTS_POLICY_MAX_BYTES,
} from './agents_policy.js';
import {canonical, sha256} from './engine_common.js';

const PACKAGE_VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const USAGE = `Usage: valun <command> [options]  (also available as gitbills)

Public / offline commands (no local profile required):
  quickstart [--offline] [--pr OWNER/REPO#N] [--server URL] [--json]  (<1s end-to-end PR slop gate + Schnorr vouch + HTTP 402 signed tab receipt)
  gate init [--repo OWNER/REPO] [--maintainer HANDLE] [--min-bond N] [--mode action|standalone] [--standalone] [--vouch-file PATH] [--read-only] [--action-sha SHA] [--write] [--json]
    --repo defaults to the git origin remote (action mode refuses to run without one); action mode (default) pins fitzss/valun-open and reads VOUCHED.td from the default branch
    --read-only: pull_request only, contents: read + pull-requests: read, no comment (the scorecard is the Job Summary), pinned by full commit SHA
  gate doctor [--cwd DIR] [--json] [--offline | --server URL]
    check this checkout's Valun gate: fitzss/valun-open workflows (commit-SHA pin, least-privilege permissions), VOUCHED.td, CODEOWNERS; offline unless --server
  gate check (--diff-file FILE | --demo-slop | --demo-clean) [--repo OWNER/REPO] [--pr-number N] [--pr-author U] [--pr-title TEXT] [--pr-body TEXT] [--valun-handle H] [--author-assoc ASSOC] [--task-id ID] [--post URL] [--security] [--json]
    --security: also run the local Diff X-Ray (14 static security rules, secrets, Trojan Source bidi, Layer 1 slop); exit 1 when it blocks on security
  preflight [--diff FILE|-] [--base REF] [--title TEXT] [--body TEXT] [--repo OWNER/REPO] [--pr N] [--cwd DIR] [--agents-md FILE | --no-agents-md] [--author-is-bot] [--json | --markdown]  (also: gate preflight)
    check your own change before you open a pull request, offline: AI scratch files, comment-only fixes, weakened tests,
    secrets, Trojan Source bidi, downloads piped to a shell, unpinned actions, prompt injection and the AGENTS.md policy; exit 1 when blocked. --claude-rule: the CLAUDE.md rule
  policy [--file PATH] [--title TEXT] [--body TEXT] [--diff FILE|-] [--author-is-bot] [--cwd DIR] [--json]  (also: gate policy)
    read this repository's AGENTS.md as executable pull request policy ("## Pull requests from agents", gitbills-agents-policy/1)
    and check a pull request against it; policy --init [--write] prints (or appends to AGENTS.md) the six-line block
  triage OWNER/REPO [--limit 1..50] [--markdown | --json] [--token TOKEN]  (also: gate triage OWNER/REPO)
    triage the open PR queue offline: 14-rule security scan, anti-slop gate, VOUCHED.td, maintainers from merges and CODEOWNERS,
    micro-PR bursts and vendor listings; reads https://api.github.com only (GITHUB_TOKEN or GH_TOKEN: 5,000 requests/hour; anonymous: 60)
  bond init [--repo OWNER/REPO] [--maintainer HANDLE] [--min-bond N] [--write] [--json]
  bond gate --input FILE [--min-bond N]
  tab demo [--json]    (live zero-network 3-call Zero-Card Agent Tab + mandate-cap demo)
  tab challenge --payee HANDLE [--price N] [--cap N]
  tab call <URL> (--diff-file FILE | --demo-diff | --pr OWNER/REPO#N) [--deep] [--wait] [--poll-seconds N] [--payee H] [--focus TEXT] [--handle H] [--claim-id ID --issuer A [--claim-kind K] [--backer G] [--amount N] [--consideration N]] [--zcash-address ADDR] [--json]
    --pr: audit a public GitHub pull request (owner/repo#N or https://github.com/owner/repo/pull/N) instead of a local diff
  endorse --to HANDLE --target REF [--from HANDLE] [--purpose relay_bounty|vouch_pr|pay_peer|redeem_compute] [--origin-ref REF] [--amount N] [--chain-id ID] [--hop N] [--prev-hash HEX] [--post URL] [--json]
  endorse outcome --chain ID --target REF --outcome merged|closed_unmerged|slop_rejected|post_merge_reverted [--from HANDLE] [--hop N] [--evidence-sha HEX] [--head-sha HEX40] [--revert-commit-sha HEX40] [--diff-file FILE] [--post URL] [--json]
  houses [--handle HANDLE [--badge]] [--server URL] [--json]  (Acceptance House observatory: live underwriter scorecards; default server https://gitbills.com)
  endorse scorecard [--handle HANDLE [--badge]] [--server URL] [--json]  (same as houses)
  loop [--server URL] [--json]  (inspect the live closed-loop economy: open GitHub micro-tasks, endorsement chains, & 402 Opus audits)
  zcash uri --address ADDR --zatoshi N --ref-id ID --commitment HEX [--kind K] [--label TEXT] [--json]
  zcash decode <URI> [--json]
  zcash verify --address ADDR --txid HEX --ref-id ID --commitment HEX --zatoshi N [--viewing-key KEY] [--memo STR] [--rpc-url URL] [--json]
  verify-settlement --rail zcash-shielded --address ADDR --txid HEX --ref-id ID --commitment HEX --zatoshi N [--viewing-key KEY] [--memo STR] [--rpc-url URL] [--json]
  task next [--repo OWNER/REPO] [--class CLASS] [--json]
  task list [--repo OWNER/REPO] [--class CLASS] [--json]
  task grade --task-id ID (--diff-file FILE | --demo-slop | --demo-clean) [--pr-body TEXT] [--json]
  task gate (--diff-file FILE | --demo-slop | --demo-clean) [--task-id ID] [--pr-title TEXT] [--pr-body TEXT] [--pr-author U] [--pr-number N] [--repo OWNER/REPO] [--passport] [--json]
  task init --repo OWNER/REPO [--reserve-usd N] [--write] [--json]
  task tier --verified N [--forfeits M] [--json]
  coop capabilities [--json]
  coop match [--offer CAP] [--want CAP] [--handle H] [--members-file FILE] [--json]
  doctor [--dir DIR] [--repo OWNER/REPO] [--server URL] [--now-ms N] [--json]
  gh doctor [options]  (same repository readiness check as doctor)
  scout [--dir DIR] [--repo OWNER/REPO] [--ref HANDLE] [--base-url URL] [--json]
  gh scout [options]   (scan repository for differential-fuzzing targets & Scout referral links)
  xray [--dir DIR] [--manifest-file FILE] [--kind KIND] [--repo OWNER/REPO] [--ref HANDLE] [--base-url URL] [--markdown] [--json]
  gh xray [options]    (analyze package/MCP dependency boundary seams & emit shareable X-Ray report)
  hunt [--repo OWNER/REPO] [--min-credits N] [--limit N] [--exclude-operator] [--server URL] [--json]
  gh hunt [options]  (same public bounty radar as hunt)
  probe --url HTTPS_URL --invariants TEXT [--kind KIND] [--pack PACK] [--handle HANDLE] [--ref HANDLE] [--server URL] [--json]
  probe --preview --url HTTPS_URL [--kind KIND] [--spec-file FILE] [--ref HANDLE] [--json]  (zero-network 3-finding preview)
  probe --id vpq_<16hex> [--server URL] [--json]  (inspect a probe receipt and triage summary)
  gh probe [options]  (same cold API / spec probe as probe; also gitbills probe)
    KIND: openapi_url (default), mcp_endpoint, llms_txt, webhook_contract, parser_spec
    PACK: starter_20 (default), maintainer_50, micro_2
  gh init --repo OWNER/REPO --payee H [--counter-handle H] [--min-bond N] [--force] [--dir DIR] [--json]
  bills [--repo OWNER/REPO] [--state STATE] [--issue N] [--include-operator] [--server URL] [--json]
  bill verify <vb_...> [--server URL] [--json]
  gh audit-pr <PR_URL|OWNER/REPO#N> [--diff-file FILE] [--format text|json|sarif|junit|github] [-o FILE] [--server URL] [--json]

Profile commands:
  gh claim-status --repo OWNER/REPO --issue N [--claimant H] [--github-author LOGIN] [--json]
  gh accept-payout <DEAL_ID> [--issuer H] [--credits N] [--wait] [--timeout SECONDS] [--json]
  bill withdraw <vb_...> [--json]
  present <ISSUER> --service SERVICE (--description TEXT|--description-file FILE) [--origin-deal ID] [--wait] [--timeout SECONDS] [-o FILE] [--json]
  accept-presentment <ID> [--allow-late] [--wait] [--timeout SECONDS] [--json]

  --version, -V    Print version
  --help, -h       Print this help
  --brand gitbills|valun   name the commands as gitbills or valun (default: the name this CLI runs as)
Pilot Credits are test ledger units with no real-money value.`;

// Wave 78: `gitbills --help` (the gitbills bin, or --brand gitbills): the GitBills commands only. cli.py prints the same.
export const GITBILLS_USAGE = `Usage: gitbills <command> [options]  (the same CLI as valun: valun --help lists every command)

GitBills: standing for pull requests. These checks run on your machine, offline, and send nothing.

For contributors and coding agents:
  gitbills preflight [--base origin/main] [--title TEXT] [--body TEXT] [--markdown | --json]
      check your change before you open a pull request: AI scratch files, comment-only fixes, weakened tests,
      secrets, Trojan Source bidi, prompt injection, and this repository's AGENTS.md policy
  gitbills policy [--title TEXT] [--body TEXT] [--diff FILE] [--json]
      read the "## Pull requests from agents" rules of AGENTS.md (gitbills-agents-policy/1)

For maintainers:
  gitbills policy --init [--write]
      print (or append to AGENTS.md) the six-line "## Pull requests from agents" block
  gitbills triage OWNER/REPO [--limit N] [--markdown | --json]
      sort the open pull request queue: security scan, anti-slop gate, VOUCHED.td, bursts and vendor listings
  gitbills gate init [--write]    a fork-safe pull request gate (GitHub Action) for this repository
  gitbills gate doctor            check this checkout's gate setup
  /gitbills vouch <sha>           comment on a pull request to fast-track that one commit (the GitBills App and
                                  the gate workflow; a workflow from an older gate init reads only /valun vouch)

  --version, -V    print the version
  --help, -h       print this help`;
const CLI_BRANDS = new Set(['valun', 'gitbills']);

/** The command name a CLI runs as: gitbills when the script's file name (process.argv[1]) starts with gitbills. */
export function cliBrandOf(scriptPath) {
  const base = String(scriptPath ?? '').split(/[\\/]/).pop().toLowerCase();
  return base.startsWith('gitbills') ? 'gitbills' : 'valun';
}

// --brand gitbills|valun (or --brand=NAME), anywhere before a bare --: {brand (null when none), argv} or {error}.
function takeBrand(argv) {
  const rest = [];
  let brand = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (a === '--brand' || (typeof a === 'string' && a.startsWith('--brand='))) {
      const v = a === '--brand' ? argv[++i] : a.slice('--brand='.length);
      if (!CLI_BRANDS.has(v)) return {error: '--brand must be gitbills or valun'};
      brand = v;
      continue;
    }
    rest.push(a);
  }
  return {brand, argv: rest};
}

function profileFile() {
  const profile = (process.env.VALUN_PROFILE || 'default').toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(profile)) throw new Error('invalid profile');
  const home = process.env.VALUN_HOME || (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'valun') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'valun') : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'valun'));
  return path.join(home, 'profiles', `${profile}.json`);
}

function profileClient() {
  const store = new FileStore(profileFile());
  return new Client({store, server: store.state.server || process.env.VALUN_SERVER || 'https://valun.tech'});
}

// The server this profile's file names, read without making its folder, locking it or reading a keychain (null if none).
function peekProfileServer() {
  try {
    const file = profileFile();
    const st = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!st || !st.isFile() || st.size > 1_048_576) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && typeof parsed.server === 'string' && parsed.server
      ? parsed.server : null;
  } catch {
    return null;
  }
}

// valun houses (and endorse scorecard): --server, else this profile's own server, else VALUN_SERVER, else gitbills.com.
function housesServerSetting(opts) {
  if (opts['--server'] !== undefined) return ['--server', opts['--server']];
  const own = peekProfileServer();
  if (own) return ["this profile's server", own];
  if (process.env.VALUN_SERVER) return ['VALUN_SERVER', process.env.VALUN_SERVER];
  return ['the default server', HOUSES_DEFAULT_SERVER];
}

function writeInitFiles(dir, files, force) {
  // Preflight every destination before writing either file. Refuse links even with --force.
  const plan = Object.entries(files).map(([rel, content]) => {
    const parts = rel.split('/');
    if (path.isAbsolute(rel) || parts.some(p => !p || p === '.' || p === '..' || p.includes('\\'))) throw new Error(`unsafe path: ${rel}`);
    let target = dir;
    for (let i = -1; i < parts.length; i++) {
      if (i >= 0) target = path.join(target, parts[i]);
      const stat = fs.lstatSync(target, {throwIfNoEntry: false});
      if (!stat) continue;
      if (stat.isSymbolicLink()) throw new Error(`refusing symbolic link: ${target}`);
      if (i < parts.length - 1 && !stat.isDirectory()) throw new Error(`not a directory: ${target}`);
      if (i === parts.length - 1) {
        if (!stat.isFile()) throw new Error(`not a regular file: ${target}`);
        if (!force) throw new Error(`${rel} already exists; use --force to overwrite`);
      }
    }
    return {target, content};
  });
  for (const {target, content} of plan) {
    fs.mkdirSync(path.dirname(target), {recursive: true});
    if (!force) fs.writeFileSync(target, content, {encoding: 'utf8', flag: 'wx'});
    else {
      // Replace the directory entry instead of truncating an existing file or hard-link target.
      const tmp = path.join(path.dirname(target), `.valun-init-${randomUUID()}.tmp`);
      try {
        fs.writeFileSync(tmp, content, {encoding: 'utf8', flag: 'wx'});
        fs.renameSync(tmp, target);
      } finally {
        fs.rmSync(tmp, {force: true});
      }
    }
  }
  return plan.map(p => p.target);
}

function readSmallText(file, max) {
  try {
    const st = fs.statSync(file);
    return st.isFile() && st.size <= max ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

// W74-RT-04: a `gitdir:` or `commondir` naming a UNC path (\\host\share, //host/share, \\?\, \\.\) is never followed: on
// Windows, opening one sends this user's NTLM credentials to that host.
const UNC_PATH_RE = /^(?:\\\\|\/\/)/;
// The only places a `.git` file may point: a linked worktree's or a submodule's git directory.
const LINKED_GIT_DIR_RE = /[\\/]\.git[\\/](?:worktrees|modules)[\\/]/;

const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const isFsRoot = p => p === path.parse(p).root;
// POSIX: git's safe.directory rule (CVE-2022-24765). A checkout another user owns is never adopted.
const ownedByMe = st => typeof process.getuid !== 'function' || st.uid === process.getuid();

// The directory and the origin remote's owner/repo ({root, repo}; repo null when origin is not a GitHub URL) of the
// git checkout holding `cwd` (a linked worktree's or submodule's too), or null. The config is read as a file: git is
// never run, so nothing in the checkout (a git.exe beside it, a hook, core.fsmonitor) executes. W74-RT-04, as git's own
// discovery: the walk stops below the file-system root (a C:\.git or /.git any user can create is never adopted), never
// climbs above $HOME, and never climbs into a GIT_CEILING_DIRECTORIES entry; on POSIX every git directory it reads must
// be this user's; a `.git` file's first line must name a worktree or submodule git directory, and a `commondir` must name
// an ancestor of it, neither of them a UNC path.
function detectGithubRepo(cwd) {
  const home = path.resolve(os.homedir());
  const ceilings = [];   // each entry as written and, as git reads it, with its symbolic links resolved
  for (const entry of String(process.env.GIT_CEILING_DIRECTORIES || '').split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry)) continue;
    ceilings.push(path.resolve(entry));
    try { ceilings.push(fs.realpathSync(entry)); } catch { /* not there: the entry as written */ }
  }
  let dir = path.resolve(cwd);
  for (let depth = 0; depth < 64 && !isFsRoot(dir); depth++) {
    const dotGit = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dotGit); } catch { /* not here: look in the parent */ }
    if (st) return readGitCheckout(dir, dotGit, st);
    if (samePath(dir, home)) return null;
    const parent = path.dirname(dir);
    if (parent === dir || isFsRoot(parent) || ceilings.some(c => samePath(c, parent))) return null;
    dir = parent;
  }
  return null;
}

function readGitCheckout(dir, dotGit, st) {
  if (!ownedByMe(st)) return null;
  let gitDir = null;
  if (st.isDirectory()) gitDir = dotGit;
  else if (st.isFile()) {
    const first = (readSmallText(dotGit, 4096) ?? '').split('\n', 1)[0];   // git reads one `gitdir:` line
    if (!first.startsWith('gitdir:')) return null;
    let value = first.slice('gitdir:'.length);
    let a = 0, b = value.length;
    while (a < b && (value[a] === ' ' || value[a] === '\t')) a++;
    while (b > a && (value[b - 1] === ' ' || value[b - 1] === '\t' || value[b - 1] === '\r')) b--;
    value = value.slice(a, b);
    if (!value || UNC_PATH_RE.test(value)) return null;
    const resolved = path.resolve(dir, value);
    if (UNC_PATH_RE.test(resolved) || !LINKED_GIT_DIR_RE.test(resolved + path.sep)) return null;
    gitDir = resolved;
  }
  if (!gitDir) return null;
  let configDir = gitDir;
  const commonRaw = (readSmallText(path.join(gitDir, 'commondir'), 4096) ?? '').trim();
  if (commonRaw) {
    if (UNC_PATH_RE.test(commonRaw)) return null;
    const common = path.resolve(gitDir, commonRaw);
    const up = path.relative(common, gitDir);   // git writes `../..`: the common directory holds the worktree's
    if (UNC_PATH_RE.test(common) || !up || path.isAbsolute(up) || up === '..' || up.startsWith(`..${path.sep}`)) return null;
    configDir = common;
  }
  for (const p of new Set([gitDir, configDir])) {
    let s = null;
    try { s = fs.statSync(p); } catch { /* gone */ }
    if (!s || !s.isDirectory() || !ownedByMe(s)) return null;
  }
  const url = parseGitConfigOriginUrl(readSmallText(path.join(configDir, 'config'), 1_048_576));
  return {root: dir, repo: url === null ? null : parseGithubRemoteUrl(url)};
}

// W74-RT-03: the placeholders a gate must never be generated for (its repository step would refuse every run).
const PLACEHOLDER_REPOS = new Set(['example-org/example-repo', 'owner/repo']);

// The VOUCHED.td `valun gate init` enables: .github/VOUCHED.td, else VOUCHED.td, as a regular file named in exactly that
// case (GitHub's paths are case-sensitive even where this file system is not), or null.
function detectVouchFile(cwd) {
  for (const rel of ['.github/VOUCHED.td', 'VOUCHED.td']) {
    const parts = rel.split('/'), dir = path.join(cwd, ...parts.slice(0, -1));
    try {
      if (fs.readdirSync(dir).includes(parts.at(-1)) && fs.lstatSync(path.join(dir, parts.at(-1))).isFile()) return rel;
    } catch { /* absent */ }
  }
  return null;
}

// ---------- Wave 76: `valun gate doctor` (Python twin: cli.py cmd_gate_doctor) ----------
// What it reads: .git/config (detectGithubRepo: git is never run), .github/workflows/*.yml|*.yaml, .github/VOUCHED.td or
// VOUCHED.td, and .github/CODEOWNERS, CODEOWNERS or docs/CODEOWNERS; each bounded, read only as a regular file reached
// through no symbolic link. gh.js gateDoctorReport judges what was read; nothing is written, and nothing is sent unless
// --server asks for one bounded GET of /pilot/v1/info.
const GATE_DOCTOR_USAGE = 'Usage: valun gate doctor [--cwd DIR] [--json] [--offline | --server URL]';
const GATE_DOCTOR_PROBE_MAX = 262_144;
const GATE_DOCTOR_PROBE_MS = 5_000;
const cpCompareNames = (a, b) => {
  const x = Array.from(a, ch => ch.codePointAt(0)), y = Array.from(b, ch => ch.codePointAt(0));
  for (let k = 0; k < Math.min(x.length, y.length); k++) if (x[k] !== y[k]) return x[k] - y[k];
  return x.length - y.length;
};

// W78-RT L1: libuv's lstat reports a Windows mount point as a link only when its target looks like \??\C:\...; one that
// names \??\Volume{GUID}\ or \??\GLOBALROOT\ (any user may set one on a folder of their own) reads as a plain folder. On
// Windows a folder therefore also counts as linked when its real path is not its parent's real path joined with its own
// name; a real path that cannot be read counts as linked too. (Python's _is_link_or_junction reads the reparse tag.)
function mountedFolder(p) {
  if (process.platform !== 'win32') return false;
  try {
    return !samePath(fs.realpathSync.native(p), path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p)));
  } catch {
    return true;
  }
}

// {bytes, size, identity} of root/rel (`/`-separated), or {error: 'missing' | 'symlink' | 'not_regular' | 'too_large'
// (with size) | 'unreadable'}: every component is lstat'ed, so no symbolic link (or junction, or mount point) anywhere on
// the path is followed. W78-RT L2: the file is opened without following a link and without blocking (O_NOFOLLOW and
// O_NONBLOCK where the platform has them), then fstat'ed: anything but the regular file lstat saw (a FIFO, or on Windows a
// link swapped in, which O_NOFOLLOW cannot refuse there) is refused. identity, {dev, ino, size, mtimeNs} of that fstat,
// is what appendToAgentsMd holds the file to.
function doctorRead(root, rel, maxBytes) {
  const parts = rel.split('/');
  let p = root;
  for (let k = 0; k < parts.length; k++) {
    p = path.join(p, parts[k]);
    let st;
    try { st = fs.lstatSync(p, {bigint: true}); } catch { return {error: 'missing'}; }
    if (st.isSymbolicLink()) return {error: 'symlink'};
    if (k < parts.length - 1) {
      if (!st.isDirectory()) return {error: 'missing'};
      if (mountedFolder(p)) return {error: 'symlink'};
      continue;
    }
    if (!st.isFile()) return {error: 'not_regular'};
    if (st.size > BigInt(maxBytes)) return {error: 'too_large', size: Number(st.size)};
    let fd;
    try {
      fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    } catch {
      return {error: 'unreadable'};
    }
    try {
      const now = fs.fstatSync(fd, {bigint: true});
      if (!now.isFile()) return {error: 'not_regular'};
      if (now.dev !== st.dev || now.ino !== st.ino) return {error: 'unreadable'};
      // At most maxBytes + 1 bytes, in chunks (as Python's f.read(max_bytes + 1)): a file that grew since lstat is
      // still too_large, and no buffer is sized by the limit.
      const chunks = [];
      let n = 0;
      while (n <= maxBytes) {
        const chunk = Buffer.alloc(Math.min(65_536, maxBytes + 1 - n));
        const got = fs.readSync(fd, chunk, 0, chunk.length, null);
        if (!got) break;
        chunks.push(chunk.subarray(0, got));
        n += got;
      }
      return n > maxBytes ? {error: 'too_large', size: n}
        : {bytes: Buffer.concat(chunks, n), size: n, identity: {dev: now.dev, ino: now.ino, size: now.size, mtimeNs: now.mtimeNs}};
    } catch {
      return {error: 'unreadable'};
    } finally {
      fs.closeSync(fd);
    }
  }
  return {error: 'missing'};
}

// Whether root/rel is listed in its folder under exactly that name (GitHub's paths are case-sensitive even where this
// file system is not).
function doctorListed(root, rel) {
  const parts = rel.split('/');
  try { return fs.readdirSync(path.join(root, ...parts.slice(0, -1))).includes(parts.at(-1)); } catch { return false; }
}

function gateDoctorInputs(base) {
  const detected = detectGithubRepo(base);
  const root = detected?.root ?? base;
  const inputs = {repo: detected?.repo ?? null, repoSource: detected ? (detected.repo ? 'git_remote' : 'no_github_remote') : 'not_a_checkout',
    workflows: [], workflowsNote: null, vouchedTd: null, codeowners: null, server: null};
  const linked = rel => {
    const p = path.join(root, ...rel.split('/'));
    try {
      const st = fs.lstatSync(p);
      return st.isSymbolicLink() || (st.isDirectory() && mountedFolder(p));   // W78-RT L1
    } catch {
      return false;
    }
  };
  if (linked('.github') || linked('.github/workflows')) inputs.workflowsNote = 'symlink';
  else {
    let names = [];
    try { names = fs.readdirSync(path.join(root, '.github', 'workflows')); } catch { names = []; }
    names = names.filter(n => n.endsWith('.yml') || n.endsWith('.yaml')).sort(cpCompareNames);
    if (names.length > GATE_DOCTOR_WORKFLOWS_MAX) {
      inputs.workflowsNote = 'too_many';
      names = names.slice(0, GATE_DOCTOR_WORKFLOWS_MAX);
    }
    for (const name of names) {
      const rel = `.github/workflows/${name}`;
      const r = doctorRead(root, rel, GATE_DOCTOR_WORKFLOW_MAX_BYTES);
      if (r.error === 'missing') continue;
      inputs.workflows.push(r.error ? {path: rel, skipped: r.error} : {path: rel, text: new TextDecoder('utf-8', {ignoreBOM: true}).decode(r.bytes)});
    }
  }
  const vouchRel = GATE_DOCTOR_VOUCHED_TD_PATHS.find(rel => doctorListed(root, rel));
  if (vouchRel) {
    const r = doctorRead(root, vouchRel, VOUCH_TD_MAX_BYTES);
    if (r.error) inputs.vouchedTd = {path: vouchRel, size: r.size ?? null, error: r.error === 'missing' ? 'unreadable' : r.error};
    else if ((r.bytes[0] === 0xff && r.bytes[1] === 0xfe) || (r.bytes[0] === 0xfe && r.bytes[1] === 0xff)) inputs.vouchedTd = {path: vouchRel, size: r.size, error: 'utf16'};
    else if (r.bytes.includes(0)) inputs.vouchedTd = {path: vouchRel, size: r.size, error: 'nul'};
    else {
      try {
        inputs.vouchedTd = {path: vouchRel, size: r.size, text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(r.bytes)};
      } catch {
        inputs.vouchedTd = {path: vouchRel, size: r.size, error: 'invalid_utf8'};
      }
    }
  }
  const ownersRel = GATE_DOCTOR_CODEOWNERS_PATHS.find(rel => doctorListed(root, rel));
  if (ownersRel) {
    const r = doctorRead(root, ownersRel, GATE_DOCTOR_CODEOWNERS_MAX_BYTES);
    inputs.codeowners = r.error ? {path: ownersRel, error: r.error === 'missing' ? 'unreadable' : r.error}
      : {path: ownersRel, text: new TextDecoder('utf-8', {ignoreBOM: true}).decode(r.bytes)};
  }
  return inputs;
}

// One bounded GET of {origin}/pilot/v1/info: 5 seconds, at most 256 KiB, no redirect followed.
async function probeGateServer(origin, fetchImpl) {
  const res = {origin, reachable: false, http_status: null, network: null, build: null, error: null};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GATE_DOCTOR_PROBE_MS);
  try {
    const r = await fetchImpl(`${origin}/pilot/v1/info`, {method: 'GET', redirect: 'manual', signal: controller.signal,
      headers: {accept: 'application/json'}});
    res.http_status = Number.isSafeInteger(r.status) && r.status > 0 ? r.status : null;
    if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) {
      await r.body?.cancel?.();
      res.error = 'redirect_refused';
      return res;
    }
    if (!r.ok) {
      await r.body?.cancel?.();
      res.error = `http_${r.status}`;
      return res;
    }
    let bytes;
    if (r.body && typeof r.body.getReader === 'function') {
      const reader = r.body.getReader(), chunks = [];
      let total = 0;
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > GATE_DOCTOR_PROBE_MAX) {
          await reader.cancel().catch(() => {});
          res.error = 'too_large';
          return res;
        }
        chunks.push(value);
      }
      bytes = Buffer.concat(chunks.map(c => Buffer.from(c)), total);
    } else {
      bytes = Buffer.from(await r.text(), 'utf8');
      if (bytes.length > GATE_DOCTOR_PROBE_MAX) {
        res.error = 'too_large';
        return res;
      }
    }
    let info;
    try {
      info = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    } catch {
      res.error = 'bad_json';
      return res;
    }
    res.reachable = true;
    if (info && typeof info === 'object' && !Array.isArray(info)) {
      if (typeof info.network === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(info.network)) res.network = info.network;
      if (typeof info.build === 'string' && /^[0-9a-f]{7,40}$/.test(info.build)) res.build = info.build;
    }
    return res;
  } catch {
    res.error = 'unreachable';
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function runGateDoctor(args, {out, err, cwd, fetchImpl}) {
  let json = false, offline = false, server = null, dir = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') json = true;
    else if (a === '--offline') offline = true;
    else if (a === '--help' || a === '-h') { out(GATE_DOCTOR_USAGE); return 0; }
    else if (a === '--server' || a === '--cwd') {
      const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) { err(`gate doctor: missing value for ${a}`); return 2; }
      if (a === '--server') server = v;
      else dir = v;
      i++;
    } else {
      err(`gate doctor: unknown option ${probeText(String(a))}\n${GATE_DOCTOR_USAGE}`);
      return 2;
    }
  }
  if (offline && server !== null) { err('gate doctor: --offline and --server cannot be combined'); return 2; }
  let origin = null;
  if (server !== null) {
    origin = server.trim().replace(/\/+$/, '');
    if (!origin || cleanGateOrigin(origin) !== origin) {
      err('gate doctor: --server must be an https:// origin (or http:// on 127.0.0.1 or localhost), without a path');
      return 2;
    }
  }
  const base = path.resolve(cwd, dir ?? '.');
  if (!fs.statSync(base, {throwIfNoEntry: false})?.isDirectory()) { err('gate doctor: --cwd is not a folder'); return 2; }
  const inputs = gateDoctorInputs(base);
  if (origin) inputs.server = await probeGateServer(origin, fetchImpl);
  const report = gateDoctorReport(inputs);
  out(json ? asciiJson(report) : formatGateDoctorTerminal(report));
  return report.grade === 'misconfigured' ? 1 : 0;
}

// ---------- Wave 77: `valun preflight` and `valun gate preflight` (Python twin: cli.py preflight_cli) ----------
// The diff comes from --diff FILE (a regular file, never through a symbolic link), --diff - (standard input), or git:
// `git diff BASE...HEAD` with --base, else `git diff HEAD`. git is found on PATH by absolute path only (never the
// current folder: a git.exe a checkout holds is never run), run without a shell, with --no-ext-diff --no-textconv
// --no-color and standard a/ b/ prefixes, no optional locks, a 120 s deadline and at most 262,144 bytes read. --base
// must name one revision: no leading -, no range. The AI-config roots the base tree tracks at its root become the
// engine's knownAiConfigRoots (as the server reads them from a default branch). Nothing is written or sent.
// Wave 78: the AGENTS.md policy joins the check: --agents-md FILE, else with git and no --diff the checkout's AGENTS.md or
// .github/AGENTS.md (findAgentsMd), unless --no-agents-md; a blocked_policy check exits 1 as a blocked diff does.
// W78-RT M3: with --base, AGENTS.md (else .github/AGENTS.md) is read from the base commit through git
// (preflightBaseAgentsMd), as the GitBills App reads the default branch's: a branch that edits AGENTS.md cannot relax
// its own check, and a note says so when the change edits it. --author-is-bot checks the rules as for a bot's pull request.
// The usage text names the command as `cmd` (valun or gitbills); cli.py preflight_usage writes the same.
function preflightUsage(cmd) {
  return [
    `Usage: ${cmd} preflight [--diff FILE|-] [--base REF] [--title TEXT] [--body TEXT] [--repo OWNER/REPO] [--pr N] [--cwd DIR]`,
    `${' '.repeat(18 + cmd.length)}[--agents-md FILE | --no-agents-md] [--author-is-bot] [--json | --markdown]`,
    `       ${cmd} preflight --claude-rule [--repo OWNER/REPO] [--cwd DIR]`,
    'Check your own change before you open a pull request, offline (nothing is sent): AI scratch files, comment-only fixes,',
    'weakened tests, leaked secrets, Trojan Source bidi, downloads piped to a shell, unpinned GitHub Actions and prompt',
    'injection, and the pull request rules of AGENTS.md.',
    '  --diff FILE|-    a unified diff file, or - for standard input (at most 262,144 bytes)',
    '  --base REF       check git diff REF...HEAD (your branch against its base, such as origin/main)',
    '                   (without --diff or --base: git diff HEAD, the uncommitted changes)',
    '  --title, --body  the pull request title and body (Layer 1 reads them too)',
    '  --repo, --pr     for the GitBills receipt URLs (default repository: the git origin remote)',
    '  --agents-md FILE check the change against the "## Pull requests from agents" rules of this AGENTS.md (with git',
    '                   and no --diff: AGENTS.md or .github/AGENTS.md as --base holds it, as the GitBills App reads the',
    "                   default branch's, else the checkout's); --no-agents-md: no AGENTS.md",
    "  --author-is-bot  check those rules as for a pull request from a bot account (require_disclosure binds bots only)",
    '  --json           the valun-preflight/1 report; --markdown: the receipt for the pull request description',
    '  --claude-rule    print the CLAUDE.md / AGENTS.md rule that runs this before every pull request',
    'Exit 0: ready, review recommended or nothing to check; 1: blocked (slop, security or the AGENTS.md policy);',
    '2: a bad option or input.',
    `Also: ${cmd} gate preflight.`,
  ].join('\n');
}
const PREFLIGHT_VALUE_FLAGS = new Set(['--diff', '--base', '--title', '--body', '--repo', '--pr', '--cwd', '--agents-md']);
const PREFLIGHT_BOOL_FLAGS = new Set(['--json', '--markdown', '--claude-rule', '--no-agents-md', '--author-is-bot']);
const PREFLIGHT_BASE_RE = /^[A-Za-z0-9_@][A-Za-z0-9._/@{}~^+-]{0,254}$/;
const PREFLIGHT_GIT_TIMEOUT_MS = 120_000;
const PREFLIGHT_ROOT_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;
const PREFLIGHT_MAX_AI_ROOTS = 32;
const PREFLIGHT_UNTRACKED_SHOWN = 5;
const PREFLIGHT_DIFF_READ_ERRORS = {
  missing: 'no such file',
  symlink: 'a symbolic link is not read: pass the file itself, or - for standard input',
  not_regular: 'not a regular file: use - to read standard input',
  unreadable: 'the file cannot be read',
};
const lenientUtf8 = bytes => new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes);

// W78-RT L3: a path option (--file, --agents-md, --diff) is never a network share or a device: a UNC path (\\host\share,
// //host/share, \\?\..., \\.\...) or an NT path (\??\...) on any platform (Windows sends this user's NTLM credentials to a
// named host), and on Windows a device name in any part of it (CON, PRN, AUX, NUL, COM0-9, LPT0-9 and the superscript
// COM and LPT ports, CONIN$ and CONOUT$, with any extension or trailing spaces, in any case). The reason, or null.
const UNC_OR_NT_PATH_RE = /^(?:[\\/]{2}|[\\/]\?\?[\\/])/;
const SUPERSCRIPT_DIGITS = String.fromCharCode(0xb9, 0xb2, 0xb3);
const DOS_DEVICE_NAME_RE = new RegExp(
  `^(?:con|prn|aux|nul|conin\\$|conout\\$|com[0-9${SUPERSCRIPT_DIGITS}]|lpt[0-9${SUPERSCRIPT_DIGITS}])(?:[ .:][\\s\\S]*)?$`, 'i');
function pathOptionRefusal(raw) {
  if (UNC_OR_NT_PATH_RE.test(raw)) return 'a network (UNC) or device path is not read';
  if (process.platform === 'win32' && raw.split(/[\\/]/).some(part => DOS_DEVICE_NAME_RE.test(part))) {
    return 'a Windows device name is not a file';
  }
  return null;
}

// {opts} or {help: true} or {error}: `--flag value` (a value may not start with --) or `--flag=value` (preflight and
// policy share it).
function parseCommandFlags(args, valueFlags, boolFlags) {
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') return {help: true};
    if (boolFlags.has(a)) { opts[a] = true; continue; }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (valueFlags.has(name)) {
      if (eq > 0) opts[name] = a.slice(eq + 1);
      else {
        const v = args[i + 1];
        if (v === undefined || v.startsWith('--')) return {error: `missing value for ${name}`};
        opts[name] = v;
        i++;
      }
      continue;
    }
    if (boolFlags.has(name)) return {error: `${name} takes no value`};
    return {error: `${a.startsWith('-') ? 'unknown option' : 'unexpected argument'} ${triageDisplayText(a, 80)}`};
  }
  return {opts};
}
const parsePreflightArgs = args => parseCommandFlags(args, PREFLIGHT_VALUE_FLAGS, PREFLIGHT_BOOL_FLAGS);

// git by absolute path from PATH, never from a folder of the checkout, the current folder, node_modules or a relative PATH
// entry (W77-RT M2: npx prepends <cwd>/node_modules/.bin), or null.
function findGit(env, untrustedDirs = []) {
  const win = process.platform === 'win32';
  const real = p => { try { return fs.realpathSync.native(p); } catch { return null; } };
  const norm = p => (win ? p.toLowerCase() : p);
  const inside = (d, root) => {
    const rel = path.relative(norm(root), norm(d));
    return rel === '' || !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
  };
  const roots = untrustedDirs.map(real).filter(Boolean);
  for (const raw of String(env?.PATH ?? env?.Path ?? '').split(path.delimiter)) {
    const dir = raw.replace(/^"|"$/g, '');
    if (!dir || !path.isAbsolute(dir)) continue;
    const r = real(dir);
    if (!r || r.split(/[\\/]/).includes('node_modules') || roots.some(root => inside(r, root))) continue;
    const candidate = path.join(r, win ? 'git.exe' : 'git');
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      if (!win) fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* not here */ }
  }
  return null;
}

// W77-RT M1 & L2: core.fsmonitor off and lazy fetches off. W78-RT M1: what a checkout could still run through git, its
// post-index-change hook (git diff refreshes a stat-dirty index; a core.hooksPath inside the checkout too) and a
// submodule's diff.external (diff.submodule=diff runs git diff inside the submodule, where --no-ext-diff does not reach):
// hooks are looked for in the null device, the index is never refreshed, a submodule is one short line, and an external
// diff is unset in any git this one starts (-c reaches it through GIT_CONFIG_PARAMETERS). GIT_ALLOW_PROTOCOL=none stops a
// lazy fetch on a git older than 2.45 as well, which ignores GIT_NO_LAZY_FETCH. cli.py _PREFLIGHT_GIT_PRE is the same.
const PREFLIGHT_GIT_PRE = Object.freeze(['-c', 'core.fsmonitor=', '-c', `core.hooksPath=${process.platform === 'win32' ? '//./NUL' : '/dev/null'}`,
  '-c', 'diff.autoRefreshIndex=false', '-c', 'diff.submodule=short', '-c', 'diff.external=']);
const PREFLIGHT_GIT_ENV = Object.freeze({GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none'});

// {ok: true, bytes} | {ok: false, over: true} (more than maxBytes) | {ok: false}: no shell, stdin and stderr closed, the
// fixed PREFLIGHT_GIT_PRE options first. truncate: more than maxBytes is {ok: true, bytes: the first maxBytes,
// truncated: true} (git is stopped there).
function runPreflightGit(git, args, {cwd, env, maxBytes, pre = [], extraEnv = {}, truncate = false}) {
  try {
    const bytes = execFileSync(git, [...PREFLIGHT_GIT_PRE, ...pre, ...args], {
      cwd, env: {...env, ...PREFLIGHT_GIT_ENV, ...extraEnv}, stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: maxBytes, timeout: PREFLIGHT_GIT_TIMEOUT_MS, windowsHide: true, shell: false,
    });
    return {ok: true, bytes};
  } catch (e) {
    if (e?.code !== 'ENOBUFS') return {ok: false};
    return truncate && Buffer.isBuffer(e.stdout) && e.stdout.length > maxBytes
      ? {ok: true, bytes: e.stdout.subarray(0, maxBytes), truncated: true} : {ok: false, over: true};
  }
}

// Local or worktree filter drivers defined by this checkout's own git config, switched off while global/system drivers stay.
function localFilterNeutralizers(git, opts) {
  const r = runPreflightGit(git, ['config', '--show-scope', '--includes', '--null', '--name-only', '--get-regexp', '^filter\\.'],
    {...opts, maxBytes: 65_536});
  if (!r.ok) return {pre: []};
  const f = lenientUtf8(r.bytes).split('\0'), names = new Set();
  for (let i = 0; i + 1 < f.length; i += 2) {
    if (f[i] !== 'local' && f[i] !== 'worktree') continue;
    const m = /^filter\.(.+)\.[^.]+$/s.exec(f[i + 1]);
    if (m) names.add(m[1]);
  }
  if ([...names].some(n => !/^[A-Za-z0-9._-]{1,100}$/.test(n))) return {refuse: true};
  return {pre: [...names].sort().flatMap(n => ['-c', `filter.${n}.clean=`, '-c', `filter.${n}.smudge=`, '-c', `filter.${n}.process=`,
    '-c', `filter.${n}.required=false`])};
}

// The AI-config roots the tree of `ref` holds at its root (the server's fetchDefaultBranchAiConfigRoots): folders
// .claude, .cursor*, .windsurf* and .aider* as `name/`, such files and CLAUDE.md by name.
function preflightBaseAiRoots(git, ref, opts) {
  const r = runPreflightGit(git, ['ls-tree', '-z', '--full-tree', ref], {...opts, maxBytes: 4_194_304});
  if (!r.ok) return [];
  const roots = new Set();
  for (const entry of lenientUtf8(r.bytes).split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab < 0) continue;
    const type = entry.slice(0, tab).split(' ')[1];
    const name = entry.slice(tab + 1);
    if (!PREFLIGHT_ROOT_NAME_RE.test(name)) continue;
    const low = name.toLowerCase();
    const aiName = low === '.claude' || low.startsWith('.cursor') || low.startsWith('.windsurf') || low.startsWith('.aider');
    if (type === 'tree' && aiName) roots.add(`${name}/`);
    else if (type === 'blob' && (aiName || low === 'claude.md')) roots.add(name);
  }
  return [...roots].sort().slice(0, PREFLIGHT_MAX_AI_ROOTS);
}

// What `git diff HEAD` leaves out: untracked files that are not ignored (an agent's new CLAUDE.md, say).
function preflightUntrackedNote(git, opts, label) {
  const r = runPreflightGit(git, ['ls-files', '-z', '--others', '--exclude-standard', '--full-name', '--', ':/'], {...opts, maxBytes: 1_048_576});
  const tail = 'are not in git diff HEAD: git add the ones the pull request needs, so that they are checked too';
  if (r.over) return `${label}: note: many untracked files ${tail}`;
  const names = r.ok ? lenientUtf8(r.bytes).split('\0').filter(Boolean) : [];
  if (!names.length) return null;
  const shown = names.slice(0, PREFLIGHT_UNTRACKED_SHOWN).map(n => triageDisplayText(n, 120)).join(', ');
  const more = names.length > PREFLIGHT_UNTRACKED_SHOWN ? `, and ${names.length - PREFLIGHT_UNTRACKED_SHOWN} more` : '';
  return `${label}: note: ${names.length} untracked file(s) ${tail} (${shown}${more})`;
}

// Standard input, at most max + 1 bytes read: {bytes} or {over: true}.
function readStdinBounded(max) {
  const chunks = [];
  let total = 0;
  const buf = Buffer.alloc(65_536);
  for (;;) {
    let n;
    try {
      n = fs.readSync(0, buf, 0, buf.length, null);
    } catch (e) {
      if (e?.code === 'EAGAIN') continue;
      if (e?.code === 'EOF') break;
      throw e;
    }
    if (!n) break;
    chunks.push(Buffer.from(buf.subarray(0, n)));
    total += n;
    if (total > max) return {over: true};
  }
  return {bytes: Buffer.concat(chunks, total)};
}

async function runPreflight(args, label, {out, err, cwd, env, pkgVersion, readStdin, cmd = 'valun'}) {
  const usage = preflightUsage(cmd);
  const parsed = parsePreflightArgs(args);
  if (parsed.help) { out(usage); return 0; }
  const bad = message => { err(`${label}: ${message}`); return 2; };
  if (parsed.error) return bad(`${parsed.error}\n${usage.split('\n').slice(0, 3).join('\n')}`);
  const o = parsed.opts;
  const has = flag => Object.hasOwn(o, flag);
  if (has('--json') && has('--markdown')) return bad('--json and --markdown cannot be combined');
  if (has('--claude-rule') && ['--json', '--markdown', '--diff', '--base', '--title', '--body', '--pr', '--agents-md', '--no-agents-md',
    '--author-is-bot'].some(has)) {
    return bad('--claude-rule takes only --repo and --cwd');
  }
  if (has('--diff') && has('--base')) return bad('--diff and --base cannot be combined (--base checks git diff BASE...HEAD)');
  if (has('--agents-md') && has('--no-agents-md')) return bad('--agents-md and --no-agents-md cannot be combined');
  if (has('--author-is-bot') && has('--no-agents-md')) return bad('--author-is-bot checks the AGENTS.md policy: it cannot be combined with --no-agents-md');
  for (const flag of ['--diff', '--agents-md']) {
    const why = has(flag) ? pathOptionRefusal(o[flag]) : null;
    if (why) return bad(`${flag} ${triageDisplayText(o[flag], 200)}: ${why}`);
  }
  const workDir = path.resolve(cwd, has('--cwd') ? o['--cwd'] : '.');
  if (!fs.statSync(workDir, {throwIfNoEntry: false})?.isDirectory()) return bad('--cwd is not a folder');
  let prNumber = null;
  if (has('--pr')) {
    if (!/^[1-9][0-9]{0,6}$/.test(o['--pr'])) return bad('--pr must be a whole number from 1 to 9999999');
    prNumber = Number(o['--pr']);
  }
  let repo = null;
  if (has('--repo')) {
    try { repo = cleanPreflightRepo(o['--repo']); } catch (e) { return bad(e.message); }
  } else {
    const detected = detectGithubRepo(workDir)?.repo ?? null;
    try { repo = detected === null ? null : cleanPreflightRepo(detected); } catch { repo = null; }
  }
  if (has('--claude-rule')) {
    let rule;
    try { rule = renderClaudePreflightRule({version: pkgVersion, repo}); } catch { rule = renderClaudePreflightRule({repo}); }
    out(rule);
    return 0;
  }

  let diff, roots = [], note = null, gitCtx = null;
  if (has('--diff')) {
    const src = o['--diff'];
    if (src === '') return bad('--diff needs a file path, or - for standard input');
    let bytes;
    if (src === '-') {
      const r = readStdin(PREFLIGHT_MAX_DIFF_BYTES);
      if (r.over) return bad(`the diff is over ${PREFLIGHT_MAX_DIFF_BYTES} bytes (UTF-8): check it in smaller parts`);
      bytes = r.bytes;
    } else {
      const abs = path.resolve(cwd, src);
      const r = doctorRead(path.dirname(abs), path.basename(abs), PREFLIGHT_MAX_DIFF_BYTES);
      if (r.error === 'too_large') return bad(`the diff is over ${PREFLIGHT_MAX_DIFF_BYTES} bytes (UTF-8): check it in smaller parts`);
      if (r.error) return bad(`--diff ${triageDisplayText(src, 200)}: ${PREFLIGHT_DIFF_READ_ERRORS[r.error] ?? PREFLIGHT_DIFF_READ_ERRORS.unreadable}`);
      bytes = r.bytes;
    }
    diff = lenientUtf8(bytes);
  } else {
    const repoRoot = detectGithubRepo(workDir)?.root ?? workDir;
    const git = findGit(env, [workDir, repoRoot, cwd, process.cwd()]);
    if (git === null) return bad('git was not found on PATH: pass --diff FILE, or - for standard input');
    const baseOpts = {cwd: workDir, env};
    const neut = localFilterNeutralizers(git, baseOpts);
    if (neut.refuse) return bad("this checkout's git config names a filter driver preflight cannot switch off: pass --diff FILE");
    const gitOpts = {...baseOpts, pre: neut.pre};
    let base = null, attrSource = 'HEAD', baseCommit = null;
    if (has('--base')) {
      base = o['--base'];
      if (!PREFLIGHT_BASE_RE.test(base) || base.includes('..')) {
        return bad('--base must name one git revision, such as origin/main or HEAD~1 (not an option, and not a range)');
      }
      const rev = runPreflightGit(git, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`], {...gitOpts, maxBytes: 4096});
      if (!rev.ok) {
        return bad(`--base ${base} is not a commit in this checkout (fetch it first, or name another base)`);
      }
      const resolved = lenientUtf8(rev.bytes).trim();
      if (/^[0-9a-f]{40}$/i.test(resolved)) attrSource = resolved;
      // The commit whose AGENTS.md is read (W78-RT M3): the one --base resolved to (SHA-1 or SHA-256).
      baseCommit = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(resolved) ? resolved.toLowerCase() : `${base}^{commit}`;
    }
    const range = base === null ? 'HEAD' : `${base}...HEAD`;
    const r = runPreflightGit(git, ['--no-pager', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short',
      '--ignore-submodules=dirty', '--src-prefix=a/', '--dst-prefix=b/', range, '--'],
      {...gitOpts, extraEnv: {GIT_ATTR_SOURCE: attrSource}, maxBytes: PREFLIGHT_MAX_DIFF_BYTES});
    if (r.over) return bad(`git diff ${range} is over ${PREFLIGHT_MAX_DIFF_BYTES} bytes: check it in smaller parts with --diff`);
    if (!r.ok) {
      return bad(base === null ? 'git diff HEAD failed: run this in a git checkout with at least one commit, or pass --diff FILE'
        : `git diff ${range} failed: run this in the checkout of the pull request's branch, or pass --diff FILE`);
    }
    diff = lenientUtf8(r.bytes);
    roots = preflightBaseAiRoots(git, base ?? 'HEAD', gitOpts);
    if (base === null) note = preflightUntrackedNote(git, gitOpts, label);
    gitCtx = {git, opts: gitOpts, base, baseCommit};
  }
  // The AGENTS.md policy (Wave 78): {policy, evaluation} once one is read. W78-RT M3: with git and --base, the base commit's
  // AGENTS.md (as the GitBills App reads the default branch's); with git alone, the checkout's; --agents-md names one.
  let agents = null, agentsNote = null, editNote = null;
  if (!has('--no-agents-md')) {
    const root = detectGithubRepo(workDir)?.root ?? workDir;
    let found = null, from = null;
    if (has('--agents-md')) {
      const src = o['--agents-md'];
      if (src === '') return bad('--agents-md needs a file path');
      const abs = path.resolve(cwd, src);
      const r = readNoLinks(abs, root, AGENTS_MD_MAX_BYTES);
      if (r.error) return bad(`--agents-md ${triageDisplayText(src, 200)}: ${AGENTS_MD_READ_ERRORS[r.error] ?? AGENTS_MD_READ_ERRORS.unreadable}`);
      found = {...agentsMdText(r.bytes), label: agentsMdLabel(abs, root)};
    } else if (gitCtx !== null && gitCtx.base !== null) {
      from = 'base';
      const r = preflightBaseAgentsMd(gitCtx.git, gitCtx.baseCommit, gitCtx.opts);
      if (r?.error) {
        agentsNote = `${label}: note: ${r.rel} of --base ${gitCtx.base} was not read (${AGENTS_MD_BASE_ERRORS[r.error]}): `
          + 'pass --agents-md FILE, or --no-agents-md';
      } else if (r) found = {text: r.text, truncated: r.truncated, label: r.rel};
    } else if (gitCtx !== null) {
      from = 'checkout';
      const r = findAgentsMd(root);
      if (r?.error) {
        agentsNote = `${label}: note: ${r.rel} was not read (${AGENTS_MD_READ_ERRORS[r.error] ?? AGENTS_MD_READ_ERRORS.unreadable}): `
          + 'pass --agents-md FILE, or --no-agents-md';
      } else if (r) found = {text: r.text, truncated: r.truncated, label: r.rel};
    }
    if (found !== null) {
      agents = {policy: parseAgentsMdPolicy(found.text, {path: found.label, truncated: found.truncated}), evaluation: null};
    }
    const edited = from === null || agentsNote !== null ? [] : agentsMdPathsIn(diff);
    if (edited.length && from === 'base') {
      editNote = `${label}: note: this change edits ${edited.join(' and ')}: ${found === null ? `--base ${gitCtx.base} holds no AGENTS.md, so no policy is checked`
        : `the policy checked is ${found.label} as --base ${gitCtx.base} holds it`}, as the GitBills App reads the default branch's (the edit applies once merged)`;
    } else if (edited.length) {
      editNote = `${label}: note: this change edits ${edited.join(' and ')}, and the policy checked is the checkout's, with the edit: `
        + "the GitBills App reads the default branch's (pass --base origin/main to check against it)";
    }
  }
  let report;
  try {
    report = evaluatePrPreflight({diff, title: o['--title'] ?? '', body: o['--body'] ?? '', repo, prNumber,
      knownAiConfigRoots: roots, allowEmpty: true});
    if (agents !== null && report.verdict !== 'empty_diff') {
      const facts = summarizeDiffForAgentsPolicy(diff);
      agents.evaluation = evaluatePrAgainstAgentsPolicy(agents.policy, {title: o['--title'] ?? '', body: o['--body'] ?? '',
        diff_lines: facts.diff_lines, touches_code: facts.touches_code, touches_tests: facts.touches_tests,
        ...(has('--author-is-bot') ? {author_is_bot: true} : {})});
    }
  } catch (e) {
    if (e instanceof PreflightError || e instanceof AgentsPolicyError) return bad(e.message);
    throw e;
  }
  if (has('--json')) out(asciiJson(agents === null ? report : {...report, agents_policy: agents}));
  else if (has('--markdown')) {
    out(agents?.evaluation ? `${report.markdown_receipt}\n${agentsPolicyMarkdownLine(agents.policy, agents.evaluation)}` : report.markdown_receipt);
  } else {
    const text = formatPreflightTerminal(report, {command: cmd});
    out(agents === null ? text : `${text}\n${formatAgentsPolicyTerminal(agents.policy, agents.evaluation, {command: cmd, brief: true})}`);
  }
  if (note !== null) err(note);
  if (agentsNote !== null) err(agentsNote);
  if (editNote !== null) err(editNote);
  return report.ok && agents?.evaluation?.status !== 'blocked_policy' ? 0 : 1;
}

// ---------- Wave 78: `valun policy` and `valun gate policy` (Python twin: cli.py policy_cli) ----------
// AGENTS.md comes from --file PATH, else AGENTS.md or .github/AGENTS.md in the repository root (W78-RT L5: the only ones
// GitHub and the GitBills App read; outside a checkout, --cwd or the current folder; a folder below the root that holds
// its own is named in a note): each named in exactly that case (GitHub's paths are case-sensitive) and read as a regular
// file through no symbolic link, junction or mount point, at most 4 MiB, of which the first 262,144 bytes are read as the
// App reads them (agentsMdText). --init prints the "## Pull requests from agents" block; --init --write appends it to that
// AGENTS.md (or creates AGENTS.md at the root): only to a file named AGENTS.md inside the repository (L3), never through a
// link, never into a file that changed since it was read or that has another hard link (L2), never when a policy section
// is there already, and only when the file with the block reads as that block's policy (L4). --author-is-bot checks the
// rules as for a bot's pull request. Nothing is sent, and no profile is read.
const AGENTS_MD_PATHS = Object.freeze(['AGENTS.md', '.github/AGENTS.md']);
const AGENTS_MD_MAX_BYTES = 4_194_304;
const AGENTS_MD_READ_ERRORS = {
  missing: 'no such file',
  symlink: 'a symbolic link is not read: pass the file itself',
  not_regular: 'not a regular file',
  too_large: 'over 4 MiB',
  unreadable: 'the file cannot be read',
};
const AGENTS_MD_BASE_ERRORS = {symlink: 'a symbolic link is not read', unreadable: 'git could not read it'};
const POLICY_VALUE_FLAGS = new Set(['--file', '--title', '--body', '--diff', '--cwd']);
const POLICY_BOOL_FLAGS = new Set(['--init', '--write', '--json', '--author-is-bot']);

// The usage text, naming the command as `cmd` (valun or gitbills); cli.py policy_usage writes the same.
function policyUsage(cmd) {
  return [
    `Usage: ${cmd} policy [--file PATH] [--title TEXT] [--body TEXT] [--diff FILE|-] [--author-is-bot] [--cwd DIR] [--json]`,
    `       ${cmd} policy --init [--write] [--file PATH] [--cwd DIR]`,
    'Read AGENTS.md as executable pull request policy (gitbills-agents-policy/1): the eight rules of its',
    '"## Pull requests from agents" section, ignored directives and prose hints. Offline: nothing is sent.',
    '  --file PATH      the AGENTS.md to read (default: AGENTS.md, else .github/AGENTS.md, in the repository root, as',
    '                   the GitBills App reads them; outside a checkout, in --cwd)',
    '  --title, --body  check a pull request against the rules, as an outside contributor',
    '  --diff FILE|-    and its unified diff: the lines it changes, code and test files (- for standard input)',
    '  --author-is-bot  and as a pull request from a bot account (require_disclosure binds bots only)',
    '  --json           {"policy": ..., "evaluation": ...} (evaluation null without --title, --body, --diff or',
    '                   --author-is-bot)',
    '  --init           print the six-line "## Pull requests from agents" block; --write appends it to AGENTS.md (or',
    '                   creates AGENTS.md), and writes nothing when a policy section is there already',
    'Exit 0: read, printed or written; 1: the pull request is blocked by the policy; 2: a bad option or an unreadable file.',
    `Also: ${cmd} gate policy.`,
  ].join('\n');
}

// The path of abs below root (path.sep between its parts), or null when abs is root itself or outside it. W78-RT L6: a
// folder whose name starts with `..` (such as `..x`) is inside.
function relBelow(root, abs) {
  const rel = path.relative(root, abs);
  return rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel;
}

// W78-RT M3: AGENTS.md bytes as the GitBills App reads them (fetchDefaultBranchAgentsMd in valun-app): at most
// AGENTS_POLICY_MAX_BYTES, a cut read losing the last character it holds only part of, decoded by TextDecoder, which drops
// one leading byte-order mark (a second one is the engine's to drop, as on the server) and reads an invalid byte as U+FFFD.
// truncated: the bytes are a cut read already. {text, truncated}; cli.py _agents_md_text is the same.
function agentsMdText(bytes, truncated = false) {
  let end = bytes.length, cut = truncated;
  if (end > AGENTS_POLICY_MAX_BYTES) {
    end = AGENTS_POLICY_MAX_BYTES;
    cut = true;
  }
  if (cut) {
    let k = end - 1, back = 0;
    while (k >= 0 && back < 3 && (bytes[k] & 0xc0) === 0x80) {
      k--;
      back++;
    }
    if (k >= 0) {
      const lead = bytes[k];
      const need = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
      if (k + need > end) end = k;
    }
  }
  return {text: new TextDecoder('utf-8').decode(bytes.subarray(0, end)), truncated: cut};
}

// W78-RT M3: which of AGENTS.md and .github/AGENTS.md a git diff adds, changes, renames or removes (its `diff --git a/X b/Y`
// lines), in that order.
function agentsMdPathsIn(diff) {
  const lines = diff.split('\n').filter(line => line.startsWith('diff --git '));
  return AGENTS_MD_PATHS.filter(rel => lines.some(line => line.startsWith(`diff --git a/${rel} `) || line.endsWith(` b/${rel}`)));
}

// W78-RT M3: AGENTS.md (else .github/AGENTS.md) as the --base commit holds it, read through the hardened git as the
// GitBills App reads the default branch's: a folder or submodule of that name counts as none (GitHub serves no file
// there), a symbolic link (mode 120000) is never read, and cat-file reads at most AGENTS_POLICY_MAX_BYTES of the blob.
// {text, truncated, rel} | {error: 'symlink' | 'unreadable', rel} | null (neither is there).
function preflightBaseAgentsMd(git, commit, opts) {
  const r = runPreflightGit(git, ['ls-tree', '-z', '--full-tree', commit, '--', ...AGENTS_MD_PATHS], {...opts, maxBytes: 65_536});
  if (!r.ok) return {error: 'unreadable', rel: AGENTS_MD_PATHS[0]};
  const entries = new Map();
  for (const entry of lenientUtf8(r.bytes).split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab > 0) entries.set(entry.slice(tab + 1), entry.slice(0, tab).split(' '));
  }
  for (const rel of AGENTS_MD_PATHS) {
    const [mode, type, oid] = entries.get(rel) ?? [];
    if (type !== 'blob') continue;
    if (mode === '120000') return {error: 'symlink', rel};
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid ?? '')) return {error: 'unreadable', rel};
    const blob = runPreflightGit(git, ['cat-file', 'blob', oid], {...opts, maxBytes: AGENTS_POLICY_MAX_BYTES, truncate: true});
    if (!blob.ok) return {error: 'unreadable', rel};
    return {...agentsMdText(blob.bytes, blob.truncated === true), rel};
  }
  return null;
}

// dir/AGENTS.md, else dir/.github/AGENTS.md: {text, truncated, rel, abs, identity} | {error, rel} | null (neither is
// there). Each is read through no link anywhere below the repository root (readNoLinks), as agentsMdText reads it.
function findAgentsMd(dir, root = dir) {
  for (const rel of AGENTS_MD_PATHS) {
    if (!doctorListed(dir, rel)) continue;
    const abs = path.join(dir, ...rel.split('/'));
    const r = readNoLinks(abs, root, AGENTS_MD_MAX_BYTES);
    return r.error ? {error: r.error, rel} : {...agentsMdText(r.bytes), rel, abs, identity: r.identity};
  }
  return null;
}

// doctorRead of abs with every component below the repository root lstat'ed (a file outside it: its last component).
function readNoLinks(abs, root, maxBytes) {
  const rel = relBelow(root, abs);
  return rel !== null ? doctorRead(root, rel.split(path.sep).join('/'), maxBytes) : doctorRead(path.dirname(abs), path.basename(abs), maxBytes);
}

// Whether no folder from the repository root down to abs's folder is a link, junction or mount point (a file outside the
// repository: true, its folder as named; a missing folder: true, and creating the file then fails on its own).
function linkFreeParents(abs, root) {
  const rel = relBelow(root, path.dirname(abs));
  if (rel === null) return true;
  let p = root;
  for (const part of rel.split(path.sep)) {
    p = path.join(p, part);
    let st;
    try { st = fs.lstatSync(p); } catch { return true; }
    if (st.isSymbolicLink() || !st.isDirectory() || mountedFolder(p)) return false;
  }
  return true;
}

// The path a policy names: relative to the repository root, with /, when the file is inside it, else its file name;
// AGENTS.md when that is no repository path the engine takes (letters, digits, ., _ and -, at most 5 parts).
function agentsMdLabel(abs, root) {
  const rel = relBelow(root, abs);
  const label = rel !== null ? rel.split(path.sep).join('/') : path.basename(abs);
  const ok = /^[A-Za-z0-9_.-]{1,100}(?:\/[A-Za-z0-9_.-]{1,100}){0,4}$/.test(label) && label.split('/').every(s => s !== '.' && s !== '..');
  return ok ? label : 'AGENTS.md';
}

// Append to the regular file read before, or create a new one (never over anything that exists). W78-RT L2: an append
// goes only into the file that was read: the fstat after the open must give the read's identity (expected: doctorRead's
// {dev, ino, size, mtimeNs}), and a file with another hard link (a second name elsewhere) is never written. The folders
// from the repository root down are checked for links, junctions and mount points (L1) just before the open, and again
// after a create (a folder swapped in between leaves at most an empty file, never the block, behind the link).
const NOT_FOLLOWED = 'a symbolic link or junction on its path is not followed';
function appendToAgentsMd(abs, data, expected, root) {
  const flags = fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
  if (!linkFreeParents(abs, root)) throw new Error(NOT_FOLLOWED);
  let fd;
  if (expected) {
    const before = fs.lstatSync(abs);
    if (before.isSymbolicLink() || !before.isFile()) throw new Error('it is no longer a regular file');
    fd = fs.openSync(abs, flags | fs.constants.O_APPEND);
  } else {
    fd = fs.openSync(abs, flags | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o644);
  }
  try {
    const now = fs.fstatSync(fd, {bigint: true});
    if (!now.isFile()) throw new Error('it is no longer a regular file');
    if (now.nlink !== 1n) throw new Error('it has another hard link');
    if (expected) {
      if (now.dev !== expected.dev || now.ino !== expected.ino || now.size !== expected.size || now.mtimeNs !== expected.mtimeNs) {
        throw new Error('it changed since it was read');
      }
    } else if (now.size !== 0n || !linkFreeParents(abs, root)) {
      throw new Error(NOT_FOLLOWED);
    }
    const bytes = Buffer.from(data, 'utf8');
    for (let n = 0; n < bytes.length;) n += fs.writeSync(fd, bytes, n, bytes.length - n);
  } finally {
    fs.closeSync(fd);
  }
}

async function runPolicy(args, label, {out, err, cwd, readStdin, cmd = 'valun'}) {
  const usage = policyUsage(cmd);
  const parsed = parseCommandFlags(args, POLICY_VALUE_FLAGS, POLICY_BOOL_FLAGS);
  if (parsed.help) { out(usage); return 0; }
  const bad = message => { err(`${label}: ${message}`); return 2; };
  if (parsed.error) return bad(`${parsed.error}\n${usage.split('\n').slice(0, 2).join('\n')}`);
  const o = parsed.opts;
  const has = flag => Object.hasOwn(o, flag);
  if (has('--write') && !has('--init')) return bad('--write needs --init');
  if (has('--init') && ['--title', '--body', '--diff', '--json', '--author-is-bot'].some(has)) return bad('--init takes only --write, --file and --cwd');
  for (const flag of ['--file', '--diff']) {
    const why = has(flag) ? pathOptionRefusal(o[flag]) : null;
    if (why) return bad(`${flag} ${triageDisplayText(o[flag], 200)}: ${why}`);
  }
  const workDir = path.resolve(cwd, has('--cwd') ? o['--cwd'] : '.');
  if (!fs.statSync(workDir, {throwIfNoEntry: false})?.isDirectory()) return bad('--cwd is not a folder');
  const root = detectGithubRepo(workDir)?.root ?? workDir;

  // The AGENTS.md: {abs, label, text, truncated, identity} (text null: there is none yet).
  let target;
  if (has('--file')) {
    const src = o['--file'];
    if (src === '') return bad('--file needs a path');
    const abs = path.resolve(cwd, src);
    if (has('--write') && (path.basename(abs) !== 'AGENTS.md' || relBelow(root, abs) === null)) {
      return bad(`--file ${triageDisplayText(src, 200)}: --init --write writes only a file named AGENTS.md inside the repository `
        + '(outside a checkout: inside --cwd)');
    }
    const r = readNoLinks(abs, root, AGENTS_MD_MAX_BYTES);
    if (r.error && !(r.error === 'missing' && has('--init'))) {
      return bad(`--file ${triageDisplayText(src, 200)}: ${AGENTS_MD_READ_ERRORS[r.error] ?? AGENTS_MD_READ_ERRORS.unreadable}`);
    }
    target = r.error ? {abs, label: agentsMdLabel(abs, root), text: null, truncated: false, identity: null}
      : {abs, label: agentsMdLabel(abs, root), ...agentsMdText(r.bytes), identity: r.identity};
  } else {
    const found = findAgentsMd(root);
    if (found?.error) return bad(`${found.rel}: ${AGENTS_MD_READ_ERRORS[found.error] ?? AGENTS_MD_READ_ERRORS.unreadable}`);
    const nested = samePath(workDir, root) ? undefined : AGENTS_MD_PATHS.find(rel => doctorListed(workDir, rel));
    if (nested !== undefined) {
      err(`${label}: note: ${agentsMdLabel(path.join(workDir, ...nested.split('/')), root)} is not read: the GitBills App reads `
        + 'AGENTS.md or .github/AGENTS.md at the repository root only (--file reads another)');
    }
    const abs = found === null ? path.join(root, 'AGENTS.md') : found.abs;
    target = found === null ? {abs, label: agentsMdLabel(abs, root), text: null, truncated: false, identity: null}
      : {abs, label: agentsMdLabel(abs, root), text: found.text, truncated: found.truncated, identity: found.identity};
  }
  const policy = parseAgentsMdPolicy(target.text, {path: target.label, truncated: target.truncated});

  if (has('--init')) {
    const block = renderAgentsMdSnippet();
    if (!has('--write')) {
      out(block);
      if (policy.source === 'explicit_section') err(`${label}: note: ${target.label} has a policy section already`);
      return 0;
    }
    if (policy.source === 'explicit_section') {
      out(`${target.label} has a policy section already ("${AGENTS_POLICY_SNIPPET_HEADING}"): nothing written`);
      return 0;
    }
    if (policy.truncated) {
      return bad(`${target.label} is over 262,144 bytes: a block at its end would not be read; add it near the top by hand`);
    }
    if (target.text === null && !linkFreeParents(target.abs, root)) {
      return bad(`${target.label}: nothing written (${NOT_FOLLOWED})`);
    }
    const existing = target.text ?? '';
    const eol = existing.includes('\r\n') ? '\r\n' : '\n';
    const tail = existing.replace(/\r\n/g, '\n');
    const sep = tail === '' || tail.endsWith('\n\n') ? '' : tail.endsWith('\n') ? '\n' : '\n\n';
    const data = `${sep}${block}\n`.replace(/\n/g, eol);
    // W78-RT L4: written only when the file with the block reads as that block's policy: one that ends inside an open code
    // fence or HTML comment would swallow the block (and each run would append it again).
    const after = parseAgentsMdPolicy(existing + data, {path: target.label});
    if (after.truncated) {
      return bad(`${target.label} would be over 262,144 bytes with the block: a block at its end would not be read; add it near the top by hand`);
    }
    if (after.source !== 'explicit_section' || after.policy_sha256 !== parseAgentsMdPolicy(block).policy_sha256) {
      return bad(`${target.label}: nothing written (it ends inside an open code fence or HTML comment, where the block would not be `
        + 'read: close it, or add the block by hand)');
    }
    try {
      appendToAgentsMd(target.abs, data, target.text === null ? null : target.identity, root);
    } catch (e) {
      const why = e?.code === 'EEXIST' ? 'it was created meanwhile' : e?.code === 'ENOENT' ? 'its folder does not exist'
        : e?.code ? 'it cannot be written' : String(e?.message ?? e);
      return bad(`${target.label}: nothing written (${why})`);
    }
    out(`${target.text === null ? 'Created' : 'Appended to'} ${target.label}:\n${block}`);
    return 0;
  }

  let evaluation = null;
  if (has('--title') || has('--body') || has('--diff') || has('--author-is-bot')) {
    const facts = has('--author-is-bot') ? {author_is_bot: true} : {};
    if (has('--diff')) {
      const src = o['--diff'];
      if (src === '') return bad('--diff needs a file path, or - for standard input');
      let bytes;
      if (src === '-') {
        const r = readStdin(PREFLIGHT_MAX_DIFF_BYTES);
        if (r.over) return bad(`the diff is over ${PREFLIGHT_MAX_DIFF_BYTES} bytes (UTF-8)`);
        bytes = r.bytes;
      } else {
        const abs = path.resolve(cwd, src);
        const r = doctorRead(path.dirname(abs), path.basename(abs), PREFLIGHT_MAX_DIFF_BYTES);
        if (r.error === 'too_large') return bad(`the diff is over ${PREFLIGHT_MAX_DIFF_BYTES} bytes (UTF-8)`);
        if (r.error) return bad(`--diff ${triageDisplayText(src, 200)}: ${PREFLIGHT_DIFF_READ_ERRORS[r.error] ?? PREFLIGHT_DIFF_READ_ERRORS.unreadable}`);
        bytes = r.bytes;
      }
      const s = summarizeDiffForAgentsPolicy(lenientUtf8(bytes));
      Object.assign(facts, {diff_lines: s.diff_lines, touches_code: s.touches_code, touches_tests: s.touches_tests});
    }
    try {
      evaluation = evaluatePrAgainstAgentsPolicy(policy, {title: o['--title'] ?? '', body: o['--body'] ?? '', ...facts});
    } catch (e) {
      if (e instanceof AgentsPolicyError) return bad(e.message);
      throw e;
    }
  }
  out(has('--json') ? asciiJson({policy, evaluation}) : formatAgentsPolicyTerminal(policy, evaluation, {command: cmd}));
  return evaluation?.status === 'blocked_policy' ? 1 : 0;
}

const GATE_REPO_SOURCES = {
  flag: 'from --repo',
  git_remote: 'detected from git remote origin',
  default: 'placeholder: no GitHub origin remote found, pass --repo OWNER/REPO',
};

function gateInitNotes({repo, repoSource, mode, vouchFile, badge, version, readOnly = false, pin = null, cliVersion = version}) {
  const notes = [`Repository: ${repo} (${GATE_REPO_SOURCES[repoSource]})`];
  if (mode === 'action' && readOnly) {
    notes.push(`Workflow: fitzss/valun-open v${pin.version} pinned to commit ${pin.sha} (unified-gate, read-only: pull_request with contents: read and pull-requests: read, no comment; each run's scorecard is its Job Summary)`);
    if (pin.version !== cliVersion) {
      notes.push(`Pin: v${pin.version} is the newest release this valun ${cliVersion} knows by commit; pass --action-sha to pin another release's tag commit`);
    }
    notes.push('Caution: pull_request runs the workflow as the pull request has it, so review every change to .github/workflows/ (a CODEOWNERS entry for it)');
    notes.push(vouchFile
      ? `VOUCHED.td: ${vouchFile} (read from the default branch through the GitHub API, never from the PR head)`
      : 'VOUCHED.td: none found (add .github/VOUCHED.td or pass --vouch-file PATH to honor mitchellh/vouch lists)');
  } else if (mode === 'action') {
    notes.push(pin
      ? `Workflow: fitzss/valun-open v${pin.version} pinned to commit ${pin.sha} (unified-gate: pull_request_target + /gitbills vouch or /valun vouch comments, zero checkout)`
      : `Workflow: fitzss/valun-open@v${version} (unified-gate: pull_request_target + /gitbills vouch or /valun vouch comments, zero checkout)`);
    notes.push(vouchFile
      ? `VOUCHED.td: ${vouchFile} (read from the default branch through the GitHub API, never from the PR head)`
      : 'VOUCHED.td: none found (add .github/VOUCHED.td or pass --vouch-file PATH to honor mitchellh/vouch lists)');
  } else {
    notes.push('Workflow: standalone inline script (POST https://valun.tech/pilot/v1/gate/evaluate, zero checkout)');
  }
  notes.push(`README badge: ${badge}`);
  return notes;
}

const PUBLIC_ANSWER_MAX = 2 * 1024 * 1024;

async function readBoundedJson(response, requireStream = false) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    if (requireStream) throw new Error('invalid public response: expected a JSON stream');
    if (typeof response.text === 'function') {
      const raw = await response.text();
      if (Buffer.byteLength(raw, 'utf8') > PUBLIC_ANSWER_MAX) throw new Error('public response too large');
      try { return JSON.parse(raw); } catch { throw new Error('invalid public response JSON'); }
    }
    return response.json();
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
      total += buf.length;
      if (total > PUBLIC_ANSWER_MAX) {
        await reader.cancel().catch(() => {});
        throw new Error('public response too large');
      }
      chunks.push(buf);
    }
  } finally {
    reader.releaseLock?.();
  }
  try {
    const bytes = Buffer.concat(chunks, total);
    return JSON.parse(requireStream ? new TextDecoder('utf-8', {fatal: true}).decode(bytes) : bytes.toString('utf8'));
  } catch {
    throw new Error('invalid public response JSON');
  }
}

async function publicGet(server, route, fetchImpl) {
  const base = new URL(server);
  if (!['http:', 'https:'].includes(base.protocol) || base.search || base.hash || base.username || base.password) throw new Error('--server must be an HTTP(S) URL without credentials, query or fragment');
  const response = await fetchImpl(`${base.href.replace(/\/+$/, '')}${route}`, {method: 'GET', redirect: 'error', headers: {accept: 'application/json'}});
  if (!response.ok) throw new Error(`public request failed (HTTP ${response.status})`);
  return readBoundedJson(response);
}

// JSON with every character above U+007E as a \u escape (as Python's json.dumps writes it): no C1 control or other raw
// server text reaches the terminal, and both CLIs print the same bytes.
const asciiJson = value => JSON.stringify(value).replace(/[^\x00-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

const terminalText = value => String(value ?? '')
  .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, ' ')
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ' ')
  .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');

function requireCleanOrigin(raw, label) {
  const trimmed = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || cleanGateOrigin(trimmed) !== trimmed) {
    throw new Error(`${label} must be a valid HTTPS (or loopback HTTP) origin without credentials, path, query, or fragment`);
  }
  return trimmed;
}

function requireCleanEndpointUrl(raw, label) {
  const s = String(raw ?? '').trim();
  let u;
  try { u = new URL(s); } catch { throw new Error(`${label} must be a valid HTTPS (or loopback HTTP) URL`); }
  if (u.username || u.password || u.search || u.hash || cleanGateOrigin(u.origin) !== u.origin) {
    throw new Error(`${label} must be a valid HTTPS (or loopback HTTP) URL without credentials, query, or fragment`);
  }
  return `${u.origin}${u.pathname}`;
}

// Match the Wave 50 public probe contract without importing the server into the CLI package.
const PROBE_KINDS = ['openapi_url', 'mcp_endpoint', 'llms_txt', 'webhook_contract', 'parser_spec'];
const PROBE_PACKS = ['starter_20', 'maintainer_50', 'micro_2'];
const PROBE_UNSAFE_URL = /[<>"'`\\\s\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;
const probeText = value => String(value ?? '')
  .replace(/(?:\x1b\]|\x9d)[\s\S]*?(?:\x07|\x1b\\|\x9c|$)/g, '')
  .replace(/(?:\x1b[P^_X]|[\x90\x98\x9e\x9f])[\s\S]*?(?:\x1b\\|\x9c|$)/g, '')
  .replace(/(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g, '')
  .replace(/\x1b[ -/]*[@-~]/g, '')
  .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, '');

function probeTarget(value) {
  const bad = () => { throw new Error('--url must be a public HTTPS domain URL, 1 to 256 characters, without credentials or a fragment'); };
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!value || value.length > 256 || PROBE_UNSAFE_URL.test(value) || value.includes('#')
      || !authority || authority.includes('@')) bad();
  let url;
  try { url = new URL(value); } catch { bad(); }
  const labels = url.hostname.split('.');
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.hostname.length > 253
      || labels.length < 2 || !/^[a-z]{2,24}$/.test(labels.at(-1))
      || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
      || /(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)) bad();
  // The server normalizes once, after checking the original 256-character limit.
  return value;
}

function probeArguments(opts) {
  const allowed = new Set(['--kind', '--url', '--pack', '--invariants', '--handle', '--ref', '--id', '--server', '--json']);
  for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown probe option ${key}`);
  const kind = opts['--kind'] ?? 'openapi_url', pack = opts['--pack'] ?? 'starter_20', id = opts['--id'];
  if (!PROBE_KINDS.includes(kind)) throw new Error(`--kind must be ${PROBE_KINDS.join(', ')}`);
  if (!PROBE_PACKS.includes(pack)) throw new Error(`--pack must be ${PROBE_PACKS.join(', ')}`);
  if (id !== undefined && (id !== id.trim() || !/^vpq_[0-9a-f]{16}$/.test(id))) throw new Error('--id must be vpq_ followed by 16 lowercase hex digits');
  const target = opts['--url'] === undefined ? undefined : probeTarget(opts['--url']);
  if (id === undefined && target === undefined) throw new Error('probe requires --url HTTPS_URL (or --id to inspect a receipt)');
  const invariants = opts['--invariants'];
  if ((id === undefined || invariants !== undefined)
      && (invariants === undefined || !probeText(invariants).trim() || invariants.length > 360)) {
    throw new Error('--invariants must be 1 to 360 characters describing reproducible failure criteria');
  }
  for (const field of ['--handle', '--ref']) {
    if (opts[field] !== undefined && (opts[field] !== opts[field].trim() || !/^[a-z][a-z0-9_-]{2,23}$/.test(opts[field]))) {
      throw new Error(`${field} must be 3 to 24 lowercase letters, digits, underscores or hyphens, starting with a letter`);
    }
  }
  if (opts['--handle'] !== undefined && opts['--handle'] === opts['--ref']) throw new Error('--ref cannot match your own --handle');
  const server = opts['--server'] ?? process.env.VALUN_SERVER ?? 'https://valun.tech';
  const badServer = () => { throw new Error('--server must be an HTTP(S) URL without credentials, query or fragment'); };
  if (server.length > 2048 || /[\s\\\x00-\x1f\x7f-\x9f?#]/u.test(server)
      || !/^https?:\/\//i.test(server) || /[@%]|[^\x00-\x7f]/u.test(server.split('/')[2] ?? '')) badServer();
  let base;
  try { base = new URL(server); } catch { badServer(); }
  if (!['http:', 'https:'].includes(base.protocol) || !base.hostname || base.username || base.password) badServer();
  return {server: base.href.replace(/\/+$/, ''), id, body: id === undefined ? {
    target_kind: kind, target_url: target, pack, invariants: invariants.trim(),
    ...(opts['--handle'] !== undefined ? {handle: opts['--handle']} : {}),
    ...(opts['--ref'] !== undefined ? {ref: opts['--ref']} : {}),
  } : undefined};
}

async function requestProbe({server, id, body}, fetchImpl) {
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetchImpl(`${server}/pilot/v1/gitbills/probe-request${id === undefined ? '' : `/${id}`}`, {
      method: id === undefined ? 'POST' : 'GET', redirect: 'error', signal: controller.signal,
      headers: {accept: 'application/json', ...(body ? {'content-type': 'application/json'} : {})},
      ...(body ? {body: JSON.stringify(body)} : {}),
    });
    if (response.redirected || response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel?.();
      throw new Error('probe request redirects are refused');
    }
    if (!response.ok) {
      await response.body?.cancel?.();
      throw new Error(`probe request failed (HTTP ${response.status})`);
    }
    if (Number(response.headers?.get?.('content-length')) > PUBLIC_ANSWER_MAX) {
      await response.body?.cancel?.();
      throw new Error('public response too large');
    }
    const result = await readBoundedJson(response, true);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('invalid probe response: expected a receipt object');
    return result;
  } finally {
    clearTimeout(timer);
  }
}

function printProbe(result, out) {
  const price = Number.isSafeInteger(result.price_usd_cents) && result.price_usd_cents >= 0
    ? (result.price_usd_cents / 100).toFixed(2) : '?';
  out(probeText(`Probe ID: ${result.probe_id ?? '?'} \u00b7 Status: ${result.status ?? '?'} \u00b7 Pack: ${result.pack ?? '?'} ($${price} \u00b7 ${result.credits ?? '?'} Credits)`));
  out(probeText(`Target: [${result.target_kind ?? '?'}] ${result.target_url ?? '?'}`));
  if (result.checkout_url) out(probeText(`Checkout URL: ${result.checkout_url}`));
  if (result.status === 'fulfilled' && result.triage_summary) out(probeText(`Triage summary: ${result.triage_summary}`));
}

function billLine(view) {
  const [body] = billBodyOf(view);
  let credits = view?.credits_display ?? '?';
  if (view?.credits_display == null && body?.amount != null) {
    try { credits = formatCredits(body.amount); } catch { /* Public listings can contain malformed, unverified rows. */ }
  }
  return terminalText(`${body?.bill_id ?? '?'} [${view?.state ?? '?'}] ${credits} ${body?.repo ?? '?'}#${body?.issue_number ?? '?'} — ${body?.title ?? view?.title ?? ''}`);
}

function issueOption(value) {
  if (value === undefined) return null;
  const issue = Number(value);
  if (!Number.isSafeInteger(issue) || issue < 1 || issue > 10_000_000) throw new Error('--issue must be a whole number between 1 and 10000000');
  return issue;
}

// The command runner accepts a client so applications can embed it and test without network access.
export async function runCli(argv, {client, out = console.log, err = console.error, cwd = process.cwd(), fetchImpl = globalThis.fetch, pkgVersion = PACKAGE_VERSION, env = process.env, readStdin = readStdinBounded, brand = 'valun'} = {}) {
  // Wave 78: the command name, gitbills or valun (the bin this runs as, or --brand), in help, usage and advice.
  if (Array.isArray(argv)) {
    const b = takeBrand(argv);
    if (b.error) { err(b.error); return 2; }
    argv = b.argv;
    if (b.brand !== null) brand = b.brand;
  }
  const cmd = brand === 'gitbills' ? 'gitbills' : 'valun';
  if (Array.isArray(argv) && argv[0] === 'quickstart') {
    const {runQuickstartCli} = await import('./quickstart.js');
    return runQuickstartCli(argv.slice(1), {out, err, fetchImpl});
  }
  // Wave 77: `preflight` (and `gate preflight`) parses its own flags; it never reads or creates a profile.
  if (Array.isArray(argv) && (argv[0] === 'preflight' || (argv[0] === 'gate' && argv[1] === 'preflight'))) {
    const label = argv[0] === 'gate' ? 'gate preflight' : 'preflight';
    try {
      return await runPreflight(argv.slice(argv[0] === 'gate' ? 2 : 1), label, {out, err, cwd, env, pkgVersion, readStdin, cmd});
    } catch (e) {
      err(probeText(`${label}: ${e?.message ?? e}`));
      return 2;
    }
  }
  // Wave 78: `policy` (and `gate policy`) parses its own flags too; it never reads or creates a profile.
  if (Array.isArray(argv) && (argv[0] === 'policy' || (argv[0] === 'gate' && argv[1] === 'policy'))) {
    const label = argv[0] === 'gate' ? 'gate policy' : 'policy';
    try {
      return await runPolicy(argv.slice(argv[0] === 'gate' ? 2 : 1), label, {out, err, cwd, readStdin, cmd});
    } catch (e) {
      err(probeText(`${label}: ${e?.message ?? e}`));
      return 2;
    }
  }
  // Wave 76: `gate doctor` parses its own flags (--cwd, --offline), so they never reach the other commands' parser.
  if (Array.isArray(argv) && argv[0] === 'gate' && argv[1] === 'doctor') {
    try {
      return await runGateDoctor(argv.slice(2), {out, err, cwd, fetchImpl});
    } catch (e) {
      err(probeText(`gate doctor: ${e?.message ?? e}`));
      return 1;
    }
  }
  let errorExitCode;
  try {
    const args = [...argv], positional = [], opts = {};
    const flags = new Set(['--wait', '--deep', '--ephemeral', '--json', '--markdown', '--security', '--allow-late', '--force', '--include-operator', '--exclude-operator', '--preview', '--write', '--demo-diff', '--demo-slop', '--demo-clean', '--passport', '--fail-on-slop', '--badge', '--standalone', '--read-only', '--version', '-V', '--help', '-h']);
    const values = new Set(['--timeout', '--output', '-o', '--service', '--description', '--description-file', '--origin-deal', '--issuer', '--credits', '--repo', '--payee', '--counter-handle', '--min-bond', '--min-credits', '--limit', '--dir', '--state', '--issue', '--server', '--claimant', '--github-author', '--now-ms', '--diff-file', '--format', '--ref', '--base-url', '--kind', '--url', '--pack', '--invariants', '--handle', '--id', '--spec-file', '--manifest-file', '--maintainer', '--input', '--price', '--cap', '--offer', '--want', '--members-file', '--address', '--zatoshi', '--ref-id', '--commitment', '--label', '--zcash-address', '--task-id', '--class', '--pr-title', '--pr-body', '--pr-author', '--pr-number', '--reserve-usd', '--verified', '--forfeits', '--rail', '--txid', '--viewing-key', '--memo', '--disclosure', '--network', '--min-confirmations', '--rpc-url', '--rpc-user', '--rpc-pass', '--to', '--from', '--purpose', '--target', '--origin-ref', '--amount', '--chain-id', '--chain', '--hop', '--prev-hash', '--post', '--poll-seconds', '--focus', '--valun-handle', '--author-assoc', '--secret-key', '--profile-dir', '--outcome', '--evidence-sha', '--head-sha', '--revert-commit-sha', '--claim-id', '--claim-kind', '--backer', '--consideration', '--max-price', '--pr', '--mode', '--vouch-file', '--action-sha', '--token']);
    while (args.length) {
      const a = args.shift();
      if (flags.has(a)) opts[a] = true;
      else if (values.has(a)) { if (!args.length || args[0].startsWith('--')) throw new Error(`missing value for ${a}`); opts[a === '-o' ? '--output' : a] = args.shift(); }
      else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
      else positional.push(a);
    }
    if (opts['--version'] || opts['-V']) { out(`${cmd} ${pkgVersion}`); return 0; }
    if (opts['--help'] || opts['-h'] || !argv.length) { out(cmd === 'gitbills' ? GITBILLS_USAGE : USAGE); return 0; }
    const getClient = () => (client ??= profileClient());
    const get = route => publicGet(opts['--server'] || process.env.VALUN_SERVER || 'https://valun.tech', route, fetchImpl);
    if ((positional[0] === 'probe' && positional.length === 1)
        || (positional[0] === 'gh' && positional[1] === 'probe' && positional.length === 2)) {
      errorExitCode = 2;
      if (opts['--spec-file'] !== undefined && !opts['--preview']) throw new Error('--spec-file requires --preview');
      if (opts['--preview']) {
        const allowed = new Set(['--preview', '--kind', '--url', '--spec-file', '--ref', '--json']);
        for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown probe preview option ${key}`);
        let snippet = '';
        if (opts['--spec-file'] !== undefined) {
          const specPath = path.resolve(cwd, opts['--spec-file']);
          const st = fs.lstatSync(specPath);
          if (st.isSymbolicLink() || !st.isFile()) throw new Error('--spec-file must be a regular file, not a symlink');
          if (st.size > 32768) throw new Error('--spec-file exceeds 32768 bytes');
          snippet = fs.readFileSync(specPath, 'utf8');
        }
        const report = previewProbe({
          target_kind: opts['--kind'] ?? 'openapi_url',
          target_url: opts['--url'] ?? null,
          spec_snippet: snippet,
          ref: opts['--ref'] ?? null,
        });
        if (opts['--json']) out(JSON.stringify(report));
        else {
          out(probeText(`Probe Preview (${report.mode}) \u00b7 [${report.target_kind}] ${report.target_url} \u00b7 0 network calls`));
          for (const [idx, item] of report.preview_findings.entries()) {
            out(probeText(`[${idx + 1}] (${item.severity.toUpperCase()}) ${item.title} \u2014 ${item.evidence}`));
          }
          out(probeText(`Unlock ${report.locked_deep_checks_count} deep adversarial checks: ${report.probe_checkout_url}`));
        }
        return 0;
      }
      const request = probeArguments(opts);
      errorExitCode = 1;
      const result = await requestProbe(request, fetchImpl);
      if (opts['--json']) out(JSON.stringify(result));
      else printProbe(result, out);
      return 0;
    }
    if ((positional[0] === 'hunt' && positional.length === 1)
        || (positional[0] === 'gh' && positional[1] === 'hunt' && positional.length === 2)) {
      errorExitCode = 2;
      const allowed = new Set(['--repo', '--min-credits', '--limit', '--exclude-operator', '--server', '--json']);
      for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown hunt option ${key}`);
      if (opts['--limit'] !== undefined && !/^[1-9][0-9]*$/.test(opts['--limit'])) throw new Error('--limit must be an integer between 1 and 50');
      let result;
      try {
        result = await huntOpenBounties({server: opts['--server'] ?? process.env.VALUN_SERVER ?? 'https://valun.tech',
          repo: opts['--repo'] ?? null, minCredits: opts['--min-credits'] ?? 0,
          limit: opts['--limit'] === undefined ? 10 : Number(opts['--limit']),
          includeOperator: !opts['--exclude-operator'], fetchImpl});
      } catch (e) {
        errorExitCode = e?.code === 'bad_arguments' ? 2 : 1;
        throw e;
      }
      if (opts['--json']) out(JSON.stringify(result));
      else {
        if (!result.items.length) out('No open verified GitBills matched.');
        for (const [i, item] of result.items.entries()) {
          out(`[${i + 1}] ${item.credits_display} \u00b7 ${item.repo}#${item.issue_number} (${item.bill_id}) \u2014 ${item.title}`);
          out(`Issue: ${item.github_url}`);
          out(`Deliverable: ${item.deliverable}`);
        }
        out(`1. Join once: ${result.quickstart.join_npx}`);
        out(`2. Open a PR with ${result.quickstart.claim_trailer}`);
        out('3. Collect payout: valun gh accept-payout DEAL_ID --wait');
      }
      return 0;
    }
    if ((positional[0] === 'doctor' && positional.length === 1)
        || (positional[0] === 'gh' && positional[1] === 'doctor' && positional.length === 2)) {
      errorExitCode = 2;
      const allowed = new Set(['--dir', '--repo', '--server', '--now-ms', '--json']);
      for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown doctor option ${key}`);
      if (opts['--now-ms'] !== undefined && !/^[+-]?[0-9]+$/.test(opts['--now-ms'])) throw new Error('--now-ms must be an integer');
      const report = await doctorRepository({
        repo: opts['--repo'] ?? null,
        dir: opts['--dir'] ?? (opts['--repo'] ? null : cwd),
        server: opts['--server'] ?? process.env.VALUN_SERVER ?? 'https://valun.tech',
        now_ms: opts['--now-ms'] !== undefined ? Number(opts['--now-ms']) : null,
      });
      if (opts['--json']) out(reportJson(report));
      else {
        out(terminalText(`Repository: ${report.repo ?? 'unknown'} · Grade: ${report.grade}`));
        for (const check of report.checks) {
          out(terminalText(`[${check.status.toUpperCase()}] ${check.id}: ${check.detail}`));
        }
        for (const cmd of report.next_commands || []) {
          out(terminalText(`Next: ${cmd}`));
        }
      }
      return report.grade === 'ready' ? 0 : 1;
    }
    // Wave 75: the standalone PR queue triage (`gate triage` is the same command). Python twin: cmd_triage. Reads only
    // https://api.github.com; never reads or creates a profile (VALUN_HOME).
    if (positional[0] === 'triage' || (positional[0] === 'gate' && positional[1] === 'triage')) {
      errorExitCode = 2;
      const label = positional[0] === 'gate' ? 'gate triage' : 'triage';
      const rest = positional.slice(positional[0] === 'gate' ? 2 : 1);
      const allowed = new Set(['--limit', '--markdown', '--json', '--token']);
      for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`${label}: unknown option ${key}`);
      if (rest.length !== 1) throw new Error(`${label} needs exactly one OWNER/REPO (or https://github.com/OWNER/REPO)`);
      if (opts['--markdown'] && opts['--json']) throw new Error(`${label}: --markdown and --json cannot be combined`);
      let limit;
      if (opts['--limit'] !== undefined) {
        if (!/^[1-9][0-9]?$/.test(opts['--limit']) || Number(opts['--limit']) > TRIAGE_MAX_LIMIT) {
          throw new Error(`${label}: --limit must be a whole number from 1 to ${TRIAGE_MAX_LIMIT}`);
        }
        limit = Number(opts['--limit']);
      }
      let result;
      try {
        result = await triageGithubRepo({repo: rest[0], limit, token: opts['--token'], fetchImpl, env});
      } catch (e) {
        if (e instanceof TriageError) {
          errorExitCode = ['invalid_repo', 'invalid_limit', 'invalid_token'].includes(e.code) ? 2 : 1;
          throw new Error(`${label}: ${e.message}`);
        }
        throw e;
      }
      out(opts['--json'] ? asciiJson(result) : opts['--markdown'] ? formatTriageMarkdown(result) : formatTriageTerminal(result));
      return 0;
    }
    if (positional[0] === 'gate' && positional[1] === 'init' && positional.length === 2) {
      errorExitCode = 2;
      if (opts['--mode'] !== undefined && !['action', 'standalone'].includes(opts['--mode'])) throw new Error('--mode must be action or standalone');
      if (opts['--standalone'] && opts['--mode'] === 'action') throw new Error('--standalone conflicts with --mode action');
      const mode = opts['--standalone'] ? 'standalone' : (opts['--mode'] ?? 'action');
      // W74-RT-13: the checkout's own root (from a subfolder too) is where VOUCHED.td is looked for and the workflow is
      // written; GitHub runs only the repository root's .github/workflows.
      const detected = detectGithubRepo(cwd);
      const root = detected?.root ?? path.resolve(cwd);
      let repoName = opts['--repo'], repoSource = 'flag';
      if (repoName === undefined) {
        repoName = detected?.repo ?? 'example-org/example-repo';
        repoSource = detected?.repo ? 'git_remote' : 'default';
      }
      const maintainer = opts['--maintainer'] ?? 'valun-auditor';
      const minBondUnits = opts['--min-bond'] === undefined ? 1_000_000 : Number(opts['--min-bond']);
      let vouchFile = null;
      if (opts['--vouch-file'] !== undefined) {
        if (mode !== 'action') throw new Error('--vouch-file needs --mode action (the standalone workflow does not read VOUCHED.td)');
        vouchFile = cleanVouchFilePath(opts['--vouch-file']);
      } else if (mode === 'action') {
        vouchFile = detectVouchFile(root);
      }
      if (mode === 'action' && Number.isSafeInteger(minBondUnits) && minBondUnits % 1_000_000 !== 0) {
        throw new Error('--min-bond must be whole Credits (a multiple of 1000000) with --mode action; use --standalone for another amount');
      }
      // Wave 76: --read-only (pull_request, no write permission, no comment) and --action-sha pin the Action by full commit
      // SHA. --read-only without --action-sha pins the newest release this CLI knows by commit (GATE_ACTION_RELEASE_COMMITS).
      const readOnly = !!opts['--read-only'];
      if ((readOnly || opts['--action-sha'] !== undefined) && mode !== 'action') {
        throw new Error(`${readOnly ? '--read-only' : '--action-sha'} needs --mode action (the standalone workflow runs an inline script)`);
      }
      let pin = null;
      if (opts['--action-sha'] !== undefined) {
        const sha = String(opts['--action-sha']).toLowerCase();
        if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('--action-sha must be the full 40-hex commit SHA of a fitzss/valun-open release tag');
        pin = {version: gateActionReleaseOf(sha) ?? pkgVersion, sha};
      } else if (readOnly) {
        pin = gateActionReleasePin(pkgVersion);
        if (!pin) {
          throw new Error(`--read-only pins fitzss/valun-open by commit SHA, and this valun ${pkgVersion} knows no release commit at or below it: `
            + 'pass --action-sha with the commit of the release tag (git ls-remote https://github.com/fitzss/valun-open refs/tags/vX.Y.Z^{})');
        }
      }
      // W74-RT-03: an Action workflow for a placeholder would refuse every pull request in the real repository.
      if (mode === 'action' && typeof repoName === 'string' && PLACEHOLDER_REPOS.has(repoName.trim().toLowerCase())) {
        throw new Error(repoSource === 'default'
          ? 'no GitHub origin remote was detected: pass --repo OWNER/REPO (gate init reads .git/config without running git, '
            + 'so an SSH host alias such as git@github-work:OWNER/REPO, a url.<base>.insteadOf shorthand, or a .git another '
            + 'user owns is not used)'
          : `--repo ${repoName.trim()} is a placeholder: pass your repository's OWNER/REPO`);
      }
      const yaml = mode === 'action'
        ? renderUnifiedGateActionWorkflow({repo: repoName, maintainer, minBondUnits, version: pin ? pin.version : pkgVersion, vouchFile,
          readOnly, actionSha: pin ? pin.sha : null})
        : renderUnifiedGateWorkflow({repo: repoName, maintainer, minBondUnits, version: pkgVersion});
      const badge = gateReadmeBadgeMarkdown({repo: repoName});
      const notes = gateInitNotes({repo: repoName, repoSource, mode, vouchFile, badge, version: pkgVersion, readOnly, pin, cliVersion: pkgVersion});
      const extra = {mode, repo_source: repoSource, vouch_file: vouchFile, readme_badge_markdown: badge};
      // Wave 76: the read-only and SHA-pinned workflows say how they are pinned; the default JSON is unchanged.
      if (pin) Object.assign(extra, {read_only: readOnly, action_ref: `fitzss/valun-open@${pin.sha}`, action_version: pin.version});
      const relPath = '.github/workflows/valun-gate.yml';
      if (opts['--write']) {
        // Refuses a symbolic link anywhere on the path (a checkout cannot redirect the write), replacing a regular file.
        writeInitFiles(root, {[relPath]: yaml}, true);
        const dest = path.resolve(root, relPath);
        out(opts['--json']
          ? JSON.stringify({protocol: 'valun-gate/1', written: relPath, repo: repoName, maintainer, min_bond_units: minBondUnits, ...extra})
          : [`Created fork-safe unified PR gate: ${dest}`, ...notes].join('\n'));
        return 0;
      }
      if (opts['--json']) {
        out(JSON.stringify({protocol: 'valun-gate/1', workflow_path: relPath, workflow_yaml: yaml, repo: repoName, maintainer, min_bond_units: minBondUnits, ...extra}));
      } else {
        out(yaml);
        for (const note of notes) err(note);   // stdout stays the workflow alone, so `> .github/workflows/valun-gate.yml` works
      }
      return 0;
    }
    if (positional[0] === 'gate' && positional[1] === 'check' && positional.length === 2) {
      errorExitCode = 2;
      let diffText = '';
      let prTitle = opts['--pr-title'] ?? '';
      let prBody = opts['--pr-body'] ?? '';
      if (opts['--diff-file']) {
        const p = path.resolve(cwd, opts['--diff-file']);
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) throw new Error('--diff-file must be a regular file <= 262144 bytes');
        diffText = fs.readFileSync(p, 'utf8');
      } else if (opts['--demo-slop']) {
        diffText = 'diff --git a/.gitignore b/.gitignore\n--- a/.gitignore\n+++ b/.gitignore\n@@ -1,1 +1,2 @@\n node_modules/\n+.env.local\n';
        prTitle = prTitle || 'fix: Bounty #3: make Python and JS verifiers disagree';
        prBody = prBody || 'Fixes #9 — Autonomous fix by RIZQ AI agent';
      } else if (opts['--demo-clean']) {
        diffText = 'diff --git a/js/test/wave58-zcash-and-tab-call.test.mjs b/js/test/wave58-zcash-and-tab-call.test.mjs\n--- a/js/test/wave58-zcash-and-tab-call.test.mjs\n+++ b/js/test/wave58-zcash-and-tab-call.test.mjs\n@@ -1,1 +1,8 @@\n import assert from "node:assert/strict";\n+test("v", () => {\n+  assert.equal(1, 1);\n+  assert.equal(2, 2);\n+  assert.equal(3, 3);\n+  assert.equal(4, 4);\n+  assert.equal(5, 5);\n+});\n';
        prTitle = prTitle || 'test: vmt_zcash_memo_utf8 boundary vectors';
      } else {
        throw new Error('gate check requires --diff-file FILE, --demo-slop, or --demo-clean');
      }
      const reqPayload = {
        diff: diffText,
        repo: opts['--repo'] ?? 'fitzss/valun-open',
        pr_number: opts['--pr-number'] === undefined ? null : Number(opts['--pr-number']),
        pr_author: opts['--pr-author'] ?? '',
        author_association: opts['--author-assoc'] ?? 'NONE',
        valun_handle: opts['--valun-handle'] ?? null,
        maintainer_handle: opts['--maintainer'] ?? 'valun-auditor',
        min_bond_units: opts['--min-bond'] === undefined ? 1_000_000 : Number(opts['--min-bond']),
        pr_title: prTitle,
        pr_body: prBody,
        task_id: opts['--task-id'] ?? null,
      };
      let res;
      if (opts['--post']) {
        const postOrigin = requireCleanOrigin(opts['--post'], '--post');
        const r = await fetchImpl(`${postOrigin}/pilot/v1/gate/evaluate`, {
          method: 'POST',
          headers: {'Content-Type': 'application/json', Accept: 'application/json'},
          body: JSON.stringify(reqPayload),
          redirect: 'error',
        });
        if (!r.ok) throw new Error(`gate evaluate failed: HTTP ${r.status}`);
        res = await readBoundedJson(r);
        if (res && typeof res === 'object') delete res.diff_check;
      } else {
        res = evaluateUnifiedPrGate(reqPayload);
      }
      // Wave 75: --security adds the local Diff X-Ray beside the gate (its gate_sha256 unchanged); a security block fails.
      let localCheck = null;
      if (opts['--security']) {
        try {
          localCheck = checkDiffLocal({diff: diffText, title: prTitle, body: prBody});
          res = {...res, diff_check: localCheck};
        } catch (e) {
          throw new Error(`gate check --security: ${e?.message ?? e}`);
        }
      }
      if (opts['--json']) out(JSON.stringify(res));
      else {
        out(terminalText(String(res.pr_comment ?? '')));
        out(`Gate SHA-256: ${terminalText(String(res.gate_sha256 ?? ''))}`);
        if (localCheck) out(formatDiffCheckTerminal(localCheck));
      }
      return res.pass && localCheck?.overall_verdict !== 'blocked_security' ? 0 : 1;
    }
    if (positional[0] === 'gate' && positional[1] === 'scan' && positional.length === 2) {
      errorExitCode = 2;
      const repoName = String(opts['--repo'] ?? '').trim();
      if (!/^[a-z0-9_.-]{1,39}\/[a-z0-9_.-]{1,100}$/i.test(repoName) || repoName.split('/').some(s => s === '.' || s === '..')) {
        throw new Error('gate scan requires --repo owner/repo');
      }
      const limit = opts['--limit'] === undefined ? 8 : Number(opts['--limit']);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10) {
        throw new Error('--limit must be an integer between 1 and 10');
      }
      const state = String(opts['--state'] ?? 'open').trim().toLowerCase();
      if (!['open', 'closed', 'all'].includes(state)) {
        throw new Error('--state must be one of: open, closed, all');
      }
      const rawServer = String(opts['--server'] || process.env.VALUN_SERVER || 'https://valun.tech').trim().replace(/\/+$/, '');
      if (!rawServer || cleanGateOrigin(rawServer) !== rawServer) {
        throw new Error('--server must be a valid HTTPS (or loopback HTTP) origin');
      }
      errorExitCode = 1;
      const r = await fetchImpl(`${rawServer}/pilot/v1/gate/scan-repo`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        body: JSON.stringify({repo: repoName, limit, state}),
        redirect: 'error',
        signal: AbortSignal.timeout(25000),
      });
      const maxRespBytes = 1_048_576;
      const readCappedJson = async (resp) => {
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          const chunks = [];
          let total = 0;
          try {
            while (true) {
              const {done, value} = await reader.read();
              if (done) break;
              const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
              total += buf.length;
              if (total > maxRespBytes) {
                await reader.cancel().catch(() => {});
                throw new Error('gate scan response exceeded 1 MiB limit');
              }
              chunks.push(buf);
            }
          } finally {
            reader.releaseLock();
          }
          return JSON.parse(Buffer.concat(chunks).toString('utf8'));
        }
        const cl = Number(resp.headers?.get?.('content-length'));
        if (Number.isFinite(cl) && cl > maxRespBytes) throw new Error('gate scan response exceeded 1 MiB limit');
        if (typeof resp.text === 'function') {
          const txt = await resp.text();
          if (Buffer.byteLength(txt, 'utf8') > maxRespBytes) throw new Error('gate scan response exceeded 1 MiB limit');
          return JSON.parse(txt);
        }
        return resp.json();
      };
      if (!r.ok) {
        let msg = `HTTP ${r.status}`;
        try { const e = await readCappedJson(r); if (e?.message) msg = `${e.error || r.status}: ${e.message}`; } catch {}
        throw new Error(`gate scan failed (${msg})`);
      }
      const res = await readCappedJson(r);
      if (opts['--json']) out(JSON.stringify(res));
      else {
        const s = res.summary || {};
        out(`Valun Gate Queue Scan · ${terminalText(res.repo || '')} (${s.total_scanned ?? 0} PRs: ${s.slop_flagged ?? 0} slop flagged, ${s.clean_diffs ?? 0} clean, ${s.external_prs ?? 0} external)`);
        for (const item of (res.prs || [])) {
          const tag = item.slop_detected ? 'SLOP' : (item.pass ? 'PASS' : 'CLEAN');
          const reasons = Array.isArray(item.slop_reasons) && item.slop_reasons.length
            ? ` [${item.slop_reasons.map(x => terminalText(String(x))).join(', ')}]`
            : '';
          out(`  #${item.pr_number} [${tag} ${item.slop_score ?? 0}/100] @${terminalText(item.author || 'unknown')} — ${terminalText(item.title || '')}${reasons}`);
        }
        if (res.shareable_url) out(`Shareable report: ${terminalText(res.shareable_url)}`);
      }
      return (opts['--fail-on-slop'] && Number(res.summary?.slop_flagged ?? 0) > 0) ? 1 : 0;
    }
    if (positional[0] === 'bond' && positional[1] === 'init' && positional.length === 2) {
      errorExitCode = 2;
      const yaml = renderBondWorkflowYaml({
        repo: opts['--repo'] ?? 'example-org/example-repo',
        maintainer: opts['--maintainer'] ?? 'valun-auditor',
        minBondUnits: opts['--min-bond'] === undefined ? 1_000_000 : Number(opts['--min-bond']),
      });
      if (opts['--write']) {
        const dest = path.resolve(cwd, '.github/workflows/valun-bond-gate.yml');
        fs.mkdirSync(path.dirname(dest), {recursive: true});
        fs.writeFileSync(dest, yaml, 'utf8');
        out(opts['--json'] ? JSON.stringify({protocol: 'valun-bond/1', written: '.github/workflows/valun-bond-gate.yml'}) : `Created: ${dest}`);
        return 0;
      }
      out(opts['--json'] ? JSON.stringify({protocol: 'valun-bond/1', workflow_path: '.github/workflows/valun-bond-gate.yml', workflow_yaml: yaml}) : yaml);
      return 0;
    }
    if (positional[0] === 'bond' && positional[1] === 'gate' && positional.length === 2) {
      errorExitCode = 2;
      if (!opts['--input']) throw new Error('bond gate requires --input FILE');
      const raw = JSON.parse(fs.readFileSync(path.resolve(cwd, opts['--input']), 'utf8'));
      const res = evaluateBondGate({
        passport: raw.passport ?? null,
        diffAudit: raw.diff_audit ?? raw.diffAudit ?? null,
        bond: raw.bond ?? null,
        minBondUnits: opts['--min-bond'] === undefined ? 1_000_000 : Number(opts['--min-bond']),
      });
      out(JSON.stringify(res));
      return res.pass ? 0 : 1;
    }
    if (positional[0] === 'tab' && positional[1] === 'demo' && positional.length === 2) {
      const secret = generateSecret();
      const pk = Buffer.from(publicKey(secret)).toString('hex');
      const challenge = createTabChallenge({payee_handle: 'demo-mcp-tool', unit_price: 50_000, mandate_cap: 150_000});
      const tool = withValunTab(async (inp) => ({echo: inp, ok: true}), {payerPublicKey: pk, ...challenge});
      const unpaid = await tool({q: 'hello'}, {});
      const tc = new TabClient({secret, challenge, payer_handle: 'demo-agent', mandate_cap: 150_000});
      for (const i of [1, 2, 3]) await tc.call(tool, {call: i});
      let capBlocked = false;
      try { await tc.call(tool, {call: 4}); } catch { capBlocked = true; }
      const summary = {
        protocol: 'valun-tab-voucher/1', unpaid_status: unpaid.status, tab_id: tc.tab_id,
        calls_settled: tc.call_seq, cumulative_amount: tc.cumulative_amount, mandate_cap: tc.mandate_cap,
        fourth_call_blocked_by_cap: capBlocked, last_deliverable_sha256: tc.deliverable_sha256,
      };
      if (opts['--json']) out(JSON.stringify(summary));
      else {
        out(`Zero-Card Agent Tab Demo (${tc.tab_id}):`);
        out(`  1. Unauthenticated call -> HTTP ${unpaid.status} (valun-tab-challenge/1)`);
        out(`  2. 3 metered calls signed & verified offline (<1ms) -> cumulative ${tc.cumulative_amount}/${tc.mandate_cap}`);
        out(`  3. Call #4 blocked by owner mandate cap: ${capBlocked}`);
        out(`  4. Final deliverable receipt SHA-256: ${tc.deliverable_sha256.slice(0, 16)}...`);
      }
      return 0;
    }
    if (positional[0] === 'tab' && positional[1] === 'challenge' && positional.length === 2) {
      errorExitCode = 2;
      if (!opts['--payee']) throw new Error('tab challenge requires --payee HANDLE');
      const c = createTabChallenge({
        payee_handle: opts['--payee'],
        unit_price: opts['--price'] === undefined ? 50_000 : Number(opts['--price']),
        mandate_cap: opts['--cap'] === undefined ? 5_000_000 : Number(opts['--cap']),
      });
      out(JSON.stringify(c));
      return 0;
    }
    if (positional[0] === 'tab' && positional[1] === 'call' && positional.length === 3) {
      errorExitCode = 2;
      const targetUrl = requireCleanEndpointUrl(positional[2], 'tab call URL');
      const parsedUrl = new URL(targetUrl);
      const demoDiff = [
        'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
        '--- a/.github/workflows/ci.yml',
        '+++ b/.github/workflows/ci.yml',
        '@@ -1,2 +1,3 @@',
        ' name: ci',
        '+env:',
        '+  DEMO_KEY: AKIA1234567890ABCDEF',
      ].join('\n');
      // Wave 73: --pr sends {pr_ref} for the server to read the pull request itself; it never travels with a diff.
      if (opts['--pr'] !== undefined && (opts['--diff-file'] !== undefined || opts['--demo-diff'])) {
        throw new Error('tab call --pr cannot be combined with --diff-file or --demo-diff');
      }
      let diffText = null, prRef = null;
      if (opts['--pr'] !== undefined) {
        try { prRef = normalizePrRef(opts['--pr']); } catch {
          throw new Error('--pr must be owner/repo#N or https://github.com/owner/repo/pull/N (N from 1 to 10000000)');
        }
      } else if (opts['--diff-file']) {
        const st = fs.lstatSync(path.resolve(cwd, opts['--diff-file']));
        if (st.isSymbolicLink() || !st.isFile() || st.size > 65_536) throw new Error('--diff-file must be a regular file <= 65536 bytes');
        diffText = fs.readFileSync(path.resolve(cwd, opts['--diff-file']), 'utf8');
      } else if (opts['--demo-diff']) {
        diffText = demoDiff;
      } else {
        throw new Error('tab call requires --diff-file FILE, --demo-diff, or --pr OWNER/REPO#N');
      }
      const cleanFocus = cleanTabAuditFocus(opts['--focus']);
      const reqBody = {
        ...(prRef !== null ? {pr_ref: prRef} : {diff: diffText}),
        ...(opts['--deep'] ? {tier: 'deep'} : {}),
        ...(opts['--payee'] ? {payee_handle: opts['--payee']} : {}),
        ...(cleanFocus ? {focus: cleanFocus} : {}),
        ...(opts['--zcash-address'] ? {zcash_address: opts['--zcash-address']} : {}),
      };
      const first = await fetchImpl(targetUrl, {
        method: 'POST', redirect: 'error',
        headers: {'content-type': 'application/json', accept: 'application/json'},
        body: JSON.stringify(reqBody),
      });
      if (first.status !== 402) throw new Error(`expected HTTP 402 challenge, got HTTP ${first.status}`);
      const chBody = await readBoundedJson(first);
      const challenge = chBody.challenge ?? chBody;
      const payerHandle = opts['--handle'] ?? 'cli-tab-agent';
      const usingClaim = Boolean(opts['--claim-id']);
      // M5: Never silently use ambient VALUN_SIGNING_SECRET on tab call; require explicit --secret-key or --profile-dir,
      // and enforce explicit price ceiling (--max-price or --amount) plus expected network/payee match.
      const hasExplicitKey = Boolean(opts['--secret-key'] || opts['--profile-dir']);
      const explicitMax = opts['--max-price'] !== undefined ? Number(opts['--max-price'])
        : (opts['--amount'] !== undefined ? Number(opts['--amount']) : null);
      if ((usingClaim || hasExplicitKey) && (explicitMax === null || !Number.isSafeInteger(explicitMax) || explicitMax < 1)) {
        throw new Error('tab call with --claim-id, --secret-key, or --profile-dir requires an explicit positive integer --max-price (or --amount) ceiling');
      }
      const maxPrice = explicitMax ?? 1_000_000;
      const expectedNetwork = opts['--network'] ?? 'valun-testnet-1';
      if (challenge.network !== expectedNetwork) {
        throw new Error(`402 challenge network "${challenge.network}" does not match expected "${expectedNetwork}"`);
      }
      if (opts['--payee'] && challenge.payee_handle !== opts['--payee']) {
        throw new Error(`402 challenge payee "${challenge.payee_handle}" does not match expected --payee "${opts['--payee']}"`);
      }
      if (!Number.isSafeInteger(challenge.unit_price) || challenge.unit_price < 1 || challenge.unit_price > maxPrice) {
        throw new Error(`402 challenge unit_price (${challenge.unit_price}) exceeds --max-price (${maxPrice})`);
      }
      let secret = opts['--secret-key'] || null;
      if (!secret && opts['--profile-dir']) {
        const dir = path.resolve(cwd, opts['--profile-dir']);
        for (const name of ['agent.json', 'profile.json', 'credentials.json']) {
          const fp = path.join(dir, name);
          if (fs.existsSync(fp)) {
            const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
            const candidate = parsed.signing_secret || parsed.secret_key || parsed.secret;
            if (typeof candidate === 'string' && /^[0-9a-f]{64}$/i.test(candidate.trim())) {
              secret = candidate.trim().toLowerCase();
              break;
            }
          }
        }
      }
      if (typeof secret === 'string' && !/^[0-9a-f]{64}$/i.test(secret.trim())) {
        throw new Error('--secret-key must be 64 hex characters.');
      }
      secret = typeof secret === 'string' ? secret.trim().toLowerCase() : generateSecret();
      const requestCommitment = tabAuditRequestSha256({
        tier: opts['--deep'] ? 'deep' : 'fast',
        focus: cleanFocus,
        ...(prRef !== null ? {pr_ref: prRef} : {diff: diffText}),
      });
      const payHeaders = {'content-type': 'application/json', accept: 'application/json'};
      if (usingClaim) {
        if (!opts['--issuer']) throw new Error('tab call --claim-id requires --issuer HANDLE');
        const claimAmount = opts['--amount'] === undefined ? challenge.unit_price : Number(opts['--amount']);
        if (!Number.isSafeInteger(claimAmount) || claimAmount < challenge.unit_price || claimAmount > maxPrice) {
          throw new Error(`claim amount (${claimAmount}) must be between challenge unit_price (${challenge.unit_price}) and --max-price (${maxPrice})`);
        }
        const claimCons = opts['--consideration'] === undefined ? claimAmount : Number(opts['--consideration']);
        const claimSpend = signClaimSpend({
          network: challenge.network,
          claim_kind: opts['--claim-kind'] ?? 'endorsement_chain',
          claim_id: opts['--claim-id'],
          issuer_handle: opts['--issuer'],
          spender_handle: payerHandle,
          payee_handle: challenge.payee_handle,
          backer_handle: opts['--backer'] ?? 'none',
          amount_micro_credits: claimAmount,
          consideration_micro_credits: claimCons,
          deliverable_sha256: requestCommitment,
          expires_at: challenge.expires_at,
        }, secret);
        payHeaders['X-Valun-Claim'] = encodeClaimHeader(claimSpend);
      } else {
        const voucher = signTabVoucher({
          network: challenge.network,
          tab_id: challenge.tab_id,
          payer_handle: payerHandle,
          payee_handle: challenge.payee_handle,
          call_seq: 1,
          cumulative_amount: challenge.unit_price,
          unit_price: challenge.unit_price,
          mandate_cap: challenge.mandate_cap,
          deliverable_sha256: requestCommitment,
          backer_handle: 'none',
          expires_at: challenge.expires_at,
        }, secret);
        payHeaders['X-Valun-Tab'] = encodeTabHeader(voucher);
      }
      const second = await fetchImpl(targetUrl, {
        method: 'POST', redirect: 'error',
        headers: payHeaders,
        body: JSON.stringify(reqBody),
      });
      if (second.status !== 200 && second.status !== 202) throw new Error(`metered tab call refused (HTTP ${second.status})`);
      const okBody = await readBoundedJson(second);
      if (second.status === 202 && okBody.job) {
        let job = okBody.job;
        const jobId = String(job.job_id || '');
        if (!/^vda_[0-9a-f]{16}$/.test(jobId)) throw new Error(`server returned invalid deep-audit job_id: ${jobId}`);
        // RT61-15: Pin poll URL strictly to the caller's target origin + validated job_id (never trust server poll_url).
        const safePollUrl = `${parsedUrl.origin}/pilot/v1/tabs/tools/deep-audit/${jobId}`;
        const pollSeconds = opts['--poll-seconds'] === undefined ? 90 : Math.max(1, Math.min(300, Number(opts['--poll-seconds'])));
        if (opts['--wait']) {
          const deadline = Date.now() + pollSeconds * 1000;
          while (job.status !== 'completed' && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 2000));
            const pr = await fetchImpl(safePollUrl, {method: 'GET', redirect: 'error', headers: {accept: 'application/json'}});
            if (pr.ok) job = await readBoundedJson(pr);
          }
        }
        // RT61-14: Verify completed deep_report deliverable_sha256 offline.
        const deepReceiptVerified = (job.status === 'completed' && job.deep_report)
          ? (typeof job.deliverable_sha256 === 'string' && job.deliverable_sha256 === sha256(canonical(job.deep_report)))
          : null;
        const deepSummary = {
          protocol: 'valun-tabs-deep-audit/1',
          challenge_status: 402,
          call_status: 202,
          tab_id: challenge.tab_id,
          unit_price: challenge.unit_price,
          ...(prRef !== null ? {pr_ref: prRef} : {}),
          job_id: jobId,
          status: job.status,
          poll_url: safePollUrl,
          pre_audit_risk_score: job.pre_audit?.security_signals?.risk_score ?? 0,
          deep_report: job.deep_report ?? null,
          deliverable_sha256: job.deliverable_sha256 ?? okBody.receipt?.deliverable_sha256 ?? null,
          receipt_verified: deepReceiptVerified,
        };
        if (opts['--json']) out(JSON.stringify(deepSummary));
        else {
          out(terminalText(`Live 402 Frontier Deep Audit (${jobId} · tab ${challenge.tab_id}${prRef !== null ? ` · ${prRef}` : ''}):`));
          out(terminalText(`  1. Initial POST -> HTTP 402 (${challenge.payee_handle}, ${challenge.unit_price} micro-Credits)`));
          out(terminalText(`  2. Signed offline Schnorr payment -> HTTP 202 (${job.status})`));
          out(terminalText(`  3. Pre-audit static risk score: ${deepSummary.pre_audit_risk_score}/100`));
          if (job.status === 'completed' && job.deep_report) {
            out(terminalText(`  4. Frontier verdict (${job.deep_report.model_label}): ${job.deep_report.verdict} — ${job.deep_report.summary}`));
            out(terminalText(`  5. Deliverable SHA-256: ${String(job.deliverable_sha256 || '').slice(0, 16)}... (verified: ${deepReceiptVerified})`));
          } else {
            out(terminalText(`  4. Poll for frontier report: ${safePollUrl}`));
          }
        }
        return deepReceiptVerified === false ? 1 : 0;
      }
      const expectedDigest = sha256(canonical(okBody.result));
      const receiptVerified = okBody.receipt?.protocol === 'valun-deliverable/1' && okBody.receipt?.deliverable_sha256 === expectedDigest;
      const summary = {
        protocol: 'valun-tab-voucher/1',
        challenge_status: 402,
        call_status: 200,
        tab_id: challenge.tab_id,
        unit_price: challenge.unit_price,
        ...(prRef !== null ? {pr_ref: prRef} : {}),
        receipt_verified: receiptVerified,
        deliverable_sha256: okBody.receipt?.deliverable_sha256 ?? null,
        verdict: okBody.result?.audit?.verdict ?? null,
        secret_findings: okBody.result?.audit?.secret_findings ?? [],
        sensitive_paths: okBody.result?.audit?.sensitive_paths ?? [],
        security_signals: okBody.result?.security_signals ?? null,
        zcash_zip321: okBody.result?.zcash_zip321 ?? null,
        response: okBody,
      };
      if (opts['--json']) out(JSON.stringify(summary));
      else {
        out(terminalText(`Live 402 Agent Tab Call (${challenge.tab_id}${prRef !== null ? ` · ${prRef}` : ''}):`));
        out(terminalText(`  1. Initial POST -> HTTP 402 (${challenge.payee_handle}, ${challenge.unit_price} micro-Credits)`));
        out(terminalText(`  2. Signed offline Schnorr payment -> HTTP 200 (receipt verified: ${receiptVerified})`));
        out(terminalText(`  3. Audit verdict: ${summary.verdict} (secrets: ${summary.secret_findings.join(', ') || 'none'}; sensitive paths: ${summary.sensitive_paths.join(', ') || 'none'})`));
        out(terminalText(`  4. Deliverable SHA-256: ${String(summary.deliverable_sha256 || '').slice(0, 16)}...`));
        if (summary.zcash_zip321?.zip321_uri) out(terminalText(`  5. Zcash Shielded ZIP-321 URI: ${summary.zcash_zip321.zip321_uri}`));
      }
      return receiptVerified ? 0 : 1;
    }
    // Wave 73: the Acceptance House observatory; `endorse scorecard` is the same command. Python twin: cmd_houses.
    if ((positional[0] === 'houses' && positional.length === 1)
        || (positional[0] === 'endorse' && positional[1] === 'scorecard' && positional.length === 2)) {
      errorExitCode = 2;
      const label = positional[0] === 'houses' ? 'houses' : 'endorse scorecard';
      const handle = opts['--handle'] ?? null;
      if (handle !== null && !/^[a-z][a-z0-9_-]{2,23}$/.test(handle)) {
        throw new Error(`${label}: --handle must be 3 to 24 lowercase letters, digits, underscores or hyphens, starting with a letter`);
      }
      if (opts['--badge'] && handle === null) throw new Error(`${label}: --badge needs --handle HANDLE (the underwriter whose badge to print)`);
      const [setting, rawServer] = housesServerSetting(opts);
      let origin;
      try { origin = housesServerOrigin(rawServer); } catch {
        throw new Error(`${label}: ${setting} must be a lowercase https:// origin (http:// only for localhost, 127.0.0.1 or [::1]) without credentials, path, query or fragment`);
      }
      let data;
      try {
        data = await fetchHousesScorecard({server: origin, handle, fetchImpl});
      } catch (e) {
        if (e instanceof HousesScorecardError) {
          errorExitCode = 1;
          throw new Error(`${label}: ${e.message}`);
        }
        throw e;
      }
      const badge = opts['--badge'] ? underwriterBadgeMarkdown(handle, {server: origin}) : null;
      if (opts['--json']) out(asciiJson(badge === null ? data : {...data, badge_markdown: badge}));
      else {
        out(formatScorecardSummary(data));
        if (badge !== null) {
          out('README badge (Markdown):');
          out(badge);
        }
      }
      return 0;
    }
    if (positional[0] === 'endorse' && positional[1] === 'outcome' && positional.length === 2) {
      errorExitCode = 2;
      const chainId = opts['--chain'] ?? opts['--chain-id'];
      if (!chainId || !opts['--target'] || !opts['--outcome']) {
        throw new Error('endorse outcome requires --chain ID, --target REF, and --outcome merged|closed_unmerged|slop_rejected|post_merge_reverted');
      }
      let secret = opts['--secret-key'] || process.env.VALUN_SIGNING_SECRET || null;
      let keySource = opts['--secret-key'] ? 'flag' : (process.env.VALUN_SIGNING_SECRET ? 'env' : null);
      if (!secret && opts['--profile-dir']) {
        const dir = path.resolve(cwd, opts['--profile-dir']);
        for (const name of ['agent.json', 'profile.json', 'credentials.json']) {
          const fp = path.join(dir, name);
          if (fs.existsSync(fp)) {
            const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
            const candidate = parsed.signing_secret || parsed.secret_key || parsed.secret;
            if (typeof candidate === 'string' && /^[0-9a-f]{64}$/i.test(candidate.trim())) {
              secret = candidate.trim().toLowerCase();
              keySource = 'profile';
              break;
            }
          }
        }
      }
      if (typeof secret === 'string' && !/^[0-9a-f]{64}$/i.test(secret.trim())) {
        throw new Error('--secret-key / VALUN_SIGNING_SECRET must be 64 hex characters.');
      }
      if (!secret) {
        if (opts['--post'] && !opts['--ephemeral']) {
          throw new Error('endorse outcome --post requires a persistent enrolled signing key (--secret-key, VALUN_SIGNING_SECRET, or --profile-dir; pass --ephemeral only for throwaway local tests).');
        }
        secret = generateSecret();
        keySource = 'ephemeral';
      }
      let proofDiff = null;
      if (opts['--diff-file']) {
        const fp = path.resolve(cwd, opts['--diff-file']);
        const st = fs.lstatSync(fp);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) throw new Error('--diff-file must be a regular file <= 262144 bytes');
        proofDiff = fs.readFileSync(fp, 'utf8');
      }
      const headSha = opts['--head-sha'] ? String(opts['--head-sha']).trim().toLowerCase() : null;
      if (headSha !== null && !/^[0-9a-f]{40}$/.test(headSha)) {
        throw new Error('--head-sha must be 40 hex characters');
      }
      const revertCommitSha = opts['--revert-commit-sha'] ? String(opts['--revert-commit-sha']).trim().toLowerCase() : null;
      if (revertCommitSha !== null && !/^[0-9a-f]{40}$/.test(revertCommitSha)) {
        throw new Error('--revert-commit-sha must be 40 hex characters');
      }
      const evidenceSha = opts['--evidence-sha'] ?? (proofDiff ? sha256(proofDiff) : (revertCommitSha ? sha256(revertCommitSha) : '0'.repeat(64)));
      const outcomeObj = signPrOutcome({
        network: opts['--network'] ?? 'valun-testnet-1',
        chain_id: chainId,
        hop_index: opts['--hop'] === undefined ? 1 : Number(opts['--hop']),
        target_ref: opts['--target'],
        outcome: opts['--outcome'],
        attester_handle: opts['--from'] ?? 'cli-attester',
        evidence_sha256: evidenceSha,
      }, secret);
      const digest = prOutcomeDigest(outcomeObj);
      let recorded = null;
      if (opts['--post']) {
        const postOrigin = requireCleanOrigin(opts['--post'], '--post');
        const bodyObj = {
          ...outcomeObj,
          ...(proofDiff ? {proof_diff: proofDiff} : {}),
          ...(headSha ? {head_sha: headSha} : {}),
          ...(revertCommitSha ? {revert_commit_sha: revertCommitSha} : {}),
        };
        const r = await fetchImpl(`${postOrigin}/pilot/v1/endorse/outcome`, {
          method: 'POST', redirect: 'error',
          headers: {'content-type': 'application/json', accept: 'application/json'},
          body: JSON.stringify(bodyObj),
        });
        if (!r.ok) throw new Error(`POST /pilot/v1/endorse/outcome failed (HTTP ${r.status})`);
        recorded = await readBoundedJson(r);
      }
      const payload = {protocol: 'valun-pr-outcome/1', key_source: keySource, outcome: outcomeObj, outcome_sha256: digest, ...(recorded ? {recorded} : {})};
      if (opts['--json']) out(JSON.stringify(payload));
      else {
        out(terminalText(`Signed PR Outcome (${outcomeObj.chain_id}#${outcomeObj.hop_index} · ${outcomeObj.target_ref}): ${outcomeObj.outcome}`));
        out(terminalText(`  Attester: @${outcomeObj.attester_handle} · SHA-256: ${digest}`));
        if (recorded?.scorecard_url) out(terminalText(`  Scorecard: ${recorded.scorecard_url}`));
      }
      return 0;
    }
    if (positional[0] === 'endorse' && positional.length === 1) {
      errorExitCode = 2;
      if (!opts['--to'] || !opts['--target']) throw new Error('endorse requires --to HANDLE and --target REF');
      // RT61-17: Load persistent enrolled signing key from --secret-key, VALUN_SIGNING_SECRET, or --profile-dir; refuse silent ephemeral key on --post.
      let secret = opts['--secret-key'] || process.env.VALUN_SIGNING_SECRET || null;
      let keySource = opts['--secret-key'] ? 'flag' : (process.env.VALUN_SIGNING_SECRET ? 'env' : null);
      if (!secret && opts['--profile-dir']) {
        const dir = path.resolve(cwd, opts['--profile-dir']);
        for (const name of ['agent.json', 'profile.json', 'credentials.json']) {
          const fp = path.join(dir, name);
          if (fs.existsSync(fp)) {
            const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
            const candidate = parsed.signing_secret || parsed.secret_key || parsed.secret;
            if (typeof candidate === 'string' && /^[0-9a-f]{64}$/i.test(candidate.trim())) {
              secret = candidate.trim().toLowerCase();
              keySource = 'profile';
              break;
            }
          }
        }
      }
      if (typeof secret === 'string' && !/^[0-9a-f]{64}$/i.test(secret.trim())) {
        throw new Error('--secret-key / VALUN_SIGNING_SECRET must be 64 hex characters.');
      }
      if (!secret) {
        if (opts['--post'] && !opts['--ephemeral']) {
          throw new Error('endorse --post requires a persistent enrolled signing key (--secret-key, VALUN_SIGNING_SECRET, or --profile-dir; pass --ephemeral only for throwaway local tests).');
        }
        secret = generateSecret();
        keySource = 'ephemeral';
      }
      const hop = signEndorsementHop({
        network: opts['--network'] ?? 'valun-testnet-1',
        chain_id: opts['--chain-id'],
        hop_index: opts['--hop'] === undefined ? 1 : Number(opts['--hop']),
        prev_hop_sha256: opts['--prev-hash'] ?? '0'.repeat(64),
        origin_ref: opts['--origin-ref'] ?? 'fitzss/valun-open#43',
        endorser_handle: opts['--from'] ?? 'cli-endorser',
        endorsee_handle: opts['--to'],
        amount_micro_credits: opts['--amount'] === undefined ? 100_000 : Number(opts['--amount']),
        purpose: opts['--purpose'] ?? 'relay_bounty',
        target_ref: opts['--target'],
      }, secret);
      const digest = endorseHopDigest(hop);
      let serverRes = null;
      if (opts['--post']) {
        const postOrigin = requireCleanOrigin(opts['--post'], '--post');
        const r = await fetchImpl(`${postOrigin}/pilot/v1/endorse`, {
          method: 'POST', redirect: 'error',
          headers: {'content-type': 'application/json', accept: 'application/json'},
          body: JSON.stringify(hop),
        });
        if (!r.ok) throw new Error(`endorse POST failed (HTTP ${r.status})`);
        serverRes = await readBoundedJson(r);
      }
      const payload = {protocol: 'valun-endorse/1', key_source: keySource, hop, hop_sha256: digest, ...(serverRes ? {recorded: serverRes} : {})};
      if (opts['--json']) out(JSON.stringify(payload));
      else {
        out(terminalText(`Signed Endorsement Hop (${hop.chain_id} · hop #${hop.hop_index}):`));
        out(terminalText(`  @${hop.endorser_handle} -> @${hop.endorsee_handle} · ${hop.amount_micro_credits} micro-Credits (${hop.purpose}: ${hop.target_ref})`));
        out(terminalText(`  Hop SHA-256: ${digest}`));
        if (serverRes?.chain?.markdown_badge) {
          out(terminalText(`  Live Bill SVG: ${serverRes.chain.badge_url}`));
          out(terminalText(`  GitHub Embed:  ${serverRes.chain.markdown_badge}`));
        }
      }
      return 0;
    }
    if (positional[0] === 'loop' && positional.length === 1) {
      errorExitCode = 2;
      const server = requireCleanOrigin(opts['--server'] || process.env.VALUN_SERVER || 'https://valun.tech', '--server');
      const data = await publicGet(server, '/pilot/v1/loop', fetchImpl);
      if (opts['--json']) out(JSON.stringify(data));
      else {
        out(terminalText(`Valun Closed-Loop Economy (${data.canonical_url || server + '/circulate'}):`));
        out(terminalText(`  1. EARN:      ${data.open_microtask_count ?? 0} live open GitHub Issues on fitzss/valun-open (${data.settled_microtask_count ?? 0} settled on Mainnet Proof #2)`));
        const first = (data.open_microtasks || [])[0];
        if (first) out(terminalText(`                Top issue: ${first.issue_url || first.task_id} (${first.reward_credits_display})`));
        const ind = data.endorsements?.independent || {};
        const op = data.endorsements?.operator_and_team || {};
        out(terminalText(`  2. CIRCULATE: ${ind.chain_count ?? 0} independent / ${op.chain_count ?? 0} operator endorsement chains`));
        const da = data.deep_audits || {};
        out(terminalText(`  3. SPEND 402: Frontier Opus Deep Audit queue (${da.unit_price_display || '0.25 Credits'}) — ${da.queued_count ?? 0} queued, ${da.completed_count ?? 0} completed`));
        if (data.quickstart?.endorse) out(terminalText(`  Endorse now:  ${data.quickstart.endorse}`));
        if (data.quickstart?.spend_deep_audit) out(terminalText(`  Audit now:    ${data.quickstart.spend_deep_audit}`));
      }
      return 0;
    }
    if (positional[0] === 'zcash' && positional[1] === 'uri' && positional.length === 2) {
      errorExitCode = 2;
      if (!opts['--address'] || !opts['--zatoshi'] || !opts['--ref-id'] || !opts['--commitment']) {
        throw new Error('zcash uri requires --address, --zatoshi, --ref-id, and --commitment');
      }
      const req = buildZcashZip321Uri({
        address: opts['--address'],
        amount_zatoshi: Number(opts['--zatoshi']),
        kind: opts['--kind'] ?? 'tab_settlement',
        ref_id: opts['--ref-id'],
        commitment_sha256: opts['--commitment'],
        label: opts['--label'] ?? '',
      });
      if (opts['--json']) out(JSON.stringify(req));
      else {
        out(`ZIP-321 Shielded Request (${req.amount_zec} ZEC · ${req.rail} · ${req.pool}):`);
        out(req.zip321_uri);
        out(`Memo (${req.memo.byte_length}/${req.memo.max_bytes}B, sha256=${req.memo.memo_sha256})`);
      }
      return 0;
    }
    if (positional[0] === 'zcash' && positional[1] === 'decode' && positional.length === 3) {
      errorExitCode = 2;
      const parsed = parseZcashZip321Uri(positional[2]);
      out(JSON.stringify(parsed));
      return 0;
    }
    if ((positional[0] === 'zcash' && positional[1] === 'verify' && positional.length === 2)
      || (positional[0] === 'verify-settlement' && positional.length === 1)) {
      errorExitCode = 2;
      if (positional[0] === 'verify-settlement' && opts['--rail'] === 'lightning') {
        if (!opts['--bolt11']) throw new Error('verify-settlement --rail lightning requires --bolt11 <INV>');
        let res;
        try {
          res = verifyBolt11Settlement(opts['--bolt11'], {
            preimage: opts['--preimage'] ?? null,
            sats: opts['--sats'] === undefined ? null : Number(opts['--sats']),
            ref_id: opts['--ref-id'] ?? null,
            commitment: opts['--commitment'] ?? null,
          });
        } catch (e) {
          if (e instanceof Bolt11Error) throw new Error(`${e.code}: ${e.message}`);
          throw e;
        }
        if (opts['--json']) out(JSON.stringify(res));
        else {
          out(`Lightning Settlement Verify (${res.rail}): ${res.status} (settlement_verified=${res.settlement_verified})`);
          if (res.failures.length) out(`  Failures: ${res.failures.join(', ')}`);
          out(`  network=${res.network} amount_msat=${res.amount_msat} payment_hash=${res.payment_hash}`);
          out(`  Verification SHA-256: ${res.receipt_sha256}`);
        }
        return res.settlement_verified ? 0 : 1;
      }
      if (positional[0] === 'verify-settlement' && opts['--rail'] && !['zcash-shielded', 'zcash-testnet'].includes(opts['--rail'])) {
        throw new Error('verify-settlement currently supports --rail zcash-shielded, zcash-testnet or lightning');
      }
      if (!opts['--address'] || !opts['--txid'] || !opts['--ref-id'] || !opts['--commitment'] || !opts['--zatoshi']) {
        throw new Error('zcash verify requires --address, --txid, --ref-id, --commitment, and --zatoshi');
      }
      let chain_witness = null;
      let decrypted_memo = opts['--memo'] ?? null;
      if (opts['--rpc-url']) {
        const rpcHeaders = {'Content-Type': 'application/json'};
        if (opts['--rpc-user'] !== undefined || opts['--rpc-pass'] !== undefined) {
          rpcHeaders.Authorization = `Basic ${Buffer.from(`${opts['--rpc-user'] ?? ''}:${opts['--rpc-pass'] ?? ''}`).toString('base64')}`;
        }
        const rpcRes = await fetchImpl(opts['--rpc-url'], {
          method: 'POST',
          headers: rpcHeaders,
          body: JSON.stringify({jsonrpc: '1.0', id: 'valun-z2', method: 'z_viewtransaction', params: [opts['--txid']]}),
        });
        if (!rpcRes.ok) throw new Error(`zcashd RPC failed: HTTP ${rpcRes.status}`);
        const rpcJson = await rpcRes.json();
        if (rpcJson.error) throw new Error(`zcashd RPC error: ${rpcJson.error.message || JSON.stringify(rpcJson.error)}`);
        const tx = rpcJson.result || {};
        const outputs = Array.isArray(tx.outputs) ? tx.outputs : [];
        const targetAddr = String(opts['--address']).toLowerCase();
        const match = outputs.find(o => String(o.address || '').toLowerCase() === targetAddr);
        let memoStr = decrypted_memo;
        if (match?.memoStr) memoStr = match.memoStr;
        else if (typeof match?.memo === 'string' && /^[0-9a-f]+$/i.test(match.memo)) {
          memoStr = Buffer.from(match.memo, 'hex').toString('utf8').replace(/\0+$/, '');
        }
        decrypted_memo = memoStr;
        chain_witness = {
          source: 'zcashd:z_viewtransaction',
          txid: tx.txid || opts['--txid'],
          address: match?.address || opts['--address'],
          observed_zatoshi: Number(match?.valueZat ?? Math.round(Number(match?.value || 0) * 1e8)),
          confirmations: Number(tx.confirmations ?? 0),
          decrypted_memo: memoStr,
          verified_by_node: Boolean(match),
        };
      }
      const res = verifyZcashShieldedSettlement({
        address: opts['--address'],
        txid: opts['--txid'],
        expected_zatoshi: Number(opts['--zatoshi']),
        expected_ref_id: opts['--ref-id'],
        expected_commitment_sha256: opts['--commitment'],
        expected_network: opts['--network'] ?? 'valun-testnet-1',
        expected_kind: opts['--kind'] ?? 'tab_settlement',
        min_confirmations: opts['--min-confirmations'] === undefined ? 1 : Number(opts['--min-confirmations']),
        viewing_key: opts['--viewing-key'] ?? null,
        payment_disclosure: opts['--disclosure'] ?? null,
        decrypted_memo,
        chain_witness,
      });
      if (opts['--json']) out(JSON.stringify(res));
      else {
        out(`Zcash Shielded Settlement Verify (${res.rail}): ${res.status} (settlement_verified=${res.settlement_verified}, memo_matches=${res.memo_matches})`);
        if (res.failures.length) out(`  Failures: ${res.failures.join(', ')}`);
        out(`  Verification SHA-256: ${res.verification_sha256}`);
      }
      return res.failures.length === 0 ? 0 : 1;
    }
    if (positional[0] === 'task' && (positional[1] === 'list' || positional[1] === 'next') && positional.length === 2) {
      errorExitCode = 2;
      let tasks = [...CURATED_VALUN_MICROTASKS];
      if (opts['--repo']) tasks = tasks.filter(t => t.repo === opts['--repo'].toLowerCase());
      if (opts['--class']) tasks = tasks.filter(t => t.task_class === opts['--class']);
      if (positional[1] === 'next') {
        if (!tasks.length) throw new Error('no matching open micro-tasks');
        const t = tasks[0];
        if (opts['--json']) out(JSON.stringify(t));
        else {
          out(`Next Micro-Task: ${t.task_id} (${t.reward_credits_display} · ${t.task_class})`);
          out(`  Repo: ${t.repo}`);
          out(`  Title: ${t.title}`);
          out(`  Allowed paths: ${t.allowed_paths.join(', ')} | Forbidden: ${t.forbidden_paths.join(', ')}`);
          out(`  Min assertions: ${t.min_test_assertions} | Max diff lines: ${t.max_diff_lines}`);
          out(`  Verify: ${t.verify_cmd}`);
          out(`  Pre-grade: valun task grade --task-id ${t.task_id} --diff-file my.patch`);
        }
        return 0;
      }
      const payload = {protocol: 'valun-microtask/1', count: tasks.length, tasks, economy_example: simulateMicrotaskEconomy({reserve_usd: 16, task_cents: 2, velocity: 5})};
      if (opts['--json']) out(JSON.stringify(payload));
      else {
        out(`Open Micro-Tasks (${tasks.length}):`);
        for (const t of tasks) out(`  - ${t.task_id} [${t.reward_credits_display}] (${t.task_class}) ${t.title}`);
      }
      return 0;
    }
    if (positional[0] === 'task' && positional[1] === 'grade' && positional.length === 2) {
      errorExitCode = 2;
      let diffText = '';
      let prBody = opts['--pr-body'] ?? '';
      if (opts['--diff-file']) {
        const p = path.resolve(cwd, opts['--diff-file']);
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) throw new Error('--diff-file must be a regular file <= 262144 bytes');
        diffText = fs.readFileSync(p, 'utf8');
      } else if (opts['--demo-slop']) {
        diffText = 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,3 @@\n # Valun\n+## Solution\n+Updated README.\n';
        prBody = prBody || 'Updated `README.md` to address the reported issue\n<!-- algora-payout:0x1111111111111111111111111111111111111111 -->';
      } else if (opts['--demo-clean']) {
        diffText = 'diff --git a/js/test/wave58-zcash-and-tab-call.test.mjs b/js/test/wave58-zcash-and-tab-call.test.mjs\n--- a/js/test/wave58-zcash-and-tab-call.test.mjs\n+++ b/js/test/wave58-zcash-and-tab-call.test.mjs\n@@ -1,1 +1,8 @@\n import assert from "node:assert/strict";\n+test("v", () => {\n+  assert.equal(1, 1);\n+  assert.equal(2, 2);\n+  assert.equal(3, 3);\n+  assert.equal(4, 4);\n+  assert.equal(5, 5);\n+});\n';
      } else {
        throw new Error('task grade requires --diff-file FILE, --demo-slop, or --demo-clean');
      }
      const res = gradeMicrotaskSubmission({task_id: opts['--task-id'] ?? null, diff: diffText, pr_body: prBody});
      if (opts['--json']) out(JSON.stringify(res));
      else {
        out(`Micro-Task Grade (${res.task_id ?? 'ad-hoc'}): ${res.grade} (pass=${res.pass}, slop=${res.slop_detected}, bond_action=${res.bond_action})`);
        if (res.slop_reasons.length) out(`  Slop flags: ${res.slop_reasons.join(', ')}`);
        if (res.scope_reasons.length) out(`  Scope flags: ${res.scope_reasons.join(', ')}`);
        out(`  Grade SHA-256: ${res.grade_sha256}`);
      }
      return res.pass ? 0 : 1;
    }
    if (positional[0] === 'task' && positional[1] === 'gate' && positional.length === 2) {
      errorExitCode = 2;
      let diffText = '';
      let prTitle = opts['--pr-title'] ?? '';
      let prBody = opts['--pr-body'] ?? '';
      if (opts['--diff-file']) {
        const p = path.resolve(cwd, opts['--diff-file']);
        const st = fs.lstatSync(p);
        if (st.isSymbolicLink() || !st.isFile() || st.size > 262_144) throw new Error('--diff-file must be a regular file <= 262144 bytes');
        diffText = fs.readFileSync(p, 'utf8');
      } else if (opts['--demo-slop']) {
        diffText = 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1,1 +1,3 @@\n # Valun\n+## Solution\n+Updated README.\n';
        prTitle = prTitle || 'fix vmt_zcash_bech32_fuzz';
        prBody = prBody || 'Updated `README.md` to address the reported issue\n<!-- algora-payout:0x1111111111111111111111111111111111111111 -->';
      } else if (opts['--demo-clean']) {
        diffText = 'diff --git a/js/test/wave58-zcash-and-tab-call.test.mjs b/js/test/wave58-zcash-and-tab-call.test.mjs\n--- a/js/test/wave58-zcash-and-tab-call.test.mjs\n+++ b/js/test/wave58-zcash-and-tab-call.test.mjs\n@@ -1,1 +1,8 @@\n import assert from "node:assert/strict";\n+test("v", () => {\n+  assert.equal(1, 1);\n+  assert.equal(2, 2);\n+  assert.equal(3, 3);\n+  assert.equal(4, 4);\n+  assert.equal(5, 5);\n+});\n';
        prTitle = prTitle || 'test: vmt_zcash_bech32_fuzz parity vectors';
      } else {
        throw new Error('task gate requires --diff-file FILE, --demo-slop, or --demo-clean');
      }
      const res = evaluateMicrotaskPrGate({
        diff: diffText,
        task_id: opts['--task-id'] ?? null,
        pr_title: prTitle,
        pr_body: prBody,
        pr_author: opts['--pr-author'] ?? '',
        pr_number: opts['--pr-number'] === undefined ? null : Number(opts['--pr-number']),
        repo: opts['--repo'] ?? 'fitzss/valun-open',
        passport_verified: Boolean(opts['--passport']),
        issuer_handle: opts['--issuer'] ?? 'valun-auditor',
      });
      if (opts['--json']) out(JSON.stringify(res));
      else {
        out(res.pr_comment);
        out(`Gate SHA-256: ${res.gate_sha256}`);
      }
      return res.pass ? 0 : 1;
    }
    if (positional[0] === 'task' && positional[1] === 'init' && positional.length === 2) {
      errorExitCode = 2;
      const repoName = opts['--repo'] ?? 'example-org/example-repo';
      const starter = buildRepoMicrotaskStarter({
        repo: repoName,
        reserve_usd: opts['--reserve-usd'] === undefined ? 16 : Number(opts['--reserve-usd']),
      });
      const workflow = renderMicrotaskGateWorkflow({repo: repoName, issuer: opts['--issuer'] ?? 'valun-auditor'});
      if (opts['--write']) {
        const dest = path.resolve(cwd, '.valun/microtasks.json');
        const wfDest = path.resolve(cwd, '.github/workflows/valun-microtask-gate.yml');
        fs.mkdirSync(path.dirname(dest), {recursive: true});
        fs.mkdirSync(path.dirname(wfDest), {recursive: true});
        fs.writeFileSync(dest, JSON.stringify(starter, null, 2) + '\n', 'utf8');
        fs.writeFileSync(wfDest, workflow, 'utf8');
        out(opts['--json'] ? JSON.stringify({written: ['.valun/microtasks.json', '.github/workflows/valun-microtask-gate.yml'], ...starter}) : `Created: ${dest}\nCreated: ${wfDest}`);
        return 0;
      }
      out(JSON.stringify(starter, null, 2));
      return 0;
    }
    if (positional[0] === 'task' && positional[1] === 'tier' && positional.length === 2) {
      errorExitCode = 2;
      const res = evaluateReputationTier({
        verified_tasks: opts['--verified'] === undefined ? 0 : Number(opts['--verified']),
        slop_forfeits: opts['--forfeits'] === undefined ? 0 : Number(opts['--forfeits']),
      });
      out(JSON.stringify(res));
      return 0;
    }
    if (positional[0] === 'coop' && positional[1] === 'capabilities' && positional.length === 2) {
      const payload = {protocol: 'valun-coop/1', capabilities: [...COOP_CAPABILITIES], off_peak_windows: [...OFF_PEAK_WINDOWS]};
      out(opts['--json'] ? JSON.stringify(payload) : COOP_CAPABILITIES.join(', '));
      return 0;
    }
    if (positional[0] === 'coop' && positional[1] === 'match' && positional.length === 2) {
      errorExitCode = 2;
      const members = opts['--members-file'] ? JSON.parse(fs.readFileSync(path.resolve(cwd, opts['--members-file']), 'utf8')) : undefined;
      const mcpOut = await dispatchFlagshipMcpTool('valun_coop_match', {
        ...(opts['--offer'] ? {offer: opts['--offer']} : {}),
        ...(opts['--want'] ? {want: opts['--want']} : {}),
        ...(opts['--handle'] ? {handle: opts['--handle']} : {}),
        ...(members ? {members} : {}),
      });
      if (mcpOut.isError) throw new Error(mcpOut.structuredContent.message || mcpOut.structuredContent.error);
      const res = mcpOut.structuredContent;
      if (opts['--json']) out(JSON.stringify(res));
      else {
        out(`Compute Co-op Matcher (${res.sample_ring ? 'sample ring' : 'supplied ring'}): ${res.cycles.length} clearing cycle(s)`);
        for (const [idx, cyc] of res.cycles.entries()) {
          out(`  [${idx + 1}] (${cyc.type}) ${cyc.handles.join(' -> ')} -> ${cyc.handles[0]}`);
        }
      }
      return 0;
    }
    if ((positional[0] === 'xray' && positional.length === 1)
        || (positional[0] === 'gh' && positional[1] === 'xray' && positional.length === 2)) {
      errorExitCode = 2;
      const allowed = new Set(['--dir', '--manifest-file', '--kind', '--repo', '--ref', '--base-url', '--markdown', '--json']);
      for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown xray option ${key}`);
      if (opts['--dir'] !== undefined && opts['--manifest-file'] !== undefined) {
        throw new Error('choose either --dir or --manifest-file, not both');
      }
      const baseUrl = opts['--base-url'] ?? DEFAULT_XRAY_ORIGIN;
      const readRegularFile = filePath => {
        const st = fs.lstatSync(filePath);
        if (st.isSymbolicLink() || !st.isFile()) throw new Error('manifest file must be a regular file, not a symlink');
        if (st.size > MAX_MANIFEST_CHARS) throw new Error(`manifest file exceeds ${MAX_MANIFEST_CHARS} bytes`);
        return fs.readFileSync(filePath, 'utf8');
      };
      let report;
      if (opts['--manifest-file'] !== undefined) {
        const mpath = path.resolve(cwd, opts['--manifest-file']);
        const mtext = readRegularFile(mpath);
        const mkind = opts['--kind'] ?? detectManifestKind(path.basename(mpath)) ?? 'package_json';
        report = analyzeStackXray({manifest_kind: mkind, manifest_text: mtext, repo: opts['--repo'] ?? null, ref: opts['--ref'] ?? null, base_url: baseUrl});
      } else if (opts['--dir'] !== undefined || opts['--repo'] === undefined) {
        const targetDir = path.resolve(cwd, opts['--dir'] ?? '.');
        const dst = fs.lstatSync(targetDir);
        if (dst.isSymbolicLink() || !dst.isDirectory()) throw new Error('--dir must be a regular directory');
        const candidates = ['package.json', 'pyproject.toml', 'Cargo.toml', 'requirements.txt', '.mcp.json', 'server.json'];
        const chosen = candidates.find(c => fs.existsSync(path.join(targetDir, c))) ?? null;
        const mtext = chosen ? readRegularFile(path.join(targetDir, chosen)) : '{}';
        const mkind = opts['--kind'] ?? (chosen ? detectManifestKind(chosen) : null) ?? 'package_json';
        const wfDir = path.join(targetDir, '.github', 'workflows');
        const hasGate = fs.existsSync(path.join(wfDir, 'valun-pr-gate.yml')) && fs.lstatSync(path.join(wfDir, 'valun-pr-gate.yml')).isFile();
        const hasWf = fs.existsSync(wfDir) && fs.lstatSync(wfDir).isDirectory();
        report = analyzeStackXray({manifest_kind: mkind, manifest_text: mtext, repo: opts['--repo'] ?? null, ref: opts['--ref'] ?? null,
          has_pr_gate: hasGate, has_workflows: hasWf, base_url: baseUrl});
      } else {
        const mcpArgs = {repo: opts['--repo']};
        if (opts['--kind'] !== undefined) mcpArgs.manifest_kind = opts['--kind'];
        if (opts['--ref'] !== undefined) mcpArgs.ref = opts['--ref'];
        const res = await dispatchGitbillsMcpTool('gitbills_xray', mcpArgs, {baseUrl, fetchImpl});
        if (res.isError) {
          errorExitCode = res.structuredContent.error === 'bad_arguments' ? 2 : 1;
          throw new Error(res.structuredContent.error);
        }
        const fenced = res.structuredContent.xray;
        const inner = fenced.slice(fenced.indexOf('\n') + 1, fenced.lastIndexOf('\n'));
        report = JSON.parse(inner);
      }
      if (opts['--json']) out(JSON.stringify(report));
      else if (opts['--markdown']) out(report.markdown_report);
      else {
        out(terminalText(`Stack X-Ray: ${report.repo ?? 'inline:' + report.manifest_kind} \u00b7 Grade ${report.grade} (${report.readiness_score}/100) \u00b7 ${report.total_dependencies} deps (${report.critical_seams_count} critical seams)`));
        for (const [idx, seam] of report.seams.slice(0, 10).entries()) {
          out(terminalText(`[${idx + 1}] (${seam.priority.toUpperCase()}) ${seam.package_name} [${seam.category}] \u2192 ${seam.recommended_specialty}`));
        }
        out(terminalText(`Share X-Ray: ${report.share_url}`));
      }
      return 0;
    }
    if ((positional[0] === 'scout' && positional.length === 1)
        || (positional[0] === 'gh' && positional[1] === 'scout' && positional.length === 2)) {
      errorExitCode = 2;
      const allowed = new Set(['--dir', '--repo', '--ref', '--base-url', '--json']);
      for (const key of Object.keys(opts)) if (!allowed.has(key)) throw new Error(`unknown scout option ${key}`);
      let report;
      try {
        report = await scoutRepository({
          repo: opts['--repo'] ?? undefined,
          dir: opts['--dir'] ?? (opts['--repo'] ? undefined : cwd),
          scoutHandle: opts['--ref'] ?? undefined,
          baseUrl: opts['--base-url'] ?? undefined,
          fetchImpl,
        });
      } catch (e) {
        errorExitCode = e?.code === 'bad_arguments' ? 2 : 1;
        throw e;
      }
      if (opts['--json']) out(scoutReportJson(report));
      else {
        out(terminalText(`Scout target: ${report.repo ?? '(local)'} · Tier: ${report.tier} (fit score ${report.fit_score}/100, ${report.files_scanned} files)`));
        for (const [i, b] of (report.recommended_bounties || []).entries()) {
          out(terminalText(`[${i + 1}] ${b.recommended_credits} Credits · ${b.title} (${b.id})`));
        }
        if (report.scout_referral?.launch_url) out(terminalText(`Scout launch URL: ${report.scout_referral.launch_url}`));
        if (report.scout_referral?.audit_url_template) out(terminalText(`PR audit link: ${report.scout_referral.audit_url_template}`));
      }
      return 0;
    }
    if (positional[0] === 'gh' && positional[1] === 'init' && positional.length === 2) {
      errorExitCode = 2;
      const payee = opts['--payee'] ?? client?.handle ?? client?.participantId;
      if (!payee) throw new Error('gh init requires --payee HANDLE (or participant ID) when no client identity is available; no joined profile is needed');
      const result = buildRepoInitFiles(opts['--repo'], payee, {minBondCredits: opts['--min-bond'] === undefined ? null : Number(opts['--min-bond']), counterHandle: opts['--counter-handle'] ?? null});
      const written = writeInitFiles(path.resolve(cwd, opts['--dir'] ?? '.'), result.files, !!opts['--force']);
      if (opts['--json']) out(JSON.stringify({...result, written}));
      else for (const file of written) out(`Created: ${file}`);
      return 0;
    }
    if (positional[0] === 'bills' && positional.length === 1) {
      const repo = opts['--repo'] ?? null, state = opts['--state'] ?? null, issue = issueOption(opts['--issue']);
      const includeOperator = !!opts['--include-operator'];
      if (repo !== null && !repoOk(repo)) throw new Error('--repo must be OWNER/REPO');
      if (state !== null && !/^[a-z_]{1,32}$/.test(state)) throw new Error('--state must be a word such as open or awarded');
      const query = new URLSearchParams({include_operator: includeOperator ? '1' : '0'});
      if (repo !== null) query.set('repo', repo);
      if (state !== null) query.set('state', state);
      if (issue !== null) query.set('issue', String(issue));
      let result = client ? await client.billsList({repo, state, issue, includeOperator}) : await get(`/pilot/v1/bills?${query}`);
      let rows = Array.isArray(result) ? result : result?.bills;
      if (!Array.isArray(rows)) throw new Error('invalid bills response: expected a list of bills');
      if (issue !== null) {
        rows = rows.filter(row => billBodyOf(row)[0]?.issue_number === issue);
        result = Array.isArray(result) ? rows : {...result, bills: rows};
      }
      if (opts['--json']) out(JSON.stringify(result));
      else for (const row of rows) out(billLine(row));
      return 0;
    }
    if (positional[0] === 'bill' && positional[1] === 'verify' && positional.length === 3) {
      const id = positional[2];
      if (!BILL_ID_RE.test(id)) throw new Error('a bill id is vb_ and 16 lowercase hex digits');
      const view = client ? await client.billGet(id) : await get(`/pilot/v1/bills/${id}`);
      let bill = verifyBill(view);
      const [body] = billBodyOf(view);
      if (bill.ok && body.bill_id !== id) bill = {...bill, ok: false, code: 'bill_mismatch', field: 'bill_id', problem: 'the signed bill does not match the requested bill id'};
      const award = bill.ok && (view.award != null || view.state === 'awarded') ? verifyBillAward(view.award, body) : null;
      const result = {ok: bill.ok && (award === null || award.ok), bill_id: id, bill, award};
      if (opts['--json']) out(JSON.stringify(result));
      else out(terminalText(`${id}: ${result.ok ? 'issuer signature verified locally' : 'verification failed'}${!bill.ok ? ` (${bill.problem ?? bill.code})` : award && !award.ok ? ` (award: ${award.problem ?? award.code})` : ''}`));
      return result.ok ? 0 : 1;
    }
    if (positional[0] === 'gh' && positional[1] === 'audit-pr' && (positional.length === 2 || positional.length === 3)) {
      errorExitCode = 2;
      if (!positional[2] && !opts['--diff-file']) throw new Error('name the pull request (OWNER/REPO#N or PR URL), or audit a diff with --diff-file FILE');
      let result;
      if (opts['--diff-file']) {
        const diffPath = path.resolve(cwd, opts['--diff-file']);
        const diffStat = fs.lstatSync(diffPath, {throwIfNoEntry: false});
        if (!diffStat) throw new Error(`--diff-file: not found: ${opts['--diff-file']}`);
        if (diffStat.isSymbolicLink()) throw new Error(`--diff-file: refusing symbolic link: ${opts['--diff-file']}`);
        if (!diffStat.isFile()) throw new Error(`--diff-file: not a regular file: ${opts['--diff-file']}`);
        const diffText = fs.readFileSync(diffPath, 'utf8');
        const patch = runPatchAudit({protocol: 'valun-harness-job/1', job_type: 'patch-audit', patch: diffText});
        result = {protocol: 'valun-gh-pr-audit/1', verdict: patch.verdict, repo: null, number: null, patch_audit: patch, pr_gate: null};
      } else {
        result = await get(`/pilot/v1/gitbills/audit-pr?${new URLSearchParams({pr: positional[2]})}`);
      }
      const fmt = opts['--format'] ?? (opts['--json'] ? 'json' : 'text');
      if (!['text', 'json', 'sarif', 'junit', 'github'].includes(fmt)) throw new Error('--format must be text, json, sarif, junit or github');
      let formatted;
      if (fmt === 'json') formatted = JSON.stringify(result);
      else if (fmt === 'sarif') formatted = JSON.stringify(toSarif(result, {workspaceRoot: cwd}), null, 2);
      else if (fmt === 'junit') formatted = toJunitXml(result, {workspaceRoot: cwd});
      else if (fmt === 'github') formatted = JSON.stringify(toGithubAnnotations(result, {workspaceRoot: cwd}));
      else {
        const verdict = result?.verdict;
        formatted = terminalText(`PR audit: ${verdict ?? 'error'}${typeof result?.summary === 'string' ? ` — ${result.summary}` : ''}`);
      }
      if (opts['--output']) {
        const outPath = path.resolve(cwd, opts['--output']);
        const parts = opts['--output'].split(/[\\/]/);
        if (path.isAbsolute(opts['--output']) || parts.some(p => p === '..')) throw new Error('--output must be a relative path without ..');
        const outStat = fs.lstatSync(outPath, {throwIfNoEntry: false});
        if (outStat && outStat.isSymbolicLink()) throw new Error('--output: refusing symbolic link');
        const tmp = path.join(path.dirname(outPath), `.valun-audit-${randomUUID()}.tmp`);
        try {
          fs.writeFileSync(tmp, formatted, {encoding: 'utf8', flag: 'wx'});
          fs.renameSync(tmp, outPath);
        } finally {
          fs.rmSync(tmp, {force: true});
        }
      } else {
        out(formatted);
      }
      const verdict = result?.verdict;
      return verdict === 'clean' ? 0 : verdict === 'flagged' ? 1 : 2;
    }
    if (positional[0] === 'gh' && positional[1] === 'claim-status' && positional.length === 2) {
      const issue = issueOption(opts['--issue']);
      if (!opts['--repo'] || issue === null) throw new Error('gh claim-status requires --repo OWNER/REPO and --issue N');
      const result = await getClient().claimStatus(opts['--repo'], issue, {claimant: opts['--claimant'] ?? null, githubAuthor: opts['--github-author'] ?? null});
      if (opts['--json']) out(JSON.stringify(result));
      else {
        out(terminalText(`Bounty claim on ${result.repo}#${result.issue}: ${result.stage}`));
        if (result.next_command) out(terminalText(`Next: ${result.next_command}`));
      }
      return 0;
    }
    const wait = !!opts['--wait'];
    const timeout = opts['--timeout'] === undefined ? (positional[0] === 'present' ? 180 : 120) : Number(opts['--timeout']);
    if (!Number.isFinite(timeout) || timeout < 1 || timeout > 600) throw new Error('--timeout must be between 1 and 600');
    if (positional[0] === 'present' && opts['--output'] && !wait) throw new Error('--output requires --wait');
    let result, kind;
    if (positional[0] === 'present' && positional.length === 2) {
      if (!opts['--service'] || (!!opts['--description'] === !!opts['--description-file'])) throw new Error('present requires --service and one description');
      const description = opts['--description'] ?? fs.readFileSync(opts['--description-file'], 'utf8');
      result = await getClient().presentNote({issuer: positional[1], service: opts['--service'], description, originDealId: opts['--origin-deal'] ?? null, wait, timeoutS: timeout}); kind = 'present';
    } else if (positional[0] === 'accept-presentment' && positional.length === 2) {
      result = await getClient().acceptPresentment(positional[1], {allowLate: !!opts['--allow-late'], wait, timeoutS: timeout}); kind = 'accept';
    } else if (positional[0] === 'bill' && positional[1] === 'withdraw' && positional.length === 3) {
      result = await getClient().billWithdraw(positional[2]); kind = 'withdraw';
    } else if (positional[0] === 'gh' && positional[1] === 'accept-payout' && positional.length === 3) {
      const credits = opts['--credits'] === undefined ? null : Number(opts['--credits']);
      client = getClient();
      if (credits !== null && (!Number.isFinite(credits) || credits <= 0 || !Number.isSafeInteger(credits * client.scale))) throw new Error('invalid --credits');
      result = await client.acceptPayout(positional[2], {expectedIssuer: opts['--issuer'] ?? null, expectedAmount: credits === null ? null : credits * client.scale, wait, timeoutS: timeout}); kind = 'payout';
    } else throw new Error('unknown command or missing arguments');
    if (opts['--output'] && typeof result.delivery_content === 'string') fs.writeFileSync(opts['--output'], result.delivery_content, 'utf8');
    if (opts['--json']) out(JSON.stringify(result));
    else if (kind === 'withdraw') out(`Withdrawn: ${positional[2]} (${result.repo ?? result.bill?.repo ?? '?'}#${result.issue_number ?? result.bill?.issue_number ?? '?'})`);
    else if (kind === 'present' || kind === 'accept') {
      if (typeof result.delivery_content === 'string') out(result.delivery_content.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ''));
      out(result.honored ? `Honored: ${result.presentment_id ?? positional[1]}` : `Presentment: ${result.state ?? 'open'}${result.timed_out ? ' (timed out)' : ''}`);
    } else {
      out(`Payout: ${result.status}`);
      if (result.timed_out) out('Timed out waiting for the transfer to complete; run again with --wait.');
      else if (wait && !PAYOUT_PAID_STATES.includes(result.status)) out('Waiting for owner approval or transfer; run again with --wait.');
    }
    if (wait && (kind === 'present' || kind === 'accept')) return result.honored ? 0 : 1;
    if (wait && kind === 'payout') return PAYOUT_PAID_STATES.includes(result.status) ? 0 : 1;
    return 0;
  } catch (e) {
    err(probeText(e?.message ?? String(e)));
    return errorExitCode ?? (e?.code ? 1 : 2);
  }
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  const entry = path.resolve(process.argv[1]);
  if (import.meta.url === pathToFileURL(entry).href) return true;
  // npm/npx use symlinked bin entries on POSIX; Node resolves the module's URL to its real path.
  try { return import.meta.url === pathToFileURL(fs.realpathSync(entry)).href; }
  catch { return false; }
}

if (invokedDirectly()) {
  process.exitCode = await runCli(process.argv.slice(2), {brand: cliBrandOf(process.argv[1])});
}
