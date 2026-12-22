#!/usr/bin/env python3
"""Validate a question bank file (default: www/data/questions.json).

The app shuffles answer choices, so an explanation must never name a choice by
a bare letter ("B is correct"). Write [[B]] instead, or better, quote the
choice text. This script fails on bare letters, on tokens that point at a
missing choice, and on answer keys that aren't one of the choices.

v2 rules (always on for the shipped bank, or with --strict for any file):
  * topic/domain must come from www/data/skills.json
  * every R&W question shows its passage in `passage` (25-160 words per text)
  * explanations >= 25 words; every wrong choice has a rationale >= 8 words
  * exactly four distinct choices A-D for multiple choice
  * balanced $...$ math delimiters
  * source == "original"

Run: python3 scripts/check_questions.py [path] [--strict] [--stats]
"""
import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BANK = ROOT / "www" / "data" / "questions.json"
SKILLS = ROOT / "www" / "data" / "skills.json"

# Legacy v1 items where A-D are names from the problem (events, the circumference C).
NOT_CHOICE_LETTERS = {"m-geom-010", "m-geom-034", "m-ps-025", "m-stat-009", "m-stat-026", "pdf-75e07a4d"}

TOKEN = re.compile(r"\[\[([A-Z])\]\]")
MATH = re.compile(r"\$[^$]*\$")
BARE_LETTER = re.compile(
    r"(?<![\w'’\\])[BCD](?![\w'’])"                                # B, C, D on their own
    r"|\(A\)"                                                      # (A)
    r"|(?:[Cc]hoice|[Oo]ption|[Oo]nly|Test|For)\s+A\b"             # Choice A, Only A
    r"|(?<![\w'’])A(?=\s*(?:,|;|:|\)|/|\.(?:\s|$)|$|\s+(?:and|or|is|are|was|also)\b))"
)
# A passage must be shown, not summarised.
DESCRIBED = re.compile(
    r"\b(the (passage|text) (describes|discusses|argues|explains)|a passage about|"
    r"the passage above|in the figure above|shown above|the graph above)\b", re.I)
SPR_ALLOWED = re.compile(r"^-?(\d+(\.\d+)?|\.\d+|\d+/\d+)$")


def words(s):
    return len(re.findall(r"[A-Za-z0-9’'$\\-]+", s or ""))


def dollars_balanced(s):
    # \$ inside math is a literal dollar sign; strip it before counting.
    return (s or "").replace("\\$", "").count("$") % 2 == 0


