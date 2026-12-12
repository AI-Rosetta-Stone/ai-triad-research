"""G7 grounding reconciler (t/3160, TL ruling A). Hash-gated, idempotent, path-agnostic.

DISJOINT-SCOPE CONTRACT (TL condition 1): this reconciler OWNS the node-grounding family —
node.concept_refs, node.entity_refs, term.used_by_nodes, and the `node:*` containers of
entity_mentions.json. It NEVER writes `sei:*` containers (those stay with
Update-EntityMentionIndex.ps1, which after the handoff owns sei:* ONLY). A no-double-write
assertion enforces the split. Handoff sequencing (condition 2): this ships and writes node:*
BEFORE the PS cmdlet is reduced to drop node:*, so no node:* mention is ever orphaned.

Per changed node (text_sha256 over label+description+plain_description): resolve concept_refs
(surface->linked, embedding cosine>=0.55->proposed) + entity_refs (surface/alias->linked) and
the node:* mention record; used_by_nodes is DERIVED from the forward concept_refs (condition 4:
guarantees forward<->reverse consistency, which a union cannot). Removed nodes are purged from
ALL reverse maps incl. node:* mentions (condition 5).

Usage: --selftest (tests, no write) | --apply (write) | default dry-run summary.
       --nodes id1,id2,... : G8a scoped mode (t/3171) — re-resolve ONLY those node ids (the
       inline write-hook's dirty-set), leaving every other node's stored grounding untouched.
       used_by_nodes is still re-derived globally so forward<->reverse consistency holds under
       partial refresh; writes are bounded to touched POV files + changed dict files. Combine
       with --apply to persist. The CALLER MUST serialize this against Update-EntityMentionIndex
       (shared entity_mentions.json is a full read-merge-write; TL concurrency caveat t/3160#7).

CROSS-TOOL WRITE-LOCK CONTRACT (TL, t/3163#1 / t/3194): both writers of the shared
entity_mentions.json — this reconciler AND Update-EntityMentionIndex.ps1 — coordinate on ONE
advisory lockfile `entity_mentions.lock` beside it. Acquire = atomic O_CREAT|O_EXCL create;
the holder heartbeats the file's mtime, and a lock with no heartbeat for LOCK_STALE_SEC is broken by
an identity-checked rename; every file write is tmp-file + atomic rename so no reader sees a torn
file. Staleness is by MTIME (language-agnostic) so the PS cmdlet honors the identical rule. Protocol
v2 (t/4193) is spelled out in grounding_lock's docstring. The lock is held only around the live apply
read-merge-write; dry-run/selftest never lock.
"""
import json, re, os, glob, sys, hashlib, time, socket, contextlib
from datetime import datetime, timezone
import numpy as np

def _resolve_data_root():
    """Portable data-root resolution (root AGENTS.md): AI_TRIAD_DATA_ROOT env > .aitriad.json
    `data_root` (relative to the repo root that holds it) > `../ai-triad-data` monorepo fallback.
    Uses only the CODE repo (.aitriad.json is code-tracked), so it resolves on any host incl. the
    ACA Linux container and CI runners — no data-repo checkout needed just to compute paths (t/3189)."""
    env = os.environ.get("AI_TRIAD_DATA_ROOT")
    if env:
        return os.path.abspath(env)
    here = os.path.dirname(os.path.abspath(__file__))
    d = here
    for _ in range(8):  # walk up to the repo root that holds .aitriad.json
        cfg = os.path.join(d, ".aitriad.json")
        if os.path.isfile(cfg):
            try:
                with open(cfg, encoding="utf-8") as fh:
                    dr = (json.load(fh) or {}).get("data_root")
            except (OSError, ValueError):
                dr = None
            if dr:
                return os.path.abspath(dr if os.path.isabs(dr) else os.path.join(d, dr))
            break
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    # fallback: <repo>/../ai-triad-data — repo root is 3 levels up from this script
    repo_root = os.path.abspath(os.path.join(here, os.pardir, os.pardir, os.pardir))
    return os.path.abspath(os.path.join(repo_root, os.pardir, "ai-triad-data"))

D = _resolve_data_root()
O = os.path.join(D, "taxonomy", "Origin")
STD = os.path.join(D, "dictionary", "standardized")
MENTIONS = os.path.join(O, "entity_mentions.json")
SIDECAR = os.path.join(O, "grounding_index.json")
QUEUE_PATH = os.path.join(O, "grounding_review_queue.json")
LOCKFILE = os.path.join(O, "entity_mentions.lock")
LOCK_WAIT_SEC = 60    # max wait for a live lock before erroring
LOCK_STALE_SEC = 120  # a holder older than this (by mtime) is presumed dead and broken
LOCK_POLL_SEC = 0.5
LOCK_MAX_HOLD_SEC = 1800  # heartbeat stops after this, so a hung holder's lock goes stale (t/4193#4)
CON_TAU = 0.55
# t/1915 matcher fix (sample read t/1915#2: 13 of 22 added links wrong). All three parameters are
# STIPULATED (provenance class: stipulated; evidence = that sample read, n=22, one agent reader).
HUB_FRAC = 0.05       # a term may be proposed on at most this share of nodes (hub dampening)
HUB_MIN_NODES = 200   # dampening only runs on a real corpus; tiny hermetic fixtures are left alone
MAX_PROPOSALS = 3     # at most this many embedding-proposed terms per node (highest cosine first)
MATCHER_VERSION = "t1915-v4"  # folded into _vocab_sha so a matcher change re-resolves every node

# PROPOSE-ONLY (TL ruling t/1915#9): the matcher failed three blind resamples (59%, 37%, 40% of added links wrong;
# bar 10%, Wilson upper < 20%). So by default NEITHER the full sweep NOR the inline per-node hook writes a link
# into a node, an entity_mentions container or the sidecar: every difference between the stored grounding and the
# fresh resolution goes to a review queue (grounding_review_queue.json) as a PROPOSED entry. --auto-link restores
# the old writing behaviour and is for the selftest and a future run after a resample passes the bar.
AUTO_LINK = "--auto-link" in sys.argv
# t/1915 (TL p/140#693): embedding-path proposals are OFF by default (a blind sample read 7 of 14 wrong). With them off, a stored
# embedding-proposed ref is neither re-proposed nor queued for removal: it is left alone. --embed-proposals turns them back on.
EMBED_PROPOSALS = "--embed-proposals" in sys.argv
QUEUE = {}   # node id -> [queue entries] produced by this run
APPLY = "--apply" in sys.argv
SELFTEST = "--selftest" in sys.argv

def _arg(flag):
    if flag in sys.argv:
        i = sys.argv.index(flag)
        if i + 1 < len(sys.argv):
            return sys.argv[i + 1]
    return None

# G8a scoped mode: --nodes id1,id2,... limits re-resolution to the caller's declared dirty-set.
# Guard against a following flag being swallowed as a value (e.g. `--nodes --apply`).
SCOPED = "--nodes" in sys.argv
SCOPED_IDS = [x.strip() for x in (_arg("--nodes") or "").split(",")
              if x.strip() and not x.strip().startswith("--")]

def sha(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()

def node_text(n):
    parts = [n.get("label", ""), n.get("description", "")]
    if n.get("plain_description"):
        parts.append(n["plain_description"])
    return "\n".join(parts)

def word_span(surface, text_lower):
    m = re.search(r"\b" + re.escape(surface.lower()) + r"\b", text_lower)
    return m.start() if m else None

def _entity_word_span(surface, text_lower):
    """word_span for entity surfaces, but a surface directly preceded by a hyphen or a word character is not a hit:
    'Scale AI' must not link on 'Infrastructure-Scale AI' (t/1915 blind sample A25)."""
    m = re.search(r"(?<![\w-])" + re.escape(surface.lower()) + r"\b", text_lower)
    return m.start() if m else None

def entity_span(surface, text, low):
    """Entity surface match with an acronym case-sensitivity guard (t/3222). An all-caps alpha
    acronym surface (AIMS, GDPR, RLHF) matches CASE-SENSITIVELY against the original text: the
    acronym is uppercase in prose, while its lowercase homograph is an ordinary word ("AIMS" the
    institute vs "aims" the verb — the alias "AIMS" was false-linking 52 nodes on "aims"). All other
    surfaces stay case-insensitive (word_span). Complements distinctive()'s common-word gate, which
    already drops single lowercase-common names (Capital, Nature)."""
    if surface.isalpha() and surface.isupper() and len(surface) >= 2:
        m = re.search(r"\b" + re.escape(surface) + r"\b", text)
        return m.start() if m else None
    # t/1915: a single-token MIXED-case surface with >= 2 capitals (SCoRe, MiDAS, iOS) is also a
    # case-sensitive name: "SCoRe" (an RL method) was linking 14 nodes on the word "score", "MiDAS" on "King Midas".
    if " " not in surface and sum(1 for c in surface if c.isupper()) >= 2:
        m = re.search(r"\b" + re.escape(surface) + r"\b", text)
        return m.start() if m else None
    return _entity_word_span(surface, low)

_EXCL = re.compile(r"Excludes:.*?(?=Encompasses:|\Z)", re.S)

def match_text(n):
    """node_text(n) with each `Excludes:` clause of the DESCRIPTION blanked to spaces (same length, so
    every offset still indexes node_text). A surface that occurs only in what the node says it is NOT about
    must not link the node (t/1915: 'deployment certification' in an Excludes line linked deployment_gated)."""
    desc = n.get("description", "") or ""
    desc = _EXCL.sub(lambda m: " " * len(m.group(0)), desc)
    parts = [n.get("label", ""), desc]
    if n.get("plain_description"):
        parts.append(n["plain_description"])
    return "\n".join(parts)

_TAU_CACHE = {}
def term_taus(terms, nv, sense):
    """Per-term embedding threshold with hub dampening (t/1915): a term whose cosine >= CON_TAU holds on
    more than HUB_FRAC of all nodes gets its threshold raised to the cosine of its HUB_FRAC-share-th node."""
    key = (id(nv), id(sense), len(nv), len(sense))
    if key in _TAU_CACHE: return _TAU_CACHE[key]
    taus = {}
    if len(nv) >= HUB_MIN_NODES and sense:
        ids = sorted(nv)
        M = np.stack([nv[i] for i in ids])
        keep = max(1, int(HUB_FRAC * len(ids)))
        for t in terms:
            cf = t["cf"]
            if cf not in sense: continue
            sv = np.array(sense[cf]["embedding"], dtype=np.float64); sv = sv / (np.linalg.norm(sv) + 1e-9)
            cos = np.sort(M @ sv)[::-1]
            if int((cos >= CON_TAU).sum()) > keep:
                taus[cf] = max(CON_TAU, float(cos[keep - 1]))
    _TAU_CACHE.clear(); _TAU_CACHE[key] = taus
    return taus

def load_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)

