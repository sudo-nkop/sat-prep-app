#!/usr/bin/env python3
"""Validate www/data/questions.json.

The app shuffles answer choices, so an explanation must never name a choice by
a bare letter ("B is correct"). Write [[B]] instead: the app swaps in the letter
the student actually sees. This script fails on bare letters, on tokens that
point at a missing choice, and on answer keys that aren't one of the choices.

Run: python3 scripts/check_questions.py
"""
import json
import re
import sys
from pathlib import Path

BANK = Path(__file__).resolve().parent.parent / "www" / "data" / "questions.json"

# Explanations where A–D are names from the problem itself (events, meals,
# the circumference C), not answer choices.
NOT_CHOICE_LETTERS = {
    "m-geom-010", "m-geom-034", "m-ps-025", "m-stat-009", "m-stat-026", "pdf-75e07a4d",
}

TOKEN = re.compile(r"\[\[([A-Z])\]\]")
MATH = re.compile(r"\$[^$]*\$")
BARE_LETTER = re.compile(
    r"(?<![\w'’])[BCD](?![\w'’])"                                  # B, C, D on their own
    r"|\(A\)"                                                      # (A)
    r"|(?:[Cc]hoice|[Oo]ption|[Oo]nly|Test|For)\s+A\b"             # Choice A, Only A
    r"|(?<![\w'’])A(?=\s*(?:,|;|:|\)|/|\.(?:\s|$)|$|\s+(?:and|or|is|are|was|also)\b))"
)


def main() -> int:
    questions = json.loads(BANK.read_text(encoding="utf-8"))["questions"]
    errors = []
    seen = set()
    for q in questions:
        qid = q.get("id", "<no id>")
        if qid in seen:
            errors.append(f"{qid}: duplicate id")
        seen.add(qid)
        choices = q.get("choices")
        if q.get("type") == "free-response" or not choices:
            continue
        if q.get("answer") not in choices:
            errors.append(f"{qid}: answer {q.get('answer')!r} is not one of the choices")
        expl = q.get("explanation", "")
        for letter in TOKEN.findall(expl):
            if letter not in choices:
                errors.append(f"{qid}: explanation cites [[{letter}]] but there is no choice {letter}")
        if qid in NOT_CHOICE_LETTERS:
            continue
        prose = TOKEN.sub("", MATH.sub("", expl))
        m = BARE_LETTER.search(prose)
        if m:
            ctx = prose[max(0, m.start() - 30):m.end() + 30].replace("\n", " ")
            errors.append(f"{qid}: bare choice letter in explanation (use [[X]]): …{ctx}…")
    for e in errors:
        print(e)
    print(f"{len(questions)} questions checked, {len(errors)} problem(s)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
