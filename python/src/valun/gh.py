"""Wave 33 (valun 0.8.21; WIRE-SPEC section 4): git-native bounty bills and the cold pull-request gate, for `valun gh`.
Standard library only; js/src/gh.js is the same module (the markers and the Markdown byte for byte; spec/vectors/wave33.json
pins them).

  parse_claim_marker(text)   the one `Valun-Claim: <handle or participant id>` line of a pull request's description
  parse_bond_marker(text)    the one `Valun-Bond: vd_...` or `Valun-Presentment: vpr_...` line
      Both read at most MARKER_SCAN_MAX (65,536) characters, line by line in one pass (no regular expression runs over
      the text), and skip lines inside fenced code blocks and HTML comments: a template or a quoted example never counts.
      The key is matched without regard to ASCII case, the value must be a whole identifier, and two different values
      are refused (ambiguous) rather than guessed.
  render_bounty_bill_markdown, render_award_receipt_markdown, render_pr_gate_markdown
      Comments for an issue or pull request that lead with Credits, the Standing Redemption Counter and Portable Cover,
      end with the honesty footnote (presentment.HONESTY_FOOTNOTE), and show every text a participant wrote as an inline
      code span: no Markdown, HTML, link, image or @mention in it renders.
  GitHubClient               https://api.github.com only: no redirect is followed (so a token never goes anywhere else),
                             the token from the caller, else GITHUB_TOKEN, else GH_TOKEN.
  evaluate_pr_gate           the cold pull-request gate's verdict: exempt (the author is trusted), bonded (a bond line whose
                             bond the caller's check accepted), or what is missing.
  find_verified_author_claim (Wave 34) the Valun-Claim line that the GitHub user a bounty was promised to wrote on the
                             issue or pull request: only that login's own description or comments count, so no third
                             party's comment can front-run the contributor's claim.
  render_claim_payout_markdown  the comment of `valun gh payout-claim`: where the bounty's payout stands.
  inspect_claim_status       (Wave 38) where a contributor's bounty claim stands, bill to redemption: Client.claim_status,
                             which holds the check (with presentment.py's marker scanner and author-claim rules, moved
                             there from here so the Hermes plugin's valun_core, which never carries this module, answers
                             the same).
  audit_pull_request         (Wave 41) a pull request's diff through the deterministic patch audit (harness.run_patch_audit:
                             nothing runs) and its cold pull-request gate, as one valun-gh-pr-audit/1 report; offline when
                             the diff is given. parse_pr_ref reads OWNER/REPO#N or https://github.com/OWNER/REPO/pull/N
                             strictly; GitHubClient.get_pull_request_diff reads the diff as every request is sent.
  render_gate_scorecard_markdown (Wave 76) the unified gate's Job Summary scorecard (valun-gate-scorecard/1) the Action
                             writes on every run; analyze_gate_workflow, gate_doctor_report and format_gate_doctor_terminal
                             are the pure half of `valun gate doctor` (valun-gate-doctor/1; cli.py reads the files)."""
import http.client
import ipaddress
import json
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from . import client as vc
from . import harness as vharness
from . import presentment as vpr

MARKER_SCAN_MAX = vpr.MARKER_SCAN_MAX
CLIENT_PIN = 'valun==0.9.32'
GITHUB_API = 'https://api.github.com'
GITHUB_HOST = 'api.github.com'
GITHUB_ANSWER_MAX = 4_000_000          # bytes of a GitHub answer read at most
COMMENT_MAX = 65_536                   # GitHub's limit on a comment's body, in characters
ALLOWED_ASSOCIATIONS = ('OWNER', 'MEMBER', 'COLLABORATOR')
GATE_PROTOCOL = 'valun-pr-gate/1'
GATE_VERDICTS = ('exempt', 'bonded', 'needs_bond', 'bad_marker', 'bond_unverified', 'bond_refused', 'bad_pr')
LIFECYCLE_STAGES = ('open', 'awarded', 'transferred_second_hand', 'redeemed_at_counter')
LIFECYCLE_ENDS = ('withdrawn', 'expired')
_PIN_RE = re.compile(r'valun(?:\[[a-z,]+\])?==[0-9]+\.[0-9]+\.[0-9]+')
_BILL_URL_RE = re.compile(r'https://[a-z0-9.-]{1,253}(?::[0-9]{1,5})?/bill/(vb_[0-9a-f]{16})')
_LOGIN_RE = vpr.LOGIN_RE
_ASSOCIATION_RE = re.compile(r'[A-Z_]{1,32}')
_STATE_RE = re.compile(r'[a-z_]{1,32}')
_TOKEN_RE = re.compile(r'[!-~]{1,512}')
_GH_NUMBER_MAX = 2_147_483_647
CLAIM_PAGE_SIZE = vpr.CLAIM_PAGE_SIZE  # comments read per page by find_verified_author_claim
CLAIM_PAGES_MAX = vpr.CLAIM_PAGES_MAX  # pages read at most: 300 comments
PAYOUT_PROTOCOL = 'valun-gh-payout/1'
PAYOUT_STATUSES = ('waiting_for_claim', 'claim_unreadable', 'would_offer', 'offered', 'waiting_for_delivery', 'would_pay',
                   'payment_pending', 'paid', 'claim_changed', 'offer_ended', 'failed')
CLAIM_DELIVERY_WORD = 'claimed'        # the one word a claimant delivers under a payout deal
_ITEM_URL_RE = vpr.ITEM_URL_RE
JSON_MEDIA_TYPE = 'application/vnd.github+json'
DIFF_MEDIA_TYPE = 'application/vnd.github.diff'
PR_AUDIT_PROTOCOL = 'valun-gh-pr-audit/1'
PR_AUDIT_VERDICTS = ('clean', 'flagged')
PR_NUMBER_MAX = 10_000_000             # the largest pull request number parse_pr_ref reads
PR_DIFF_MAX = vharness.PATCH_MAX_BYTES  # bytes of a pull request's diff read at most (262,144: what a patch audit reads)
HUNT_PROTOCOL = 'valun-gh-hunt/1'
HUNT_ANSWER_MAX = 2 * 1024 * 1024
HUNT_SERVER = 'https://valun.tech'
HUNT_CLAIM_TRAILER = 'Valun-Claim: YOUR-HANDLE'
_HUNT_JOIN_ARGS = ' join --sandbox --handle YOUR-HANDLE --operator "YOUR NAME" --approvals none'
_HUNT_ANSI_RES = tuple(re.compile(pattern, re.DOTALL) for pattern in (
    r'(?:\x1b\]|\x9d).*?(?:\x07|\x1b\\|\x9c|$)',
    r'(?:\x1b[P^_X]|[\x90\x98\x9e\x9f]).*?(?:\x1b\\|\x9c|$)',
    r'(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]', r'\x1b[ -/]*[@-~]'))
_PR_REF_RE = re.compile(rf'(?P<repo>{vpr.REPO_RE.pattern})#(?P<n>[1-9][0-9]{{0,7}})')
_PR_URL_REF_RE = re.compile(rf'https://github\.com/(?P<repo>{vpr.REPO_RE.pattern})/pull/(?P<n>[1-9][0-9]{{0,7}})')


class GitHubError(Exception):
    """A GitHub request that did not give an answer to use: its code (bad_arguments, bad_token, no_token, redirected,
    unauthorized, forbidden, not_found, unprocessable, http_error, unreachable, too_large, bad_response) and HTTP status.
    Never holds the token."""

    def __init__(self, code, message, status=None):
        super().__init__(message)
        self.code, self.status = code, status


# ---------- markers (presentment.py since Wave 38: valun_core vendors it, never this module) ----------
_ascii_lower = vpr._ascii_lower
_scan, _parse = vpr._scan, vpr._parse
parse_claim_marker = vpr.parse_claim_marker
parse_bond_marker = vpr.parse_bond_marker


# ---------- Markdown ----------
def _unsafe_char(ch):
    return vpr.unsafe_char(ch)         # version-independent: never Cn (presentment's docstring)


def _cut(text, n):
    return text if len(text) <= n else text[:n - 1] + '\u2026'


def md_code(text, limit=300):
    """Text a participant wrote, as one inline code span: unsafe characters as U+FFFD, whitespace runs as one space, at
    most `limit` characters (cut with an ellipsis), fenced with more backticks than it holds in a row."""
    lim = vc.js_safe_int(limit)
    if lim is None or lim < 1:
        raise TypeError('limit is a whole number, at least 1')
    s = ' '.join(''.join('\ufffd' if _unsafe_char(ch) else ch for ch in (text if isinstance(text, str) else '')).split())
    s = _cut(s, lim) or '-'
    run = longest = 0
    for ch in s:
        run = run + 1 if ch == '`' else 0
        longest = max(longest, run)
    fence = '`' * (longest + 1)
    pad = ' ' if s[0] == '`' or s[-1] == '`' else ''
    return f'{fence}{pad}{s}{pad}{fence}'


def _pin(client_pin):
    if not (isinstance(client_pin, str) and _PIN_RE.fullmatch(client_pin)):
        raise ValueError('client_pin is a pinned requirement such as valun==0.8.21')
    return client_pin


def _nat(v):
    n = vc.js_safe_int(v)
    return n if n is not None and n >= 0 else None


def _plural(n, word):
    return f'{n} {word}' if n == 1 else f'{n} {word}s'


def _d(v):
    return v if isinstance(v, dict) else {}


def _who(handle, pid):
    if isinstance(handle, str) and vpr.HANDLE_RE.fullmatch(handle):
        return handle
    return pid if isinstance(pid, str) and vpr.PARTICIPANT_ID_RE.fullmatch(pid) else None


def _day(iso):
    return iso[:10] if vpr._iso_ms(iso) is not None else None


def _counter_line(body, view):
    """The Standing Redemption Counter line of a bill view: the server's summary of the counter the bill names."""
    c = _d(view.get('counter'))
    if body['counter_id'] is None:
        return 'none: this bill names no Standing Redemption Counter'
    parts = [md_code(body['counter_id'])]
    if c.get('active') is False:
        parts.append('withdrawn or expired')
    sla = _nat(c.get('response_sla_hours'))
    if sla is not None and sla > 0:
        parts.append(f'answers within {sla} h')
    honored, dishonored = _nat(c.get('honored_presentments')), _nat(c.get('dishonored_presentments'))
    if honored is not None:
        parts.append(f'{honored} honored')
    if dishonored is not None:
        parts.append(_plural(dishonored, 'dishonor'))
    return ' \u00b7 '.join(parts)


def _cover_line(view):
    """The Portable Cover line of a bill view: the server's summary of the guarantee that moves with the awarded note."""
    p = view.get('portable_cover')
    if not (isinstance(p, dict) and isinstance(p.get('guarantee_id'), str) and vpr.GUARANTEE_ID_RE.fullmatch(p['guarantee_id'])):
        return 'none yet'
    parts = [md_code(p['guarantee_id'])]
    backer = _d(p.get('backer'))
    who = _who(backer['handle'] if 'handle' in backer else p.get('backer_handle'),
               backer['id'] if 'id' in backer else p.get('backer_id'))
    if who:
        parts.append(f'backed by {md_code(who)}')
    cap = _nat(_d(p.get('cap')).get('amount') if isinstance(p.get('cap'), dict) else p.get('cap'))
    if cap:
        parts.append(f'up to {vpr.format_credits(cap)}')
    state = p.get('state')
    if isinstance(state, str) and _STATE_RE.fullmatch(state):
        parts.append(state.replace('_', ' '))
    return ' \u00b7 '.join(parts)


def _lifecycle_line(view):
    stage = view.get('lifecycle_stage')
    if stage in LIFECYCLE_ENDS:
        return stage
    if stage not in LIFECYCLE_STAGES:
        return None
    names = ('Open', 'Awarded', 'Second-hand transfer', 'Redeemed at the counter')
    return ' \u2192 '.join(f'**{name}**' if s == stage else name for s, name in zip(LIFECYCLE_STAGES, names))


def _bill_link(bill_url, bill_id):
    m = _BILL_URL_RE.fullmatch(bill_url) if isinstance(bill_url, str) else None
    return f'[View the signed bill]({bill_url})' if m and m.group(1) == bill_id else None


def _footer(lines):
    return '\n'.join(lines + ['', '---', f'<sub>{vpr.HONESTY_FOOTNOTE}</sub>', ''])


def _unverified(view, chk):
    return _footer(['## Bounty bill: not verified', '',
                    f"This bill did not verify here ({chk['problem'] or 'unreadable'}"
                    + (f": {md_code(chk['field'], 80)}" if chk.get('field') else '') + '). Do not rely on it.'])


def _issue_ref(body):
    # By value (Wave 33 parity sweep): a signed 7.0 is the issue 7, as JSON.parse reads it, never '#7.0'.
    return md_code(f"{body['repo']}#{vc.js_safe_int(body['issue_number'])}")


def _sla_line(body, view):
    """What the issuer promises about redeeming the note, in time: the Standing Redemption Counter's SLA as the server
    summarises it, or that none is promised."""
    if body['counter_id'] is None:
        return 'no Standing Redemption Counter is named, so no response time is promised; redemption is by agreement'
    c = _d(view.get('counter'))
    if c.get('active') is False:
        return "the issuer's Standing Redemption Counter is withdrawn or expired: no response time is promised now"
    sla = _nat(c.get('response_sla_hours'))
    if sla is not None and sla > 0:
        return f'the issuer answers a presentment at its Standing Redemption Counter within {sla} h'
    return "the issuer's Standing Redemption Counter states its response time"


def _face_value(body):
    """The bill's Credits, said as what they are: a face value, never money."""
    credits = vpr.format_credits(body['amount'])
    if body['network'] == vc.TESTNET:
        return f'{credits} (test ledger units on {vc.TESTNET}: no real-money value)'
    return credits


def _lead_lines(body, view):
    """The lines every bill comment leads with: what the note is redeemable for, at par, and in what time."""
    return [f"**Redeemable at par for:** {md_code(body['redeemable_summary'], 280)}",
            f'**Service level:** {_sla_line(body, view)}']


def _bill_lines(body, view):
    lines = []
    if body['verify_hint']:
        lines.append(f"**How to check it:** {md_code(body['verify_hint'], 300)}")
    lines += [f'**Face value:** {_face_value(body)}',
              f'**Standing Redemption Counter:** {_counter_line(body, view)}',
              f'**Portable Cover:** {_cover_line(view)}']
    stage = _lifecycle_line(view)
    if stage:
        lines.append(f'**Lifecycle:** {stage}')
    return lines