def canon_numbers(o):
    """Integral floats become ints, recursively. The canonical writers (JSON.stringify via
    scripts/json-canonical.mjs, i.e. Write-PovTaxonomyFile) emit `1` for 1.0, Python's json emits `1.0`;
    a file written here with `1.0` fails the writer's byte round-trip test and turned main CI red (t/1913,
    #172). bool is an int subclass and is left alone; NaN/inf never occur in these files."""
    if isinstance(o, bool):
        return o
    if isinstance(o, float) and o.is_integer():
        return int(o)
    if isinstance(o, dict):
        return {k: canon_numbers(v) for k, v in o.items()}
    if isinstance(o, list):
        return [canon_numbers(v) for v in o]
    return o

def dump_json(path, obj):
    # atomic write: tmp + rename, so no reader (incl. the PS cmdlet) ever sees a torn file (t/3194).
    # Canonical bytes: integral floats as ints (canon_numbers) and LF newlines even on Windows (t/1913).
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(canon_numbers(obj), indent=2, ensure_ascii=False) + "\n")
    os.replace(tmp, path)

class LockLost(RuntimeError):
    """The grounding lock was taken over while held (t/4193 TL condition 2). Raised by
    `_LockGuard.check()`, so the holder refuses its write instead of racing the new holder."""


def _lock_read(path):
    """The lockfile's raw contents, or None when it is gone. PermissionError (a Windows open in
    progress) propagates to the caller, which decides whether it is contention."""
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None


def _lock_restore(breaking, path):
    """Put a wrongly broken lock back WITHOUT ever overwriting a lock created meanwhile (t/4193 TL
    condition 1). POSIX: os.link fails with EEXIST if `path` exists. Windows: os.rename refuses to
    replace an existing file. Returns False when a newer lock exists; that holder's lock is lost. A
    `breaking` file that has vanished (the Windows concurrent-rename case) counts as restored-nothing:
    True, since there is no lock of ours left to put back or delete."""
    try:
        if os.name == "nt":
            os.rename(breaking, path)
        else:
            os.link(breaking, path)
            os.unlink(breaking)
        return True
    except FileExistsError:
        return False
    except FileNotFoundError:
        return True


class _LockGuard:
    """What a grounding_lock holder gets. A heartbeat thread touches the lockfile's mtime every
    `interval` seconds (mtime only, never a JSON rewrite: TL condition 3) after checking that the file
    still carries this holder's nonce (condition 2). It stops after `max_hold_sec` with a WARN, so a hung
    holder's lock goes stale normally (condition 4). Call `check()` immediately before the final write."""

    def __init__(self, path, payload, interval, max_hold_sec):
        import threading
        self.path, self.payload, self.lost, self._why = path, payload, False, ""
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._beat, args=(interval, max_hold_sec), daemon=True)
        self._thread.start()

    def _mark_lost(self, why):
        if not self.lost:
            self.lost, self._why = True, why
            sys.stderr.write(f"WARN grounding_lock: lock at {self.path} lost while held ({why}); "
                             f"this holder will refuse its write\n")

    def _beat(self, interval, max_hold_sec):
        began = time.monotonic()
        while not self._stop.wait(interval):
            if time.monotonic() - began > max_hold_sec:
                sys.stderr.write(f"WARN grounding_lock: held > max_hold_sec ({max_hold_sec:g}s) at "
                                 f"{self.path}; heartbeat stopped, so the lock will go stale and can be "
                                 f"broken\n")
                return
            try:
                current = _lock_read(self.path)
                if current != self.payload:
                    self._mark_lost("lockfile missing" if current is None else "lockfile replaced")
                    return
                os.utime(self.path, None)
            except PermissionError:
                continue  # a reader or breaker has it open for a moment; try again next beat
            except FileNotFoundError:
                self._mark_lost("lockfile missing")
                return

    def check(self):
        """Raise LockLost unless this holder still owns the lock. Re-reads the file directly, so it
        also catches a takeover after the heartbeat stopped."""
        if not self.lost:
            try:
                current = _lock_read(self.path)
            except PermissionError:
                current = self.payload  # momentary Windows open; the heartbeat would have flagged a takeover
            if current != self.payload:
                self._mark_lost("lockfile missing" if current is None else "lockfile replaced")
        if self.lost:
            raise LockLost(
                "Goal: write entity_mentions.json under the grounding write-lock. "
                f"Error: the lock was lost while held ({self._why}). Location: {self.path}. "
                "Resolve: another writer now holds the lock; this run did not write. Re-run the "
                "reconciler once the other writer finishes.")

    def stop(self):
        self._stop.set()
        self._thread.join(timeout=2)


@contextlib.contextmanager
def grounding_lock(holder="reconciler", path=LOCKFILE, wait_sec=LOCK_WAIT_SEC,
                   stale_sec=LOCK_STALE_SEC, poll_sec=LOCK_POLL_SEC, max_hold_sec=LOCK_MAX_HOLD_SEC):
    """Cross-tool advisory write-lock for entity_mentions.json (shared with Update-EntityMentionIndex).
    Yields a `_LockGuard`; call `guard.check()` right before the final write.

    Protocol v2 (t/4193, TL conditions in t/4193#4). The PS cmdlet MUST follow the same rules:
      acquire   atomic O_CREAT|O_EXCL create of `path`; the payload is JSON carrying a random `nonce`.
      liveness  the holder touches the file's mtime every stale_sec/4 (mtime only). A lock whose mtime is
                older than `stale_sec` has a dead (or > max_hold_sec) holder.
      break     a waiter that judges the lock stale records its contents, then atomically RENAMES it to
                `<path>.breaking.<pid>.<nonce>` (only one waiter can win the rename). If the renamed
                contents match what it judged stale, it deletes them and acquires normally. If not, a
                fresh lock was taken in between: it restores it without overwriting (`_lock_restore`),
                and if a newer lock already exists the restored holder has lost its lock (it finds out
                through its own nonce check).
      ownership the heartbeat and `check()` compare the file with the holder's own payload. On a
                mismatch the holder refuses its write (LockLost).
      release   delete the file only if it still carries this holder's payload.
    Windows: an acquire-side PermissionError is treated as contention (wait one poll, retry, same
    wait_sec budget); a release-side one is retried briefly, then WARNed, never raised into the caller.
    STILL OPEN (accepted, t/4193#4): clock skew between hosts (harmless for writes, because of the
    ownership check) and non-atomic rename on some network filesystems. OS locks are required before
    this lock serves more than one host."""
    import uuid
    nonce = uuid.uuid4().hex
    payload = json.dumps({"holder": holder, "pid": os.getpid(), "host": socket.gethostname(),
                          "nonce": nonce, "acquired_at": datetime.now(timezone.utc).isoformat()})
    start = time.monotonic()

    def wait_or_raise(detail):
        if time.monotonic() - start > wait_sec:
            raise RuntimeError(
                "Goal: acquire the grounding write-lock to reconcile entity_mentions.json safely. "
                f"Error: lock held by another writer for >{wait_sec}s ({detail}). Location: {path}. "
                "Resolve: another reconciler or Update-EntityMentionIndex run is in progress — let "
                "it finish; if it is hung, remove the lockfile after confirming no writer is active.")
        time.sleep(poll_sec)

    def break_stale(age):
        """Identity-checked break of a lock judged stale. Returns after one attempt; the caller loops."""
        try:
            seen = _lock_read(path)
        except PermissionError:
            wait_or_raise("stale lock busy (PermissionError on read)")
            return
        if seen is None:
            return  # released meanwhile
        breaking = f"{path}.breaking.{os.getpid()}.{nonce}"
        try:
            os.rename(path, breaking)
        except FileNotFoundError:
            return  # another waiter won the rename, or the holder released
        except (PermissionError, FileExistsError):
            wait_or_raise("stale lock busy (rename refused)")
            return
        try:
            taken = _lock_read(breaking)
        except PermissionError:
            taken = ""  # present but unreadable for a moment: not the content we judged stale
        if taken is None:
            # Observed on Windows NTFS under contention (t/4193 probe): concurrent renames of one file can
            # all report success while only one caller ends up with it. Nothing is held here, so there is
            # nothing to restore or delete: treat it as losing the break race.
            sys.stderr.write(f"WARN grounding_lock: rename of {path} reported success but the moved file "
                             f"is missing (concurrent break); retrying acquire\n")
            return
        try:
            # rename keeps mtime, so a lock that was broken and replaced between our stat and our read
            # (seen == taken == a FRESH lock) still shows a fresh mtime here (PowerShell, t/4193 #3344)
            moved_age = time.time() - os.path.getmtime(breaking)
        except OSError:
            moved_age = 0.0
        if taken == seen and moved_age <= stale_sec:
            taken = None  # not the stale lock we judged: fall through to the restore below
        if taken == seen:
            sys.stderr.write(f"WARN grounding_lock: broke stale lock (mtime age {age:.0f}s > "
                             f"{stale_sec}s) at {path}; prior holder presumed dead\n")
            try:
                os.unlink(breaking)
            except OSError:
                pass
            return
        # A fresh lock replaced the stale one between our read and our rename: put it back.
        if not _lock_restore(breaking, path):
            sys.stderr.write(f"WARN grounding_lock: could not restore a live lock at {path} (a newer "
                             f"lock exists); its holder will detect the loss and refuse to write\n")
            try:
                os.unlink(breaking)
            except OSError:
                pass

    while True:
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(payload)
            break
        except PermissionError:
            wait_or_raise("lockfile busy or delete pending (PermissionError on create)")
            continue
        except FileExistsError:
            try:
                age = time.time() - os.path.getmtime(path)
            except FileNotFoundError:
                continue  # released between the failed create and the stat — retry acquire
            except PermissionError:
                wait_or_raise("lockfile busy (PermissionError on stat)")
                continue
            if age > stale_sec:
                break_stale(age)
                continue
            wait_or_raise(f"not stale: mtime age {age:.0f}s < {stale_sec}s")

    guard = _LockGuard(path, payload, max(stale_sec / 4.0, 0.02), max_hold_sec)
    try:
        yield guard
    finally:
        guard.stop()
        for attempt in range(40):  # ~2s: on Windows a reader's brief open can block the delete
            try:
                if _lock_read(path) != payload:
                    break  # not ours any more (lost, or already gone): never delete another holder's lock
                os.unlink(path)
                break
            except FileNotFoundError:
                break
            except PermissionError:
                if attempt == 39:
                    # Fallback path: leave the lockfile; it goes stale after stale_sec and is broken.
                    sys.stderr.write(f"WARN grounding_lock: could not remove {path} on release "
                                     f"(PermissionError after retries); it will be broken as stale "
                                     f"after {stale_sec}s\n")
                else:
                    time.sleep(0.05)