def check(path: Path, strict: bool):
    data = json.loads(path.read_text(encoding="utf-8"))
    questions = data["questions"] if isinstance(data, dict) else data
    tax = json.loads(SKILLS.read_text(encoding="utf-8"))
    skills, domains = tax["skills"], tax["domains"]
    errors, seen = [], set()

    for q in questions:
        qid = q.get("id", "<no id>")
        err = lambda m: errors.append(f"{qid}: {m}")
        if qid in seen:
            err("duplicate id")
        seen.add(qid)
        choices = q.get("choices")
        is_fr = q.get("type") == "free-response" or not choices

        if not is_fr:
            if q.get("answer") not in choices:
                err(f"answer {q.get('answer')!r} is not one of the choices")
            texts = [q.get("explanation", "")] + list((q.get("rationales") or {}).values())
            for t in texts:
                for letter in TOKEN.findall(t):
                    if letter not in choices:
                        err(f"cites [[{letter}]] but there is no choice {letter}")
            if qid not in NOT_CHOICE_LETTERS:
                for t in texts:
                    prose = TOKEN.sub("", MATH.sub("", t))
                    m = BARE_LETTER.search(prose)
                    if m:
                        ctx = prose[max(0, m.start() - 30):m.end() + 30].replace("\n", " ")
                        err(f"bare choice letter (use [[X]] or quote the choice): …{ctx}…")
                        break

        if not strict:
            continue

        # ---------- v2 strict rules ----------
        sec, topic, dom = q.get("section"), q.get("topic"), q.get("domain")
        if sec not in ("rw", "math"):
            err(f"bad section {sec!r}")
        if topic not in skills:
            err(f"topic {topic!r} not in skills.json")
        else:
            if dom != skills[topic]["domain"]:
                err(f"domain {dom!r} should be {skills[topic]['domain']!r} for topic {topic}")
            if domains[skills[topic]["domain"]]["section"] != sec:
                err(f"topic {topic} belongs to the other section")
        if q.get("difficulty") not in (1, 2, 3):
            err("difficulty must be 1, 2 or 3")
        if q.get("source") != "original":
            err('source must be "original"')
        if not (q.get("prompt") or "").strip():
            err("empty prompt")
        expl = q.get("explanation", "")
        if words(expl) < 25:
            err(f"explanation too short ({words(expl)} words, need 25+)")

        for field in ("passage", "prompt", "explanation"):
            if not dollars_balanced(q.get(field)):
                err(f"unbalanced $ in {field}")
        for k, v in (q.get("choices") or {}).items():
            if not dollars_balanced(v):
                err(f"unbalanced $ in choice {k}")
        for k, v in (q.get("rationales") or {}).items():
            if not dollars_balanced(v):
                err(f"unbalanced $ in rationale {k}")

        for field in ("passage", "prompt"):
            m = DESCRIBED.search(q.get(field) or "")
            if m:
                err(f"{field} describes instead of showing: {m.group(0)!r}")

        if sec == "rw":
            passage = q.get("passage") or ""
            if not passage.strip():
                err("R&W question has no passage")
            else:
                parts = re.split(r"(?m)^Text [12]\s*$", passage)
                parts = [p for p in parts if p.strip()] or [passage]
                for p in parts:
                    n = words(re.sub(r"(?m)^\|.*\|\s*$", "", p))  # tables don't count
                    if n < 25 or n > 160:
                        err(f"passage text is {n} words (need 25-160)")
                if topic == "cross-text" and len(parts) < 2:
                    err('cross-text needs "Text 1" and "Text 2" lines')
            if is_fr:
                err("R&W questions must be multiple choice")

        if is_fr:
            if sec != "math":
                continue
            ans = str(q.get("answer", ""))
            for a in [ans] + list(q.get("accept") or []):
                if not SPR_ALLOWED.match(str(a)):
                    err(f"free-response answer {a!r} is not a plain number/fraction")
        else:
            if sorted(choices.keys()) != ["A", "B", "C", "D"]:
                err("multiple choice needs exactly choices A, B, C, D")
            vals = [str(v).strip() for v in choices.values()]
            if len(set(vals)) != len(vals):
                err("duplicate choice text")
            rats = q.get("rationales") or {}
            for letter in choices:
                if letter == q.get("answer"):
                    continue
                if words(rats.get(letter, "")) < 8:
                    err(f"rationale for wrong choice {letter} missing or under 8 words")

    return questions, errors


def stats(questions):
    c = Counter((q.get("section"), q.get("topic")) for q in questions)
    for (s, t), n in sorted(c.items(), key=lambda x: (str(x[0][0]), str(x[0][1]))):
        diffs = Counter(q.get("difficulty") for q in questions if q.get("topic") == t)
        print(f"  {s:5} {t:28} {n:4}   easy {diffs[1]:3}  med {diffs[2]:3}  hard {diffs[3]:3}")
    fr = sum(1 for q in questions if q.get("type") == "free-response")
    print(f"  free-response: {fr}")


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    path = Path(args[0]) if args else BANK
    data = json.loads(path.read_text(encoding="utf-8"))
    version = data.get("version") if isinstance(data, dict) else None
    strict = "--strict" in sys.argv or (path.resolve() == BANK.resolve() and str(version).startswith("2"))
    questions, errors = check(path, strict)
    for e in errors:
        print(e)
    if "--stats" in sys.argv:
        stats(questions)
    print(f"{len(questions)} questions checked ({'strict v2' if strict else 'basic'}), {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