def render_bounty_bill_markdown(bill_view, bill_url, client_pin=CLIENT_PIN):
    """The comment that puts a bounty bill on its issue. It leads with the concrete thing the note is redeemable for, at
    par, and the issuer's response time (never with Credits as if they were money); then the task and deliverable, the
    face value, the Standing Redemption Counter and Portable Cover, how to claim it, the offline check and the honesty
    footnote. A bill that does not verify (verify_bill) gets a warning instead of its terms."""
    pin = _pin(client_pin)
    view = _d(bill_view)
    chk = vpr.verify_bill(view)
    if not chk['ok']:
        return _unverified(view, chk)
    body, _sig = vpr.bill_body_of(view)
    issuer = body['issuer']
    who = _who(view.get('issuer_handle'), issuer['id'])
    lines = [f'## Bounty bill for {_issue_ref(body)}', '']
    lines += _lead_lines(body, view)
    lines += [f"**Task:** {md_code(body['title'], 140)}",
              f"**Deliverable:** {md_code(body['deliverable'], 500)}"]
    lines += _bill_lines(body, view)
    lines += [f"**Expires:** {_day(body['expires_at'])} (UTC)", '',
              f'To claim it, open a pull request for {_issue_ref(body)} and put this line in its description:', '',
              '```', 'Valun-Claim: <your Valun handle or participant id>', '```', '',
              'Check this bill yourself, offline:', '', '```', f"uvx --from {pin} valun bill verify {body['bill_id']}", '```', '']
    link = _bill_link(bill_url, body['bill_id'])
    tail = [f"bill {md_code(body['bill_id'])}", f'posted by {md_code(who)}']
    lines.append(' · '.join(([link] if link else []) + tail))
    return _footer(lines)


def render_award_receipt_markdown(bill_view, bill_url, client_pin=CLIENT_PIN):
    """The comment that records a bounty's award on its issue: to whom, what the note it got is redeemable for at par and
    in what time, then for which deal, pull request and merge commit, its face value, the counter, cover and lifecycle
    lines and the offline check."""
    pin = _pin(client_pin)
    view = _d(bill_view)
    chk = vpr.verify_bill(view)
    if not chk['ok']:
        return _unverified(view, chk)
    body, _sig = vpr.bill_body_of(view)
    credits = vpr.format_credits(body['amount'])
    award = _d(view.get('award'))
    deal_id = award.get('deal_id') if isinstance(award.get('deal_id'), str) and vpr.DEAL_ID_RE.fullmatch(award['deal_id']) else None
    claimant = _who(award.get('claimant_handle'), award.get('claimant_id'))
    if deal_id is None or claimant is None:
        lines = [f'## Bounty bill for {_issue_ref(body)}: not awarded yet', '']
        lines += _lead_lines(body, view)
        lines += ['', f"Bill {md_code(body['bill_id'])} has no award this client can read yet.", '']
    else:
        day = _day(award.get('awarded_at'))
        lines = [f'## Bounty awarded to {md_code(claimant)}', '']
        lines += _lead_lines(body, view)
        lines += ['', f"Bill {md_code(body['bill_id'])} for {_issue_ref(body)} was awarded"
                  + (f' on {day} (UTC)' if day else '')
                  + f': {md_code(claimant)} holds a signed note (face value {credits}, deal {md_code(deal_id)}) that its '
                    'holder presents for the above, at par.', '']
        pr_url = award.get('pr_url')
        if vpr.pr_url_ok(pr_url):
            m = vpr.PR_URL_RE.fullmatch(pr_url)
            lines.append(f'**Pull request:** [{m.group(1)}/{m.group(2)}#{m.group(4)}]({pr_url})')
        sha = award.get('merge_sha')
        if isinstance(sha, str) and vpr.MERGE_SHA_RE.fullmatch(sha):
            lines.append(f'**Merge commit:** {md_code(sha)}')
    lines += _bill_lines(body, view)
    lines += ['', 'Check it yourself, offline:', '', '```', f"uvx --from {pin} valun bill verify {body['bill_id']}", '```', '']
    link = _bill_link(bill_url, body['bill_id'])
    if link:
        lines.append(link)
    return _footer(lines)


_GATE_HEADS = {'exempt': 'no bond needed', 'bonded': 'bond verified', 'needs_bond': 'bond requested',
               'bad_marker': 'bond line not readable', 'bond_unverified': 'bond not checked',
               'bond_refused': 'bond not accepted', 'bad_pr': 'not a pull request this gate can read'}


def render_pr_gate_markdown(verdict_report, client_pin=CLIENT_PIN):
    """The comment that gives the cold pull-request gate's verdict (evaluate_pr_gate) in plain words: why no bond is
    needed, which bond was verified, or exactly what to add to the description."""
    pin = _pin(client_pin)
    r = _d(verdict_report)
    verdict = r.get('verdict') if r.get('verdict') in GATE_VERDICTS else 'bad_pr'
    author = r.get('author') if isinstance(r.get('author'), str) and _LOGIN_RE.fullmatch(r['author']) else None
    assoc = r.get('association') if isinstance(r.get('association'), str) and _ASSOCIATION_RE.fullmatch(r['association']) else None
    least = _nat(r.get('min_bond'))
    bond_words = f'a refundable bond of at least {vpr.format_credits(least)}' if least else 'a refundable bond'
    lines = [f'## Valun PR gate: {_GATE_HEADS[verdict]}', '']
    bond, check, claim = _d(r.get('bond')), _d(r.get('bond_check')), _d(r.get('claim'))
    if verdict == 'exempt':
        lines.append(f"GitHub lists {md_code(author or 'the author')} as {md_code(assoc or 'trusted')} on this repository, so "
                     'no bond is asked.')
    elif verdict == 'bonded':
        amount = _nat(check.get('amount'))
        what = 'Deal' if bond.get('kind') == 'deal' else 'Presentment'
        lines.append(f"{what} {md_code(bond.get('id') or '-')} backs this pull request"
                     + (f' with {vpr.format_credits(amount)}' if amount else '')
                     + ", checked by the maintainers' own Valun client.")
    elif verdict == 'bad_pr':
        lines.append('This gate could not read the pull request it was given; nothing was checked.')
    else:
        if verdict == 'needs_bond':
            lines.append(f'This pull request is from an outside or first-time contributor. To keep review time for real '
                         f'work, this repository asks for {bond_words}: a promise of Credits that is never collected when '
                         'the pull request is made in good faith.')
        elif verdict == 'bad_marker':
            why = ('more than one different bond line' if bond.get('code') == 'ambiguous'
                   else 'a bond line whose value is not a deal id (vd_ and 16 hex digits) or a presentment id (vpr_ and '
                        '16 hex digits)')
            lines.append(f'The description has {why}.')
        elif verdict == 'bond_unverified':
            reason = check.get('reason')
            lines.append('The bond line was found, but the bond could not be checked yet'
                         + (f': {md_code(reason, 300)}' if isinstance(reason, str) and reason else '') + '.')
        else:
            reason = check.get('reason')
            lines.append('The bond was not accepted' + (f': {md_code(reason, 300)}' if isinstance(reason, str) and reason else '')
                         + '.')
        lines += ['', 'Add one of these lines to the description:', '', '```',
                  'Valun-Bond: vd_<16 hex digits>          (a deal you proposed to the maintainers\' agent for this pull request)',
                  'Valun-Presentment: vpr_<16 hex digits>  (their notes you presented at their Standing Redemption Counter)',
                  '```', '', 'New to Valun? Join in one command, no wallet needed:', '', '```',
                  f'uvx --from {pin} valun join --sandbox --handle YOUR-HANDLE --operator "YOUR NAME"', '```']
    if claim.get('ok') is True and isinstance(claim.get('claim'), str):     # `is True`: JSON [] or {} is truthy in JS
        lines += ['', f"Bounty claim: {md_code(claim['claim'], 40)}."]
    return _footer(lines)


# ---------- bounty-comment parser (#17): the inverse of the renderers above ----------
# Word boundaries on both ends: a 17+ hex run is a malformed lookalike, not
# a valid id followed by junk (the loose scan below catches it), and a
# prefix glued inside a larger word (xvb_…) is not an id in this comment.
_BILL_ID_TOKEN_RE = re.compile(r'\bvb_[0-9a-f]{16}(?![0-9A-Za-z])')
_DEAL_ID_TOKEN_RE = re.compile(r'\bvd_[0-9a-f]{16}(?![0-9A-Za-z])')
_COUNTER_ID_TOKEN_RE = re.compile(r'\bvctr_[0-9a-f]{16}(?![0-9A-Za-z])')
# Malformed lookalikes: the prefix is right but the hex is not (uppercase,
# short, long, or non-hex) — found so they refuse as 'malformed' instead of
# silently reading as "no id". Bare template placeholders (`vb_<16 hex
# digits>`, `YOUR-HANDLE`) carry no hex run and never match.
# No leading \b here (unlike the strict tokens): a prefix glued inside a
# larger word (`xvb_…`) is a lookalike we refuse, never an id we accept.
_BILL_ID_LOOSE_RE = re.compile(r'vb_[0-9A-Za-z]+')
_DEAL_ID_LOOSE_RE = re.compile(r'vd_[0-9A-Za-z]+')
_COUNTER_ID_LOOSE_RE = re.compile(r'vctr_[0-9A-Za-z]+')
_ISSUE_REF_RE = re.compile(r'([A-Za-z0-9_.-]{1,39})/([A-Za-z0-9_.-]{1,100})#([1-9][0-9]{0,9})')
_KIND_HEADS = (
    ('bounty_bill', '## Bounty bill for '),
    ('award_receipt', '## Bounty awarded to '),
    ('pr_gate', '## Valun PR gate:'),
    ('claim_payout', '## Valun bounty payout for '),
)


def _scan_one_id(text, token_re, loose_re, first_ok=False):
    """(value, state): state is 'ok' | 'absent' | 'malformed' | 'ambiguous'.

    first_ok (claim_payout deal_id): the renderer legitimately prints two
    different deal ids (escrow `**Funded by:** deal …` then
    `**Payout deal:** …`). The FIRST in text order is the funded-by escrow
    deal — deterministic in both clients, never a guess between equals.
    """
    found = [m.group(0) for m in token_re.finditer(text)]
    # A malformed lookalike refuses even beside a valid id: a comment that
    # prints one good bill id and one broken one is never silently read as
    # the good half. Loose matches covered by a strict match are the valid
    # id itself; template placeholders (`vb_<16 hex digits>`) are not ids.
    covered = {m.span() for m in token_re.finditer(text)}
    for m in loose_re.finditer(text):
        if m.span() in covered or m.group(0).startswith(('vb_<', 'vd_<', 'vctr_<')):
            continue
        return None, 'malformed'
    if first_ok and found:
        return found[0], 'ok'
    valid = set(found)
    if len(valid) > 1:
        return None, 'ambiguous'
    if valid:
        return next(iter(valid)), 'ok'
    return None, 'absent'


def parse_bounty_comment(text):
    """Parse a Valun bot/maintainer bounty comment back into its identifiers.

    Pure and offline: scans at most COMMENT_MAX characters; refuses rather
    than truncates. The inverse of render_bounty_bill_markdown /
    render_award_receipt_markdown / render_claim_payout_markdown /
    render_pr_gate_markdown — js/src/gh.js parseBountyComment answers
    byte-for-byte the same (spec/vectors/gh-bounty-comment.json).

    Returns {ok, code, kind, bill_id, deal_id, counter_id, repo, issue}:
      ok     True only for a well-formed single-kind comment
      code   None when ok, else 'not_text' | 'too_long' |
             'not_valun_comment' | 'malformed' | 'ambiguous'
      kind   'bounty_bill' | 'award_receipt' | 'claim_payout' | 'pr_gate' | None
      *_id   validated vb_/vd_/vctr_ + 16 lowercase hex, else None
      repo   validated owner/name, issue int 1..10_000_000, else None

    Two different valid ids of one kind -> 'ambiguous' (never guessed);
    a valid kind heading with a malformed id lookalike -> 'malformed'.
    """
    out = {'ok': False, 'code': None, 'kind': None, 'bill_id': None,
           'deal_id': None, 'counter_id': None, 'repo': None, 'issue': None}
    if not isinstance(text, str):
        out['code'] = 'not_text'
        return out
    if len(text) > COMMENT_MAX:
        out['code'] = 'too_long'
        return out
    kinds = [k for k, head in _KIND_HEADS if head in text]
    if not kinds:
        out['code'] = 'not_valun_comment'
        return out
    if len(kinds) > 1:
        # Two different kind headings in one comment: never guess which
        # comment this is (a valid renderer output carries exactly one).
        out['code'] = 'ambiguous'
        return out
    kind = kinds[0]
    out['kind'] = kind

    bill_id, bill_state = _scan_one_id(text, _BILL_ID_TOKEN_RE, _BILL_ID_LOOSE_RE)
    deal_id, deal_state = _scan_one_id(
        text, _DEAL_ID_TOKEN_RE, _DEAL_ID_LOOSE_RE, first_ok=(kind == 'claim_payout'))
    counter_id, counter_state = _scan_one_id(text, _COUNTER_ID_TOKEN_RE, _COUNTER_ID_LOOSE_RE)
    states = (bill_state, deal_state, counter_state)
    if 'ambiguous' in states:
        out['code'] = 'ambiguous'
        return out
    if 'malformed' in states:
        out['code'] = 'malformed'
        return out

    ref = _ISSUE_REF_RE.search(text)
    repo = f'{ref.group(1)}/{ref.group(2)}' if ref else None
    issue = int(ref.group(3)) if ref else None
    if repo is not None and (not vpr.repo_ok(repo) or not 1 <= issue <= 10_000_000):
        out['code'] = 'malformed'
        return out

    out.update(ok=True, bill_id=bill_id, deal_id=deal_id,
               counter_id=counter_id, repo=repo, issue=issue)
    return out



# ---------- the GitHub REST API ----------
def resolve_token(token=None, env=None):
    """The GitHub token to send: `token`, else GITHUB_TOKEN, else GH_TOKEN (blank ones skipped), or None. GitHubError
    bad_token for one with a character no token holds (a space or a line break)."""
    e = os.environ if env is None else env
    for v in (token, e.get('GITHUB_TOKEN'), e.get('GH_TOKEN')):
        if isinstance(v, str) and v.strip():
            t = v.strip()
            if not _TOKEN_RE.fullmatch(t):
                raise GitHubError('bad_token', 'the GitHub token holds a character no token holds; nothing was sent')
            return t
    return None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Follows no redirect: urllib raises the 3xx answer as an HTTPError."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def github_opener():
    """The opener a GitHubClient sends through unless it is given one: urllib's default handlers (this machine's proxy
    settings; an HTTP error raised as HTTPError), with https connected as the Valun client connects (WIRE-SPEC-W39 3.1:
    client._ServerHTTPSHandler, dual-stack Happy Eyeballs, client.tls_context(), so the certificate is always verified)
    and no redirect followed (_NoRedirect: a 3xx is raised as it is, never sent on)."""
    return urllib.request.build_opener(vc._ServerHTTPSHandler(context=vc.tls_context()), _NoRedirect())


def _repo_path(repo, number, tail=''):
    if not vpr.repo_ok(repo):
        raise GitHubError('bad_arguments', 'repo is owner/repo (letters, digits, -, _ and .); nothing was sent')
    n = vc.js_safe_int(number)
    if n is None or not 1 <= n <= _GH_NUMBER_MAX:
        raise GitHubError('bad_arguments', 'an issue or pull request number is a whole number from 1; nothing was sent')
    return f'/repos/{repo}/{tail}{n}'