# ---------- load resolver inputs ----------
def load_terms():
    out = []
    for f in glob.glob(os.path.join(STD, "*.json")):
        d = json.load(open(f, encoding="utf-8"))
        phrases = [p for p in ((d.get("characteristic_phrases") or []) + (d.get("translates_from_colloquial") or []))
                   if len(p.split()) >= 2 and len(p) > 5]
        out.append({"cf": d["canonical_form"], "phrases": phrases, "file": f})
    return out

# Distinctiveness gate for entity SURFACE auto-linking (t/3219). A single-token surface that is a
# common English word (Capital, Nature, Windows, Gospel) collides with ordinary prose: case-
# insensitive word-boundary matching turns "venture capital" into a link to Marx's "Capital" and
# "AI's nature" into a link to the journal "Nature" (measured: 42 such false positives across the
# 904 BDI nodes once the entity set grew to 459). Such surfaces are EXCLUDED from surface auto-
# linking; they can still be reached by semantic (embedding) proposal or manual confirmation.
# Distinctive iff: multiword, OR contains a digit, OR contains a hyphen/dot, OR has an internal/
# acronym uppercase (>=2 caps: GDPR, RLHF, BERT), OR a single word NOT in COMMON_WORDS.
# Precision over recall — a well-structured entity space, not an infinite dictionary. Provenance:
# stipulated lexicon, evidence = the measured false-positive set (metric-provenance-register).
COMMON_WORDS = frozenset('''
a an the of to in on at by for with from into over under and or but so as is are was were be been
being do does did have has had not no it its they them their we our you your can could may might
must shall should will would if then than when where which who whose what why how all any both each
more most other some such only own same too very just also about above below between through during
before after out up down off again further once this that these those he she his her him
capital nature windows gospel control surface scale gap beam beams pattern patterns state states
model models agent agents policy policies power labor value values market markets light matter
subject object nation summit index reason reasons ground grounds system systems means end ends
'''.split())

def distinctive(surface):
    s = surface.strip()
    if len(s.split()) >= 2: return True                      # multiword
    if any(c.isdigit() for c in s): return True              # GPT-5, 10 USC 3252
    if "-" in s or "." in s: return True                     # robots.txt, GPT-4-base
    if sum(1 for c in s if c.isupper()) >= 2: return True    # GDPR, RLHF, BERT, iOS
    return s.lower() not in COMMON_WORDS                     # single word: link iff not common

def load_entities():
    with open(os.path.join(O, "entities.json"), encoding="utf-8") as f:
        store = json.load(f)
    out = []
    for e in store["entities"]:
        if e.get("status") != "approved":
            continue
        surfs = [("exact", e["name"])]
        al = e.get("aliases")
        if isinstance(al, list): surfs += [("alias", a) for a in al]
        elif isinstance(al, str) and al: surfs.append(("alias", al))
        # distinctiveness gate: drop common-word surfaces that would false-match ordinary prose
        out.append((e["id"], [(m, s) for m, s in surfs if s and len(s) > 2 and distinctive(s)]))
    return out

def load_situations():
    """Situation nodes (sit-*) own node:sit-* mention containers (TL ruling: all node:* is
    node-grounding). Text = concatenated interpretation belief/desire/intention across POVs."""
    p = os.path.join(O, "situations.json")
    if not os.path.exists(p):
        return []
    with open(p, encoding="utf-8") as f:
        raw = json.load(f)
    out = []
    for s in raw.get("nodes", []):
        parts = []
        for v in (s.get("interpretations") or {}).values():
            if isinstance(v, dict):
                parts += [str(v[k]) for k in ("belief", "desire", "intention") if v.get(k)]
            elif isinstance(v, str) and v:
                parts.append(v)
        text = "\n".join(parts)
        if text.strip():
            out.append((s["id"], text))
    return out

def entity_mentions_for(text, low, ents):
    mentions = []
    for eid, surfs in ents:
        hit = next(((meth, s, entity_span(s, text, low)) for meth, s in surfs if entity_span(s, text, low) is not None), None)
        if hit:
            meth, s, off = hit
            mentions.append({"entity_ref": eid, "quote": text[off:off + len(s)], "offset": off, "discovered_by": meth})
    return mentions

def load_vectors():
    emb = json.load(open(os.path.join(O, "embeddings.json"), encoding="utf-8")).get("nodes", {})
    nv = {}
    for nid, e in emb.items():
        v = e.get("vector") or e.get("embedding")
        if v:
            a = np.array(v, dtype=np.float64); nv[nid] = a / (np.linalg.norm(a) + 1e-9)
    sense = json.load(open(os.path.join(STD.replace("standardized", "sense_embeddings.json")), encoding="utf-8")).get("entries", {}) \
        if os.path.exists(STD.replace("standardized", "sense_embeddings.json")) else {}
    return nv, sense

# ---------- resolve one node ----------
AMBIGUOUS = []   # (node id, kind, surface, sorted candidate refs) for a person to resolve (t/1915)
_OWN_CACHE = {}

def _owners(terms, ents):
    """surface (lower-cased) -> set of dictionary terms / entity ids that claim it. Cached per vocabulary object."""
    key = (id(terms), id(ents), len(terms), len(ents))
    if key not in _OWN_CACHE:
        to, eo = {}, {}
        for t in terms:
            for ph in t["phrases"]: to.setdefault(ph.lower(), set()).add("term:" + t["cf"])
        for eid, surfs in ents:
            for _, s in surfs: eo.setdefault(s.lower(), set()).add(eid)
        _OWN_CACHE.clear(); _OWN_CACHE[key] = (to, eo)
    return _OWN_CACHE[key]

