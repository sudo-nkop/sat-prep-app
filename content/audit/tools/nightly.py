#!/usr/bin/env python3
"""Tool for the nightly question-bank audit (see content/audit/RUBRIC.md and NIGHTLY.md).

It keeps the audit honest and mergeable: an agent sees questions without the key,
locks its answers, and only then can print the key, explanation and rationales.
Every verdict is validated with scripts/check_questions.py before it is stored.

Agents:
  show   <batch> <role>          questions without key, label or claims
  answer <batch> <role>          lock blind answers from stdin, one per line: "n answer difficulty [note]"
  reveal <batch> <role>          key, explanation, rationales, claims (only after answer)
  submit <batch> <role> [file]   store the verdict JSON (stdin or file) after validating it
  inventory <topic>              one line per question the skill already has (live + open PRs)
  text <id> [<id> ...]           the full text of up to 12 live questions, without keys
  findings <topic>               what the audit cut and fixed in the skill, and the auditors' notes
  lint <incoming file>           strict check, doubled words, similarity, key-length tells
  weak <batch> [--left]          repair batches: questions with key, explanation and rationales, and why the key was guessed
  choices <batch>                questions without their texts, for a blind guesser (repair batches and cover-the-text sheets)
  guess <batch>                  store its guesses from stdin, one per line: "n pick confidence reason"

  roles: trim, confirm, recheck  (existing questions)
         check1, check2          (new questions; <batch> is the incoming file's stem)

Maintainer:
  prep [--size 25]               refresh PR data and write batch files for everything not in the ledger
  status                         progress per skill
  apply                          merge finished verdicts into content/ and the ledger
  accept                         move checked new questions to verified/ or rejected/
  counts                         questions per skill and difficulty, with the open PRs added
  sweeps                         turn the repeats found by whole-skill sweeps into batches that a confirmer must judge
  facts <file>                   write the factual corrections nobody has checked against a source yet
  levels <topic>                 the close calls on difficulty, next to the questions both raters agree are hard
  jobs --night <MMDD> --part a   how many replacements each skill gets, as arguments for the replacement workflow
  cover --night <MMDD>           sheets for the cover-the-text test of the reading skills (--new: only questions never tested)
  covered [--weak file.json]     collect the guesses in content/audit/cover-test.json and print the hit rate per skill
  weakbatches <file.json>        repair batches from {id: what gave the key away} (--findings NAME: from {id: what a reviewer reported})
  again --level 3 --topics a,b   batches for a second look at audited questions (--rationales: only check the rationales)
  report --night <MMDD>[,<MMDD>]  the changes of one or more nights as Markdown, for the pull request description
"""
import argparse
import json
import math
import random
import re
import signal
import subprocess
import sys
import tempfile
from collections import Counter, defaultdict
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
AUDIT = ROOT / "content" / "audit"
FLY = AUDIT / "inflight"
LEDGER = AUDIT / "ledger"
COVER = AUDIT / "cover-test.json"
CACHE = AUDIT / ".cache"
CORE = ROOT / "content" / "core"
BANK = ROOT / "content" / "bank"
sys.path.insert(0, str(ROOT / "scripts"))
from check_questions import check as strict_check  # noqa: E402

SKILLS = json.loads((ROOT / "www" / "data" / "skills.json").read_text())["skills"]
PRS = {"121": "origin/claude/vigilant-tesla-0a1iqi", "122": "origin/claude/vigilant-goodall-vlew9r"}
LETTERS = "ABCD"
MIX = {1: 0.28, 2: 0.38, 3: 0.34}  # the level mix each skill is topped up towards
MOST = {1: 0.34, 2: 0.45, 3: 0.45}  # and the most of one level in a round, so a round never becomes twelve easy drills
FLAGS = {"wrong-key", "two-answers", "no-answer", "ambiguous", "factual-error", "real-person", "giveaway",
         "weak-distractors", "out-of-scope", "not-sat-style", "published", "near-duplicate", "template",
         "thin-explanation", "wrong-explanation", "language", "unrealistic", "wrong-skill", "format"}
TEXT_FIELDS = {"passage", "prompt", "explanation"}
EDITABLE = TEXT_FIELDS | {"answer", "accept", "topic"} | {f"choices.{c}" for c in LETTERS} | {f"rationales.{c}" for c in LETTERS}


# ---------- storage ----------

def load(p, default=None):
    p = Path(p)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def save(p, data, indent=1):
    p = Path(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=indent) + "\n", encoding="utf-8")
    tmp.replace(p)


def source_files():
    return sorted(CORE.glob("*.json")) + sorted((BANK / "verified").glob("*.json"))


def live():
    """id -> question, for every question the build would ship."""
    out = {}
    for f in source_files():
        for q in load(f)["questions"]:
            out.setdefault(q["id"], q)
    return out


def style_of(text, data):
    """The json.dumps settings that reproduce this file exactly, so an edit touches only its own lines."""
    for indent in (1, 2, None):
        for ascii_ in (False, True):
            for end in ("", "\n"):
                if json.dumps(data, indent=indent, ensure_ascii=ascii_) + end == text:
                    return indent, ascii_, end
    return 1, False, "\n"


def pr_data():
    return load(CACHE / "prs.json", {"skip": [], "removed": [], "added": []})


def similar_index():
    return load(CACHE / "similar.json", {})


def ledger(topic):
    return load(LEDGER / f"{topic}.json", {"topic": topic, "keep": {}, "changed": {}, "notes": []})


def audited_ids():
    out = set()
    for f in LEDGER.glob("*.json"):
        d = load(f)
        out |= {i for ids in d["keep"].values() for i in ids} | set(d["changed"])
    return out


def looked_at_again():
    return {i for f in LEDGER.glob("*.json") for ids in load(f).get("again", {}).values() for i in ids}


# ---------- text helpers ----------

def number(s):
    try:
        return Fraction(str(s).strip().replace("−", "-"))
    except (ValueError, ZeroDivisionError):
        return None


def same_answer(q, given):
    if q.get("choices"):
        return given.strip().upper() == q["answer"]
    g = number(given)
    return g is not None and any(number(a) is not None and (number(a) == g or abs(float(number(a) - g)) < 0.0006)
                                 for a in [q["answer"]] + list(q.get("accept") or []))


def tokens(q):
    text = ((q.get("passage") or "") + " " + q["prompt"]).lower()
    if q["section"] == "math":
        words = re.findall(r"\\[a-z]+|[a-z]+|#|[=<>^/+\-]", re.sub(r"\d+(\.\d+)?", "#", text))
    else:
        words = re.findall(r"[a-z]+", (q.get("passage") or "").lower())
    return Counter(words + [a + "_" + b for a, b in zip(words, words[1:])])


