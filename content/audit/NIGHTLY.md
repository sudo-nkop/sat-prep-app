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
- `www/landing.html` says "6,600+ original questions" in three places. This branch is below that on its own; the pull
  request description gives the total for each way of merging. Change the number if 121 isn't merged too.
- `b-nonlinear-functions-0182` here and `b-percentages-0291` in pull request 122 are the same question. If 122 is merged,
  drop one.
- The app rebuilds the review of a saved test from the current bank, so a removed question disappears from old reviews and a
  repaired one shows its new wrong choices. Saved scores stay.
- The server test `test_one_address_cannot_push_out_a_slow_upload` failed in 2 of this branch's 26 CI runs and passed in
  the rest, on the same server code as `main`. It depends on timing and needs a look by whoever owns the server.
- The question format has no figures. Every maths sweep names reading a graph as the biggest gap against the real exam.
- The exam scope in `RUBRIC.md` comes from general knowledge of the test. College Board's framework document couldn't be
  read from this environment, because its network settings block `satsuite.collegeboard.org`.

## Rules settled along the way

- **Repeats.** A maths template may appear twice; the third copy goes. A copy that exists only in an unmerged pull request
  doesn't count as the one that stays (`apply` enforces this). In reading and conventions only a retold passage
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
- A third agent then hunts for second right answers in every repaired question, because that is the risk of making wrong
  choices sound sensible. It found about one real one per hundred, and small slips in about one in twenty. Those went
  through `weakbatches --findings` and another confirmation.

How often the quick model finds the key without the text, before and after (chance is 25%):

| Skill | Right before | Right after | Right with confidence, before | After |
|---|---|---|---|---|
| Central ideas | 92% | 72% | 67% | 14% |
| Text structure and purpose | 91% | 72% | 55% | 11% |
| Cross-text | 87% | 54% | 60% | 12% |
| Inferences | 79% | 59% | 37% | 8% |
| Evidence, textual | 77% | 54% | 45% | 20% |
| Evidence, quantitative | 66% | 47% | 9% | 2% |
| All six | 82% | 60% | 46% | 11% |

A strong model still gets 89% of a 160-question sample (93% before) but is sure of only 63% (83% before). What it uses now
is mostly knowledge of the real topic, which few students have. New passages on less famous subjects, or on invented studies,
are the way to lower that. `content/audit/cover-test.json` holds the last result for every question.

**Second look.** 1,890 questions were solved and judged again by fresh agents: every hard question outside those six
skills, and all of vocabulary, transitions and synthesis. 195 were repaired and 23 cut (12%), against 8 of 67 in a pilot. The first
pass had missed second defensible answers in transitions ("indeed" and "for example" often fit a second reading) and
vocabulary ("insoluble" for a problem unsolved for 350 years), and maths questions that elimination settles.

**New questions** went where a full practice test would start repeating itself soonest, not in equal numbers per skill. That is
Advanced Math first (above all easy ones), then the Craft and Structure and Expression of Ideas skills, then easy Algebra.
Data analysis and grammar have plenty.

Checked and clean, so nobody needs to repeat it: the rationales of easy and medium maths (76 questions, every described
mistake carried out, none wrong), the accepted forms of all typed answers, and Synthesis choices without their goal (guessed
at chance level). A scan for two choices that are the same expression in disguise found four questions, now repaired.

How the night ended: 6,233 live questions (6,678 on `main`). Tonight 992 were fixed, 23 cut, 251 added and 244 relabelled
(some of these labels were moved a second time). All 251 new ones and all rebuilt reading questions had their separate
double-check. `check_questions.py`, `content_check.js` (9 of 9) and `practice.js` (103 of 103) pass on this bank, and a
question-by-question comparison with `main` found no lost question, no unlogged change and no changed answer. A last round
of 72 questions (`content/audit/plans/*-1228c.json`) was still being written when the allowance ran low.

Next, in this order:

1. Finish anything left in `content/bank/incoming/` and the reviews listed under "How the night ended".
2. Second look at the questions that have had only one: easy and medium maths and grammar, about 3,400
   (`nightly.py again --level 1,2 --topics ...`). Expect fewer finds than the 12% on hard ones.
3. `nightly.py cover --night <MMDD>`, then repair what is still guessed with confidence. Three evidence questions state the
   whole claim in the stem and need a new stem or text, not new choices: c-evidence-textual-007 and two others noted there.
4. Grammar has a length tell too: the right answer is strictly the shortest choice in 46% of modifier questions and 42% of
   agreement questions (25% is chance). Agreement needs more plural subjects; modifiers need longer keys.
5. More replacements while the bank with the open pull requests stays under about 7,200, scarcest skills first.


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
