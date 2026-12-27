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
  for its 113 first. The two together bring the bank to 7,395 questions, over the limit of about 7,200.
- The exam scope in `RUBRIC.md` comes from general knowledge of the test. College Board's framework document couldn't be
  read from this environment, because its network settings block `satsuite.collegeboard.org`.

## Night of 27 December 2026

In progress.