def resolve(n, terms, ents, nv, sense):
    txt = match_text(n); low = txt.lower()   # Excludes clauses blanked, offsets unchanged (t/1915)
    town, eown = _owners(terms, ents)
    crefs = []
    surfaced = set()
    seen_amb = set()
    for t in terms:
        m = None
        for ph in t["phrases"]:
            if word_span(ph, low) is None: continue
            cands = town[ph.lower()]
            if len(cands) > 1:   # ambiguous surface: never auto-linked, logged for a person (TL t/1915#5, as t/1886)
                if ph.lower() not in seen_amb:
                    seen_amb.add(ph.lower()); AMBIGUOUS.append((n["id"], "term", ph, sorted(cands)))
                continue
            m = ph; break
        if m:
            crefs.append({"ref": "term:" + t["cf"], "surface": m, "method": "surface", "link_confidence": 1.0, "status": "linked"})
            surfaced.add(t["cf"])
    # embedding-proposed concepts (not already surface-linked)
    vec = nv.get(n["id"])
    if vec is not None and sense and EMBED_PROPOSALS:
        taus = term_taus(terms, nv, sense)
        props = []
        for t in terms:
            if t["cf"] in surfaced or t["cf"] not in sense:
                continue
            sv = np.array(sense[t["cf"]]["embedding"], dtype=np.float64); sv = sv / (np.linalg.norm(sv) + 1e-9)
            cos = float(vec @ sv)
            if cos >= taus.get(t["cf"], CON_TAU):
                props.append((cos, t["cf"]))
        for cos, cf in sorted(props, key=lambda x: (-x[0], x[1]))[:MAX_PROPOSALS]:
            crefs.append({"ref": "term:" + cf, "surface": "", "method": "embedding", "link_confidence": round(cos, 4), "status": "proposed"})
    erefs, mentions = [], []
    for eid, surfs in ents:
        hit = None
        for meth, s in surfs:
            off = entity_span(s, txt, low)
            if off is None: continue
            if len(eown[s.lower()]) > 1:   # one surface, several registry items: not linked, logged
                if ("e", s.lower()) not in seen_amb:
                    seen_amb.add(("e", s.lower())); AMBIGUOUS.append((n["id"], "entity", s, sorted(eown[s.lower()])))
                continue
            hit = (meth, s, off); break
        if hit:
            meth, s, off = hit
            erefs.append({"ref": eid, "surface": s, "method": meth, "link_confidence": 1.0, "match_level": "exact", "status": "linked"})
            mentions.append({"entity_ref": eid, "quote": txt[off:off + len(s)], "offset": off, "discovered_by": meth})
    return crefs, erefs, mentions

def _removal_reason(n, r):
    """Why a stored link is queued for removal: 'excludes_only' = its surface occurs in the node text only inside an Excludes clause
    (the old matcher read Excludes text); 'surface_absent' = the surface is not in the node text at all; 'other' = the surface is in
    the body, so the removal is the ambiguity rule or a changed dictionary (per-item review only). Only linked surface/alias/exact
    refs get a reason that can be bulk-reviewed; the rest are 'other'."""
    surf = (r.get("surface") or "").strip()
    if not surf or r.get("method") not in ("surface", "alias", "exact"): return "other"
    full = node_text(n).lower(); body = match_text(n).lower()
    if word_span(surf, full) is None: return "surface_absent"
    if word_span(surf, body) is None: return "excludes_only"
    return "other"

def _queue_node(n, crefs, erefs, now):
    """Propose-only: diff the fresh resolution (crefs, erefs) against what the node stores and queue every
    difference. Nothing is written to the node. Replaces this node's earlier queue entries (idempotent)."""
    txt = node_text(n); low = txt.lower(); entries = []
    for kind, stored, fresh in (("concept", n.get("concept_refs") or [], crefs), ("entity", n.get("entity_refs") or [], erefs)):
        so = {r["ref"]: r for r in stored}; fo = {r["ref"]: r for r in fresh}
        for ref, r in fo.items():
            if ref in so: continue
            surf = r.get("surface") or ""
            k = low.find(surf.lower()) if surf else -1
            span = txt[max(0, k - 80): k + len(surf) + 80] if k >= 0 else ""
            entries.append({"node": n["id"], "action": "add", "kind": kind, "ref": ref, "status": "proposed", "method": r.get("method"),
                            "surface": surf, "link_confidence": r.get("link_confidence"), "span": span})
        for ref, r in so.items():
            if ref in fo: continue
            if r.get("method") == "embedding" and not EMBED_PROPOSALS: continue   # left alone while embedding proposals are off
            entries.append({"node": n["id"], "action": "remove", "kind": kind, "ref": ref, "status": r.get("status"), "method": r.get("method"),
                            "surface": r.get("surface") or "", "link_confidence": r.get("link_confidence"), "span": "",
                            "reason": _removal_reason(n, r)})
    QUEUE[n["id"]] = entries
    return len(entries)

