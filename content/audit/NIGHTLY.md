# Nightly question-bank work

The log for the nightly window (2:00 to 12:00, America/Asuncion). Newest night first. Start here after a restart.

## How to continue

1. `git fetch origin main claude/vigilant-tesla-0a1iqi claude/vigilant-goodall-vlew9r`, then merge `origin/main` into
   `claude/sat-bank-nightly` (or restart the branch from main if its pull request was merged).
2. `python3 content/audit/tools/nightly.py prep` writes batches for every live question that isn't in the ledger and isn't
   changed or removed by an open pull request. It is safe to run again: finished questions are skipped.
3. Trim, confirm and recheck each batch (`content/audit/RUBRIC.md`), then `nightly.py apply --night <MMDD>`.
4. Plan, review, build and check replacements (`content/audit/BUILDING.md`), then `nightly.py accept`.
5. `python3 scripts/build_bank.py && python3 scripts/check_questions.py`, bump `CACHE`, update this file, commit, push.

`content/audit/ledger/<skill>.json` holds the verdict on every audited question, with the reason and the exact patch for
each change. `content/audit/inflight/` and `.cache/` are scratch and aren't committed.

## Needs the owner

- **Pull requests 121 and 122 use the same ID for 113 different questions** (for example `b-agreement-0232`). If both are
  merged, `build_bank.py` keeps one of each pair and silently drops the other. Whichever is merged second needs new IDs
  for its 113 first. The two together bring the bank to 7,395 questions, over the limit of about 7,200.
- The exam scope in `RUBRIC.md` comes from general knowledge of the test. College Board's framework document couldn't be
  read from this environment, because its network settings block `satsuite.collegeboard.org`.

## Night of 27 December 2026

In progress.