def vectors(questions):
    docs = [tokens(q) for q in questions]
    df = Counter(w for d in docs for w in d)
    out = []
    for d in docs:
        v = {w: (1 + math.log(c)) * math.log(1 + len(docs) / df[w]) for w, c in d.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1
        out.append({w: x / norm for w, x in v.items()})
    return out


def cosine(a, b):
    if len(a) > len(b):
        a, b = b, a
    return sum(x * b.get(w, 0) for w, x in a.items())


def cross_skill_pairs(questions):
    """(score, i, j) for texts that repeat each other in different skills. Needs numpy; without it, none."""
    try:
        import numpy as np
    except ImportError:
        print("numpy not found: skipping the scan across skills", file=sys.stderr)
        return []
    out = []
    for section, limit in (("rw", 0.5), ("math", 0.7)):
        group, docs = [q for q in questions if q["section"] == section], []
        for q in group:
            if section == "math":
                w = re.findall(r"\\[a-z]+|[a-z]+|\d+", ((q.get("passage") or "") + " " + q["prompt"]).lower())
            else:
                w = re.findall(r"[a-z]{3,}", (q.get("passage") or "").lower())
            docs.append(Counter(w + [a + "_" + b for a, b in zip(w, w[1:])]))
        df = Counter(w for d in docs for w in d)
        vocab = {w: i for i, w in enumerate(w for w, c in df.items() if 1 < c < len(docs) * 0.2)}
        m = np.zeros((len(docs), len(vocab)), dtype=np.float32)
        for r, d in enumerate(docs):
            for w, c in d.items():
                if w in vocab:
                    m[r, vocab[w]] = (1 + math.log(c)) * math.log(len(docs) / df[w])
        m /= np.maximum(np.linalg.norm(m, axis=1, keepdims=True), 1e-9)
        for i, j in zip(*np.where(np.triu(m @ m.T, 1) >= limit)):
            if group[i]["topic"] != group[j]["topic"]:
                out.append((round(float(m[i] @ m[j]), 2), group[i]["id"], group[j]["id"]))
    return out


def threshold(section):
    return 0.55 if section == "math" else 0.22


def doubled_words(q):
    """Words doubled by dropping a choice into the blank ("a a pidgin")."""
    out = []
    text = q.get("passage") or ""
    if "______" not in text or not q.get("choices"):
        return out
    before, after = text.split("______", 1)
    after = after.split("\n", 1)[0]  # a table under the sentence isn't part of it
    last = re.findall(r"[\w’']+", before[-40:])[-1:]
    first = re.findall(r"[\w’']+", after[:40])[:1]
    for k, c in q["choices"].items():
        w = re.findall(r"[\w’']+", c)
        if w and last and w[0].lower() == last[0].lower() and re.search(r"\s$", before):
            out.append(f"choice {k} repeats the word before the blank: {last[0]!r}")
        if w and first and w[-1].lower() == first[0].lower() and w[-1].lower() not in {"that", "had"}:
            out.append(f"choice {k} repeats the word after the blank: {first[0]!r}")
    return out


def strict_problems(questions):
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as t:
        json.dump({"questions": questions}, t, ensure_ascii=False)
    try:
        errors = strict_check(Path(t.name), True)[1]
    finally:
        Path(t.name).unlink()
    for q in questions:
        errors += [f"{q['id']}: {m}" for m in doubled_words(q)]
        plain = lambda v: re.sub(r"\s+", " ", str(v).translate(str.maketrans("“”‘’", "\"\"''"))).strip().lower()
        if q.get("choices") and len({plain(v) for v in q["choices"].values()}) < len(q["choices"]):
            errors.append(f"{q['id']}: two choices differ only in capitals, quotation marks or spaces")
        if not q.get("choices"):
            for a in [str(q["answer"])]:
                if len(a) > (6 if a.startswith("-") else 5):
                    errors.append(f"{q['id']}: answer {a!r} doesn't fit the 5-character box (6 if negative)")
    return errors


def patched(q, patch):
    """A copy of q with the patch applied. A value is a full replacement or a list of [find, replace] pairs."""
    q = json.loads(json.dumps(q))
    for field, value in patch.items():
        if field not in EDITABLE:
            raise ValueError(f"can't patch {field!r}; allowed: {', '.join(sorted(EDITABLE))}")
        holder, key = (q, field) if "." not in field else (q.setdefault(field.split(".")[0], {}), field.split(".")[1])
        if isinstance(value, list) and field != "accept":
            text = holder.get(key) or ""
            for pair in value:
                if not (isinstance(pair, list) and len(pair) == 2):
                    raise ValueError(f"{field}: use a string, or a list of [find, replace] pairs")
                if text.count(pair[0]) != 1:
                    raise ValueError(f"{field}: {pair[0]!r} occurs {text.count(pair[0])} times, need exactly 1")
                text = text.replace(pair[0], pair[1])
            value = text
        if field == "topic":
            if value not in SKILLS:
                raise ValueError(f"unknown topic {value!r}")
            q["domain"] = SKILLS[value]["domain"]
        holder[key] = value
    return q


# ---------- what each role sees ----------

def batch_ids(batch):
    b = load(FLY / f"{batch}.batch.json")
    if not b:
        sys.exit(f"no batch {batch}")
    return b["ids"]


def stored(batch, role, kind=""):
    return FLY / f"{batch}.{role}{kind}.json"


def ratings(batch, role):
    a = load(stored(batch, role, ".answers"), {})
    return {int(n): r["difficulty"] for n, r in a.items()}


def claims(batch):
    """n -> claim the confirmer must judge: cut, fix, or only a second difficulty rating."""
    ids, qs = batch_ids(batch), live()
    trim = load(stored(batch, "trim"))
    if not trim:
        sys.exit(f"{batch} has no trim verdicts yet")
    rated = ratings(batch, "trim")
    items = {i["n"]: i for i in trim["items"]}
    again = load(FLY / f"{batch}.batch.json").get("again")  # labels were calibrated after the first pass
    out = {}
    for n, qid in enumerate(ids, 1):
        q = qs[qid]
        if n in items:
            c = dict(items[n], id=qid, q=q)
            c["shown"] = patched(q, c["patch"]) if c["verdict"] == "fix" else q
            out[n] = c
        elif rated.get(n) != q["difficulty"] and not again:
            out[n] = {"n": n, "id": qid, "q": q, "shown": q, "verdict": "rate"}
    return out


def amended(batch):
    first, conf = claims(batch), load(stored(batch, "confirm"), {"decisions": []})
    out = {}
    for d in conf["decisions"]:
        if d["decision"] == "amend":
            c = dict(first[d["n"]], amend=d)
            c["shown"] = c["q"] if d.get("cut") else patched(c["q"], d["patch"])
            out[d["n"]] = c
    return out


def incoming(stem):
    p = BANK / "incoming" / f"{stem}.json"
    if not p.exists():
        sys.exit(f"no incoming file {p}")
    return load(p)["questions"]


def items_for(batch, role):
    if role == "trim":
        qs = live()
        return {n: qs[i] for n, i in enumerate(batch_ids(batch), 1)}
    if role == "confirm":
        return {n: c["shown"] for n, c in claims(batch).items()}
    if role == "recheck":
        return {n: c["shown"] for n, c in amended(batch).items()}
    if role in ("check1", "check2"):
        return dict(enumerate(incoming(batch), 1))
    sys.exit(f"unknown role {role}")


# ---------- agent commands ----------

def cmd_show(a):
    items = items_for(a.batch, a.role)
    if not items:
        print("Nothing to do for this role.")
        return
    topics = sorted({q["topic"] for q in items.values()})
    print(f"{a.batch} · {', '.join(SKILLS[t]['name'] for t in topics)} · {len(items)} questions\n")
    for n, q in items.items():
        print(f"[{n}]")
        if q.get("passage"):
            print(f"TEXT: {q['passage']}")
        print(f"ASK: {q['prompt']}")
        for k, v in (q.get("choices") or {}).items():
            print(f"  {k}) {v}")
        if not q.get("choices"):
            print("  (student types a number)")
        print()


def cmd_answer(a):
    path = stored(a.batch, a.role, ".answers")
    if path.exists():
        sys.exit("Answers are already locked for this batch and role. Go on with reveal.")
    items = items_for(a.batch, a.role)
    got, bad = {}, []
    for line in sys.stdin.read().splitlines():
        parts = line.split(None, 3)
        if not parts:
            continue
        try:
            n, ans, diff = int(parts[0].strip("[].")), parts[1], int(parts[2])
            q = items[n]
            if diff not in (1, 2, 3) or (q.get("choices") and ans.upper() not in q["choices"]) \
                    or (not q.get("choices") and number(ans) is None):
                raise ValueError
        except (ValueError, IndexError, KeyError):
            bad.append(line)
            continue
        got[n] = {"answer": ans.upper() if q.get("choices") else ans, "difficulty": diff}
        if len(parts) > 3:
            got[n]["note"] = parts[3]
    missing = [n for n in items if n not in got]
    if bad or missing:
        sys.exit(f"Not saved. Bad lines: {bad}. Missing: {missing}. Format: n answer difficulty(1-3) [note]")
    save(path, got)
    print(f"Locked {len(got)} answers.")


def repaired(batch):
    """n -> question with the submitted patch, for every question the repairer changed."""
    qs, ids = live(), batch_ids(batch)
    return {i["n"]: patched(qs[ids[i["n"] - 1]], i["patch"]) for i in load(stored(batch, "trim"), {"items": []})["items"] if i.get("patch")}


def cmd_weak(a):
    """Questions whose key was guessed without the text, with the key marked and what gave it away. --left: only those still guessed."""
    b, qs, new = load(FLY / f"{a.batch}.batch.json"), live(), repaired(a.batch)
    rounds = load(stored(a.batch, "guess"), [])
    shown = 0
    for n, qid in enumerate(b["ids"], 1):
        q, tell = new.get(n, qs[qid]), b.get("tells", {}).get(str(n))
        if a.left:
            g = rounds[-1].get(str(n)) if rounds else None
            if not g or not g["right"] or g["confidence"] < 4:
                continue
            tell = f"{g['tell']} (confidence {g['confidence']} of 5, after the first repair)"
        shown += 1
        text = f"\nTEXT: {q['passage']}" if q.get("passage") else ""
        print(f"[{n}] {qid} | {SKILLS[q['topic']]['name']} | level {q['difficulty']} | key {q['answer']}{text}\nASK: {q['prompt']}")
        for k, v in (q.get("choices") or {}).items():
            print(f"  {'*' if k == q['answer'] else ' '}{k}) {v}")
        explain(q)
        said = {"choices": "GUESSED WITHOUT THE TEXT BECAUSE", "findings": "REVIEWER SAYS"}.get(b.get("kind"))
        print(f"  {said}: {tell or 'no reason given'}\n" if said else "")
    print(f"{shown} questions")


def guess_order(batch, n, rounds, q):
    order = list(q["choices"])
    random.Random(f"{batch}.{n}.{rounds}").shuffle(order)
    return order


def cmd_cover(a):
    """Sheets of live reading questions for the cover-the-text test: a quick model guesses each key without the text."""
    pick = [q for q in live().values() if q["topic"] in a.topics.split(",") and q.get("choices") and q.get("passage")]
    if a.new:
        pick = [q for q in pick if q["id"] not in load(COVER, {})]
    random.Random(a.night).shuffle(pick)
    pick.sort(key=lambda q: q["topic"])
    count, names = max(1, round(len(pick) / a.size)) if pick else 0, []
    for k in range(count):
        names.append(f"cover-{k + 1:02d}")
        save(FLY / f"{names[-1]}.sheet.json", {"night": a.night, "ids": [q["id"] for q in pick[len(pick) * k // count: len(pick) * (k + 1) // count]]}, indent=None)
    print(len(pick), json.dumps(names))


def on_sheet(name):
    qs = live()
    return {n: qs[i] for n, i in enumerate(load(FLY / f"{name}.sheet.json")["ids"], 1)}


def cmd_covered(a):
    """Add the finished sheets to content/audit/cover-test.json and print the hit rate per skill. --weak FILE: write {id: tell} for weakbatches."""
    done, qs, now = load(COVER, {}), live(), {}
    for f in sorted(FLY.glob("cover-*.sheet.json")):
        name = f.name.split(".")[0]
        got = load(stored(name, "guess"))
        if not got:
            continue
        for n, q in on_sheet(name).items():
            g = got[-1][str(n)]
            now[q["id"]] = done[q["id"]] = {"night": load(f)["night"], "right": g["right"], "confidence": g["confidence"], "tell": g["tell"]}
        f.unlink()
        stored(name, "guess").unlink()
    save(COVER, dict(sorted(done.items())))
    by = defaultdict(list)
    for i, g in now.items():
        by[qs[i]["topic"]].append(g)
    for t, v in [*by.items(), ("all", list(now.values()))]:
        if v:
            sure = sum(g["right"] and g["confidence"] >= 4 for g in v)
            print(f"{t:26} {len(v):5}  guessed {sum(g['right'] for g in v) / len(v):4.0%}  guessed with confidence {sure / len(v):4.0%}")
    if a.weak:
        Path(a.weak).write_text(json.dumps({i: g["tell"] for i, g in now.items() if g["right"] and g["confidence"] >= 4}, ensure_ascii=False))


def cmd_choices(a):
    """Questions without their texts, choices shuffled: a cover-the-text sheet, or what a repair batch changed."""
    rounds = len(load(stored(a.batch, "guess"), []))
    for n, q in (on_sheet(a.batch) if a.batch.startswith("cover-") else repaired(a.batch)).items():
        print(f"[{n}] ({SKILLS[q['topic']]['name']}) {q['prompt']}")
        for k, letter in enumerate(guess_order(a.batch, n, rounds, q), 1):
            print(f"  {k}) {q['choices'][letter]}")
        print()


def cmd_guess(a):
    """Store guesses from stdin, one per line: "n pick confidence reason"."""
    sheet = a.batch.startswith("cover-")
    rounds, new, got = load(stored(a.batch, "guess"), []), on_sheet(a.batch) if sheet else repaired(a.batch), {}
    for line in sys.stdin.read().splitlines():
        m = re.match(r"\s*\[?(\d+)\]?\s+([1-4])\s+([1-5])\s*(.*)", line)
        if m and int(m[1]) in new:
            q = new[int(m[1])]
            pick = guess_order(a.batch, int(m[1]), len(rounds), q)[int(m[2]) - 1]
            got[m[1]] = {"right": pick == q["answer"], "confidence": int(m[3]), "tell": m[4][:200]}
    missing = [n for n in new if str(n) not in got]
    if missing:
        sys.exit(f"Not saved. Missing or unreadable: {missing}. Format: n pick(1-4) confidence(1-5) reason")
    save(stored(a.batch, "guess"), rounds + [got])
    if sheet:
        print(f"Saved {len(got)} guesses.")
        return
    print(f"Saved {len(got)} guesses. Left: {sum(g['right'] and g['confidence'] >= 4 for g in got.values())}")


def show_similar(q, sim, qs):
    for score, other in sim.get(q["id"], [])[:5]:
        o = qs.get(other)
        where = "" if o is None or o["topic"] == q["topic"] else f" (in {o['topic']})"
        if o is None:
            o = next((x for x in pr_data()["added"] if x["id"] == other), None)
            where = " (in an open PR)"
        if o:
            text = " ".join(((o.get("passage") or "") + " " + o["prompt"]).split())
            print(f"  SIMILAR {score:.2f} {other} d{o['difficulty']}{where}: {text[:330]}")


def explain(q):
    print(f"  EXPLANATION: {q['explanation']}")
    for k, v in (q.get("rationales") or {}).items():
        print(f"  WHY NOT {k}: {v}")
    if q.get("accept"):
        print(f"  ALSO ACCEPTS: {', '.join(map(str, q['accept']))}")


def cmd_reveal(a):
    mine = load(stored(a.batch, a.role, ".answers"))
    if mine is None:
        sys.exit("Lock your blind answers first (answer).")
    mine = {int(n): r for n, r in mine.items()}
    items = items_for(a.batch, a.role)
    qs, sim = live(), similar_index()

    def head(n, q, label=True):
        m = mine[n]
        ok = "ok" if same_answer(q, m["answer"]) else "MISMATCH"
        lab = f" | label d{q['difficulty']}, you rated d{m['difficulty']}" if label else ""
        print(f"[{n}] {q['id']} | key {q['answer']} | you {m['answer']} {ok}{lab}" + (f" | your note: {m['note']}" if m.get("note") else ""))

    if a.role == "trim":
        hints = load(CACHE / "lint.json", {})  # optional leads from one-off scans: {id: [text]}
        for n, q in items.items():
            head(n, q)
            explain(q)
            for m in doubled_words(q) + hints.get(q["id"], []):
                print(f"  LINT: {m}")
            show_similar(q, sim, qs)
            print()
        return
    if a.role in ("confirm", "recheck"):
        group = claims(a.batch) if a.role == "confirm" else amended(a.batch)
        rated = ratings(a.batch, "trim")
        for n, c in group.items():
            head(n, c["shown"])
            if c["verdict"] == "rate":
                print(f"  RATING ONLY: label d{c['q']['difficulty']}, first auditor d{rated[n]}. Nothing to decide.\n")
                continue
            print(f"  CLAIM: {c['verdict'].upper()} [{', '.join(c['flags'])}] {c['reason']}")
            for other in c.get("dup_of", []):
                o = qs.get(other)
                print(f"  DUPLICATE OF {other}: " + (" ".join(((o.get('passage') or '') + ' ' + o['prompt']).split())[:700] if o else "(not live)"))
            changes = c.get("patch") or {}
            if a.role == "recheck":
                d = c["amend"]
                print(f"  SECOND AUDITOR AMENDED: {'CUT. ' if d.get('cut') else ''}{d['why']}")
                changes = d.get("patch") or {}
            for field, new in changes.items():
                holder = c["q"] if "." not in field else c["q"].get(field.split(".")[0], {})
                old = holder.get(field.split(".")[-1])
                print(f"  CHANGE {field}\n    was: {old}\n    now: {patched(c['q'], {field: new}) and (new if isinstance(new, str) or field == 'accept' else ' ; '.join(f'{x!r} -> {y!r}' for x, y in new))}")
            explain(c["shown"])
            print()
        return
    plan = {}
    for f in (AUDIT / "plans").glob("*.json"):
        d = load(f)
        plan.update({b["id"]: b for b in d.get("blueprints", [])} if isinstance(d, dict) else {})
    for n, q in items.items():
        head(n, q)
        explain(q)
        b = plan.get(q["id"])
        if b:
            print(f"  BLUEPRINT: {json.dumps({k: v for k, v in b.items() if k not in ('id', 'review')}, ensure_ascii=False)}")
            old = qs.get(b.get("replaces") or "") or next(
                (x for f in (BANK / "rejected").glob("*.json") for x in load(f)["questions"] if x["id"] == b.get("replaces")), None)
            if old:
                print(f"  REPLACES {old['id']} d{old['difficulty']}: {' '.join(((old.get('passage') or '') + ' ' + old['prompt']).split())[:600]}")
        for score, other, text in nearest(q)[:3]:
            print(f"  SIMILAR {score:.2f} {other}: {text[:300]}")
        print()


def read_json(path):
    raw = sys.stdin.read() if path in (None, "-") else Path(path).read_text(encoding="utf-8")
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        sys.exit(f"Not saved: invalid JSON: {e}")


def cmd_submit(a):
    if not stored(a.batch, a.role, ".answers").exists():
        sys.exit("Lock your blind answers first (answer).")
    data = read_json(a.file)
    mine = {int(n): r for n, r in load(stored(a.batch, a.role, ".answers")).items()}
    problems = []
    if a.role == "trim" and load(FLY / f"{a.batch}.batch.json", {}).get("kind") == "choices":
        before = load(stored(a.batch, "trim"))
        if before:  # the second repair sends only what it changed
            redo = {i.get("n") for i in data.get("items", [])}
            data = {**before, "items": sorted([i for i in before["items"] if i["n"] not in redo] + data.get("items", []), key=lambda i: i["n"]),
                    "keep": [n for n in before["keep"] if n not in redo]}

    def test_patch(n, q, patch, flags):
        try:
            new = patched(q, patch)
        except (ValueError, AttributeError) as e:
            problems.append(f"[{n}] {e}")
            return
        if new.get("answer") != q.get("answer") and "wrong-key" not in flags:
            problems.append(f"[{n}] changes the answer but isn't flagged wrong-key. Past tests are marked again from the current "
                            "question, so a fix must keep the answer; if the numbers have to change, cut it instead")
        problems.extend(f"[{n}] {m}" for m in strict_problems([new]))

    if a.role == "trim":
        qs, ids = live(), batch_ids(a.batch)
        keep, items = data.get("keep", []), data.get("items", [])
        seen = Counter(list(keep) + [i.get("n") for i in items])
        for n in range(1, len(ids) + 1):
            if seen[n] != 1:
                problems.append(f"[{n}] must be in keep or in items exactly once (found {seen[n]})")
        for i in items:
            n = i.get("n")
            if not isinstance(n, int) or not 1 <= n <= len(ids):
                problems.append(f"bad n {n!r}")
                continue
            q = qs[ids[n - 1]]
            if i.get("verdict") not in ("fix", "cut"):
                problems.append(f"[{n}] verdict must be fix or cut (use keep for the rest)")
            bad = set(i.get("flags") or ["?"]) - FLAGS
            if bad:
                problems.append(f"[{n}] unknown flags {sorted(bad)}; use {sorted(FLAGS)}")
            if len((i.get("reason") or "").split()) < 8:
                problems.append(f"[{n}] give a specific reason (8+ words)")
            if i.get("verdict") == "fix":
                if not i.get("patch"):
                    problems.append(f"[{n}] fix needs a patch")
                else:
                    test_patch(n, q, i["patch"], i.get("flags") or [])
            if {"near-duplicate", "template"} & set(i.get("flags") or []):
                others = i.get("dup_of") or []
                known = qs.keys() | {x["id"] for x in pr_data()["added"]}
                if not others or any(o not in known for o in others) or q["id"] in others:
                    problems.append(f"[{n}] dup_of must list other existing question ids")
                elif "near-duplicate" not in i["flags"] and len(others) < 2:
                    problems.append(f"[{n}] template needs two or more questions that stay in dup_of; a pair is allowed")
        for n in range(1, len(ids) + 1):
            if n in keep and not same_answer(qs[ids[n - 1]], mine[n]["answer"]) and str(n) not in (data.get("my_mistakes") or {}):
                problems.append(f"[{n}] your answer differs from the key but you keep it: explain your error in my_mistakes {{\"{n}\": \"...\"}}")
    elif a.role in ("confirm", "recheck"):
        group = claims(a.batch) if a.role == "confirm" else amended(a.batch)
        need = {n for n, c in group.items() if c["verdict"] != "rate"}
        got = Counter(d.get("n") for d in data.get("decisions", []))
        for n in sorted(need | set(got)):
            if got[n] != 1 or n not in need:
                problems.append(f"[{n}] needs exactly one decision" if n in need else f"[{n}] is not a claim to decide")
        allowed = ("apply", "reject", "amend") if a.role == "confirm" else ("apply", "reject")
        for d in data.get("decisions", []):
            n = d.get("n")
            if n not in need:
                continue
            if d.get("decision") not in allowed:
                problems.append(f"[{n}] decision must be one of {allowed}")
            if len((d.get("why") or "").split()) < 6:
                problems.append(f"[{n}] say why (6+ words)")
            if d.get("decision") == "amend" and not d.get("cut"):
                if not d.get("patch"):
                    problems.append(f"[{n}] amend needs a full patch against the original question, or \"cut\": true")
                else:
                    test_patch(n, group[n]["q"], d["patch"], group[n]["flags"])
            if d.get("decision") == "apply" and group[n]["verdict"] == "fix" and a.role == "confirm" \
                    and not same_answer(group[n]["shown"], mine[n]["answer"]):
                problems.append(f"[{n}] you apply a fix whose key differs from your blind answer: reject or amend it, or explain with \"i_was_wrong\": \"...\"") \
                    if not d.get("i_was_wrong") else None
    else:
        qs = dict(enumerate(incoming(a.batch), 1))
        got = Counter(d.get("n") for d in data.get("decisions", []))
        for n in qs:
            if got[n] != 1:
                problems.append(f"[{n}] needs exactly one decision")
        for d in data.get("decisions", []):
            n = d.get("n")
            if n not in qs:
                problems.append(f"bad n {n!r}")
                continue
            if d.get("decision") not in ("pass", "fix", "reject"):
                problems.append(f"[{n}] decision must be pass, fix or reject")
            if len((d.get("why") or "").split()) < 6:
                problems.append(f"[{n}] say why (6+ words)")
            if d.get("decision") == "fix":
                if not d.get("patch") or any(f not in ("explanation",) and not f.startswith("rationales.") for f in d["patch"]):
                    problems.append(f"[{n}] a checker may patch only the explanation or rationales; otherwise reject with a note")
                else:
                    test_patch(n, qs[n], d["patch"], [])
            if d.get("decision") != "reject" and not same_answer(qs[n], mine[n]["answer"]):
                problems.append(f"[{n}] your blind answer differs from the key: reject it")
    if problems:
        sys.exit("Not saved:\n" + "\n".join(problems))
    save(stored(a.batch, a.role), data)
    if a.role == "trim":
        locked = load(stored(a.batch, a.role, ".answers"))
        for i in data.get("items", []):
            if i.get("level") in (1, 2, 3):
                locked[str(i["n"])]["difficulty"] = i["level"]
        save(stored(a.batch, a.role, ".answers"), locked)
        left = Counter(c["verdict"] for c in claims(a.batch).values())
        left["keep"] = len(data.get("keep", []))  # "rate" counts the kept ones that need a second difficulty rating
    else:
        left = Counter(d["decision"] for d in data["decisions"])
    print(f"Saved {a.batch} {a.role}. {dict(left)}")


def nearest(q, pool=None):
    pool = pool if pool is not None else [x for x in list(live().values()) + pr_data()["added"] if x["topic"] == q["topic"] and x["id"] != q["id"]]
    vec = vectors(pool + [q])
    scored = sorted(((cosine(vec[-1], v), p["id"], " ".join(((p.get("passage") or "") + " " + p["prompt"]).split())) for v, p in zip(vec, pool)), reverse=True)
    return [(s, i, t) for s, i, t in scored[:5] if s >= threshold(q["section"]) * 0.8]


def cmd_inventory(a):
    rows = [(q, "") for q in live().values() if q["topic"] == a.topic]
    rows += [(q, " PR") for q in pr_data()["added"] if q["topic"] == a.topic]
    for q, where in sorted(rows, key=lambda r: (r[0]["difficulty"], r[0]["id"])):
        text = " ".join((q.get("passage") or "").split())
        ask = " ".join(q["prompt"].split())
        body = (text[:a.chars] + "… | " + ask[:90]) if q["section"] == "rw" else (text + " " + ask).strip()[:a.chars + 60]
        print(f"d{q['difficulty']} {q['id']}{where}: {body}")
    print("Lines are cut short. Full text of any of them: nightly.py text <id> <id> ...")


def cmd_text(a):
    qs = live()
    for i in a.ids[:12]:
        q = qs.get(i) or next((x for x in pr_data()["added"] if x["id"] == i), None)
        if not q:
            print(f"{i}: not live\n")
            continue
        choices = "".join(f"\n  {k}) {v}" for k, v in (q.get("choices") or {}).items()) or "\n  (student types a number)"
        print(f"{i} d{q['difficulty']}: {(q.get('passage') or '').strip()} {q['prompt']}{choices}\n")


def cmd_findings(a):
    led = ledger(a.topic)
    gone = {q["id"]: q for f in (BANK / "rejected").glob(f"{a.topic}-*.json") for q in load(f)["questions"]}
    planned = {b.get("replaces") for f in (AUDIT / "plans").glob(f"{a.topic}-*.json") for b in load(f).get("blueprints", [])}
    print("CUT, still without a replacement:")
    for i, c in led["changed"].items():
        if c["verdict"] == "cut" and i not in planned and i in gone:
            q = gone[i]
            print(f"- {i} d{q['difficulty']} {q.get('type', 'mc')} [{', '.join(c['flags'])}] {c['why']}\n    {' '.join(((q.get('passage') or '') + ' ' + q['prompt']).split())[:420]}")
    print("\nFIXED (what kept going wrong):")
    for i, c in led["changed"].items():
        if c["verdict"] == "fix":
            print(f"- {i} [{', '.join(c['flags'])}] {c['why'][:220]}")
    print("\nAUDITORS' NOTES:")
    for n in led["notes"]:
        print(f"- {n['text']}")
    sweep = load(AUDIT / "sweeps" / f"{a.topic}.json", {})
    for key, title in (("over", "WHAT THE SKILL HAS TOO MUCH OF"), ("missing", "WHAT THE SKILL IS MISSING")):
        if sweep.get(key):
            print(f"\n{title}:")
            for x in sweep[key]:
                print(f"- {x}")
    print("\nREJECTED DRAFTS (don't repeat these mistakes):")
    for i, q in gone.items():
        if i not in led["changed"] and q.get("reject_reason"):
            print(f"- {i} d{q['difficulty']}: {q['reject_reason'][:260]}")


def cmd_lint(a):
    path = Path(a.file)
    qs = load(path)["questions"]
    problems = strict_problems(qs)
    known = live()
    taken = known.keys() | {q["id"] for q in pr_data()["added"]} | {q["id"] for f in (BANK / "rejected").glob("*.json") for q in load(f)["questions"]}
    for q in qs:
        if q["id"] in taken:
            problems.append(f"{q['id']}: id already used")
        for score, other, text in nearest(q):
            if score >= threshold(q["section"]):
                problems.append(f"{q['id']}: {score:.2f} similar to {other}: {text[:160]}")
        if q.get("choices"):
            size = {k: len(v) for k, v in q["choices"].items()}
            longest = max(size, key=size.get)
            rest = max(v for k, v in size.items() if k != longest)
            if longest == q["answer"] and size[longest] > 1.35 * rest and size[longest] > 30:
                problems.append(f"{q['id']}: the key is much longer than every other choice")
    print("\n".join(problems) or "clean")
    print(f"{len(qs)} questions, {len(problems)} problem(s)")
    sys.exit(1 if problems else 0)


# ---------- maintainer commands ----------

def cmd_prep(a):
    main = live()
    added, skip, removed = {}, set(), set()
    for name, ref in PRS.items():
        if subprocess.run(["git", "-C", str(ROOT), "rev-parse", "-q", "--verify", ref], capture_output=True).returncode:
            print(f"PR {name}: branch {ref} not found, skipped")
            continue
        base = subprocess.run(["git", "-C", str(ROOT), "merge-base", "origin/main", ref], capture_output=True, text=True, check=True).stdout.strip()
        read = lambda r: {q["id"]: q for q in json.loads(subprocess.run(
            ["git", "-C", str(ROOT), "show", f"{r}:www/data/questions.json"], capture_output=True, text=True, check=True).stdout)["questions"]}
        old, new = read(base), read(ref)
        skip |= {i for i in old if i not in new or new[i] != old[i]}
        removed |= set(old) - set(new)
        for i in set(new) - set(old):
            added[f"{i}@{name}"] = {k: v for k, v in new[i].items() if k not in ("explanation", "rationales", "source", "domain")}
        print(f"PR {name}: touches {len([i for i in old if i not in new or new[i] != old[i]])} live questions, adds {len(set(new) - set(old))}")
    save(CACHE / "prs.json", {"skip": sorted(skip), "removed": sorted(removed), "added": list(added.values())}, indent=None)

    sim, by = {}, defaultdict(list)
    for q in list(main.values()) + list(added.values()):
        if q["id"] not in skip or q["id"] not in main:
            by[q["topic"]].append(q)
    for group in by.values():
        vec, limit = vectors(group), threshold(group[0]["section"])
        near = defaultdict(list)
        for i in range(len(group)):
            for j in range(i + 1, len(group)):
                s = cosine(vec[i], vec[j])
                if s >= limit:
                    near[i].append((round(s, 2), group[j]["id"]))
                    near[j].append((round(s, 2), group[i]["id"]))
        sim.update({group[i]["id"]: sorted(v, reverse=True)[:3] for i, v in near.items()})
    cross = cross_skill_pairs([q for group in by.values() for q in group])
    for score, one, two in sorted(cross, reverse=True):
        sim.setdefault(one, []).append((score, two))
        sim.setdefault(two, []).append((score, one))
    print(f"{len(cross)} close pairs across skills")
    save(CACHE / "similar.json", sim, indent=None)

    FLY.mkdir(parents=True, exist_ok=True)
    busy, used = set(), Counter()
    for f in FLY.glob("*.batch.json"):
        b = load(f)
        busy |= set(b["ids"])
        used[b["topic"]] = max(used[b["topic"]], int(b["batch"].rsplit("-", 1)[1]))
    for f in LEDGER.glob("*.json"):
        d = load(f)
        used[d["topic"]] = max([used[d["topic"]]] + [int(n) for n in d.get("batches", [])])
    done, names = audited_ids(), []
    for topic in SKILLS:
        left = [q for q in main.values() if q["topic"] == topic and q["id"] not in skip | done | busy]
        left.sort(key=lambda q: (q["tier"] != "core", -q["difficulty"] if q["tier"] != "core" else 0, q["id"]))
        if not left:
            continue
        count = max(1, round(len(left) / a.size))
        for i in range(count):
            ids = [q["id"] for q in left[len(left) * i // count: len(left) * (i + 1) // count]]
            name = f"{topic}-{used[topic] + i + 1:02d}"
            save(FLY / f"{name}.batch.json", {"batch": name, "topic": topic, "ids": ids}, indent=None)
            names.append((i, name, len(ids)))
    names.sort()
    print(f"{len(names)} batches, {sum(n for _, _, n in names)} questions, {len(skip)} skipped for open PRs")


def cmd_again(a):
    """Batches for a second look at audited questions, one skill and one level each. Skips what an open PR changes."""
    skip = set(pr_data()["skip"]) | looked_at_again() | {i for f in FLY.glob("*.batch.json") for i in load(f)["ids"]}
    done, names, levels = audited_ids(), [], {int(x) for x in a.level.split(",")}
    for topic in a.topics.split(","):
        left = sorted(i for i, q in live().items() if q["topic"] == topic and q["difficulty"] in levels and i in done - skip
                      and (not a.rationales or q.get("choices")))
        used = [int(f.name.split(".")[0].rsplit("-", 1)[1]) for f in FLY.glob(f"{topic}-[0-9]*.batch.json")] + [
            int(n) for n in ledger(topic).get("batches", [])] + [99]
        count = max(1, round(len(left) / a.size)) if left else 0
        for i in range(count):
            name = f"{topic}-{max(used) + i + 1}"
            ids = left[len(left) * i // count: len(left) * (i + 1) // count]
            save(FLY / f"{name}.batch.json", {"batch": name, "topic": topic, "again": True, "ids": ids, **({"kind": "rationales"} if a.rationales else {})}, indent=None)
            if a.rationales:
                qs = live()
                save(stored(name, "trim", ".answers"), {n: {"answer": qs[i]["answer"], "difficulty": qs[i]["difficulty"]} for n, i in enumerate(ids, 1)})
            names.append(name)
    print(json.dumps(names))


def cmd_weakbatches(a):
    """Repair batches from {id: what gave the key away}; the key is known, so the first "answers" are filled in."""
    tells, qs, names = read_json(a.file), live(), []
    busy = {i for f in FLY.glob("*.batch.json") for i in load(f)["ids"]} | set(pr_data()["skip"])
    if a.findings:  # what reviewers reported, skills mixed
        left = [i for i in tells if i in qs and i not in busy]
        for k in range(max(1, round(len(left) / a.size)) if left else 0):
            n = max(1, round(len(left) / a.size))
            ids, name = left[len(left) * k // n: len(left) * (k + 1) // n], f"{a.findings}-{k + 1:02d}"
            save(FLY / f"{name}.batch.json", {"batch": name, "topic": "mixed", "kind": "findings", "ids": ids, "tells": {n: tells[i] for n, i in enumerate(ids, 1)}}, indent=None)
            save(stored(name, "trim", ".answers"), {n: {"answer": qs[i]["answer"], "difficulty": qs[i]["difficulty"]} for n, i in enumerate(ids, 1)})
            names.append(name)
        print(f"{len(tells) - len(left)} left out (busy or gone)", json.dumps(names))
        return
    for topic in SKILLS:
        left = sorted(i for i in tells if i in qs and qs[i]["topic"] == topic and i not in busy)
        used = [int(f.name.split(".")[0].rsplit("-", 1)[1]) for f in FLY.glob(f"{topic}-[0-9]*.batch.json")] + [
            int(n) for n in ledger(topic).get("batches", [])] + [199]
        count = max(1, round(len(left) / a.size)) if left else 0
        for k in range(count):
            ids, name = left[len(left) * k // count: len(left) * (k + 1) // count], f"{topic}-{max(used) + k + 1}"
            save(FLY / f"{name}.batch.json", {"batch": name, "topic": topic, "again": True, "kind": "choices", "ids": ids,
                                              "tells": {n: tells[i] for n, i in enumerate(ids, 1)}}, indent=None)
            save(stored(name, "trim", ".answers"), {n: {"answer": qs[i]["answer"], "difficulty": qs[i]["difficulty"]} for n, i in enumerate(ids, 1)})
            names.append(name)
    print(json.dumps(names))


def outcome(batch):
    """Final result per question, or None while a role is still missing."""
    trim, conf = load(stored(batch, "trim")), load(stored(batch, "confirm"))
    if not trim:
        return None
    group = claims(batch)
    if group and not conf:
        return None
    first, second = ratings(batch, "trim"), ratings(batch, "confirm")
    decisions = {d["n"]: d for d in (conf or {"decisions": []})["decisions"]}
    if any(d["decision"] == "amend" for d in decisions.values()) and not stored(batch, "recheck").exists():
        return None
    third = {d["n"]: d for d in load(stored(batch, "recheck"), {"decisions": []})["decisions"]}
    out, qs = {}, live()
    for n, qid in enumerate(batch_ids(batch), 1):
        q, c = qs[qid], group.get(n)
        r = {"verdict": "keep"}
        if c and c["verdict"] != "rate":
            d = decisions[n]
            if d["decision"] == "apply":
                r = {"verdict": c["verdict"], "flags": c["flags"], "why": c["reason"]}
                if c["verdict"] == "fix":
                    r["patch"] = c["patch"]
                if c.get("dup_of"):
                    r["dup_of"] = c["dup_of"]
            elif d["decision"] == "amend" and third[n]["decision"] == "apply":
                r = {"verdict": "cut" if d.get("cut") else "fix", "flags": c["flags"], "why": d["why"]}
                if not d.get("cut"):
                    r["patch"] = d["patch"]
                elif c.get("dup_of"):
                    r["dup_of"] = c["dup_of"]
        if r["verdict"] != "cut" and n in second:
            old, pair = q["difficulty"], (first[n], second[n])
            # Solvers find nearly everything easy, so two higher ratings move a label but lower ones never do by
            # themselves: they are recorded, and the calibration step compares those questions within the skill.
            if min(pair) > old:
                r["relabel"] = [old, min(pair)]
            elif first[n] != old:
                r["rated"] = [old, *pair]
        out[qid] = r
    return out


def cmd_status(a):
    total, done = Counter(), Counter()
    for f in sorted(FLY.glob("*.batch.json")):
        b = load(f)["batch"]
        stage = "applied-ready" if outcome(b) is not None else next((r for r in ("recheck", "confirm", "trim") if stored(b, r).exists()), "waiting")
        total[stage] += 1
        if a.verbose:
            print(b, stage)
    print("in flight:", dict(total), "| audited ids:", len(audited_ids()))


def cmd_apply(a):
    ready = {}
    for f in sorted(FLY.glob("*.batch.json")):
        b = load(f)
        res = outcome(b["batch"])
        if res is not None and stored(b["batch"], "trim").exists():
            ready[b["batch"]] = (b, res)
    if not ready:
        print("nothing ready")
        return
    qs, gone, changes = live(), set(), {}
    order = sorted(((qid, r) for _, res in ready.values() for qid, r in res.items() if r["verdict"] == "cut"),
                   key=lambda x: bool({"near-duplicate", "template"} & set(x[1]["flags"])))
    for qid, r in order:
        only_dup = set(r["flags"]) <= {"near-duplicate", "template"}
        if only_dup and r.get("dup_of"):
            alive = [o for o in r["dup_of"] if o in qs and o not in gone]  # an unmerged PR's question doesn't count
            if len(alive) < (1 if "near-duplicate" in r["flags"] else 2):
                r.update(verdict="keep", note="its duplicate was cut instead")
                continue
        elif {"near-duplicate", "template"} & set(r["flags"]) and r.get("dup_of") and not any(o in qs and o not in gone for o in r["dup_of"]):
            r.update(verdict="keep", note="its only copy is in an unmerged pull request")
            print(f"kept {qid}: no copy of it is live. Its other flags ({', '.join(r['flags'])}) may still need a repair")
            continue
        gone.add(qid)
    tally, books = Counter(), {}
    book = lambda topic: books.setdefault(topic, ledger(topic))  # a batch may mix skills, or look again at audited questions
    for batch, (b, res) in ready.items():
        trim = load(stored(batch, "trim"))
        if b["topic"] in SKILLS:
            book(b["topic"]).setdefault("batches", []).append(batch.rsplit("-", 1)[1])
        for qid, r in res.items():
            led = book(qs[qid]["topic"])
            keeps = led["keep"].setdefault(a.night, [])
            tally["audited"] += 1
            if b.get("again"):
                led.setdefault("again", {}).setdefault(a.night, []).append(qid)
            if "rated" in r:
                led.setdefault("ratings", {})[qid] = r.pop("rated")
                tally["close call on difficulty"] += 1
            if r["verdict"] == "keep" and "relabel" not in r:
                if qid not in led["changed"] and not any(qid in ids for ids in led["keep"].values()):
                    keeps.append(qid)
                tally["keep"] += 1
                continue
            entry = dict(r, night=a.night)
            if r["verdict"] == "keep":
                entry["verdict"] = "relabel"
            if "patch" in r and "answer" in r["patch"]:
                entry["old_answer"] = qs[qid]["answer"]
            for ids in led["keep"].values():
                if qid in ids:
                    ids.remove(qid)
            earlier = led["changed"].get(qid)
            if earlier and entry["verdict"] != "cut":  # a second look adds to the first, so the ledger can rebuild both
                if earlier.get("patch"):
                    entry["patch"] = {**earlier["patch"], **entry.get("patch", {})}
                    entry["verdict"] = "fix"
                    entry["flags"] = sorted(set(earlier.get("flags", [])) | set(entry.get("flags", [])))
                    entry["why"] = " / ".join(x for x in (earlier.get("why"), entry.get("why")) if x)
                if earlier.get("relabel"):
                    entry["relabel"] = [earlier["relabel"][0], entry.get("relabel", earlier["relabel"])[1]]
            led["changed"][qid] = entry
            changes[qid] = dict(r, night=a.night, verdict=entry["verdict"]) if earlier else entry
            tally[entry["verdict"]] += 1
            if "relabel" in r and entry["verdict"] != "relabel":
                tally["relabel (with fix)"] += 1
        if trim.get("notes"):
            book(b["topic"] if b["topic"] in SKILLS else "mixed")["notes"].append({"night": a.night, "batch": batch, "text": trim["notes"]})
        for f in FLY.glob(f"{batch}.*json"):
            f.unlink()
    for topic, led in books.items():
        save(LEDGER / f"{topic}.json", led)
    cut = defaultdict(list)
    for f in source_files():
        text = f.read_text(encoding="utf-8")
        data = json.loads(text)
        style, new, dirty = style_of(text, data), [], False
        for q in data["questions"]:
            c = changes.get(q["id"])
            if c and c["verdict"] == "cut":
                cut[q["topic"]].append(dict(q, reject_reason=f"[{', '.join(c['flags'])}] {c['why']}"))
                dirty = True
                continue
            if c:
                if "patch" in c:
                    q = patched(q, c["patch"])
                if "relabel" in c:
                    q["difficulty"] = c["relabel"][1]
                dirty = True
            new.append(q)
        if dirty:
            data["questions"] = new
            tmp = f.with_name(f.name + ".tmp")
            tmp.write_text(json.dumps(data, indent=style[0], ensure_ascii=style[1]) + style[2], encoding="utf-8")
            tmp.replace(f)
    for topic, items in cut.items():
        p = BANK / "rejected" / f"{topic}-{a.night}-cut.json"
        d = load(p, {"questions": []})
        d["questions"] += items
        save(p, d)
    print(f"applied {len(ready)} batches: {dict(tally)}")
    print("wrong keys:", [(i, c.get("old_answer"), c["patch"].get("answer")) for i, c in changes.items() if c.get("patch", {}).get("answer")])


def cmd_accept(a):
    tally = Counter()
    for p in sorted((BANK / "incoming").glob("*.json")):
        stem = p.stem
        qs = incoming(stem)
        # reading questions need two checkers, because a second defensible answer is the risk; maths needs one
        roles = ["check1", "check2"] if any(q["section"] == "rw" for q in qs) else ["check1"]
        done = [load(stored(stem, r)) for r in roles]
        if not all(done):
            continue
        said = [{d["n"]: d for d in c["decisions"]} for c in done]
        rated = [ratings(stem, r) for r in roles]
        good, bad = [], []
        for n, q in enumerate(qs, 1):
            fails = [d[n]["why"] for d in said if d[n]["decision"] == "reject"]
            for d in said:
                if d[n]["decision"] == "fix" and not fails:
                    q = patched(q, d[n]["patch"])
            levels = [r[n] for r in rated]
            level = sorted([q["difficulty"], *levels])[1] if len(levels) == 2 else levels[0]
            if fails:
                bad.append(dict(q, reject_reason=" / ".join(fails)))
                tally["rejected"] += 1
                continue
            if level != q["difficulty"]:
                tally["relabelled"] += 1
                q["difficulty"] = level
            good.append(q)
            tally["accepted"] += 1
        if good:
            save(BANK / "verified" / f"{stem}.json", {"questions": good})
        if bad:
            save(BANK / "rejected" / f"{stem}.json", {"questions": bad})
        p.unlink()
        for f in FLY.glob(f"{stem}.check*.json"):
            f.unlink()
    print(dict(tally))


def cmd_sweeps(a):
    """content/audit/sweeps/<skill>.json -> <skill>-9x batches whose claims wait for the confirm role."""
    qs, made, claims_ = live(), 0, 0
    waiting = {i for f in FLY.glob("*.batch.json") for i in load(f)["ids"]}
    for topic in SKILLS:
        p = AUDIT / "sweeps" / f"{topic}.json"
        d = load(p)
        if not d or d.get("done"):
            continue
        items, ids = [], []
        cutting = {i for g in d["groups"] for i in g["cut"]}
        for g in d["groups"]:
            stay = [i for i in g["keep"] if i in qs and i not in cutting]
            for i in g["cut"]:
                if i in qs and i not in ids and i not in waiting and i not in stay and stay:
                    ids.append(i)
                    items.append({"n": len(ids), "verdict": "cut", "flags": ["template" if len(stay) > 1 and qs[i]["section"] == "math" else "near-duplicate"],
                                  "reason": f"{g['what']} {g['why']}", "dup_of": stay[:4]})
        used = [int(f.name.split(".")[0].rsplit("-", 1)[1]) for f in FLY.glob(f"{topic}-9?.batch.json")] + [
            int(n) for n in ledger(topic).get("batches", []) if int(n) >= 90]
        for k in range(0, len(items), 20):
            part = [dict(x, n=n) for n, x in enumerate(items[k:k + 20], 1)]
            name = f"{topic}-{max(used + [89]) + 1 + k // 20}"
            save(FLY / f"{name}.batch.json", {"batch": name, "topic": topic, "ids": ids[k:k + 20]}, indent=None)
            save(stored(name, "trim", ".answers"), {x["n"]: {"answer": qs[i]["answer"], "difficulty": qs[i]["difficulty"]} for x, i in zip(part, ids[k:k + 20])})
            save(stored(name, "trim"), {"batch": name, "keep": [], "items": part, "notes": ""})
            made, claims_ = made + 1, claims_ + len(part)
        save(p, dict(d, done=True))
    print(f"{made} batches with {claims_} suggested cuts wait for a confirmer")


def cmd_facts(a):
    """Every fix flagged factual-error that has no "source" note in the ledger yet, with the text before and after."""
    out, qs = [], live()
    for t in SKILLS:
        for i, c in ledger(t)["changed"].items():
            if i in qs and c["verdict"] == "fix" and {"factual-error", "real-person", "unrealistic"} & set(c["flags"]) and not c.get("checked"):
                out.append({"id": i, "why": c["why"], "text_now": qs[i].get("passage") or qs[i]["prompt"],
                            "changes": {k: v for k, v in c["patch"].items() if k in ("passage", "prompt", "explanation") or k.startswith("choices")}})
    save(a.file, out)
    print(len(out), "unchecked factual corrections")


def cmd_levels(a):
    """For the calibration: hard-labelled questions two blind raters put lower, and some they agreed on, in one numbered list."""
    qs, led = live(), ledger(a.topic)
    close = {i: r for i, r in led.get("ratings", {}).items() if i in qs and qs[i]["difficulty"] == r[0]}
    down = [i for i, r in close.items() if max(r[1:]) < r[0]]
    agreed = [i for i, q in qs.items() if q["topic"] == a.topic and q["difficulty"] == 3 and i not in close][:8]
    print(f"{SKILLS[a.topic]['name']}. A: labelled one level higher than both blind raters put them ({len(down)}). B: labelled hard, not disputed ({len(agreed)}).\n")
    for name, ids in (("A", down), ("B", agreed)):
        for i in ids:
            q = qs[i]
            choices = " | ".join(f"{'*' if k == q['answer'] else ''}{v}" for k, v in (q.get("choices") or {}).items()) or f"types {q['answer']}"
            print(f"[{name}] {i} now {q['difficulty']}" + (f", raters {close[i][1]} and {close[i][2]}" if name == "A" else "") +
                  f"\n{' '.join((q.get('passage') or '').split())} {q['prompt']}\n{choices}\n")


def tally_skills():
    """skill -> Counter of ("live"|"all", difficulty); "all" is the bank once the open PRs are merged too."""
    prs = pr_data()
    removed, rows = set(prs["removed"]), defaultdict(Counter)
    for q in live().values():
        rows[q["topic"]][("live", q["difficulty"])] += 1
        if q["id"] not in removed:
            rows[q["topic"]][("all", q["difficulty"])] += 1
    for q in prs["added"]:
        rows[q["topic"]][("all", q["difficulty"])] += 1
    return rows


def cmd_jobs(a):
    """Replacement jobs: skills with cuts to replace, or short of their share, while the whole bank stays under the limit."""
    rows, jobs = tally_skills(), []
    plans = [b for f in (AUDIT / "plans").glob("*.json") for b in load(f).get("blueprints", [])]
    planned = {b.get("replaces") for b in plans}
    gone = {q["id"] for f in (BANK / "rejected").glob("*.json") for q in load(f)["questions"]}
    here = live()
    waiting = [b for b in plans if b.get("review", {}).get("ok") and b["id"] not in gone and b["id"] not in here]
    size = sum(rows[t][("all", d)] for t in SKILLS for d in (1, 2, 3)) + len(waiting)
    needs = []
    for t in SKILLS:
        have = {d: rows[t][("all", d)] + sum(b["id"].startswith(f"b-{t}-") and b["difficulty"] == d for b in waiting) for d in (1, 2, 3)}
        cuts = [i for i, c in ledger(t)["changed"].items() if c["verdict"] == "cut" and i not in planned]
        room = a.share - sum(have.values())
        if room > 0 and (cuts or room > a.share * 0.05) and (not a.only or t in a.only.split(",")):
            needs.append((room, t, have))
    left = a.limit - size
    for room, t, have in sorted(needs, reverse=True):
        n = min(room, a.most, left)
        if n < 2:
            continue
        left -= n
        mix, total = Counter(), sum(have.values()) + n
        for _ in range(n):  # fill whichever level is furthest below its share of the finished skill
            open_ = [d for d in (3, 2, 1) if mix[d] < max(1, math.ceil(MOST[d] * n))]
            d = max(open_, key=lambda d: MIX[d] * total - have[d])
            have[d] += 1
            mix[d] += 1
        used = [int(i.rsplit("-", 1)[1]) for i in [b["id"] for b in plans] + list(gone) + list(here) if i.startswith(f"b-{t}-")]
        names = {1: "easy", 2: "medium", 3: "hard"}
        jobs.append({"topic": t, "count": n, "first": f"b-{t}-{max([1000] + [u for u in used if u > 1000]) + 1}", "part": a.part,
                     "mix": ", ".join(f"{mix[d]} {names[d]} (level {d})" for d in (3, 2, 1) if mix[d])})
    print(json.dumps({"night": a.night, "jobs": jobs}))
    print(f"{sum(j['count'] for j in jobs)} new questions in {len(jobs)} skills; the bank with open PRs would hold {size + sum(j['count'] for j in jobs)}", file=sys.stderr)


def cmd_counts(a):
    rows = tally_skills()
    print(f"{'skill':28} live d1/d2/d3 total | with open PRs d1/d2/d3 total")
    grand = Counter()
    for t in SKILLS:
        c = rows[t]
        l, w = [c[("live", d)] for d in (1, 2, 3)], [c[("all", d)] for d in (1, 2, 3)]
        grand["live"] += sum(l)
        grand["all"] += sum(w)
        print(f"{t:28} {l[0]:4} {l[1]:4} {l[2]:4} {sum(l):5} | {w[0]:4} {w[1]:4} {w[2]:4} {sum(w):5}")
    print(dict(grand))


REASONS = [("wrong-key", "wrong key"), ("no-answer", "no right answer"), ("two-answers", "two defensible answers"),
           ("ambiguous", "ambiguous"), ("factual-error", "factual error"), ("unrealistic", "impossible numbers or situation"),
           ("real-person", "invented claim about a real person"), ("out-of-scope", "not on the exam"), ("not-sat-style", "contest puzzle or drill, not the exam's style"),
           ("published", "follows a published problem"), ("giveaway", "answer given away"), ("near-duplicate", "repeats another question"),
           ("template", "third or later copy of a template"), ("weak-distractors", "wrong choices nobody would pick"),
           ("wrong-explanation", "wrong explanation"), ("thin-explanation", "thin explanation"), ("wrong-skill", "filed under the wrong skill"),
           ("language", "language"), ("format", "format")]


def cmd_report(a):
    """--full: every change with its reason. Otherwise the compact lists for the pull request description."""
    nights = a.night.split(",")
    night = lambda t: {i: c for i, c in ledger(t)["changed"].items() if c["night"] in nights}
    short = lambda i, t: i.replace(f"b-{t}-", "").replace(f"{t}-", "") if t in i else i  # GitHub caps a description at 65,536 characters
    main = lambda c: next((k for k, _ in REASONS if k in c["flags"]), "format")
    books = {t: night(t) for t in SKILLS}
    audited = sum(sum(len(ledger(t)["keep"].get(n, [])) for n in nights) + len(books[t]) for t in SKILLS)
    again = sum(len(ledger(t).get("again", {}).get(n, [])) for t in SKILLS for n in nights)
    of = lambda verdict: {t: {i: c for i, c in b.items() if c["verdict"] == verdict} for t, b in books.items()}
    cut, fixed = of("cut"), of("fix")
    relabel = {t: {i: c["relabel"] for i, c in b.items() if "relabel" in c and c["relabel"][0] != c["relabel"][1]} for t, b in books.items()}
    keys = [(i, c) for t in SKILLS for i, c in fixed[t].items() if c["patch"].get("answer", c.get("old_answer")) != c.get("old_answer")]
    plans = {b["id"]: b for n in nights for f in (AUDIT / "plans").glob(f"*-{n}*.json") for b in load(f)["blueprints"]}
    added = defaultdict(list)
    for f in sorted(f for n in nights for f in (BANK / "verified").glob(f"*-{n}*.json")):
        for q in load(f)["questions"]:
            added[q["topic"]].append((q, plans.get(q["id"], {})))
    size = lambda d: sum(map(len, d.values()))
    print(f"Audited {audited}{f' and looked at {again} of them again' if again else ''}. Wrong keys fixed {len(keys)}. Cut {size(cut)}. Fixed {size(fixed)}. Relabelled {size(relabel)}. Added {size(added)}.\n")

    def block(title, n, lines):
        if n:
            print(f"<details><summary>{title}: {n}</summary>\n\n" + "\n".join(lines) + "\n\n</details>\n")

    if a.full:
        for name, group in (("Cut", cut), ("Fixed", fixed)):
            print(f"## {name}\n")
            for t in SKILLS:
                if group[t]:
                    print(f"### {SKILLS[t]['name']}\n")
                    for i, c in group[t].items():
                        extra = f" Stays: {', '.join(c['dup_of'])}." if c.get("dup_of") else f" Changed: {', '.join(c['patch'])}." if "patch" in c else ""
                        print(f"- `{i}` ({', '.join(c['flags'])}): {c['why']}{extra}")
                    print()
        return
    print("In the lists, IDs leave out the skill: under Transitions, 0012 is `b-transitions-0012` and c-012 is `c-transitions-012`.\n")
    print("**Wrong keys fixed**\n\n" + ("\n".join(f"- `{i}`: {c['old_answer']} → {c['patch']['answer']}. {c['why']}" for i, c in keys) or "None found.") + "\n")
    lines = []
    for t in SKILLS:
        if cut[t]:
            lines.append(f"**{SKILLS[t]['name']}** ({len(cut[t])})")
            for k, words in REASONS:
                rows = [short(i, t) + (f" (stays: {short(c['dup_of'][0], t)})" if c.get("dup_of") else "") for i, c in cut[t].items() if main(c) == k]
                if rows:
                    lines.append(f"- {words}: {', '.join(rows)}")
            lines.append("")
    block("Questions cut, with reasons", size(cut), lines)
    block("Questions added", size(added), [f"**{SKILLS[t]['name']}** ({len(rows)}): " + ", ".join(
        f"{short(q['id'], t)} level {q['difficulty']}" + (f" (for {short(b['replaces'], t)})" if b.get("replaces") else "") for q, b in rows) + "\n" for t, rows in added.items()])
    lines = []
    for t in SKILLS:
        moves = defaultdict(list)
        for i, (x, y) in relabel[t].items():
            moves[f"{x}→{y}"].append(short(i, t))
        if moves:
            lines.append(f"- {SKILLS[t]['name']}: " + "; ".join(f"{m} {', '.join(v)}" for m, v in moves.items()))
    block("Difficulty relabels", size(relabel), lines)
    why = Counter(k for t in SKILLS for c in fixed[t].values() for k in c["flags"])
    names = dict(REASONS)
    print("**What was fixed** (a question can count twice): " + ", ".join(f"{names[k]} {n}" for k, n in why.most_common()) + ".\n")


def main():
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)  # so "| head" ends quietly
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="cmd", required=True)
    for name, fn in (("show", cmd_show), ("answer", cmd_answer), ("reveal", cmd_reveal), ("submit", cmd_submit)):
        x = s.add_parser(name)
        x.add_argument("batch")
        x.add_argument("role", choices=["trim", "confirm", "recheck", "check1", "check2"])
        if name == "submit":
            x.add_argument("file", nargs="?")
        x.set_defaults(fn=fn)
    x = s.add_parser("inventory"); x.add_argument("topic", choices=list(SKILLS)); x.add_argument("--chars", type=int, default=150); x.set_defaults(fn=cmd_inventory)
    x = s.add_parser("text"); x.add_argument("ids", nargs="+"); x.set_defaults(fn=cmd_text)
    x = s.add_parser("findings"); x.add_argument("topic", choices=list(SKILLS)); x.set_defaults(fn=cmd_findings)
    x = s.add_parser("lint"); x.add_argument("file"); x.set_defaults(fn=cmd_lint)
    x = s.add_parser("prep"); x.add_argument("--size", type=int, default=25); x.set_defaults(fn=cmd_prep)
    x = s.add_parser("status"); x.add_argument("-v", "--verbose", action="store_true"); x.set_defaults(fn=cmd_status)
    x = s.add_parser("apply"); x.add_argument("--night", required=True); x.set_defaults(fn=cmd_apply)
    x = s.add_parser("accept"); x.set_defaults(fn=cmd_accept)
    x = s.add_parser("counts"); x.set_defaults(fn=cmd_counts)
    x = s.add_parser("sweeps"); x.set_defaults(fn=cmd_sweeps)
    x = s.add_parser("facts"); x.add_argument("file"); x.set_defaults(fn=cmd_facts)
    x = s.add_parser("levels"); x.add_argument("topic", choices=list(SKILLS)); x.set_defaults(fn=cmd_levels)
    x = s.add_parser("jobs"); x.add_argument("--night", required=True); x.add_argument("--part", default=""); x.set_defaults(fn=cmd_jobs)
    x.add_argument("--share", type=int, default=218, help="most questions a skill may hold, open PRs included (7,200 / 33)")
    x.add_argument("--most", type=int, default=12, help="most new questions per skill in one round")
    x.add_argument("--limit", type=int, default=7200, help="most questions in the whole bank, open PRs included")
    x.add_argument("--only", default="", help="comma-separated skills")
    x = s.add_parser("weak"); x.add_argument("batch"); x.add_argument("--left", action="store_true"); x.set_defaults(fn=cmd_weak)
    x = s.add_parser("choices"); x.add_argument("batch"); x.set_defaults(fn=cmd_choices)
    x = s.add_parser("guess"); x.add_argument("batch"); x.set_defaults(fn=cmd_guess)
    x = s.add_parser("cover"); x.add_argument("--night", required=True); x.add_argument("--new", action="store_true"); x.add_argument("--size", type=int, default=40)
    x.add_argument("--topics", default="text-structure-purpose,cross-text,central-ideas,evidence-textual,evidence-quantitative,inferences"); x.set_defaults(fn=cmd_cover)
    x = s.add_parser("covered"); x.add_argument("--weak"); x.set_defaults(fn=cmd_covered)
    x = s.add_parser("weakbatches"); x.add_argument("file"); x.add_argument("--size", type=int, default=15); x.add_argument("--findings"); x.set_defaults(fn=cmd_weakbatches)
    x = s.add_parser("again"); x.add_argument("--level", required=True); x.add_argument("--rationales", action="store_true"); x.add_argument("--topics", required=True)
    x.add_argument("--size", type=int, default=25); x.set_defaults(fn=cmd_again)
    x = s.add_parser("report"); x.add_argument("--night", required=True); x.add_argument("--full", action="store_true"); x.set_defaults(fn=cmd_report)
    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