def write_queue(current_ids, full):
    """Merge this run's QUEUE into grounding_review_queue.json (per-node replace; empty nodes dropped; with `full`,
    nodes no longer in the taxonomy are dropped too). Written only with --apply."""
    old = load_json(QUEUE_PATH) if os.path.exists(QUEUE_PATH) else {}
    nodes = dict(old.get("nodes") or {})
    for nid, ents_ in QUEUE.items():
        if ents_: nodes[nid] = ents_
        else: nodes.pop(nid, None)
    if full:
        for nid in [x for x in nodes if x not in current_ids]: del nodes[nid]
    n_entries = sum(len(v) for v in nodes.values())
    out = {"_doc": "Propose-only grounding review queue (t/1915). Entries are PROPOSED, never linked; accepted ones reach nodes only through a reviewed data PR.",
           "matcher_version": MATCHER_VERSION, "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "entry_count": n_entries, "nodes": {k: nodes[k] for k in sorted(nodes)}}
    if APPLY: dump_json(QUEUE_PATH, out)
    print(f"review queue: {n_entries} entries on {len(nodes)} nodes" + ("" if APPLY else " (dry run, not written)"))

def _vocab_sha(terms, ents):
    """Hash of the resolver vocabulary (term phrases + entity surfaces). If this changes, already-
    resolved nodes may be STALE even when their own text is unchanged (vocabulary churn — a term's
    characteristic_phrases or an entity's aliases were edited). The full sweep stores it as the
    `_vocab_sha` sidecar sentinel and invalidates the per-node hash gate when it differs (G9, t/3164)."""
    tv = sorted(p for t in terms for p in t.get("phrases", []))
    ev = sorted(s for _, surfs in ents for _, s in surfs)
    return sha(json.dumps([MATCHER_VERSION, tv, ev], ensure_ascii=False))  # unambiguous canonical serialization

# ---------- core reconcile (in-memory) ----------
def reconcile(pov_data, mentions_store, sidecar, terms, ents, nv, sense, situations=()):
    """Mutates pov_data nodes + mentions_store node:* + returns stats. Pure over inputs.
    `situations` = [(sit_id, text)] whose node:sit-* entity-mention containers are also owned here
    (TL ruling: all node:* is node-grounding). Situation forward concept_refs/entity_refs await a
    situation-schema field and are out of scope for this pass.

    Vocabulary-churn gate (G9, t/3164): this FULL sweep also compares the vocabulary hash against the
    `_vocab_sha` sentinel; on a mismatch it re-resolves EVERY node (not just text-changed ones), since a
    dictionary/alias edit can stale any node's concept_refs. Sentinel keys (`_`-prefixed) are never
    treated as node ids — excluded from removal-purge. Vocab-churn rides this sweep, not the inline
    scoped path (which is node-PUT-scoped and can't see dictionary edits)."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    vsha = _vocab_sha(terms, ents)
    vocab_changed = sidecar.get("_vocab_sha") != vsha
    current_ids = set()
    changed = skipped = 0
    for data in pov_data.values():
        for n in data["nodes"]:
            if not n.get("description"):
                continue
            nid = n["id"]; current_ids.add(nid)
            h = sha(node_text(n))
            if not vocab_changed and sidecar.get(nid) == h:
                skipped += 1; continue
            crefs, erefs, mentions = resolve(n, terms, ents, nv, sense)
            if not AUTO_LINK:
                _queue_node(n, crefs, erefs, now); changed += 1; continue
            if crefs: n["concept_refs"] = crefs
            elif "concept_refs" in n: del n["concept_refs"]
            if erefs: n["entity_refs"] = erefs
            elif "entity_refs" in n: del n["entity_refs"]
            key = "node:" + nid
            if mentions:
                mentions_store["containers"][key] = {"text_sha256": h, "extracted_at": now, "mentions": mentions}
            elif key in mentions_store["containers"]:
                del mentions_store["containers"][key]
            sidecar[nid] = h; changed += 1
    # situations (sit-*): own their node:sit-* entity-mention containers (TL ruling)
    for sid, stext in situations:
        current_ids.add(sid)
        h = sha(stext)
        if not vocab_changed and sidecar.get(sid) == h:
            skipped += 1; continue
        if not AUTO_LINK: continue
        mentions = entity_mentions_for(stext, stext.lower(), ents)
        key = "node:" + sid
        if mentions:
            mentions_store["containers"][key] = {"text_sha256": h, "extracted_at": now, "mentions": mentions}
        elif key in mentions_store["containers"]:
            del mentions_store["containers"][key]
        sidecar[sid] = h; changed += 1
    # purge removed nodes from ALL reverse maps (condition 5) — `_`-prefixed sentinels are NOT node ids
    removed = [nid for nid in list(sidecar) if not nid.startswith("_") and nid not in current_ids]
    for nid in removed:
        del sidecar[nid]
        mentions_store["containers"].pop("node:" + nid, None)
    if AUTO_LINK: sidecar["_vocab_sha"] = vsha  # stamp (propose-only never stamps: nothing was resolved INTO the nodes) current vocabulary state (G9, t/3164)
    # derive used_by_nodes from forward concept_refs (condition 4)
    by_term = {}
    for data in pov_data.values():
        for n in data["nodes"]:
            for r in (n.get("concept_refs") or []):
                by_term.setdefault(r["ref"][len("term:"):], set()).add(n["id"])
    return {"changed": changed, "skipped": skipped, "removed": len(removed)}, by_term

# ---------- scoped reconcile (G8a inline entry point, t/3171) ----------
def reconcile_scoped(pov_data, mentions_store, sidecar, dirty_ids, terms, ents, nv, sense, situations=()):
    """Re-resolve ONLY nodes whose id is in `dirty_ids` (the PUT's changed set); every other node's
    stored grounding is left untouched. used_by_nodes is STILL re-derived globally from the current
    forward concept_refs (dirty nodes freshly resolved, all others as-stored) so the forward<->reverse
    consistency invariant (condition 4) holds under partial refresh. A dirty id absent from the current
    taxonomy+situations is a removal and is purged from ALL reverse maps (condition 5). Non-dirty nodes
    whose text changed are intentionally NOT re-resolved here — the caller declares the dirty-set and the
    scheduled full sweep (G8b) is the backstop. Returns (stats, by_term, touched_povs).

    The hash-gate still applies within the dirty-set (a dirty id whose text is unchanged is skipped), so
    this stays idempotent. Same disjoint-scope contract as reconcile(): sei:*/summary:* are never written.
    Caller MUST serialize against Update-EntityMentionIndex (shared-file read-merge-write; TL #7)."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    dirty = set(dirty_ids)
    sit_map = dict(situations)
    current_ids = {n["id"] for data in pov_data.values() for n in data["nodes"]} | set(sit_map)
    changed = skipped = removed = 0
    touched_povs = set()
    for pov_name, data in pov_data.items():
        for n in data["nodes"]:
            nid = n["id"]
            if nid not in dirty or not n.get("description"):
                continue
            h = sha(node_text(n))
            if sidecar.get(nid) == h:
                skipped += 1; continue
            crefs, erefs, mentions = resolve(n, terms, ents, nv, sense)
            if not AUTO_LINK:
                _queue_node(n, crefs, erefs, now); changed += 1; continue
            if crefs: n["concept_refs"] = crefs
            elif "concept_refs" in n: del n["concept_refs"]
            if erefs: n["entity_refs"] = erefs
            elif "entity_refs" in n: del n["entity_refs"]
            key = "node:" + nid
            if mentions:
                mentions_store["containers"][key] = {"text_sha256": h, "extracted_at": now, "mentions": mentions}
            elif key in mentions_store["containers"]:
                del mentions_store["containers"][key]
            sidecar[nid] = h; changed += 1; touched_povs.add(pov_name)
    # dirty situations (sit-*): own node:sit-* containers
    for sid in dirty:
        if sid not in sit_map:
            continue
        stext = sit_map[sid]
        h = sha(stext)
        if sidecar.get(sid) == h:
            skipped += 1; continue
        if not AUTO_LINK: continue
        mentions = entity_mentions_for(stext, stext.lower(), ents)
        key = "node:" + sid
        if mentions:
            mentions_store["containers"][key] = {"text_sha256": h, "extracted_at": now, "mentions": mentions}
        elif key in mentions_store["containers"]:
            del mentions_store["containers"][key]
        sidecar[sid] = h; changed += 1
    # removal-purge: dirty ids no longer present in taxonomy+situations (condition 5), scoped to the dirty-set
    for nid in dirty:
        if nid not in current_ids:
            if nid in sidecar:
                del sidecar[nid]; removed += 1
            mentions_store["containers"].pop("node:" + nid, None)
    # derive used_by_nodes GLOBALLY from current forward concept_refs (condition 4 holds under partial refresh)
    by_term = {}
    for data in pov_data.values():
        for n in data["nodes"]:
            for r in (n.get("concept_refs") or []):
                by_term.setdefault(r["ref"][len("term:"):], set()).add(n["id"])
    return {"changed": changed, "skipped": skipped, "removed": removed}, by_term, touched_povs

# ---------- selftest ----------
def _fixtures():
    """Synthetic in-memory inputs for a HERMETIC selftest (t/3189): zero data-repo reads. The data lives in
    fixtures/reconcile_grounding_fixtures.py (t/2071). Fresh objects each call (selftest mutates them)."""
    import importlib.util
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "reconcile_grounding_fixtures.py")
    spec = importlib.util.spec_from_file_location("reconcile_grounding_fixtures", path)
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod.make_fixtures(np)

def selftest():
    global EMBED_PROPOSALS
    assert EMBED_PROPOSALS is False and "--embed-proposals" not in sys.argv, "FAIL: embedding proposals must be OFF by default (TL p/140#693)"
    EMBED_PROPOSALS = True   # the embedding tests below need them on; the off-state is tested in the t/1915 pins block
    # CANONICAL BYTES (t/1913, #172): an integral float is written as an int, a fractional one is kept, bool
    # is untouched, and the file has LF only, so it equals what JSON.stringify(o, null, 2) + "\n" writes.
    import tempfile, subprocess, shutil
    sample = {"a": [{"link_confidence": 1.0, "x": 0.5627, "ok": True, "n": 2.0, "deep": {"v": [1.0, 0.0, -3.0]}}]}
    tdir = tempfile.mkdtemp()
    try:
        tp = os.path.join(tdir, "canon.json")
        dump_json(tp, sample)
        raw = open(tp, "rb").read()
        assert b"\r" not in raw, "FAIL: dump_json wrote CR (needs LF only)"
        assert b"1.0" not in raw and b"2.0" not in raw and b"0.0" not in raw, "FAIL: integral float written with a .0"
        back = json.loads(raw)
        assert back == sample and back["a"][0]["x"] == 0.5627 and back["a"][0]["ok"] is True, "FAIL: dump_json changed a value"
        node = shutil.which("node")
        if node:  # the writer's own rule, when node is on PATH (always in CI)
            out = subprocess.run([node, "-e", "const fs=require('fs');process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(process.argv[1],'utf8')),null,2)+'\\n')", tp],
                                 capture_output=True, check=True).stdout
            assert out == raw, "FAIL: dump_json bytes differ from JSON.stringify(o, null, 2) + newline"
    finally:
        shutil.rmtree(tdir, ignore_errors=True)
    # MATCHER FIXTURE (t/1915; these are the observed failures of the t/1915#2 sample read).
    # (a) a mixed-case single-token alias is case-sensitive: "SCoRe" must not match the word "score",
    #     "MiDAS" must not match "King Midas"; the real spelling still matches; all-caps and multiword unchanged.
    for surf, text, want in [("SCoRe", "a composite score of four indices", False), ("SCoRe", "the SCoRe method improves self-correction", True),
                             ("MiDAS", "the King Midas problem", False), ("MiDAS", "MiDAS flagged 93 percent wrongly", True),
                             ("GDPR", "the gdpr text", False), ("Federal Trade Commission", "the federal trade commission said", True)]:
        got = entity_span(surf, text, text.lower()) is not None
        assert got == want, f"FAIL: entity_span({surf!r}, {text!r}) = {got}, want {want}"
    # (b) a surface that occurs only in the node's Excludes clause does not link; one in the body still does.
    xt = [{"cf": "deployment_gated", "phrases": ["deployment certification"], "file": None},
          {"cf": "strict_liability", "phrases": ["strict liability"], "file": None}]
    xn = {"id": "t-1", "label": "t-1", "description": "Streams telemetry to registries. Excludes: static deployment certification boards. Encompasses: strict liability for gaps."}
    xc, _, _ = resolve(xn, xt, [], {}, {})
    got = {c["ref"] for c in xc}
    assert got == {"term:strict_liability"}, f"FAIL: Excludes-aware linking, got {got}"
    # (b2) ambiguity: a surface claimed by more than one term / entity is NOT linked and is logged (TL t/1915#5).
    at = [{"cf": "tp_valued", "phrases": ["technological progress", "economic growth"], "file": None},
          {"cf": "tp_contested", "phrases": ["technological progress"], "file": None},
          {"cf": "tp_descriptive", "phrases": ["technological progress"], "file": None}]
    ae = [("ent-1", [("alias", "Acme Corp")]), ("ent-2", [("alias", "Acme Corp")]), ("ent-3", [("exact", "Zeta Institute")])]
    AMBIGUOUS.clear()
    an = {"id": "amb-1", "label": "amb-1", "description": "Acme Corp and the Zeta Institute argue that technological progress and economic growth matter."}
    ac, ae_refs, _ = resolve(an, at, ae, {}, {})
    assert {c["ref"] for c in ac} == {"term:tp_valued"} and ac[0]["surface"] == "economic growth", f"FAIL: ambiguity, concept refs {ac}"
    assert [r["ref"] for r in ae_refs] == ["ent-3"], f"FAIL: ambiguity, entity refs {ae_refs}"
    kinds = {(a[1], a[2].lower()) for a in AMBIGUOUS}
    assert kinds == {("term", "technological progress"), ("entity", "acme corp")}, f"FAIL: ambiguity log {kinds}"
    AMBIGUOUS.clear()
    # (c) hub dampening: one hub term that clears CON_TAU on every node keeps only its top HUB_FRAC share;
    #     MAX_PROPOSALS caps proposals per node; a rare term is untouched.
    rng = np.random.default_rng(0)
    N = 400
    base = np.array([1.0, 0, 0, 0, 0, 0]); rare = np.array([0, 1.0, 0, 0, 0, 0])
    hub_nv = {}
    for i in range(N):
        v = base * (0.6 + 0.3 * i / N) + rng.normal(0, 0.02, 6); v[1] = 0.0; v[2:] += rng.normal(0, 0.3, 4); hub_nv[f"n{i}"] = v / np.linalg.norm(v)
    hub_nv["rare"] = rare.copy()
    hsense = {"hub": {"embedding": base.tolist()}, "rare": {"embedding": rare.tolist()}}
    hterms = [{"cf": "hub", "phrases": [], "file": None}, {"cf": "rare", "phrases": [], "file": None}]
    hits = sum(1 for i in range(N) if any(c["ref"] == "term:hub" for c in resolve({"id": f"n{i}", "label": "", "description": "x"}, hterms, [], hub_nv, hsense)[0]))
    assert 0 < hits <= int(HUB_FRAC * (N + 1)) + 1, f"FAIL: hub dampening, hub on {hits} of {N} nodes (cap {int(HUB_FRAC * (N + 1))})"
    assert any(c["ref"] == "term:rare" for c in resolve({"id": "rare", "label": "", "description": "x"}, hterms, [], hub_nv, hsense)[0]), "FAIL: rare term dropped"
    many = [{"cf": f"m{k}", "phrases": [], "file": None} for k in range(6)]
    msense = {f"m{k}": {"embedding": [1.0, 0, 0, 0]} for k in range(6)}
    mc = resolve({"id": "one", "label": "", "description": "x"}, many, [], {"one": np.array([1.0, 0, 0, 0])}, msense)[0]
    assert len(mc) == MAX_PROPOSALS, f"FAIL: MAX_PROPOSALS, got {len(mc)} proposals"
    # t/1915 (TL p/140#693) pins: embedding proposals off by default and left alone; a hyphen before an entity alias is not a hit; removal reasons.
    EMBED_PROPOSALS = False
    off_t = [{"cf": "off_a", "phrases": [], "file": None}]; off_s = {"off_a": {"embedding": [1.0, 0, 0, 0]}}
    assert resolve({"id": "o", "label": "", "description": "x"}, off_t, [], {"o": np.array([1.0, 0, 0, 0])}, off_s)[0] == [], "FAIL: embedding proposals appeared while off"
    EMBED_PROPOSALS = True   # the embedding tests below need them on
    sf = lambda a, t: _entity_word_span(a, t.lower())
    assert sf("Scale AI", "Infrastructure-Scale AI grids") is None and sf("Scale AI", "Scale AI raised funds") == 0 and sf("Scale AI", "the Scale AI team") == 4, "FAIL: entity alias boundary"
    rn = {"id": "r", "label": "r", "description": "Body about alpha topics. Excludes: beta policy. Encompasses: gamma."}
    mk_r = lambda sfc: {"ref": "term:x", "surface": sfc, "method": "surface", "status": "linked"}
    assert (_removal_reason(rn, mk_r("beta policy")), _removal_reason(rn, mk_r("delta thing")), _removal_reason(rn, mk_r("alpha"))) == ("excludes_only", "surface_absent", "other"), "FAIL: removal reasons"
    EMBED_PROPOSALS = False
    q_n = {"id": "q", "label": "q", "description": "plain", "concept_refs": [{"ref": "term:old", "status": "proposed", "method": "embedding", "surface": "", "link_confidence": 0.6}]}
    _queue_node(q_n, [], [], "now"); assert QUEUE["q"] == [], "FAIL: a stored embedding ref was queued for removal while embedding is off"
    QUEUE.clear(); EMBED_PROPOSALS = True
    _queue_node(q_n, [], [], "now"); assert [e["action"] for e in QUEUE["q"]] == ["remove"], "FAIL: embedding removal not queued when on"
    QUEUE.clear()
    # Quality p/167#30 pins: a kept ref is not queued; entity_span/resolve use the hyphen boundary; the lookbehind covers word characters;
    # the queued entry carries the reason; a non-surface method is 'other'; the matcher version is pinned.
    assert MATCHER_VERSION == "t1915-v4", "FAIL: matcher version must be bumped with a matcher change"
    kept_n = {"id": "k", "label": "k", "description": "plain", "concept_refs": [{"ref": "term:keep", "status": "linked", "method": "surface", "surface": "plain"}]}
    _queue_node(kept_n, [{"ref": "term:keep", "surface": "plain", "method": "surface", "status": "linked"}], [], "now")
    assert QUEUE["k"] == [], "FAIL: a stored ref the matcher still finds was queued"
    QUEUE.clear()
    _OWN_CACHE.clear(); ent_l = [("ent-x", [("alias", "Scale AI")])]
    def ent_hits(desc):
        _OWN_CACHE.clear()
        return [r["ref"] for r in resolve({"id": "e", "label": "e", "description": desc}, [], ent_l, {}, {})[1]]
    assert ent_hits("Infrastructure-Scale AI grids") == [] and ent_hits("the Scale AI team") == ["ent-x"], "FAIL: resolve must apply the hyphen boundary to entity aliases"
    assert ent_hits("xScale AI") == [] and ent_hits("9Scale AI") == [] and ent_hits("_Scale AI") == [], "FAIL: a word character before an entity alias is not a hit"
    _OWN_CACHE.clear()
    rq = {"id": "r2", "label": "r2", "description": "Body about alpha. Excludes: beta policy.",
          "concept_refs": [{"ref": "term:a", "status": "linked", "method": "surface", "surface": "beta policy"},
                           {"ref": "term:b", "status": "linked", "method": "surface", "surface": "delta thing"},
                           {"ref": "term:c", "status": "linked", "method": "surface", "surface": "alpha"}]}
    _queue_node(rq, [], [], "now")
    assert {e["ref"]: e["reason"] for e in QUEUE["r2"]} == {"term:a": "excludes_only", "term:b": "surface_absent", "term:c": "other"}, "FAIL: queued removals must carry their reason"
    QUEUE.clear()
    assert _removal_reason(rq, {"ref": "term:z", "surface": "beta policy", "method": "embedding", "status": "proposed"}) == "other", "FAIL: a non-surface method gets reason other"
    # PINS (Quality p/167#20): literals, not the module constants, so a changed constant fails here.
    assert (HUB_FRAC, HUB_MIN_NODES, MAX_PROPOSALS) == (0.05, 200, 3), "FAIL: matcher constants changed (HUB_FRAC, HUB_MIN_NODES, MAX_PROPOSALS): re-derive the pins below on purpose"
    # (p1) proposals keep the THREE HIGHEST cosines, in descending order, out of five distinct ones
    cosv = [0.99, 0.60, 0.95, 0.80, 0.90]
    ft = [{"cf": f"c{int(c * 100)}", "phrases": [], "file": None} for c in cosv]
    fs = {f"c{int(c * 100)}": {"embedding": [c, (1 - c * c) ** 0.5, 0, 0]} for c in cosv}
    pc = resolve({"id": "ord", "label": "", "description": "x"}, ft, [], {"ord": np.array([1.0, 0, 0, 0])}, fs)[0]
    assert [c["ref"] for c in pc] == ["term:c99", "term:c95", "term:c90"], f"FAIL: proposals must be the top three by cosine, got {[c['ref'] for c in pc]}"
    # (p2) hub dampening against literals: a term above CON_TAU on 6% of 300 nodes keeps at most 5% (15); a 100-node corpus is left alone
    def hub_corpus(total, n_hot):
        nvx = {}
        for i in range(total):
            if i < n_hot: c = 0.95 - 0.002 * i; vv = np.array([c, (1 - c * c) ** 0.5, 0, 0])
            else: vv = np.array([0.0, 1.0, 0, 0])
            nvx[f"h{i}"] = vv
        return nvx
    ht = [{"cf": "hubx", "phrases": [], "file": None}]; hs = {"hubx": {"embedding": [1.0, 0, 0, 0]}}
    def hub_hits(total, n_hot):
        nvx = hub_corpus(total, n_hot); _TAU_CACHE.clear()
        return sum(1 for k in nvx if any(c["ref"] == "term:hubx" for c in resolve({"id": k, "label": "", "description": "x"}, ht, [], nvx, hs)[0]))
    h300 = hub_hits(300, 18)
    assert 10 <= h300 <= 15, f"FAIL: a term on 6% of 300 nodes must be dampened to at most 5% (15 nodes), got {h300}"
    h100 = hub_hits(100, 100)
    assert h100 == 100, f"FAIL: a 100-node corpus is below the dampening minimum and must be left alone, got {h100} of 100"
    _TAU_CACHE.clear()
    # (p3) the Excludes blanking keeps every offset: same length, and a surface AFTER the clause sits at the same index in both texts
    xn2 = {"id": "o-1", "label": "o-1", "description": "Excludes: static deployment boards. Encompasses: strict liability for gaps."}
    assert len(match_text(xn2)) == len(node_text(xn2)), "FAIL: match_text changed the text length (offsets would shift)"
    assert match_text(xn2).lower().find("strict liability") == node_text(xn2).lower().find("strict liability") >= 0, "FAIL: an offset after an Excludes clause moved"
    assert "deployment" not in match_text(xn2), "FAIL: the Excludes clause was not blanked"
    # (p4) the mixed-case rule needs TWO capitals: one capital stays case-insensitive, two do not
    for surf, text, want in [("Score", "a composite score of four indices", True), ("Alignment", "the alignment problem", True),
                             ("SCoRe", "a composite score of four indices", False)]:
        assert (entity_span(surf, text, text.lower()) is not None) == want, f"FAIL: mixed-case rule, entity_span({surf!r}, {text!r}), want {want}"
    # PROPOSE-ONLY (t/1915#9): with AUTO_LINK off, a full sweep and a scoped run change NO node, mention or sidecar
    # and queue the differences as 'proposed'.
    global AUTO_LINK
    terms, ents, pov, ms, nv, sense, sit = _fixtures()
    snap = json.dumps([pov, ms], sort_keys=True); sc = {}; QUEUE.clear()
    # the DEFAULT must be propose-only: this selftest is started without --auto-link, so the module-level default is read here, not set
    assert "--auto-link" not in sys.argv, "FAIL: run the selftest without --auto-link (it pins the propose-only default)"
    assert AUTO_LINK is False, "FAIL: AUTO_LINK must default to False (propose-only, TL t/1915#9)"
    st, _ = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
    assert json.dumps([pov, ms], sort_keys=True) == snap and sc == {}, "FAIL: propose-only wrote to a node, mention or sidecar"
    q = [e for v in QUEUE.values() for e in v]
    fx = [n["id"] for grp in pov.values() for n in grp["nodes"]]   # fixture node ids in file order: first, second, third node (ids are not repeated as literals here)
    n1, n3 = fx[0], fx[2]
    assert {(e["node"], e["ref"]) for e in q} >= {(n1, "term:adaptive_governance"), (n3, "term:human_oversight"), (n3, "ent-001")}, f"FAIL: propose-only queue {q}"
    assert all(e["status"] == "proposed" and e["action"] == "add" for e in q), "FAIL: queue entry not proposed"
    QUEUE.clear(); reconcile_scoped(pov, ms, sc, [n1], terms, ents, nv, sense, sit)
    assert json.dumps([pov, ms], sort_keys=True) == snap and sc == {} and set(QUEUE) == {n1}, "FAIL: scoped propose-only wrote or queued the wrong nodes"
    QUEUE.clear(); AUTO_LINK = True   # the legacy parts below test the writing path
    terms, ents, pov, ms, nv, sense, sit = _fixtures()
    sc = {}
    sei_before = {k for k in ms["containers"] if k.startswith("sei:")}
    summary_before = {k for k in ms["containers"] if k.startswith("summary:")}
    # run 1 (cold): everything changes
    s1, ubn = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
    # SITUATION coverage: node:sit-* containers are owned + written here
    assert any(k.startswith("node:sit") for k in ms["containers"]), "FAIL: no node:sit-* container written"
    # CONSISTENCY (load-bearing): used_by_nodes == {nodes whose concept_refs include term}
    fwd = {}
    for data in pov.values():
        for n in data["nodes"]:
            for r in (n.get("concept_refs") or []):
                fwd.setdefault(r["ref"][len("term:"):], set()).add(n["id"])
    assert fwd == {k: v for k, v in ubn.items()}, "FAIL: forward<->reverse mismatch"
    # DISJOINT: sei:* untouched
    sei_after = {k for k in ms["containers"] if k.startswith("sei:")}
    assert sei_before == sei_after, "FAIL: sei:* containers modified (double-write)"
    assert {k for k in ms["containers"] if k.startswith("summary:")} == summary_before, "FAIL: summary:* containers modified (double-write; PS owns sei:*+summary:*)"
    # IDEMPOTENCE: run 2 (warm) with same sidecar -> 0 changed
    s2, _ = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
    assert s2["changed"] == 0, f"FAIL: not idempotent, {s2['changed']} changed on warm run"
    # CHANGE-DETECTION: edit one node -> only it re-resolves
    pk = list(pov)   # the fixture's group keys, by position (no camp names in this file)
    tgt = pov[pk[0]]["nodes"][0]; tgt["description"] = (tgt.get("description") or "") + " strict liability regime."
    s3, _ = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
    assert s3["changed"] == 1, f"FAIL: change-detection re-resolved {s3['changed']} nodes, expected 1"
    # REMOVAL-PURGE: drop a node -> purged from mentions + sidecar
    victim = pov[pk[1]]["nodes"][0]["id"]
    pov[pk[1]]["nodes"] = pov[pk[1]]["nodes"][1:]
    s4, ubn4 = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
    assert victim not in sc, "FAIL: removed node still in sidecar"
    assert ("node:" + victim) not in ms["containers"], "FAIL: removed node still has node:* mention"
    assert all(victim not in v for v in ubn4.values()), "FAIL: removed node still in used_by_nodes"
    # VOCAB-CHURN (G9, t/3164): editing a term's phrases invalidates the gate -> full re-resolve even
    # though no node text changed; the `_vocab_sha` sentinel persists (never purged, not a node id).
    vt, ve, vpov, vms, vnv, vse, vsit = _fixtures()
    vsc = {}
    reconcile(vpov, vms, vsc, vt, ve, vnv, vse, vsit)                      # cold
    rvw, _ = reconcile(vpov, vms, vsc, vt, ve, vnv, vse, vsit)             # warm -> 0 changed
    assert rvw["changed"] == 0, f"FAIL: vocab warm run changed {rvw['changed']}"
    assert "_vocab_sha" in vsc, "FAIL: _vocab_sha sentinel not stamped"
    vt[0]["phrases"] = vt[0]["phrases"] + ["adaptive oversight regime"]    # churn ONE term's phrases
    n_units = sum(len(d["nodes"]) for d in vpov.values()) + len(vsit)
    rvc, _ = reconcile(vpov, vms, vsc, vt, ve, vnv, vse, vsit)
    assert rvc["changed"] == n_units, f"FAIL: vocab churn re-resolved {rvc['changed']}, expected all {n_units}"
    assert rvc["removed"] == 0, "FAIL: sentinel wrongly counted as a removed node"
    rvw2, _ = reconcile(vpov, vms, vsc, vt, ve, vnv, vse, vsit)            # settles back to idempotent
    assert rvw2["changed"] == 0 and "_vocab_sha" in vsc, "FAIL: sentinel purged or not idempotent after churn"
    # SCOPED (G8a, t/3171): re-resolve only the dirty-set; non-dirty nodes preserved; consistency holds
    _t2, _e2, pov2, ms2, _nv2, _s2, _sit2 = _fixtures()  # fresh synthetic tree (hermetic, t/3189)
    sc2 = {}
    reconcile(pov2, ms2, sc2, terms, ents, nv, sense, sit)  # cold baseline: full refs + sidecar
    pk2 = list(pov2)
    a, b = pov2[pk2[0]]["nodes"][0], pov2[pk2[0]]["nodes"][1]
    bump = " adaptive governance oversight, strict liability regime."
    a["description"] = (a.get("description") or "") + bump
    b["description"] = (b.get("description") or "") + bump  # b edited too but NOT in the scoped set
    b_refs_before = b.get("concept_refs")
    ssc, sub, touched = reconcile_scoped(pov2, ms2, sc2, [a["id"]], terms, ents, nv, sense, sit)
    assert ssc["changed"] == 1, f"FAIL: scoped re-resolved {ssc['changed']} nodes, expected 1"
    assert b.get("concept_refs") == b_refs_before, "FAIL: scoped run mutated a non-dirty node's refs"
    assert touched == {pk2[0]}, f"FAIL: scoped touched_povs {touched}, expected {{{pk2[0]}}}"
    fwd2 = {}
    for data in pov2.values():
        for n in data["nodes"]:
            for r in (n.get("concept_refs") or []):
                fwd2.setdefault(r["ref"][len("term:"):], set()).add(n["id"])
    assert fwd2 == {k: v for k, v in sub.items()}, "FAIL: scoped forward<->reverse mismatch"
    assert {k for k in ms2["containers"] if k.startswith("sei:")} == sei_before, "FAIL: scoped touched sei:*"
    assert {k for k in ms2["containers"] if k.startswith("summary:")} == summary_before, "FAIL: scoped touched summary:*"
    # SCOPED removal: a dirty id absent from taxonomy is purged; a re-run over unchanged dirty-set = 0 changed
    ssc2, _, _ = reconcile_scoped(pov2, ms2, sc2, [a["id"]], terms, ents, nv, sense, sit)
    assert ssc2["changed"] == 0, f"FAIL: scoped not idempotent, {ssc2['changed']} changed on re-run"
    # LOCK (t/3194): acquire creates the file; a held lock blocks a bounded second acquire; release removes it;
    # a stale (old-mtime) lock is broken. Uses a tempdir path so the data repo is untouched.
    import tempfile
    lp = os.path.join(tempfile.gettempdir(), f"grounding_selftest_{os.getpid()}.lock")
    if os.path.exists(lp):
        os.unlink(lp)
    with grounding_lock("t", path=lp, wait_sec=1, stale_sec=9999):
        assert os.path.exists(lp), "FAIL: lock file not created on acquire"
        try:
            with grounding_lock("t2", path=lp, wait_sec=1, stale_sec=9999):
                assert False, "FAIL: acquired an already-held lock"
        except RuntimeError:
            pass  # expected: bounded wait elapsed while the lock was held
    assert not os.path.exists(lp), "FAIL: lock file not removed on release"
    with open(lp, "w", encoding="utf-8") as f:
        f.write("stale")
    old = time.time() - 10000
    os.utime(lp, (old, old))
    with grounding_lock("t", path=lp, wait_sec=1, stale_sec=120):  # stale -> broken + re-acquired
        assert os.path.exists(lp), "FAIL: stale lock not re-acquired"
    assert not os.path.exists(lp), "FAIL: lock file not removed after stale-break run"
    # t/4193 condition 1: restoring a wrongly broken lock never overwrites a lock created meanwhile.
    breaking = lp + ".breaking.selftest"
    with open(breaking, "w", encoding="utf-8") as f:
        f.write("old-holder")
    with open(lp, "w", encoding="utf-8") as f:
        f.write("fresh-holder")  # injected between rename-away and restore
    assert _lock_restore(breaking, lp) is False, "FAIL: restore reported success over an existing lock"
    assert _lock_read(lp) == "fresh-holder", "FAIL: restore overwrote the fresh lock"
    os.unlink(lp)
    assert _lock_restore(breaking, lp) is True and _lock_read(lp) == "old-holder", "FAIL: restore to a free path"
    assert not os.path.exists(breaking), "FAIL: restore left the breaking file behind"
    os.unlink(lp)
    # t/4193 (#3344 review): a lock that LOOKED stale at the stat but is fresh by the time we move it
    # (broken and replaced in between) must be restored, never deleted. Fake the stale stat once.
    with open(lp, "w", encoding="utf-8") as f:
        f.write('{"nonce": "fresh-holder"}')  # fresh mtime
    real_getmtime, calls = os.path.getmtime, {"n": 0}

    def stale_once(p):
        calls["n"] += 1
        return real_getmtime(p) - 10000 if calls["n"] == 1 else real_getmtime(p)

    os.path.getmtime = stale_once
    try:
        with grounding_lock("t", path=lp, wait_sec=0.5, stale_sec=120, poll_sec=0.05):
            assert False, "FAIL: acquired over a fresh lock that only looked stale"
    except RuntimeError:
        pass  # expected: the fresh lock was restored, so we waited and timed out
    finally:
        os.path.getmtime = real_getmtime
    assert _lock_read(lp) == '{"nonce": "fresh-holder"}', "FAIL: a fresh lock that looked stale was deleted"
    assert not [n for n in os.listdir(os.path.dirname(lp)) if n.startswith(os.path.basename(lp) + ".breaking")], \
        "FAIL: breaking file left behind"
    os.unlink(lp)
    # t/4193 condition 2: a holder whose lock is replaced or deleted refuses its write.
    for takeover in ("replace", "delete"):
        with grounding_lock("t", path=lp, wait_sec=1, stale_sec=0.2) as g:
            if takeover == "replace":
                with open(lp, "w", encoding="utf-8") as f:
                    f.write('{"nonce": "someone-else"}')
            else:
                os.unlink(lp)
            try:
                g.check()
                assert False, f"FAIL: check() passed after the lock was {takeover}d"
            except LockLost:
                pass
        if takeover == "replace":
            assert _lock_read(lp) == '{"nonce": "someone-else"}', "FAIL: release deleted another holder's lock"
            os.unlink(lp)
    # t/4193 condition 3 + liveness: the heartbeat keeps a long hold fresh (mtime only, payload unchanged).
    with grounding_lock("t", path=lp, wait_sec=1, stale_sec=0.4) as g:
        before = _lock_read(lp)
        time.sleep(1.0)  # 2.5x stale_sec
        assert time.time() - os.path.getmtime(lp) < 0.4, "FAIL: heartbeat did not refresh mtime"
        assert _lock_read(lp) == before, "FAIL: heartbeat rewrote the payload"
        g.check()
    # t/4193 condition 4: the heartbeat stops after max_hold_sec, so a hung holder's lock goes stale.
    with grounding_lock("t", path=lp, wait_sec=1, stale_sec=0.2, max_hold_sec=0.3):
        time.sleep(0.9)
        assert time.time() - os.path.getmtime(lp) > 0.2, "FAIL: heartbeat kept beating past max_hold_sec"
    assert not os.path.exists(lp), "FAIL: lock file not removed after max-hold run"
    print("SELFTEST PASS: consistency, disjoint-scope, idempotence, change-detection, removal-purge, vocab-churn, scoped, lock")
    print(f"  cold run: {s1}   used_by_nodes terms: {len(ubn)}")

if SELFTEST:
    selftest(); sys.exit(0)

# ---------- dry-run / apply over live data ----------
# Resolver inputs are read-only + atomic-safe (tmp+rename) — loaded OUTSIDE the lock to keep hold time short.
terms, ents = load_terms(), load_entities()
nv, sense = load_vectors()
sit = load_situations()

def commit_mentions(ms):
    """Tightest critical section (t/3163 lock-hold gate). `node:*` mention containers are derived from
    SOURCE (pov/dict/vectors), NOT from entity_mentions.json, so `reconcile()` computes the complete
    node:* set OUTSIDE the lock. Only this shared-file read-merge-write is serialized vs
    Update-EntityMentionIndex. The re-read INSIDE the lock is the merge basis: a concurrent PS
    `sei:*`/`summary:*` write landing between compute and acquire is picked up (not a lost update).
    We own node:* only — drop the fresh read's stale node:* and set our freshly-resolved set; sei:*/
    summary:* pass through untouched. Hold time = one entity_mentions read+write (was ~61s when the
    whole run_live, incl. the per-node concept-embedding cosine, sat under the lock)."""
    node_star = {k: v for k, v in ms["containers"].items() if k.startswith("node:")}
    with grounding_lock("reconciler") as lock:
        t0 = datetime.now(timezone.utc)
        fresh = load_json(MENTIONS)
        fc = fresh["containers"]
        for k in [k for k in fc if k.startswith("node:")]:
            del fc[k]
        fc.update(node_star)
        lock.check()  # t/4193: refuse to write if another writer took the lock over meanwhile
        dump_json(MENTIONS, fresh)
        held = (datetime.now(timezone.utc) - t0).total_seconds()
        # observability for the t/3163 lock-hold gate: must stay well under the 120s stale-break.
        sys.stderr.write(f"grounding_lock held {held:.2f}s (node:* merge; PS-shared critical section)\n")

def report_ambiguous():
    """Print the ambiguous-surface log (surface claimed by several terms/entities, not linked) and, with
    --ambiguous-out <path>, write it for a person to resolve (TL t/1915#5)."""
    out = _arg("--ambiguous-out")
    print(f"ambiguous surfaces not linked: {len(AMBIGUOUS)} node-surface pairs, {len({(a[1], a[2].lower()) for a in AMBIGUOUS})} distinct surfaces")
    if out:
        with open(out, "w", encoding="utf-8", newline="\n") as fh:
            json.dump([{"node": a[0], "kind": a[1], "surface": a[2], "candidates": a[3]} for a in AMBIGUOUS], fh, indent=1, ensure_ascii=False)

def run_live():
    """Resolve grounding and write. Resolution + the reconciler-OWNED writes (pov concept_refs/
    entity_refs, dict used_by_nodes, sidecar) run OUTSIDE the lock — none of those are shared with
    Update-EntityMentionIndex, and each file write is atomic (tmp+rename). Only the entity_mentions.json
    read-merge-write is locked, via commit_mentions(). Dry-run/selftest are read-only (no lock)."""
    pov = {p: load_json(os.path.join(O, p + ".json")) for p in ("accelerationist", "safetyist", "skeptic")}
    ms = load_json(MENTIONS)
    sc = load_json(SIDECAR) if os.path.exists(SIDECAR) else {}
    if SCOPED:
        # G8a scoped mode (t/3171): re-resolve only the dirty-set; bound writes to touched POV + changed dict files.
        # Presence of --nodes forces scoped mode; an empty/malformed id list is a safe no-op, NEVER a full apply.
        stats, ubn, touched = reconcile_scoped(pov, ms, sc, SCOPED_IDS, terms, ents, nv, sense, sit)
        print(json.dumps(stats, indent=2)); report_ambiguous()
        if not AUTO_LINK:
            write_queue({n["id"] for d in pov.values() for n in d["nodes"]}, full=False)
            print("PROPOSE-ONLY (scoped): no node, mention or sidecar written"); return
        print(f"scoped nodes: {len(SCOPED_IDS)}  touched POVs: {sorted(touched)}  used_by_nodes terms: {len(ubn)}")
        if APPLY:
            for p in touched:
                dump_json(os.path.join(O, p + ".json"), pov[p])
            dict_writes = 0
            for t in terms:
                d = load_json(t["file"])
                new = sorted(ubn.get(t["cf"], set()))
                if d.get("used_by_nodes") != new:  # write only terms whose reverse-set actually changed
                    d["used_by_nodes"] = new
                    dump_json(t["file"], d)
                    dict_writes += 1
            commit_mentions(ms)  # locked: shared entity_mentions.json read-merge-write
            dump_json(SIDECAR, sc)  # ledger LAST (t/3163 GV): a crash before this UNDER-reports (re-resolve next run), never over-reports done-but-unwritten node:*
            print(f"APPLIED (scoped): {len(touched)} POV file(s), {dict_writes} dict file(s)")
        else:
            print("DRY RUN (scoped)")
    else:
        stats, ubn = reconcile(pov, ms, sc, terms, ents, nv, sense, sit)
        print(json.dumps(stats, indent=2)); report_ambiguous()
        if not AUTO_LINK:
            write_queue({n["id"] for d in pov.values() for n in d["nodes"]}, full=True)
            print("PROPOSE-ONLY (sweep): no node, mention or sidecar written"); return
        print(f"used_by_nodes terms: {len(ubn)}  total node-links: {sum(len(v) for v in ubn.values())}")
        if APPLY:
            for p, data in pov.items():
                dump_json(os.path.join(O, p + ".json"), data)
            # write used_by_nodes into standardized files
            for t in terms:
                d = load_json(t["file"])
                d["used_by_nodes"] = sorted(ubn.get(t["cf"], set()))
                dump_json(t["file"], d)
            commit_mentions(ms)  # locked: shared entity_mentions.json read-merge-write
            dump_json(SIDECAR, sc)  # ledger LAST (t/3163 GV): a crash before this UNDER-reports (re-resolve next run), never over-reports done-but-unwritten node:*
            print("APPLIED")
        else:
            print("DRY RUN")

run_live()  # APPLY locks only commit_mentions(); dry-run/selftest are read-only
