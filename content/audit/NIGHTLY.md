# Nightly question-bank work

The log for the nightly window (2:00 to 12:00, America/Asuncion). Newest night first. Start here after a restart.

## How to continue

1. `git fetch origin main claude/vigilant-tesla-0a1iqi claude/vigilant-goodall-vlew9r`, then merge `origin/main` into
   `claude/sat-bank-nightly` (or restart the branch from main if its pull request was merged).
2. `python3 content/audit/tools/nightly.py prep` writes batches for every live question that isn't in the ledger and isn't
   changed or removed by an open pull request. It is safe to run again: finished questions are skipped.
3. Each batch: a trimmer (`show`, `answer`, `reveal`, `submit` with role `trim`), then a different agent as `confirm`, and a
   third as `recheck` if the confirmer amended anything. `nightly.py apply --night <MMDD>` merges finished batches.
4. `nightly.py jobs --night <MMDD>` says how many replacements each skill needs. Then a planner, a plan reviewer, a builder
   and blind checkers per skill (`content/audit/BUILDING.md`), and `nightly.py accept`.
5. `python3 scripts/build_bank.py && python3 scripts/check_questions.py`, bump `CACHE`, update this file, commit, push.

`content/audit/ledger/<skill>.json` holds the verdict on every audited question, with the reason and the exact patch for
each change. `content/audit/reports/` has the same as readable lists. `content/audit/inflight/` and `.cache/` are scratch
and aren't committed, so a batch that isn't applied yet is simply done again after a restart.

What we learned about running it:

- About 24 agents at a time at high effort works. 80 at once at maximum effort used up a five-hour allowance in 17 minutes
  and lost about 100 half-finished agents.
- Solvers rate almost everything easy. A label moves down only on strong evidence; close calls go to a separate step that
  compares questions within a skill (`nightly.py levels <skill>`).
- A fix must keep the answer. If the numbers have to change, cut the question and give the new version a new ID.
- The first pass finds errors well but misses repeats, because the inventory cuts questions short. Use a full-text sweep of
  each skill for that.
- Fact corrections are often made from memory. `nightly.py facts <file>` lists the ones nobody has checked yet.

## Needs the owner

- **Pull requests 121 and 122 use the same ID for 113 different questions** (for example `b-agreement-0232`). If both are
  merged, `build_bank.py` keeps one of each pair and silently drops the other. Whichever is merged second needs new IDs
  for its 113 first.
- `www/landing.html` says "6,600+ original questions" in three places. This branch alone goes below that; merged together
  with 121 or 122 it may not. Check the count at merge time and change the number if needed.
- The question format has no figures. Every maths sweep names reading a graph as the biggest gap against the real exam.
- The exam scope in `RUBRIC.md` comes from general knowledge of the test. College Board's framework document couldn't be
  read from this environment, because its network settings block `satsuite.collegeboard.org`.

## Rules settled along the way

- **Repeats.** A maths template may appear twice; the third copy goes. In reading and conventions only a retold passage
  counts as a repeat. Sharing a grammar rule, a goal type or a reasoning pattern doesn't.
- **Scope.** Two-draw probability, 1.5 × IQR outliers, contest puzzles and adverb or comparative forms are out.
- **Originality.** Planners who are told which exam forms are missing tend to rebuild official questions from memory.
  A separate skeptic looks for that in every new question, and anything traceable to a known item is removed.
- **Labels.** A hard label drops only if one blind solver put it two levels lower and a comparison inside the skill agrees.

## Night of 27 December 2026

First pass over all 6,307 live questions that pull request 121 doesn't touch: done. Every question was solved blind; every
cut, fix and factual correction was confirmed by a second agent. No wrong key was found. The full list of changes is in
`content/audit/reports/2026-12-27.md`.

What the audit found most:

- **Maths repeats itself.** 912 of 3,549 maths questions were cut (26%), 794 of them because they repeated another
  question. Probability (41%), sample statistics (38%) and linear systems (31%) were worst.
- **Reading has weak wrong choices.** One question in five was repaired (549 of 2,758), and only 3% were cut. Caricatures ("never", "no achievements") that leave the key as the only sensible
  reply, mostly in the core tier.
- **Rationales describe the wrong mistake.** The arithmetic is right (6,150 equations in the explanations were evaluated),
  but the slip described often doesn't lead to the choice it explains.
- **Facts.** 88 texts stated something false. Every correction was checked against a source. Two core passages had a
  stray sentence from another passage in the middle.

Next, in this order:

1. Finish replacing cut questions (`nightly.py jobs`), smallest skills first. `content/audit/sweeps/` says what each
   skill is missing.
2. Second pass on the hard reading questions: two defensible answers and wrong choices nobody would pick.
3. Even out the length of the choices in evidence-textual and rhetorical-synthesis, where the key is too often a long one.
