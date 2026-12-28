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
- Judging choices after reading the text hides the most common flaw. Run the cover-the-text test on every new reading
  question (`nightly.py cover --new`).

## Needs the owner

- **Pull requests 121 and 122 use the same ID for 113 different questions** (for example `b-agreement-0232`). If both are
  merged, `build_bank.py` keeps one of each pair and silently drops the other. Whichever is merged second needs new IDs
  for its 113 first.
- `www/landing.html` says "6,600+ original questions" in three places. This branch has 5,853. With 121 and 122 merged as
  well it is 6,500, or 6,613 once the 113 clashing IDs are renumbered. Change the number unless all of that happens.
- The server test `test_one_address_cannot_push_out_a_slow_upload` failed in 2 of this branch's 26 CI runs and passed in
  the rest, on the same server code as `main`. It depends on timing and needs a look by whoever owns the server.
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

## Night of 28 December 2026

**The main finding: most reading questions could be answered without reading.** Agents saw only the question and the four
choices, with the text hidden, and guessed the key. On the 1,099 main-idea, evidence, inference, structure and cross-text
questions they were right 96% of the time, and a small, quick model was right 82% of the time (chance is 25%). The key was
usually the one careful, balanced choice beside sweeping or odd ones. The first pass missed this because it judged the
choices after reading each text.

What changed because of it:

- `BUILDING.md` has a "Cover the text" section, and `RUBRIC.md` counts such a key as a `giveaway`.
- `nightly.py cover --night <MMDD>` makes test sheets, a quick model answers them (`choices <sheet>`, `guess <sheet>`), and
  `nightly.py covered --weak <file>` prints the hit rate per skill and lists the questions guessed with confidence.
- `nightly.py weakbatches <file>` turns that list into repair batches: one agent rebuilds the wrong choices
  (`weak <batch>`, then `submit <batch> trim`), the quick model guesses again, whatever it still gets with confidence is
  reworked (`weak <batch> --left`), and a second agent solves the new version blind and judges it (`confirm`). The text, the
  question and the right answer stay, so the ID stays.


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

How the night ended: 5,853 live questions (6,678 on `main`), 1,056 cut, 761 fixed, 1,031 relabelled, 230 added. The
last allowance ran out at about 08:30, so the final round of replacements stopped partway. `check_questions.py`,
`content_check.js` (9 of 9) and `practice.js` (103 of 103) all pass on this bank.

Next, in this order:

1. **Check the 83 maths drafts in `content/bank/incoming/`** (14 files, not in the live bank). They follow approved
   blueprints, but no blind checker has seen them and some builders were cut off before their own final check. Fix what
   `nightly.py lint <file>` reports first: five near-copies (`b-linear-inequalities-1015`, `-1017`, `b-linear-systems-1016`,
   `-1022`, `b-nonlinear-functions-1017`) and a missing `domain` in `right-triangles-trig-1227bb`. Then `show <file> check1`
   and `accept`.
2. **Finish reviewing 41 new questions that are already in the bank.** They passed their blind checks but not the separate
   search for look-alikes of known items: `b-boundaries-1001` to `-1011`, `b-evidence-textual-1001` to `-1010`,
   `b-modifiers-1001` to `-1012`, `b-linear-equations-two-var-1011` to `-1016`, `b-lines-angles-triangles-1012` to `-1015`.
   The 31 reading ones also need their real-world facts checked against sources. Of the new questions already reviewed, 6 of
   195 were dropped at the first step, and 3 of 30 passages needed a detail softened at the second.
3. Review the 72 blueprints nobody has read yet (`content/audit/plans/*-1227b.json` for central-ideas, cross-text,
   evidence-quantitative, evaluating-claims, one-variable-data, probability and sample-statistics). Their planners were cut
   off, so treat them as drafts.
4. More replacements for the smallest skills (`nightly.py jobs`). `content/audit/sweeps/` says what each skill is missing.
5. Second pass on the hard reading questions: two defensible answers and wrong choices nobody would pick.
6. Even out the length of the choices in evidence-textual and rhetorical-synthesis, where the key is too often a long one.