class GitHubClient:
    """The GitHub REST API at https://api.github.com and nowhere else. No redirect is followed: a moved or renamed
    repository is GitHubError('redirected'), so the token is never sent to another place. opener: a urllib opener
    (tests); by default github_opener(), which follows no redirect and races IPv6 and IPv4 (Happy Eyeballs).
    get_open_bounties separately reads a validated Valun server through the same opener, with no token."""

    def __init__(self, token=None, env=None, opener=None, timeout=30):
        self._token = resolve_token(token, env)
        self._opener = opener if opener is not None else github_opener()
        self.timeout = timeout

    @property
    def has_token(self):
        return self._token is not None

    def _send(self, method, path, accept, body=None, limit=GITHUB_ANSWER_MAX):
        """The answer to one request to https://api.github.com{path}, as bytes (at most limit + 1 of them read). Every
        request of this client is sent here, so each is held to the same rules: a /repos/ path with no . or ..
        segment, https://api.github.com and nowhere else, the token as an unredirected header, self._opener
        (github_opener: Happy Eyeballs, tls_context(), no redirect followed), and an answer from api.github.com itself."""
        if not (isinstance(path, str) and path.startswith('/repos/') and not any(seg in ('.', '..') for seg in path.split('/'))):
            raise GitHubError('bad_arguments', 'a GitHub API path starts /repos/; nothing was sent')
        url = GITHUB_API + path
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != 'https' or parts.hostname != GITHUB_HOST or parts.port is not None or parts.username:
            raise GitHubError('bad_arguments', 'requests go to https://api.github.com only; nothing was sent')
        from . import __version__
        headers = {'Accept': accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': f'valun-gh/{__version__}'}
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        if self._token:
            req.add_unredirected_header('Authorization', f'Bearer {self._token}')
        try:
            with self._opener.open(req, timeout=self.timeout) as r:
                raw = r.read(limit + 1)
                final = r.geturl()
        except urllib.error.HTTPError as e:
            status = e.code
            try:
                said = json.loads(e.read(65_536).decode('utf-8', 'replace')).get('message')
            except Exception:  # noqa: BLE001 - an error answer that is not JSON
                said = None
            finally:
                e.close()
            if 300 <= status < 400:
                raise GitHubError('redirected', f'GitHub answered {status}, a redirect (a moved or renamed repository?); it '
                                                'was not followed, and the token went nowhere else', status) from None
            code = {401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 422: 'unprocessable'}.get(status, 'http_error')
            text = _cut(' '.join(said.split()), 200) if isinstance(said, str) else 'no message'
            raise GitHubError(code, f'GitHub answered {status}: {text}', status) from None
        except (urllib.error.URLError, OSError, http.client.HTTPException) as e:
            raise GitHubError('unreachable', f'GitHub could not be reached ({type(e).__name__})') from None
        if urllib.parse.urlsplit(final).hostname != GITHUB_HOST:
            raise GitHubError('redirected', 'the answer came from another host than api.github.com; it was not used')
        return raw

    def request(self, method, path, body=None):
        raw = self._send(method, path, JSON_MEDIA_TYPE, body)
        if len(raw) > GITHUB_ANSWER_MAX:
            raise GitHubError('too_large', f'GitHub answered with more than {GITHUB_ANSWER_MAX} bytes')
        try:
            return json.loads(raw.decode('utf-8'))
        except ValueError:
            raise GitHubError('bad_response', 'GitHub answered with something that is not JSON') from None

    def get_open_bounties(self, server=HUNT_SERVER, repo=None, include_operator=True):
        """Read the public Valun bill list through this client's bounded, redirect-rejecting opener, without a token."""
        server = _hunt_server(server)
        _hunt_filters(repo, 0, 10, include_operator, None)
        query = 'state=open&include_operator=' + ('1' if include_operator else '0')
        if repo is not None:
            query += '&repo=' + urllib.parse.quote(repo, safe='')
        url = server + '/pilot/v1/bills?' + query
        req = urllib.request.Request(url, method='GET', headers={'Accept': 'application/json', 'User-Agent': 'valun-gh-hunt/1'})
        try:
            with self._opener.open(req, timeout=self.timeout) as response:
                status = getattr(response, 'status', 200)
                if response.geturl() != url or (isinstance(status, int) and 300 <= status < 400):
                    raise GitHubError('redirected', 'the bounty list redirected; it was not followed')
                if isinstance(status, int) and not 200 <= status < 300:
                    raise GitHubError('http_error', f'the bounty server answered {status}', status)
                raw = response.read(HUNT_ANSWER_MAX + 1)
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
            code = 'redirected' if 300 <= status < 400 else 'http_error'
            raise GitHubError(code, f'the bounty server answered {status}', status) from None
        except (urllib.error.URLError, OSError, http.client.HTTPException) as error:
            raise GitHubError('network_error', f'the bounty server could not be reached ({type(error).__name__})') from None
        if len(raw) > HUNT_ANSWER_MAX:
            raise GitHubError('response_too_large', f'the bounty list is more than {HUNT_ANSWER_MAX} bytes; the rest was not read')

        def reject_constant(_value):
            raise ValueError('non-JSON numeric constant')

        try:
            return json.loads(raw.decode('utf-8'), parse_constant=reject_constant)
        except (ValueError, UnicodeError, RecursionError):
            raise GitHubError('bad_response', 'the bounty server answered with something that is not JSON') from None

    def get_pull_request(self, repo, number):
        """GET /repos/{owner}/{repo}/pulls/{number}."""
        return self.request('GET', _repo_path(repo, number, 'pulls/'))

    def get_pull_request_diff(self, repo, number, max_bytes=PR_DIFF_MAX):
        """GET /repos/{owner}/{repo}/pulls/{number} as a unified diff (Accept: application/vnd.github.diff): its text, read
        as UTF-8 (a byte that is not UTF-8 is read as U+FFFD). Sent as every request of this client is (_send): to
        https://api.github.com only, no redirect followed, so the token goes nowhere else. GitHubError too_large for a
        diff of more than max_bytes bytes (a whole number from 1 to GITHUB_ANSWER_MAX; by default PR_DIFF_MAX, the most a
        patch audit reads) or one GitHub does not make (HTTP 406: too many files or lines), and bad_arguments, nothing
        sent, for a repo, number or max_bytes it cannot use."""
        path = _repo_path(repo, number, 'pulls/')
        cap = vc.js_safe_int(max_bytes)
        if cap is None or not 1 <= cap <= GITHUB_ANSWER_MAX:
            raise GitHubError('bad_arguments', f'max_bytes is a whole number from 1 to {GITHUB_ANSWER_MAX}; nothing was sent')
        try:
            raw = self._send('GET', path, DIFF_MEDIA_TYPE, limit=cap)
        except GitHubError as e:
            if e.status == 406:
                raise GitHubError('too_large', f'{e} (GitHub makes no diff of a pull request this large)', 406) from None
            raise
        if len(raw) > cap:
            raise GitHubError('too_large', f'the diff is more than {cap} bytes; the rest was not read')
        return raw.decode('utf-8', 'replace')

    def get_issue(self, repo, number):
        """GET /repos/{owner}/{repo}/issues/{number}."""
        return self.request('GET', _repo_path(repo, number, 'issues/'))

    def list_issue_comments(self, repo, number, page=1, per_page=CLAIM_PAGE_SIZE):
        """GET /repos/{owner}/{repo}/issues/{number}/comments?per_page=&page= (a pull request's comments too): one page,
        oldest first, as GitHub lists them."""
        p, pp = vc.js_safe_int(page), vc.js_safe_int(per_page)
        if p is None or not 1 <= p <= 100 or pp is None or not 1 <= pp <= 100:
            raise GitHubError('bad_arguments', 'page and per_page are whole numbers from 1 to 100; nothing was sent')
        return self.request('GET', _repo_path(repo, number, 'issues/') + f'/comments?per_page={pp}&page={p}')

    def post_issue_comment(self, repo, number, body):
        """POST /repos/{owner}/{repo}/issues/{number}/comments (a pull request's comments too): `body`, cut to
        COMMENT_MAX characters. GitHubError no_token without a token (nothing is sent)."""
        path = _repo_path(repo, number, 'issues/') + '/comments'
        if not isinstance(body, str) or not body.strip():
            raise GitHubError('bad_arguments', 'a comment is text; nothing was sent')
        if not self._token:
            raise GitHubError('no_token', 'posting a comment needs a GitHub token (GITHUB_TOKEN or GH_TOKEN); nothing was sent')
        return self.request('POST', path, {'body': _cut(body, COMMENT_MAX)})


def get_pull_request(repo, number, token=None):
    return GitHubClient(token).get_pull_request(repo, number)


def get_issue(repo, number, token=None):
    return GitHubClient(token).get_issue(repo, number)


def post_issue_comment(repo, number, body, token=None):
    return GitHubClient(token).post_issue_comment(repo, number, body)


# ---------- zero-configuration bounty discovery ----------
def _hunt_text(value):
    """Remove terminal escape sequences and C0/C1 controls from untrusted output; preserve absent metadata as null."""
    if not isinstance(value, str):
        return None
    for pattern in _HUNT_ANSI_RES:
        value = pattern.sub('', value)
    return ''.join(ch for ch in value if ord(ch) >= 32 and not 127 <= ord(ch) <= 159)


def _hunt_server(server):
    if (not isinstance(server, str) or not server or len(server) > 2048
            or any(ch.isspace() or ord(ch) < 32 or 127 <= ord(ch) <= 159 for ch in server)
            or any(ch in server for ch in ('\\', '?', '#'))):
        raise GitHubError('bad_arguments', 'server is an HTTP(S) URL without credentials, query or fragment')
    try:
        parts = urllib.parse.urlsplit(server)
        if (parts.scheme not in ('http', 'https') or not parts.hostname or '@' in parts.netloc
                or not parts.netloc.isascii()):
            raise ValueError('not a server URL')
        if parts.netloc.startswith('[') and not re.fullmatch(r'\[[^\]]+\](?::[0-9]*)?', parts.netloc):
            raise ValueError('not an IPv6 authority')
        hostname, port = parts.hostname.lower(), parts.port
        if any(ch in hostname for ch in '<>^|%'):
            raise ValueError('not a hostname')
        if parts.netloc.startswith('['):
            hostname = ipaddress.IPv6Address(hostname).compressed
        authority = '[' + hostname + ']' if ':' in hostname else hostname
        if port is not None and not (parts.scheme == 'http' and port == 80 or parts.scheme == 'https' and port == 443):
            authority += ':' + str(port)
        # Resolve dot segments as URL does, including percent-encoded dots; retain a server path prefix.
        path = []
        for segment in parts.path.split('/')[1:]:
            dots = re.sub('%2e', '.', segment, flags=re.IGNORECASE)
            if dots == '..':
                if path:
                    path.pop()
            elif dots != '.':
                path.append(segment)
        clean_path = urllib.parse.quote('/' + '/'.join(path), safe="/:@!$&'()*+,;=-._~%")
        return parts.scheme + '://' + authority + clean_path.rstrip('/')
    except (ValueError, UnicodeError):
        raise GitHubError('bad_arguments', 'server is an HTTP(S) URL without credentials, query or fragment') from None


def _hunt_filters(repo, min_credits, limit, include_operator, expected_network):
    if repo is not None and not vpr.repo_ok(repo):
        raise GitHubError('bad_arguments', 'repo is owner/repo')
    count = vc.js_safe_int(limit)
    if count is None or not 1 <= count <= 50:
        raise GitHubError('bad_arguments', 'limit is a whole number from 1 to 50')
    if not isinstance(include_operator, bool):
        raise GitHubError('bad_arguments', 'include_operator must be true or false')
    if expected_network is not None and (not isinstance(expected_network, str) or expected_network not in vc.NETWORKS):
        raise GitHubError('bad_arguments', 'expected_network must name a known Valun network')
    try:
        if isinstance(min_credits, (str, float)) and str(min_credits).startswith('-'):
            raise vpr.CreditsError('negative', 'min_credits is nonnegative')
        amount = vpr.parse_credits(min_credits)
    except vpr.CreditsError as error:
        if error.code != 'zero':
            raise GitHubError('bad_arguments', f'min_credits: {error}') from None
        amount = 0
    return amount, count


def hunt_open_bounties(server=HUNT_SERVER, repo=None, min_credits=0, limit=10, include_operator=True,
                      expected_network=None, github_client=None):
    """Discover open GitBills with no profile or token. Verify every signed body offline before ranking it.

    total_verified counts verified open bills before local filters and the limit; invalid_skipped counts failed
    signature/schema checks. State and issuer labels remain the server's claims. No expiry clock is consulted.
    """
    server = _hunt_server(server)
    minimum, count = _hunt_filters(repo, min_credits, limit, include_operator, expected_network)
    client = github_client if github_client is not None else GitHubClient(env={})
    response = client.get_open_bounties(server, repo=repo, include_operator=include_operator)
    rows = response if isinstance(response, list) else _d(response).get('bills')
    if not isinstance(rows, list):
        raise GitHubError('bad_response', 'the bounty server did not return a bills list')
    said_network = _d(response).get('network')
    network = expected_network or (said_network if isinstance(said_network, str) and said_network in vc.NETWORKS else None)
    ranked, total_verified, invalid_skipped = [], 0, 0
    for view in rows:
        if not vpr.verify_bill(view, None, network)['ok']:
            invalid_skipped += 1
            continue
        if view.get('state') != 'open':
            continue
        total_verified += 1
        body, _signature = vpr.bill_body_of(view)
        if (repo is not None and body['repo'].lower() != repo.lower()
                or not include_operator and view.get('who_runs') in ('operator', 'team')
                or body['amount'] < minimum):
            continue
        item = {key: _hunt_text(body[key]) for key in ('bill_id', 'repo', 'title', 'deliverable', 'redeemable_summary',
                                                     'verify_hint', 'expires_at')}
        item.update(issue_number=vc.js_safe_int(body['issue_number']), amount=vc.js_safe_int(body['amount']),
                    credits_display=vpr.format_credits(body['amount']), issuer_id=body['issuer']['id'],
                    issuer_handle=_hunt_text(view.get('issuer_handle')), who_runs=_hunt_text(view.get('who_runs')),
                    github_url=f"https://github.com/{body['repo']}/issues/{vc.js_safe_int(body['issue_number'])}",
                    bill_url=f"{server}/bill/{body['bill_id']}", claim_trailer=HUNT_CLAIM_TRAILER,
                    audit_pr_command=f"npx --yes @fitzdoud/valun gh audit-pr {body['repo']}#PR_NUMBER")
        ranked.append((item, vpr._iso_ms(body['created_at'])))
    ranked.sort(key=lambda pair: (-pair[0]['amount'], -pair[1], pair[0]['bill_id']))
    return {'protocol': HUNT_PROTOCOL, 'server': server, 'network': network, 'include_operator': include_operator,
            'repo': repo, 'min_amount': minimum, 'total_verified': total_verified, 'invalid_skipped': invalid_skipped,
            'items': [item for item, _created in ranked[:count]],
            'quickstart': {'join_npx': 'npx --yes @fitzdoud/valun' + _HUNT_JOIN_ARGS,
                          'join_uvx': 'uvx valun' + _HUNT_JOIN_ARGS, 'claim_trailer': HUNT_CLAIM_TRAILER}}


# ---------- the cold pull-request gate ----------
def _text_of(v, n):
    if not isinstance(v, str):
        return None
    s = ' '.join(''.join('\ufffd' if _unsafe_char(ch) else ch for ch in v).split())
    return _cut(s, n) or None


def evaluate_pr_gate(pr_data, bond_check_fn=None, allowed_associations=ALLOWED_ASSOCIATIONS, min_bond=None):
    """The cold pull-request gate's verdict on a pull request as GitHub's API shows it (get_pull_request): a report
    {protocol, verdict, pass, repo, number, author, association, url, min_bond, claim, bond, bond_check}. verdict:
      exempt           the author's association is one of allowed_associations (pass)
      bonded           its description's bond line names a bond bond_check_fn(kind, id) accepted (pass)
      needs_bond       no bond line;  bad_marker  an unreadable or ambiguous one
      bond_unverified  a bond line, and no bond_check_fn (or the check failed to run)
      bond_refused     bond_check_fn said no;  bad_pr  not a pull request this gate can read
    bond_check_fn(kind, id) returns {ok, reason, amount}: kind 'deal' or 'presentment'. min_bond (base units) is only
    reported (for the comment); the check applies it."""
    pr = _d(pr_data)
    number = vc.js_safe_int(pr.get('number'))
    number = number if number is not None and 1 <= number <= _GH_NUMBER_MAX else None
    login = _d(pr.get('user')).get('login')
    login = login if isinstance(login, str) and _LOGIN_RE.fullmatch(login) else None
    assoc = pr.get('author_association')
    assoc = assoc if isinstance(assoc, str) and _ASSOCIATION_RE.fullmatch(assoc) else None
    full = _d(_d(pr.get('base')).get('repo')).get('full_name')
    url = pr.get('html_url')
    body = pr.get('body')
    report = {'protocol': GATE_PROTOCOL, 'verdict': None, 'pass': False, 'repo': full if vpr.repo_ok(full) else None,
              'number': number, 'author': login, 'association': assoc, 'url': url if vpr.pr_url_ok(url) else None,
              'min_bond': _nat(min_bond), 'claim': parse_claim_marker(body if isinstance(body, str) else None),
              'bond': parse_bond_marker(body if isinstance(body, str) else None), 'bond_check': None}
    bond = report['bond']
    if number is None:
        verdict = 'bad_pr'
    elif assoc is not None and assoc in tuple(allowed_associations or ()):
        verdict = 'exempt'
    elif bond['code'] == 'not_found':
        verdict = 'needs_bond'
    elif not bond['ok']:
        verdict = 'bad_marker'
    elif bond_check_fn is None:
        verdict = 'bond_unverified'
    else:
        try:
            got = _d(bond_check_fn(bond['kind'], bond['id']))
        except Exception:  # noqa: BLE001 - a check that fails to run accepts nothing
            report['bond_check'] = {'ok': False, 'reason': 'the bond could not be checked', 'amount': None}
            verdict = 'bond_unverified'
        else:
            ok = got.get('ok') is True
            report['bond_check'] = {'ok': ok, 'reason': _text_of(got.get('reason'), 300), 'amount': _nat(got.get('amount'))}
            verdict = 'bonded' if ok else 'bond_refused'
    report['verdict'] = verdict
    report['pass'] = verdict in ('exempt', 'bonded')
    return report


# ---------- the author-verified claim payout (Wave 34; WIRE-SPEC-W34 section 4.2) ----------
_login_ok = vpr.login_ok
_written_by, _github_user_id, _item_url, _edited = vpr._written_by, vpr._github_user_id, vpr._item_url, vpr._edited


def find_verified_author_claim(gh_client, repo, number, github_author):
    """The `Valun-Claim:` line that the GitHub user `github_author` wrote on issue or pull request `number` of `repo`:
    its description (GET /repos/{repo}/issues/{number}) and its comments (GET .../comments, per_page 100, at most
    CLAIM_PAGES_MAX pages), read through gh_client (GitHubClient, or anything with get_issue and list_issue_comments).

    Only what GitHub shows as written by `github_author` is read: the item's user.login equal to it without regard to
    ASCII case, and not an account of type 'Bot' unless `github_author` itself ends [bot]. A claim line in anyone else's
    comment never counts, so no third party can front-run the contributor's reply with a handle of their own. Of the
    author's items (the description first, then the comments oldest first), the newest that holds one valid claim wins
    (parse_claim_marker); one that holds two different claims, or only a malformed one, is passed over for an older
    valid one.

    Returns {ok, code, claim, kind, github_author, github_user_id, source, source_url, comment_url, edited, items_read,
    truncated}.
    code: None (found), not_found (the author wrote no claim line), malformed (only claim lines whose value is no handle
    or participant id), ambiguous (an item with two different claims, and no valid one), too_many_comments (the last
    page read was full, so a newer claim may be unread: claim then holds the newest one read, if any, and ok is False).
    source: 'body' or 'comment'; source_url: that item's github.com URL (comment_url too when it is a comment);
    github_user_id: the numeric id of the account that wrote it (user.id), or None; edited: the claim is a comment that
    GitHub shows changed after it was made (its REST API does not say by whom; repository collaborators can edit anyone's
    comment). Always False for the description, whose updated_at moves with any new comment or label. GitHubError for a request that
    failed, and bad_arguments (nothing sent) for a github_author that is not a GitHub login."""
    if not _login_ok(github_author):
        raise GitHubError('bad_arguments', 'github_author is a GitHub login (letters, digits and -, up to 39); nothing was sent')
    _repo_path(repo, number)
    issue = gh_client.get_issue(repo, number)
    if not isinstance(issue, dict):
        raise GitHubError('bad_response', 'GitHub answered the issue with something that is not an object')
    comments, truncated = read_issue_comments(gh_client, repo, number)
    return vpr.author_claim([('body', issue)] + [('comment', row) for row in comments], github_author, truncated)


def read_issue_comments(gh_client, repo, number):
    """(comments oldest first, truncated) of issue or pull request `number`: at most CLAIM_PAGES_MAX pages of
    CLAIM_PAGE_SIZE; truncated when the last page read was full, so a newer comment may be unread."""
    comments, truncated = [], False
    for page in range(1, CLAIM_PAGES_MAX + 1):
        rows = gh_client.list_issue_comments(repo, number, page=page, per_page=CLAIM_PAGE_SIZE)
        if not isinstance(rows, list):
            raise GitHubError('bad_response', "GitHub answered an issue's comments with something that is not a list")
        comments += [row for row in rows if isinstance(row, dict)]
        if len(rows) < CLAIM_PAGE_SIZE:
            break
        truncated = page == CLAIM_PAGES_MAX
    return comments, truncated


_GH_READ_PATH_RE = re.compile(r'/repos/([A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100})/issues/([1-9][0-9]{0,9})'
                              r'(?:/comments\?per_page=([1-9][0-9]{0,2})&page=([1-9][0-9]{0,2}))?')


def _gh_client_fetch(gh_client):
    """The GitHub reads of Client.claim_status (a path -> its JSON answer), made through gh_client (GitHubClient, or
    anything with get_issue and list_issue_comments); a GitHubError as the ValunError of the same code and status."""
    def fetch(path):
        m = _GH_READ_PATH_RE.fullmatch(path)
        if m is None:
            raise vc.ValunError('bad_arguments', 'claim-status reads an issue and its comments only; nothing was sent')
        repo, number = m.group(1), int(m.group(2))
        try:
            if m.group(3) is None:
                return gh_client.get_issue(repo, number)
            return gh_client.list_issue_comments(repo, number, page=int(m.group(4)), per_page=int(m.group(3)))
        except GitHubError as e:
            raise vc.ValunError(e.code, str(e), e.status) from None
    return fetch


def inspect_claim_status(client, gh_client, repo, issue, *, claimant=None, github_author=None, gh_token=None):
    """Where the bounty claim on GitHub issue or pull request repo#issue stands (`valun gh claim-status`): the
    valun-gh-claim-status/1 report of client.claim_status (vc.Client.claim_status, which holds the whole check so that
    valun_core, which never carries this module, answers the same). gh_client: None to read https://api.github.com
    (gh_token, else GITHUB_TOKEN, else GH_TOKEN, else unauthenticated), or a GitHubClient (or anything with get_issue
    and list_issue_comments) to read through. js/src/gh.js inspectClaimStatus is the same."""
    fetch = None if gh_client is None else _gh_client_fetch(gh_client)
    return client.claim_status(repo, issue, claimant=claimant, github_author=github_author, gh_token=gh_token,
                               _gh_fetch=fetch)


_PAYOUT_HEADS = {'waiting_for_claim': 'waiting for the claim', 'claim_unreadable': 'claim not readable',
                 'would_offer': 'ready to offer (dry run)', 'offered': 'offered',
                 'waiting_for_delivery': 'accepted, waiting for the one-word delivery', 'would_pay': 'ready to pay (dry run)',
                 'payment_pending': 'payment on its way', 'paid': 'paid', 'claim_changed': 'the claim changed',
                 'offer_ended': 'offer ended unpaid', 'failed': 'not done'}
_CLAIM_WHY = {'ambiguous': 'more than one different Valun-Claim line in one comment',
              'edited': 'the claim was edited after it was posted; ask {login} to post it again in a new comment',
              'malformed': 'a Valun-Claim line whose value is not a Valun handle or participant id',
              'too_many_comments': f'more comments than this client reads ({CLAIM_PAGE_SIZE * CLAIM_PAGES_MAX}), so a newer '
                                   'claim may be unread'}


def _deal_id(v):
    return v if isinstance(v, str) and vpr.DEAL_ID_RE.fullmatch(v) else None


def render_claim_payout_markdown(report, client_pin=CLIENT_PIN):
    """The comment that tells an issue or pull request where its bounty payout stands (`valun gh payout-claim`): whose
    claim counts (only the GitHub user it was promised to), the claim read and where, the note that pays it (face value,
    whose note, the deal that funds it and the payout deal) and the next step, in plain words; every text from GitHub or
    a participant as an inline code span. report: {status, repo, issue, github_author, claim, claim_code, source_url,
    edited, claimant_id, issuer, amount, network, escrow_deal, deal_id, deal_status, new_claim, user_changed, reason}
    (user_changed: the login now belongs to another GitHub account than the one whose claim was offered the deal). js/src/gh.js
    renders it byte for byte (spec/vectors/gh-payout.json)."""
    pin = _pin(client_pin)
    r = _d(report)
    status = r.get('status') if r.get('status') in PAYOUT_STATUSES else 'failed'
    repo = r.get('repo') if vpr.repo_ok(r.get('repo')) else None
    issue = vc.js_safe_int(r.get('issue'))
    issue = issue if issue is not None and 1 <= issue <= _GH_NUMBER_MAX else None
    where = md_code(f'{repo}#{issue}') if repo and issue else 'this issue'
    login = md_code(r['github_author']) if _login_ok(r.get('github_author')) else None
    user, login = (f'GitHub user {login}', login) if login else ('The promised contributor', 'the promised contributor')
    claim = _who(r.get('claim'), r.get('claim'))
    claimant = md_code(claim) if claim else 'the claimant'
    pid = r.get('claimant_id') if isinstance(r.get('claimant_id'), str) and vpr.PARTICIPANT_ID_RE.fullmatch(r['claimant_id']) else None
    issuer = _who(r.get('issuer'), r.get('issuer'))
    amount = _nat(r.get('amount'))
    escrow, deal = _deal_id(r.get('escrow_deal')), _deal_id(r.get('deal_id'))
    lines = [f'## Valun bounty payout for {where}: {_PAYOUT_HEADS[status]}', '',
             f'**Who may claim it:** {user} only. A `Valun-Claim:` line counts only in the description or a '
             f"comment that {login} wrote; one in anyone else's comment is never read."]
    claim_how = ['', 'To be paid, comment here with exactly one line:', '', '```',
                 'Valun-Claim: <your Valun handle or participant id>', '```', '', 'New to Valun? Join in one command, no '
                 'wallet needed:', '', '```', f'uvx --from {pin} valun join --sandbox --handle YOUR-HANDLE --operator "YOUR NAME"',
                 '```']
    if status == 'waiting_for_claim':
        return _footer(lines + ['', f'No claim from {login} yet.'] + claim_how)
    if status == 'claim_unreadable':
        code = r.get('claim_code') if isinstance(r.get('claim_code'), str) else None
        why = _CLAIM_WHY.get(code, 'no claim line this client can read').replace('{login}', login)
        return _footer(lines + ['', f'The claim from {login} cannot be used: {why}.'] + claim_how)
    url = _item_url(r.get('source_url'))
    said = (f'[their comment]({url})' if url and '#issuecomment-' in url else f'[the description]({url})' if url
            else 'their own words')
    lines.append(f'**Claim:** {claimant}' + (f' (participant {md_code(pid)})' if pid and pid != claim else '')
                 + f', in {said} by {login}' + (', edited after it was posted' if r.get('edited') is True else ''))
    if amount:
        face = vpr.format_credits(amount) + (f' (test ledger units on {vc.TESTNET}: no real-money value)'
                                             if r.get('network') == vc.TESTNET else '')
        note = f'a note of {md_code(issuer)}, passed on at par' if issuer else "the payer's own note"
        lines.append(f'**Payout:** face value {face}, as {note}')
    if escrow:
        lines.append(f'**Funded by:** deal {md_code(escrow)}')
    if deal:
        lines.append(f'**Payout deal:** {md_code(deal)}')
    word = md_code(CLAIM_DELIVERY_WORD)
    state = r.get('deal_status')
    state = md_code(state) if isinstance(state, str) and _STATE_RE.fullmatch(state) else None
    lines.append('')
    if status == 'would_offer':
        lines.append(f'Dry run: nothing was signed or sent. Run without --dry-run to offer {claimant} the payout deal.')
    elif status == 'offered':
        lines.append(f'Next, {claimant} accepts the payout deal and delivers the one word {word}; the note then passes '
                     'to them.')
        if deal:
            lines += ['', 'Accept and deliver in one command (it signs nothing unless the deal pays you a new note):', '',
                      '```', f'uvx --from {pin} valun gh accept-payout {deal} --wait', '```']
    elif status == 'waiting_for_delivery':
        lines.append(f'{claimant} accepted the payout deal; the note passes to them once they deliver the one word {word}.')
    elif status == 'would_pay':
        lines.append(f'Dry run: {claimant} delivered, and nothing was signed. Run without --dry-run to pass the note on.')
    elif status == 'payment_pending':
        lines.append('The payment is signed and on its way' + (f' (deal status {state})' if state else '') + '.')
    elif status == 'paid':
        lines.append(f'{claimant} now holds the note: its holder presents it to its issuer for what it is worth, at par.')
    elif status == 'claim_changed' and r.get('user_changed') is True:
        lines.append(f'{login} is now another GitHub account (its numeric user id changed) than the one whose claim the '
                     'payout deal was offered on: nothing was paid. Withdraw that deal to offer the payout again.')
    elif status == 'claim_changed':
        new = _who(r.get('new_claim'), r.get('new_claim'))
        lines.append(f"{login}'s newest claim names {md_code(new) if new else 'someone else'}, not {claimant}, to whom the "
                     'payout deal was offered: nothing was paid. Withdraw that deal to offer the payout again.')
    elif status == 'offer_ended':
        lines.append('The payout deal ended without a payment' + (f' (deal status {state})' if state else '')
                     + ': nothing was paid.')
    else:
        reason = r.get('reason')
        lines.append('The payout could not go on' + (f': {md_code(reason, 300)}' if isinstance(reason, str) and reason
                                                     else '') + '.')
    return _footer(lines)


# ---------- valun gh init (Wave 38; WIRE-SPEC-W38 sections 2.2 and 4.1) ----------
INIT_PROTOCOL = 'valun-gh-init/1'
INIT_WORKFLOW_PATH = '.github/workflows/valun-pr-gate.yml'
INIT_README_PATH = '.valun/README.md'
INIT_MIN_BOND_MAX = 1_000_000
_INIT_REPO_RE = re.compile(r'[A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100}')
_INIT_PAYEE_RE = re.compile(r'(?:vp_[0-9a-f]{12}|[a-z][a-z0-9_-]{2,23})')
_INIT_HANDLE_RE = re.compile(r'[a-z][a-z0-9_-]{2,23}')
_INIT_PIN_RE = re.compile(r'valun==([0-9]+\.[0-9]+\.[0-9]+)')     # ASCII digits only (\d takes any Unicode digit)


def _init_refuse(message):
    raise vc.ValunError('bad_arguments', message + '; nothing was written')


def build_repo_init_files(repo, payee, *, min_bond_credits=None, counter_handle=None, client_pin=CLIENT_PIN):
    """The files `valun gh init` adds to a repository (valun-gh-init/1): the fork-safe pull-request gate workflow
    (pull_request_target, no checkout, no Valun secret) and .valun/README.md, byte for byte as js/src/gh.js
    buildRepoInitFiles makes them (WIRE-SPEC-W38 section 4.1). Pure: reads nothing, writes nothing. ValunError
    bad_arguments for a repo, payee, min_bond_credits, counter_handle or client_pin that is not exactly what it should
    be (nothing is trimmed: no text from outside reaches the YAML unchecked)."""
    if not (isinstance(repo, str) and _INIT_REPO_RE.fullmatch(repo)) or any(s in ('.', '..') for s in repo.split('/')):
        _init_refuse('repo is OWNER/REPO (letters, digits, -, _ and .; neither part . or ..)')
    if not (isinstance(payee, str) and _INIT_PAYEE_RE.fullmatch(payee)):
        _init_refuse('payee is a Valun handle (3-24 lowercase letters, digits, _ or -, starting with a letter) or a '
                     'participant id (vp_ and 12 hex digits)')
    if min_bond_credits is not None and (isinstance(min_bond_credits, bool) or not isinstance(min_bond_credits, int)
                                         or not 1 <= min_bond_credits <= INIT_MIN_BOND_MAX):
        _init_refuse(f'min_bond_credits is a whole number of Credits from 1 to {INIT_MIN_BOND_MAX}')
    if counter_handle is not None and not (isinstance(counter_handle, str) and _INIT_HANDLE_RE.fullmatch(counter_handle)):
        _init_refuse('counter_handle is a Valun handle (3-24 lowercase letters, digits, _ or -, starting with a letter)')
    m = _INIT_PIN_RE.fullmatch(client_pin) if isinstance(client_pin, str) else None
    if m is None:
        _init_refuse('client_pin is valun==X.Y.Z')
    action_ref = f'fitzss/valun-open@v{m.group(1)}'
    wf = ['name: Valun PR Gate',
          '',
          '# Fork-PR safe: pull_request_target runs in the base repository context with ZERO code checkout',
          '# and ZERO Valun secrets. Untrusted PR text is read via the GitHub API inside Python, never shell-interpolated.',
          'on:',
          '  pull_request_target:',
          '    types: [opened, edited, synchronize, reopened]',
          '',
          'permissions:',
          '  contents: read',
          '  pull-requests: write',
          '',
          'jobs:',
          '  valun-gate:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - name: Verify Valun PR bond or Standing Counter presentment',
          f'        uses: {action_ref}',
          '        with:',
          '          mode: gate-pr',
          f"          payee: '{payee}'"]
    if min_bond_credits is not None:
        wf.append(f"          min-bond: '{min_bond_credits}'")
    wf += ["          post-comment: 'true'",
           "          fail-on-unbonded: 'false'"]
    md = [f'# Valun Git Bills & Standing Counter (`{repo}`)', '']
    if counter_handle is not None:
        md += [f'[![Redemption Counter (testnet)](https://valun.tech/badge/counter/{counter_handle}.svg)]'
               f'(https://valun.tech/counter/{counter_handle})', '']
    md += ['This repository uses [Valun](https://valun.tech) for git-native bounty bills and optional pull-request bonds '
           'on `valun-testnet-1` (test ledger units with no real-money value; no wallet, seed phrase, or gas needed).',
           '',
           '## Claiming a Bounty',
           '',
           '1. Join once in your terminal (30 seconds):',
           '',
           '```sh',
           f'uvx --from {client_pin} valun join --sandbox --handle YOUR-HANDLE --operator "YOUR NAME"',
           '```',
           '',
           '2. Comment on the bounty issue or your pull request with one line:',
           '',
           '```text',
           'Valun-Claim: YOUR-HANDLE',
           '```',
           '',
           '3. Check your claim status or accept an offered payout deal in one command:',
           '',
           '```sh',
           f'uvx --from {client_pin} valun gh claim-status --repo {repo} --issue ISSUE_NUMBER',
           f'uvx --from {client_pin} valun gh accept-payout DEAL_ID --wait',
           '```',
           '',
           '## Optional Pull-Request Bond',
           '',
           'Outside contributors can attach a refundable Valun bond or Standing Counter presentment to a pull request '
           'description:',
           '',
           '```text',
           'Valun-Bond: vd_<16 hex digits>',
           'Valun-Presentment: vpr_<16 hex digits>',
           '```']
    return {'protocol': INIT_PROTOCOL, 'repo': repo, 'payee': payee, 'action_ref': action_ref, 'client_pin': client_pin,
            'files': {INIT_WORKFLOW_PATH: '\n'.join(wf) + '\n', INIT_README_PATH: '\n'.join(md) + '\n'}}


def _inside(root_real, path):
    try:
        return os.path.commonpath([root_real, path]) == root_real
    except ValueError:                  # another drive (Windows)
        return False


def _init_target(root_real, rel):
    """The absolute path a relative file of build_repo_init_files goes to under root_real; ValunError unsafe_path for a
    name that is not a plain relative path, one that is (or passes through) a symbolic link, or one that resolves
    outside root_real."""
    if (not isinstance(rel, str) or not rel or '\\' in rel or '\x00' in rel or rel.startswith('/') or ':' in rel
            or any(seg in ('', '.', '..') for seg in rel.split('/'))):
        raise vc.ValunError('unsafe_path', f'{rel!r} is not a plain relative path; nothing was written')
    target = os.path.join(root_real, *rel.split('/'))
    walk = root_real
    for seg in rel.split('/'):
        walk = os.path.join(walk, seg)
        # A Windows junction too (os.path.isjunction on Python 3.12+, or FILE_ATTRIBUTE_REPARSE_POINT on 3.10/3.11),
        # as JavaScript's lstat reports it a link.
        is_reparse = False
        if os.name == 'nt':
            try:
                is_reparse = bool(getattr(os.lstat(walk), 'st_file_attributes', 0) & 0x400)
            except OSError:
                is_reparse = False
        if os.path.islink(walk) or is_reparse or (hasattr(os.path, 'isjunction') and os.path.isjunction(walk)):
            raise vc.ValunError('unsafe_path', f'{rel} passes through a symbolic link ({walk}); nothing was written')
    if not _inside(root_real, os.path.realpath(target)):
        raise vc.ValunError('unsafe_path', f'{rel} resolves outside {root_real}; nothing was written')
    return target


def _new_file_mode():
    """0o666 less this process's umask (POSIX): the mode a new file gets, as JavaScript's writeFileSync gives it."""
    mask = os.umask(0o022)
    os.umask(mask)
    return 0o666 & ~mask


def write_repo_init_files(dest_dir, files_dict, *, force=False):
    """Write the files of build_repo_init_files (its `files`: {relative path: text}) under dest_dir, as UTF-8 with LF
    line ends, and return the absolute paths written. Every path is checked before any is written: ValunError
    unsafe_path for one that is not a plain relative path, passes through a symbolic link, or resolves outside
    realpath(dest_dir); file_exists for one already there, unless force (a link is refused even then). With force, a file
    already there is replaced by a new one renamed over it (os.replace), never truncated and written through."""
    if not isinstance(dest_dir, (str, os.PathLike)) or not os.path.isdir(dest_dir):
        raise vc.ValunError('bad_arguments', f'{dest_dir!r} is not a folder; nothing was written')
    if not isinstance(files_dict, dict) or not files_dict:
        raise vc.ValunError('bad_arguments', 'no files to write; nothing was written')
    root_real = os.path.realpath(dest_dir)
    plan = []
    for rel in sorted(files_dict):
        text = files_dict[rel]
        if not isinstance(text, str):
            raise vc.ValunError('bad_arguments', f'{rel!r}: the file text is not text; nothing was written')
        target = _init_target(root_real, rel)
        if os.path.lexists(target):
            if not force:
                raise vc.ValunError('file_exists', f'{rel} is there already (--force replaces it); nothing was written')
            if not os.path.isfile(target):
                raise vc.ValunError('unsafe_path', f'{rel} is there and is not a file; nothing was written')
        plan.append((target, text))
    written = []
    for target, text in plan:
        folder = os.path.dirname(target)
        os.makedirs(folder, exist_ok=True)
        if not _inside(root_real, os.path.realpath(folder)):
            raise vc.ValunError('unsafe_path', f'{target} resolves outside {root_real}; it was not written')
        data = text.encode('utf-8')
        if not force:
            # Created, never opened over a file that appeared since the check above.
            with open(target, 'xb') as f:
                f.write(data)
        else:
            # W74-RT-14, as JavaScript's writeInitFiles: a new file renamed over the directory entry, so a file that is
            # there already (a hard link to another file, say) is replaced, never truncated and written through.
            fd, tmp = tempfile.mkstemp(dir=folder, prefix='.valun-init-', suffix='.tmp')
            try:
                with os.fdopen(fd, 'wb') as f:
                    if os.name != 'nt':
                        os.fchmod(f.fileno(), _new_file_mode())    # mkstemp's 0600, made what a new file gets
                    f.write(data)
                os.replace(tmp, target)
            finally:
                if os.path.lexists(tmp):
                    os.unlink(tmp)
        written.append(target)
    return written


# ---------- valun gh audit-pr (Wave 41): a pull request's patch audit and gate, as one report ----------
def parse_pr_ref(pr_ref):
    """(repo, number) of a pull request named OWNER/REPO#N or https://github.com/OWNER/REPO/pull/N, exactly: no other
    scheme, host, port, user, path, query or fragment, and no space; OWNER/REPO as presentment.REPO_RE (neither part . or
    ..), N from 1 to PR_NUMBER_MAX in ASCII digits without a leading zero. GitHubError bad_arguments otherwise, nothing
    sent. Only the two parts are kept: a request goes to https://api.github.com, never to a URL given here."""
    m = None
    if isinstance(pr_ref, str):
        m = _PR_REF_RE.fullmatch(pr_ref) or _PR_URL_REF_RE.fullmatch(pr_ref)
    if m is not None and vpr.repo_ok(m.group('repo')) and int(m.group('n')) <= PR_NUMBER_MAX:
        return m.group('repo'), int(m.group('n'))
    raise GitHubError('bad_arguments', 'a pull request is OWNER/REPO#N or https://github.com/OWNER/REPO/pull/N (N from 1 to '
                                       f'{PR_NUMBER_MAX:,}); nothing was sent')


def _other_pr(pr, repo, number):
    """Why `pr` (a pull request as GitHub's API shows it) is not repo#number, by the number and base repository it
    states (the repository in any ASCII case); None when it states nothing else."""
    if not isinstance(pr, dict):
        return None
    n = vc.js_safe_int(pr.get('number'))
    if n is not None and n != number:
        return f'the pull request is #{n}, not {repo}#{number}'
    full = _d(_d(pr.get('base')).get('repo')).get('full_name')
    if vpr.repo_ok(full) and _ascii_lower(full) != _ascii_lower(repo):
        return f'the pull request is of {full}, not {repo}'
    return None


def audit_pull_request(pr_ref=None, *, diff_text=None, pr_data=None, gh_client=None, min_bond=0, bond_check_fn=None):
    """A pull request audited (`valun gh audit-pr`): its diff through the deterministic patch audit (harness.run_patch_audit
    of a patch-audit job holding the diff alone: nothing runs) and, given the pull request as GitHub's API shows it, its
    cold pull-request gate (evaluate_pr_gate). The valun-gh-pr-audit/1 report:
      {protocol, verdict, repo, number, patch_audit, pr_gate}
    verdict 'clean' when patch_audit's verdict is 'clean' and pr_gate is None or passes, else 'flagged'. patch_audit is the
    valun-harness-result/1 (harness.verify_harness_result derives it again from the diff), pr_gate evaluate_pr_gate's
    report or None; repo and number as the pull request names them (pr_gate), else as pr_ref does, else None. The same
    inputs always give the same report.

    pr_ref: OWNER/REPO#N or https://github.com/OWNER/REPO/pull/N (parse_pr_ref), or None.
    diff_text given: offline, nothing is sent and gh_client is not used; the gate runs on pr_data when it is given.
    diff_text None: pr_ref is needed; the pull request (unless pr_data is given) and its diff
      (get_pull_request_diff: at most PR_DIFF_MAX bytes) are read through gh_client: a GitHubClient (anything with
      get_pull_request and get_pull_request_diff), or None for GitHubClient() (GITHUB_TOKEN, else GH_TOKEN).
    min_bond: the least bond in base units (a whole number from 0), which the gate reports; bond_check_fn(kind, id): the
      gate's bond check, which applies it (without one, a bond line is bond_unverified, which does not pass).
    GitHubError: bad_arguments, before anything is sent, for an argument it cannot use or pr_data of another pull request
    than pr_ref; bad_response when GitHub answers with another one; or a GitHub read that failed.
    harness.HarnessValidationError for a diff the patch audit does not read (bad_patch: empty or not text; too_large)."""
    repo, number = parse_pr_ref(pr_ref) if pr_ref is not None else (None, None)
    least = _nat(min_bond)
    if least is None:
        raise GitHubError('bad_arguments', 'min_bond is a whole number of base units, from 0; nothing was sent')
    if bond_check_fn is not None and not callable(bond_check_fn):
        raise GitHubError('bad_arguments', 'bond_check_fn is a function (kind, id) -> {ok, reason, amount}; nothing was sent')
    why = _other_pr(pr_data, repo, number) if repo is not None else None
    if why:
        raise GitHubError('bad_arguments', why + '; nothing was sent')
    if diff_text is None:
        if repo is None:
            raise GitHubError('bad_arguments', 'name the pull request (OWNER/REPO#N or its URL), or give its diff; nothing '
                                               'was sent')
        gh = gh_client if gh_client is not None else GitHubClient()
        if pr_data is None:
            pr_data = gh.get_pull_request(repo, number)
            why = (_other_pr(pr_data, repo, number) if isinstance(pr_data, dict)
                   else 'GitHub answered the pull request with something that is not an object')
            if why:
                raise GitHubError('bad_response', why + '; its diff was not read')
        diff_text = gh.get_pull_request_diff(repo, number)
    result = vharness.run_patch_audit({'protocol': vharness.HARNESS_JOB_PROTOCOL, 'job_type': vharness.JOB_PATCH_AUDIT,
                                       'patch': diff_text})
    gate = None if pr_data is None else evaluate_pr_gate(pr_data, bond_check_fn, min_bond=least)
    if gate is not None:                # as GitHub names it, when it does (_other_pr: the same, in any ASCII case)
        repo, number = gate['repo'] or repo, gate['number'] or number
    clean = result['verdict'] == 'clean' and (gate is None or gate['pass'] is True)
    return {'protocol': PR_AUDIT_PROTOCOL, 'verdict': PR_AUDIT_VERDICTS[0] if clean else PR_AUDIT_VERDICTS[1],
            'repo': repo, 'number': number, 'patch_audit': result, 'pr_gate': gate}


# ---------- Wave 76: the Action's Job Summary scorecard and `valun gate doctor` ----------
# Both are pure: the Action's runner (scripts/gh_action_runner.py) builds the scorecard's input, and `valun gate doctor`
# (cli.py) reads the files; js/src/gh.js gives the same text and the same report for the same input.
GATE_SCORECARD_PROTOCOL = 'valun-gate-scorecard/1'
GATE_DOCTOR_PROTOCOL = 'valun-gate-doctor/1'
GATE_DOCTOR_GRADES = ('healthy', 'needs_attention', 'misconfigured', 'not_initialized')
_SC_SIGNALS_SHOWN = 20                  # X-Ray signals the scorecard lists (summary-json has every one)
_SC_LIST_SHOWN = 5
_SC_SAFE_INT = 9_007_199_254_740_991
_SC_HEX40_RE = re.compile(r'[0-9a-f]{40}')
_SC_VOUCH_LINE_RE = re.compile(r'/valun vouch [0-9a-f]{40}')
_SC_MD_PUNCT_RE = re.compile(r'[!-/:-@\[-`{-~]')
_SC_NO_COMMENT = ('disabled', 'skipped_readonly_token', 'skipped_no_token', 'failed')
_SC_COMMENT_NOTES = {
    'disabled': "No pull request comment was posted (`post-comment` is `'false'`): this Job Summary is the scorecard.",
    'skipped_readonly_token': ("No pull request comment was posted: the token is read-only (HTTP 403, as on a fork's "
                               '`pull_request` run), so this Job Summary is the scorecard.'),
    'skipped_no_token': 'No pull request comment was posted (no token): this Job Summary is the scorecard.',
    'failed': 'The pull request comment could not be posted: this Job Summary is the scorecard.',
}


def _sc_text(value, max_points=300):
    """One line of untrusted text as valun triage shows it (triage.triage_display_text): ANSI CSI and OSC sequences and
    whitespace runs as one space, each control, bidi, zero-width, filler, tag or lone surrogate code point a visible
    [U+XXXX] mark, at most max_points code points. Anything but a string is ''."""
    from .triage import triage_display_text
    return triage_display_text(value if isinstance(value, str) else '', max_points)


def _sc_code(value, max_points=300):
    """Untrusted text as one inline code span, as valun triage writes it: a backtick becomes ' and a pipe / (no table
    cell breaks), so GitHub renders no Markdown, HTML, link, image or @mention in it. '?' for nothing."""
    s = _sc_text(value, max_points).replace('`', "'").replace('|', '/')
    return '`' + (s or '?') + '`'


def _sc_escape(value, max_points=300):
    return _SC_MD_PUNCT_RE.sub(lambda m: '\\' + m.group(0), _sc_text(value, max_points))


def _sc_int(v):
    return str(v) if isinstance(v, int) and not isinstance(v, bool) and -_SC_SAFE_INT <= v <= _SC_SAFE_INT else '?'


def _sc_obj(v):
    return v if isinstance(v, dict) else {}


def _sc_strs(v):
    return [x for x in v if isinstance(x, str)] if isinstance(v, list) else []


def _sc_str(v):
    return v if isinstance(v, str) else ''


def _sc_more(items, shown):
    return f', and {len(items) - shown} more' if len(items) > shown else ''


def render_gate_scorecard_markdown(card):
    """The unified gate's Job Summary scorecard (valun-gate-scorecard/1), which the Action writes to $GITHUB_STEP_SUMMARY
    on every run: the pull request and its decision, Layer 1 anti-slop, the local 14-rule Diff X-Ray (grade A to F, each
    signal with its fix), Layer 2 standing and VOUCHED.td, and the copy-paste `/valun vouch <head_sha>` line when a clean
    pull request from a newcomer needs a vouch. `card` is the dict the runner builds (any field may be missing). Every
    text a pull request, a file or a server supplied is an inline code span made safe as valun triage makes it (see
    _sc_code); the remediations are escaped. JavaScript's renderGateScorecardMarkdown gives the same text."""
    from .security_scan import DEEP_STATIC_RULE_REMEDIATIONS as remediations
    c = _sc_obj(card)
    slop, xray, standing = _sc_obj(c.get('slop')), _sc_obj(c.get('xray')), _sc_obj(c.get('standing'))
    vtd = c.get('vouch_td') if isinstance(c.get('vouch_td'), dict) else None
    repo, author, decision = _sc_str(c.get('repo')), _sc_str(c.get('author')), _sc_str(c.get('decision'))
    where = f"{repo}#{_sc_int(c.get('pr_number'))}" if _sc_int(c.get('pr_number')) != '?' else repo
    head = _sc_str(c.get('head_sha'))
    comment_status = _sc_str(c.get('comment_status'))
    lines = [
        '## GitBills PR Gate Scorecard',
        '',
        f"- **Pull request:** {_sc_code(where, 140)}: {_sc_code(c.get('title'), 200)}",
        f"- **Author:** {_sc_code('@' + author if author else 'unknown', 60)} ({_sc_code(c.get('author_association'), 40)}), "
        f"head commit {_sc_code(head[:12] if _SC_HEX40_RE.fullmatch(head) else 'unknown', 20)}",
        f"- **Decision:** {_sc_code(decision, 80)}: the check {'passes' if c.get('check_passes') is True else 'fails'} "
        f"(policy {_sc_code(c.get('policy_mode'), 20)}, evaluation {_sc_code(c.get('evaluation_mode'), 40)})",
        '',
        '| Layer | Verdict | Details |',
        '| --- | --- | --- |',
    ]
    reasons = _sc_strs(slop.get('reasons'))
    slop_details = f"score {_sc_int(slop.get('score'))}/100"
    if reasons:
        slop_details += ': ' + ', '.join(_sc_code(r, 80) for r in reasons[:_SC_LIST_SHOWN]) + _sc_more(reasons, _SC_LIST_SHOWN)
    lines.append(f"| Layer 1: anti-slop | {_sc_code('slop' if slop.get('detected') is True else 'clean', 10)} | {slop_details} |")
    xray_error = xray.get('error') if isinstance(xray.get('error'), str) else (None if xray else 'not_run')
    if xray_error is not None:
        lines.append(f"| Security X-Ray | {_sc_code('not run', 10)} | {_sc_code(xray_error, 60)}: review the diff by hand |")
    else:
        lines.append(f"| Security X-Ray | grade {_sc_code(xray.get('risk_grade'), 4)} | risk {_sc_int(xray.get('risk_score'))}/100, "
                     f"{_sc_int(xray.get('signal_count'))} signal(s) from {_sc_int(xray.get('rules_checked'))} rules, verdict "
                     f"{_sc_code(xray.get('overall_verdict'), 40)} |")
    details = [f"bond action {_sc_code(standing.get('bond_action'), 60)}"]
    if vtd is not None:
        details.append(f"VOUCHED.td {_sc_code(_sc_str(vtd.get('status')) or _sc_str(vtd.get('fetch')), 20)}")
    if _sc_str(standing.get('vouched_by')):
        details.append(f"vouched by {_sc_code('@' + standing['vouched_by'], 60)}")
    scope = _sc_strs(standing.get('scope_reasons'))
    if scope:
        details.append('scope ' + ', '.join(_sc_code(r, 60) for r in scope[:_SC_LIST_SHOWN]) + _sc_more(scope, _SC_LIST_SHOWN))
    lines.append(f"| Layer 2: standing | {_sc_code(decision, 80)} | {'; '.join(details)} |")
    if c.get('truncated_diff') is True:
        lines += ['', 'The diff is over 262,144 bytes: only its first 262,144 bytes were checked. Review the rest by hand.']
    if xray_error is None:
        signals = [s for s in xray.get('signals') if isinstance(s, dict)] if isinstance(xray.get('signals'), list) else []
        found = _sc_strs(xray.get('secret_findings'))
        problems = [p for p in xray.get('hunk_problems') if isinstance(p, dict)] if isinstance(xray.get('hunk_problems'), list) else []
        if signals or found or problems:
            lines += ['', '### Security X-Ray', '']
            for s in signals[:_SC_SIGNALS_SHOWN]:
                at = f" in {_sc_code(s['file'], 200)}" if isinstance(s.get('file'), str) else ''
                if _sc_int(s.get('line')) != '?':
                    at += f" line {_sc_int(s.get('line'))}"
                elif _sc_int(s.get('diff_line')) != '?':
                    at += f" (diff line {_sc_int(s.get('diff_line'))})"
                # A known rule's fix is the 14-rule table's own text; anything else stays a code span (an escaped `@`
                # would still be a mention once rendered).
                fix = remediations.get(s['rule']) if isinstance(s.get('rule'), str) else None
                fix = _sc_escape(fix) if fix else _sc_code(s.get('remediation'))
                lines.append(f"- {_sc_code(s.get('rule'), 60)} ({_sc_code(s.get('severity'), 20)}){at}: {fix}")
            if len(signals) > _SC_SIGNALS_SHOWN:
                lines.append(f'- {len(signals) - _SC_SIGNALS_SHOWN} more signal(s): see the summary-json output')
            if found:
                lines.append('- Secret patterns added: ' + ', '.join(_sc_code(x, 60) for x in found[:_SC_LIST_SHOWN])
                             + _sc_more(found, _SC_LIST_SHOWN))
            if problems:
                lines.append('- Diff problems: ' + '; '.join(
                    _sc_code(p.get('rule'), 60) + (f" in {_sc_code(p['path'], 200)}" if isinstance(p.get('path'), str) else '')
                    + f" (diff line {_sc_int(p.get('line'))})" for p in problems[:_SC_LIST_SHOWN]) + _sc_more(problems, _SC_LIST_SHOWN))
    workflows = _sc_strs(c.get('workflow_paths'))
    if workflows:
        lines += ['', '### Workflow changes', '',
                  f"This pull request changes {', '.join(_sc_code(p, 200) for p in workflows[:_SC_LIST_SHOWN])}"
                  f"{_sc_more(workflows, _SC_LIST_SHOWN)}: review it by hand. A read-only workflow on `pull_request` runs "
                  "the pull request's own copy, so such a change can alter its own check."]
    if vtd is not None:
        name, ref = _sc_code(vtd.get('file'), 130), _sc_code(vtd.get('ref'), 120)
        if vtd.get('fetch') == 'not_found':
            text = f'{name} was not found on the default branch ({ref}): no list applies.'
        else:
            text = (f"{name} on the default branch ({ref}): the author is {_sc_code(vtd.get('status'), 20)}; "
                    f"{_sc_int(vtd.get('vouched_count'))} vouched, {_sc_int(vtd.get('denounced_count'))} denounced; list sha256 "
                    f"{_sc_code(_sc_str(vtd.get('list_sha256'))[:16], 20)}.")
        lines += ['', '### Layer 2: VOUCHED.td', '', text]
    cmd = _sc_str(c.get('vouch_command'))
    if _SC_VOUCH_LINE_RE.fullmatch(cmd):
        lines += ['', '### Maintainer fast-track', '',
                  'This clean pull request from a newcomer needs a vouch. A maintainer can comment the line below on it: '
                  f'the vouch binds to commit {_sc_code(cmd[-40:-28], 20)}, and a new push expires it.',
                  '', '```text', cmd, '```']
        if comment_status in _SC_NO_COMMENT:
            lines += ['', 'This run posted no comment, so a `/valun vouch` comment is recorded only where the comment-posting '
                          'workflow (`valun gate init`) also runs. With the read-only workflow, add the author to VOUCHED.td '
                          'on the default branch instead.']
    note = _SC_COMMENT_NOTES.get(comment_status)
    if note:
        lines += ['', note]
    lines += ['', f"Scorecard {_sc_code(GATE_SCORECARD_PROTOCOL, 40)}: gate sha256 {_sc_code(_sc_str(c.get('gate_sha256'))[:16], 20)}, "
                  f"diff sha256 {_sc_code(_sc_str(c.get('diff_sha256'))[:16], 20)}."]
    return '\n'.join(lines) + '\n'


# A conservative reader of the YAML GitHub workflows are written in: block mappings and sequences (indented or not),
# one-line flow lists and mappings, single- and double-quoted and plain scalars with ` #` comments; a block scalar
# (`run: |`) is skipped whole, and anything it cannot place is skipped, never guessed into a pass. Bounded: 20,000
# significant lines, 64 levels of nesting. Nothing in the file is run or resolved (no anchors, tags or expressions).
_YAML_KEY_RE = re.compile(r'''([A-Za-z0-9_][A-Za-z0-9_.-]*|"[^"\\]*"|'[^']*')[ \t]*:(?:[ \t]+(.*))?''', re.S)
_YAML_BLOCK_SCALAR_RE = re.compile(r'[|>][0-9+-]*')
_YAML_MAX_LINES = 20_000
_YAML_MAX_DEPTH = 64
_GH_USES_RE = re.compile(r'([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)((?:/[!-?A-~]*)?)@([!-~]+)')
_TAG_REF_RE = re.compile(r'v?[0-9]+(?:\.[0-9]+){0,2}(?:-[0-9A-Za-z.-]+)?')
_RELEASE_REF_RE = re.compile(r'v?([0-9]{1,9}\.[0-9]{1,9}\.[0-9]{1,9})')
_SHA40_RE = re.compile(r'[0-9a-fA-F]{40}')
_HEAD_REF_HINTS = ('pull_request.head', 'head_ref', 'refs/pull/', 'merge_commit_sha', "['head']", '["head"]',
                   'env.', 'steps.', 'inputs.', 'github.event.number')
_RUN_CHECKOUT_RE = re.compile(r'\b(?:git[ \t]+(?:fetch|checkout|switch)|gh[ \t]+pr[ \t]+checkout)\b|refs/pull/|pull/\$\{\{', re.I)
_FLOW_TRIGGER_RE = re.compile(r'\b(pull_request_target|pull_request)\b')
_DEFAULT_GH_TOKEN_RE = re.compile(r'^\$\{\{[ \t]*(?:github\.token|secrets\.github_token)[ \t]*\}\}$', re.I)
_VALID_PERM_LEVELS = frozenset({'read', 'write', 'none'})
_YAML_SPLIT_RE = re.compile(r'\r\n|\r|\n')
_ASCII_UPPER = str.maketrans('abcdefghijklmnopqrstuvwxyz', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ')
_COMMENT_WRITE_SCOPES = ('pull-requests', 'issues')
GATE_DOCTOR_WORKFLOWS_MAX = 200
GATE_DOCTOR_WORKFLOW_MAX_BYTES = 524_288
GATE_DOCTOR_CODEOWNERS_MAX_BYTES = 3_145_728
GATE_DOCTOR_VOUCHED_TD_PATHS = ('.github/VOUCHED.td', 'VOUCHED.td')
GATE_DOCTOR_CODEOWNERS_PATHS = ('.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS')


def _yaml_strip(s):
    return s.strip(' \t')


def _yaml_scalar(raw):
    """(value, comment) of one scalar written on one line: '...' (with '' for a quote), "..." (a backslash keeps the
    character after it), or plain, cut at the first # after a space or tab."""
    s = _yaml_strip(raw)
    if s[:1] in ("'", '"'):
        quote, out, i = s[0], [], 1
        while i < len(s):
            ch = s[i]
            if quote == "'" and ch == "'" and s[i + 1:i + 2] == "'":
                out.append("'")
                i += 2
                continue
            if quote == '"' and ch == '\\' and i + 1 < len(s):
                out.append(s[i + 1])
                i += 2
                continue
            if ch == quote:
                rest = _yaml_strip(s[i + 1:])
                return ''.join(out), _yaml_strip(rest[1:]) if rest[:1] == '#' else ''
            out.append(ch)
            i += 1
        return s, ''
    if s[:1] == '#':
        return '', _yaml_strip(s[1:])
    for k in range(1, len(s)):
        if s[k] == '#' and s[k - 1] in ' \t':
            return _yaml_strip(s[:k]), _yaml_strip(s[k + 1:])
    return s, ''


def _yaml_flow_items(value):
    """The items of a one-line flow list or mapping (`[a, b]`, `{a: b}`) as text, or None for anything else."""
    if len(value) < 2 or (value[0], value[-1]) not in (('[', ']'), ('{', '}')):
        return None
    inner = value[1:-1]
    if any(ch in inner for ch in '[]{}'):
        return None
    return [p for p in (_yaml_strip(x) for x in inner.split(',')) if p]


def _yaml_lines(text):
    out, raw, i = [], _YAML_SPLIT_RE.split(text), 0
    while i < len(raw) and len(out) < _YAML_MAX_LINES:
        line = raw[i]
        i += 1
        n = len(line)
        indent = 0
        while indent < n and line[indent] == ' ':
            indent += 1
        pos = indent
        trimmed = line[pos:].strip(' \t')
        if not trimmed or trimmed[0] == '#':
            continue
        while len(out) < _YAML_MAX_LINES and (pos == n - 1 and line[pos] == '-'
                                               or (pos + 1 < n and line[pos] == '-' and line[pos + 1] in (' ', '\t'))):
            out.append({'indent': pos, 'content': '-', 'item': True, 'line': i, 'block': ''})
            pos += 1
            while pos < n and line[pos] in (' ', '\t'):
                pos += 1
        if len(out) >= _YAML_MAX_LINES or pos >= n or line[pos] == '#':
            continue
        content = line[pos:]
        block_lines = []
        m = _YAML_KEY_RE.fullmatch(content)
        if _YAML_BLOCK_SCALAR_RE.fullmatch(_yaml_scalar((m.group(2) or '') if m else content)[0]):
            while i < len(raw):
                nxt = raw[i]
                nxt_indent = 0
                while nxt_indent < len(nxt) and nxt[nxt_indent] == ' ':
                    nxt_indent += 1
                if nxt[nxt_indent:].strip(' \t') and nxt_indent <= pos:
                    break
                block_lines.append(nxt)
                i += 1
        out.append({'indent': pos, 'content': content, 'item': False, 'line': i, 'block': '\n'.join(block_lines)})
    return out


def _yaml_tree(lines):
    def parse(i, parent, depth):
        nodes, ind = [], None
        while i < len(lines) and lines[i]['indent'] > parent:
            ln = lines[i]
            if depth > _YAML_MAX_DEPTH:
                i += 1
                continue
            if ind is None:
                ind = ln['indent']
            if ln['indent'] != ind:
                if ln['indent'] < ind:
                    break
                i += 1          # deeper than its block with no key above it: a plain scalar's next line
                continue
            if ln['item']:
                children, i = parse(i + 1, ln['indent'], depth + 1)
                nodes.append({'key': None, 'value': '', 'block': '', 'item': True, 'line': ln['line'], 'children': children})
                continue
            m = _YAML_KEY_RE.fullmatch(ln['content'])
            if not m:
                nodes.append({'key': None, 'value': ln['content'], 'block': ln.get('block', ''), 'item': False, 'line': ln['line'], 'children': []})
                i += 1
                continue
            key, value = m.group(1), m.group(2) or ''
            if key[:1] in ('"', "'"):
                key = key[1:-1]
            children, i = parse(i + 1, ln['indent'], depth + 1)
            if not children and not _yaml_scalar(value)[0]:
                # A sequence written at its key's own indentation (`steps:` then `- ...` below it) is that key's value.
                while i < len(lines) and lines[i]['item'] and lines[i]['indent'] == ln['indent']:
                    item_line = lines[i]
                    sub, i = parse(i + 1, item_line['indent'], depth + 1)
                    children.append({'key': None, 'value': '', 'block': '', 'item': True, 'line': item_line['line'], 'children': sub})
            nodes.append({'key': key, 'value': value, 'block': ln.get('block', ''), 'item': False, 'line': ln['line'], 'children': children})
        return nodes, i
    return parse(0, -1, 0)[0]


def _ymap(nodes):
    out = {}
    for nd in nodes:
        if not nd['item'] and nd['key'] is not None and nd['key'] not in out:
            out[nd['key']] = nd
    return out


def _yaml_mapping(node):
    """{key: scalar} of a block mapping node or of a one-line flow mapping (`with: {mode: x}`); a repeated key keeps its
    first value. {} for anything else."""
    if node is None:
        return {}
    if node['children']:
        return {k: _yaml_scalar(nd['value'])[0] for k, nd in _ymap(node['children']).items()}
    value = _yaml_scalar(node['value'])[0]
    out = {}
    for item in (_yaml_flow_items(value) or []) if value[:1] == '{' else []:
        k, sep, v = item.partition(':')
        if sep and _yaml_scalar(k)[0] not in out:
            out[_yaml_scalar(k)[0]] = _yaml_scalar(v)[0]
    return out


def _yaml_events(node):
    if node is None:
        return []
    value = _yaml_scalar(node['value'])[0]
    if node['children']:
        events = []
        if value[:1] == '{':
            events += list(dict.fromkeys(_FLOW_TRIGGER_RE.findall(value)))
        for ch in node['children']:
            if ch['item']:
                events += [_yaml_scalar(sub['value'])[0] if sub['key'] is None else sub['key'] for sub in ch['children'][:1]]
            elif ch['key'] is not None:
                events.append(ch['key'])
        return events
    items = _yaml_flow_items(value)
    if items is not None:
        return [_yaml_scalar(x)[0] for x in items]
    if value[:1] == '{':
        found = list(dict.fromkeys(_FLOW_TRIGGER_RE.findall(value)))
        return found if found else [value]
    return [value] if value else []


def _yaml_permissions(node):
    """None (no `permissions:`), else {'all': None | 'read' | 'write' | 'unknown', 'scopes': [[scope, level], ...] (in
    file order, a repeated scope keeping its first place and its last level), 'raw'}."""
    if node is None:
        return None
    value = _yaml_scalar(node['value'])[0]
    scopes = {}
    if node['children'] or value == '':
        if value != '':
            return {'all': 'unknown', 'scopes': [], 'raw': value}
        for ch in node['children']:
            if ch['item'] or ch['key'] is None or ch['children']:
                return {'all': 'unknown', 'scopes': [], 'raw': ''}
            level = _ascii_lower(_yaml_scalar(ch['value'])[0])
            if level not in _VALID_PERM_LEVELS:
                return {'all': 'unknown', 'scopes': [], 'raw': ''}
            scopes[_ascii_lower(ch['key'])] = level
        return {'all': None, 'scopes': [list(kv) for kv in scopes.items()], 'raw': ''}
    if value in ('read-all', 'write-all'):
        return {'all': value[:-4], 'scopes': [], 'raw': value}
    items = _yaml_flow_items(value) if value[:1] == '{' else None
    if items is None:
        return {'all': 'unknown', 'scopes': [], 'raw': value}
    for item in items:
        k, sep, v = item.partition(':')
        if not sep:
            return {'all': 'unknown', 'scopes': [], 'raw': value}
        level = _ascii_lower(_yaml_scalar(v)[0])
        if level not in _VALID_PERM_LEVELS:
            return {'all': 'unknown', 'scopes': [], 'raw': value}
        scopes[_ascii_lower(_yaml_scalar(k)[0])] = level
    return {'all': None, 'scopes': [list(kv) for kv in scopes.items()], 'raw': value}


def analyze_gate_workflow(text):
    """The fitzss/valun-open steps of one GitHub workflow file and what governs them, read from its text."""
    from . import gate as vg
    t = text if isinstance(text, str) else ''
    if t[:1] == chr(0xFEFF):
        t = t[1:]
    top = _ymap(_yaml_tree(_yaml_lines(t)))
    triggers = [e for e in _yaml_events(top.get('on')) if e]
    top_perm = _yaml_permissions(top.get('permissions'))
    jobs = top.get('jobs')
    steps = []
    any_checkout_head = False
    for job_id, job in _ymap(jobs['children'] if jobs else []).items():
        jm = _ymap(job['children'])
        job_perm = _yaml_permissions(jm.get('permissions'))
        steps_node = jm.get('steps')
        found, checkout_head = [], False
        for item in (nd for nd in (steps_node['children'] if steps_node else []) if nd['item']):
            sm = _ymap(item['children'])
            run_node = sm.get('run')
            if run_node is not None:
                run_body = _yaml_scalar(run_node['value'])[0] + '\n' + (run_node.get('block') or '')
                if _RUN_CHECKOUT_RE.search(run_body):
                    checkout_head = True
            if sm.get('uses') is None:
                continue
            ref_text, comment = _yaml_scalar(sm['uses']['value'])
            m = _GH_USES_RE.fullmatch(ref_text)
            if not m:
                continue
            owner_repo = _ascii_lower(f'{m.group(1)}/{m.group(2)}')
            with_map = _yaml_mapping(sm.get('with'))
            if owner_repo == 'actions/checkout':
                aim = _ascii_lower(with_map.get('ref', '') + ' ' + with_map.get('repository', ''))
                checkout_head = checkout_head or any(h in aim for h in _HEAD_REF_HINTS)
                continue
            if owner_repo != 'fitzss/valun-open':
                continue
            ref = m.group(4)
            pin = 'sha' if _SHA40_RE.fullmatch(ref) else 'tag' if _TAG_REF_RE.fullmatch(ref) else 'branch'
            rel = _RELEASE_REF_RE.fullmatch(ref)
            noted = _RELEASE_REF_RE.search(comment)
            post = with_map.get('post-comment', 'false')
            tok = (with_map.get('github-token') or '').strip()
            custom_token = bool(tok and not _DEFAULT_GH_TOKEN_RE.fullmatch(tok))
            found.append({
                'job': _sc_text(job_id, 100),
                'line': sm['uses']['line'],
                'ref': _sc_text(ref, 100),
                'pin': pin,
                'release': vg.gate_action_release_of(ref) if pin == 'sha' else (rel.group(1) if pin == 'tag' and rel else None),
                'comment_version': noted.group(1) if noted else None,
                'mode': _sc_text(with_map.get('mode') or 'gate-pr', 40),
                'post_comment': _ascii_lower(post) if _ascii_lower(post) in ('true', 'false') else _sc_text(post, 40),
                'vouch_file': _sc_text(with_map['vouch-file'], 130) if with_map.get('vouch-file') else None,
                'custom_token': custom_token,
            })
        any_checkout_head = any_checkout_head or checkout_head
        for st in found:
            st.update(permissions=job_perm if job_perm is not None else top_perm,
                      permissions_source='job' if job_perm is not None else 'workflow' if top_perm is not None else 'none',
                      checkout_head=checkout_head)
        steps += found
    if any_checkout_head:
        for st in steps:
            st['checkout_head'] = True
    return {'triggers': [_sc_text(e, 60) for e in triggers], 'steps': steps}


def _group(n):
    return f'{n:,}' if isinstance(n, int) and not isinstance(n, bool) else '?'


def _cp_key(s):
    return [ord(ch) for ch in s]


def _perm_detail(perm, source):
    where = {'job': " (the job's permissions)", 'workflow': " (the workflow's permissions)"}.get(source, '')
    if perm['all'] in ('read', 'write'):
        return f"permissions: {perm['all']}-all{where}"
    shown = ', '.join(f'{_sc_text(k, 40)}: {_sc_text(v, 20)}' for k, v in perm['scopes']) or 'none'
    return f'{shown}{where}'


def _check_permissions(st):
    perm, post = st['permissions'], st['post_comment']
    if perm is None:
        return ('warn', "no permissions block: the token gets the repository's default permissions (read and write in older "
                        'repositories); set contents: read and pull-requests: read (pull-requests: write only to post the '
                        'sticky comment)')
    detail = _perm_detail(perm, st['permissions_source'])
    if perm['all'] == 'write':
        return ('fail', f"{detail} gives the gate's token write access to everything; it needs contents: read and "
                        'pull-requests: read (pull-requests: write only to post the sticky comment)')
    if perm['all'] == 'unknown':
        return ('warn', f"permissions {_sc_text(perm['raw'], 60)} could not be read; set contents: read and "
                        'pull-requests: read')
    writes = [k for k, v in perm['scopes'] if v == 'write']
    extra = [k for k in writes if k not in _COMMENT_WRITE_SCOPES]
    if extra:
        return ('fail', f"{detail}: {', '.join(_sc_text(k, 40) + ': write' for k in extra)} is more than the gate needs (at "
                        'most pull-requests: write, for its sticky comment)')
    if writes and post != 'true':
        return ('warn', f'{detail}: write access with post-comment {_sc_text(post, 40)} is not needed; pull-requests: read '
                        'is enough')
    if writes:
        return ('pass', f'{detail}: write only to post the sticky comment')
    if st.get('custom_token'):
        return ('warn', f"{detail}: github-token uses a custom secret whose permissions this workflow's permissions block does not bound")
    if post == 'true':
        return ('warn', f"{detail}: post-comment is 'true' but the token cannot write, so each comment is refused (HTTP "
                        "403); set post-comment: 'false' (the scorecard is in the Job Summary)")
    return ('pass', f'{detail}: no write permission (read-only, fork-safe)')


def _check_trigger(st, triggers):
    shown = ', '.join(triggers) or 'none'
    if st['checkout_head'] and 'pull_request_target' in triggers:
        return ('fail', f"on: {shown} with a checkout of the pull request's head in the same job: the pull request's code "
                        "runs with this repository's token (a pwn request); the gate needs no checkout")
    if 'pull_request_target' in triggers:
        return ('pass', f'on: {shown}: the workflow runs as the default branch has it, with zero checkout of pull-request code')
    if 'pull_request' in triggers:
        return ('pass', f'on: {shown}: read-only; the workflow runs as the pull request has it, so review every change to '
                        '.github/workflows/')
    return ('warn', f'on: {shown}: the workflow does not run on pull requests')


def _init_command(read_only, repo_known, action_sha=None):
    parts = ['valun gate init']
    if read_only:
        parts.append('--read-only')
    if action_sha:
        parts.append(f'--action-sha {action_sha}')
    if not repo_known:
        parts.append('--repo OWNER/REPO')
    parts.append('--write')
    return ' '.join(parts)


def _read_only_flavor(st):
    return 'pull_request' in st['triggers'] and 'pull_request_target' not in st['triggers']


def gate_doctor_report(*, repo=None, repo_source='not_a_checkout', workflows=(), workflows_note=None, vouched_td=None,
                       codeowners=None, server=None):
    """The valun-gate-doctor/1 report of one checkout, from what `valun gate doctor` read (cli.py; nothing here touches a
    file or the network):
      repo, repo_source  owner/repo from .git/config ('git_remote'), or None ('no_github_remote', 'not_a_checkout');
      workflows          [{'path', 'text'} | {'path', 'skipped': 'symlink' | 'not_regular' | 'too_large' | 'unreadable'}]
                         of .github/workflows/*.yml and *.yaml; workflows_note: None, 'symlink' (the folder is a link,
                         not read) or 'too_many' (only the first GATE_DOCTOR_WORKFLOWS_MAX were read);
      vouched_td         None, {'path', 'size', 'text'}, or {'path', 'size', 'error': 'symlink' | 'too_large' | 'utf16' |
                         'nul' | 'invalid_utf8' | 'unreadable'};
      codeowners         None, {'path', 'text'}, or {'path', 'error': 'symlink' | 'too_large' | 'unreadable'};
      server             None (offline), or the --server probe's {'origin', 'reachable', 'http_status', 'network',
                         'build', 'error'}.
    Returns {protocol, repo, repo_source, grade, checks: [{id, status, path, detail}], workflows, vouched_td, codeowners,
    server, next_commands}. status is pass, warn, fail or info; grade is misconfigured (a fail), not_initialized (no step
    uses fitzss/valun-open), needs_attention (a warn) or healthy. Every path and text from the checkout is display-safe
    (see _sc_text). JavaScript's gateDoctorReport gives the same report."""
    from . import gate as vg
    from .triage import parse_codeowners_logins
    checks = []

    def add(cid, status, detail, path=None):
        checks.append({'id': cid, 'status': status, 'path': path, 'detail': detail})

    def error_of(entry, key):
        value = entry.get(key)
        return value if isinstance(value, str) and value else None

    workflows = workflows if isinstance(workflows, (list, tuple)) else []
    vouched_td = vouched_td if isinstance(vouched_td, dict) else None
    codeowners = codeowners if isinstance(codeowners, dict) else None
    repo_known = repo_source == 'git_remote' and isinstance(repo, str) and repo != ''
    if repo_known:
        add('repository', 'pass', f'{_sc_text(repo, 140)} (the origin remote in .git/config; git was not run)')
    elif repo_source == 'no_github_remote':
        add('repository', 'warn', 'this checkout has no github.com origin remote: pass --repo OWNER/REPO to valun gate init')
    else:
        add('repository', 'warn', 'not inside a git checkout (no .git up to your home folder): run valun gate doctor in your '
                                  'repository, or pass --cwd')
    if workflows_note == 'symlink':
        add('workflow.file', 'warn', 'is a symbolic link: not read here', '.github/workflows')
    elif workflows_note == 'too_many':
        add('workflow.file', 'warn', f'more than {GATE_DOCTOR_WORKFLOWS_MAX} workflow files: only the first '
                                     f'{GATE_DOCTOR_WORKFLOWS_MAX} were read', '.github/workflows')
    skipped_why = {'symlink': 'is a symbolic link: not read here', 'not_regular': 'is not a regular file: not read here',
                   'too_large': f'is over {_group(GATE_DOCTOR_WORKFLOW_MAX_BYTES)} bytes: not read here'}
    found = []
    for wf in sorted((w for w in workflows if isinstance(w, dict)), key=lambda w: _cp_key(_sc_str(w.get('path')))):
        path = _sc_text(wf.get('path'), 200)
        skipped = error_of(wf, 'skipped')
        if skipped:
            add('workflow.file', 'warn', skipped_why.get(skipped, 'could not be read'), path)
            continue
        analysis = analyze_gate_workflow(wf.get('text'))
        for st in analysis['steps']:
            found.append({'path': path, 'triggers': analysis['triggers'], **st})
    commands = []
    if not found:
        add('workflow', 'info', 'no workflow uses fitzss/valun-open yet: valun gate init --read-only --write writes a '
                                'read-only, commit-pinned one')
        commands.append(_init_command(True, repo_known))
    for st in found:
        at = f"{st['path']}:{st['line']}"
        if st['pin'] == 'sha':
            if st['release'] is None:
                add('workflow.pin', 'warn',
                    f"fitzss/valun-open@{st['ref'][:12]}... is pinned by full commit SHA, but to a commit this valun does not "
                    'know as a release tag: verify against git ls-remote https://github.com/fitzss/valun-open refs/tags/vX.Y.Z^{}', at)
            elif st['comment_version'] and st['comment_version'] != st['release']:
                add('workflow.pin', 'warn',
                    f"fitzss/valun-open@{st['ref'][:12]}... is v{st['release']}, but its comment says v{st['comment_version']}", at)
            else:
                add('workflow.pin', 'pass', f"fitzss/valun-open@{st['ref'][:12]}... is pinned by full commit SHA (v{st['release']})", at)
        else:
            known_pin = vg.gate_action_release_pin(st['release']) if st['pin'] == 'tag' and st['release'] else None
            if st['pin'] == 'tag':
                why = (f"fitzss/valun-open@{st['ref']} is a tag pin: a tag can be moved, and the Diff X-Ray grades it B "
                       '(unpinned_github_action)')
            else:
                why = f"fitzss/valun-open@{st['ref']} follows a branch: each run takes whatever it holds then"
            fix = (f"; pin the release's commit: uses: fitzss/valun-open@{known_pin['sha']} # v{known_pin['version']}" if known_pin else
                   "; pin a release's full 40-hex commit SHA (git ls-remote https://github.com/fitzss/valun-open "
                   'refs/tags/vX.Y.Z^{})')
            add('workflow.pin', 'warn', why + fix, at)
            if _read_only_flavor(st):
                commands.append(_init_command(True, repo_known))
            elif known_pin:
                commands.append(_init_command(False, repo_known, known_pin['sha']))
        status, detail = _check_permissions(st)
        add('workflow.permissions', status, detail, at)
        if status != 'pass':
            commands.append(_init_command(_read_only_flavor(st), repo_known))
        status, detail = _check_trigger(st, st['triggers'])
        add('workflow.trigger', status, detail, at)
    vouch_summary = None
    if vouched_td is None:
        add('vouched_td', 'info', 'none: add .github/VOUCHED.td (mitchellh/vouch: a GitHub login per line, -login to '
                                  'denounce) and the gate reads it from the default branch')
    else:
        vpath = _sc_text(vouched_td.get('path'), 130)
        err = error_of(vouched_td, 'error')
        vouch_summary = {'path': vpath, 'status': err or 'ok', 'vouched_count': None, 'denounced_count': None,
                         'list_sha256': None}
        refused = {'too_large': f"is {_group(vouched_td.get('size'))} bytes, over the {_group(vg.VOUCH_TD_MAX_BYTES)}-byte limit",
                   'utf16': 'is UTF-16 (it starts with a UTF-16 byte-order mark)', 'nul': 'holds a NUL byte',
                   'invalid_utf8': 'is not valid UTF-8'}
        if err == 'symlink':
            add('vouched_td', 'warn', 'is a symbolic link: not read here', vpath)
        elif err in refused:
            code = 'vouch_file_too_large' if err == 'too_large' else 'vouch_file_bad_encoding'
            add('vouched_td', 'fail', f'{refused[err]}: the Action refuses it (exit 2, {code}); save it as UTF-8 text', vpath)
        elif err:
            add('vouched_td', 'warn', 'could not be read', vpath)
        else:
            parsed = vg.parse_vouched_td(_sc_str(vouched_td.get('text')))
            vouch_summary.update(vouched_count=parsed['vouched_count'], denounced_count=parsed['denounced_count'],
                                 list_sha256=parsed['list_sha256'])
            if parsed['truncated']:
                vouch_summary['status'] = 'too_large'
                add('vouched_td', 'fail', f'has more than {_group(vg.VOUCH_TD_MAX_LINES)} lines: the Action refuses it '
                                          '(exit 2, vouch_file_too_large)', vpath)
            else:
                status = 'pass'
                detail = (f"{parsed['vouched_count']} vouched, {parsed['denounced_count']} denounced, list sha256 "
                          f"{parsed['list_sha256'][:16]}")
                if parsed['unsafe_lines']:
                    status = 'warn'
                    detail += f"; {parsed['unsafe_lines']} line(s) with control, bidi or invisible characters (never a vouch)"
                if parsed['ignored_lines']:
                    detail += f"; {parsed['ignored_lines']} line(s) ignored"
                if found and not any(st['vouch_file'] == vpath for st in found):
                    status = 'warn'
                    detail += '; no fitzss/valun-open step reads it (vouch-file)'
                    commands.append(_init_command(any(_read_only_flavor(st) for st in found), repo_known))
                add('vouched_td', status, detail, vpath)
    for st in found:
        vf = st['vouch_file']
        if vf in GATE_DOCTOR_VOUCHED_TD_PATHS and (vouch_summary is None or vouch_summary['path'] != vf):
            add('workflow.vouch_file', 'warn', f'vouch-file {vf} is not in this checkout: the Action reads the default '
                                               "branch's copy (missing: a warning, and exit 2 in enforce mode)",
                f"{st['path']}:{st['line']}")
    owners_summary = None
    if codeowners is None:
        add('codeowners', 'info', 'none: GitHub reads .github/CODEOWNERS, CODEOWNERS or docs/CODEOWNERS (valun triage '
                                  'counts the @logins it names as maintainers)')
    else:
        opath = _sc_text(codeowners.get('path'), 60)
        err = error_of(codeowners, 'error')
        owners_summary = {'path': opath, 'status': err or 'ok', 'individual_owners': None}
        if err == 'symlink':
            add('codeowners', 'warn', 'is a symbolic link: not read here', opath)
        elif err == 'too_large':
            add('codeowners', 'warn', f'is over {_group(GATE_DOCTOR_CODEOWNERS_MAX_BYTES)} bytes: GitHub ignores it', opath)
        elif err:
            add('codeowners', 'warn', 'could not be read', opath)
        else:
            n = len(parse_codeowners_logins(_sc_str(codeowners.get('text'))))
            owners_summary['individual_owners'] = n
            if n:
                add('codeowners', 'pass', f'{n} individual @login owner(s) (teams and e-mail addresses not counted)', opath)
            else:
                add('codeowners', 'info', 'names no individual @login (teams or e-mail addresses only)', opath)
    server_summary = None
    if isinstance(server, dict):
        origin = _sc_text(server.get('origin'), 200)
        server_summary = {'origin': origin, 'reachable': server.get('reachable') is True,
                          'http_status': server.get('http_status') if _sc_int(server.get('http_status')) != '?' else None,
                          'network': _sc_text(server.get('network'), 40) or None,
                          'build': _sc_text(server.get('build'), 40) or None,
                          'error': _sc_text(server.get('error'), 60) or None}
        if server_summary['reachable']:
            add('server', 'pass', f"{origin} answered (network {server_summary['network'] or 'unknown'}"
                                  + (f", build {server_summary['build']})" if server_summary['build'] else ')'))
        else:
            add('server', 'warn', f"{origin} did not answer ({server_summary['error'] or 'unreachable'}); the gate decides "
                                  'offline when its server does not answer')
    statuses = [c['status'] for c in checks]
    grade = ('misconfigured' if 'fail' in statuses else 'not_initialized' if not found else
             'needs_attention' if 'warn' in statuses else 'healthy')
    return {
        'protocol': GATE_DOCTOR_PROTOCOL,
        'repo': _sc_text(repo, 140) if repo_known else None,
        'repo_source': repo_source if repo_source in ('git_remote', 'no_github_remote') else 'not_a_checkout',
        'grade': grade,
        'checks': checks,
        'workflows': [{k: st[k] for k in ('path', 'job', 'line', 'ref', 'pin', 'release', 'comment_version', 'mode',
                                          'post_comment', 'vouch_file', 'triggers', 'permissions_source')}
                      for st in found],
        'vouched_td': vouch_summary,
        'codeowners': owners_summary,
        'server': server_summary,
        'next_commands': list(dict.fromkeys(commands)),
    }


def format_gate_doctor_terminal(report):
    """A valun-gate-doctor/1 report as terminal lines: the grade, each check, then the next commands. Every text is
    display-safe (_sc_text: no control, CSI or OSC sequence reaches the terminal). JavaScript's formatGateDoctorTerminal
    gives the same text."""
    r = _sc_obj(report)
    lines = [f"Valun gate doctor ({GATE_DOCTOR_PROTOCOL}): {_sc_text(r.get('repo') or 'no GitHub repository', 140)} - "
             f"{_sc_text(r.get('grade'), 40)}"]
    for c in [x for x in r.get('checks') if isinstance(x, dict)] if isinstance(r.get('checks'), list) else []:
        where = f" {_sc_text(c.get('path'), 220)}" if _sc_str(c.get('path')) else ''
        lines.append(f"  [{_sc_text(c.get('status'), 10).translate(_ASCII_UPPER)}] {_sc_text(c.get('id'), 40)}{where}: "
                     f"{_sc_text(c.get('detail'), 1000)}")
    for cmd in _sc_strs(r.get('next_commands')):
        lines.append(f'Next: {_sc_text(cmd, 300)}')
    return '\n'.join(lines)
