# v2 Question Content Spec

Every question in the v2 bank follows this spec. `scripts/check_questions.py <file> --strict`
enforces the mechanical parts. Run it on every file you write.

## Files

| What | Where | Written by |
|---|---|---|
| Skill taxonomy | `www/data/skills.json` | fixed, don't edit |
| Quotas per skill | `content/QUOTAS.json` | fixed |
| Core 500 (curated) | `content/core/<topic>.json` | content-quality agent (issue 4) |
| Bank batches, unchecked | `content/bank/incoming/<topic>-<batch>.json` | bank builder |
| Bank batches, approved | `content/bank/verified/<topic>-<batch>.json` | bank checker only |
| Bank batches, rejected items | `content/bank/rejected/<topic>-<batch>.json` | bank checker only |

Each file is `{"questions": [ ... ]}`. Write files atomically: write to `<name>.tmp`, then `mv`.
The maintainer merges everything into `www/data/questions.json` at the end. Do not edit
`www/data/questions.json` or any app code, and do not run git commands that change state
(no commit, checkout, reset, stash).

## Question object

```json
{
  "id": "c-transitions-007",
  "tier": "core",
  "section": "rw",
  "domain": "expression-ideas",
  "topic": "transitions",
  "difficulty": 2,
  "passage": "Full text the student reads. Use ______ (six underscores) for a blank.",
  "prompt": "Which choice completes the text with the most logical transition?",
  "choices": { "A": "However,", "B": "For example,", "C": "Similarly,", "D": "As a result," },
  "answer": "D",
  "explanation": "Why the right answer is right: 25+ words of real reasoning, quoting the passage or showing the full worked solution.",
  "rationales": {
    "A": "Why this wrong choice is wrong: name the specific trap (8+ words).",
    "B": "...",
    "C": "..."
  },
  "source": "original"
}
```

* `id`: core = `c-<topic>-NNN` (3 digits), bank = `b-<topic>-NNNN` (4 digits). Unique.
* `tier`: `"core"` or `"bank"`.
* `domain` and `topic` come from `www/data/skills.json`. They must match each other and the section.
* `difficulty`: 1 easy, 2 medium, 3 hard. Spread each quota about evenly across 1, 2 and 3. Hard means
  hard on the real Digital SAT: multi-step, subtle distractors, denser passages. It does not mean long or obscure.
* `rationales`: one entry for **every wrong choice** (the correct letter is optional). Each one says why
  *that* choice is wrong (misread, wrong sign, too broad, contradicts line X, comma splice…), not just "it's incorrect".
* **Choices are shuffled at runtime.** In `explanation` and `rationales`, never refer to a choice by its letter.
  Quote its text instead ("'As a result' fits because…"). If you must use a letter, write `[[B]]`.
* `source` is always `"original"`.

### Free-response (math only, about 25% of math)

```json
{ "type": "free-response", "answer": "3/4", "accept": ["0.75", ".75"], ... }
```
No `choices` and no `rationales`. The answer and each `accept` entry is a plain number or fraction: no units,
no spaces, no commas, no $. Follow Digital SAT student-produced-response rules (at most 5 characters, or 6 if negative).
When the answer or an `accept` entry is a fraction, the app also takes its decimal cut or rounded to fill the box
(2/3: `.6666`, `.6667`, `0.666`, `0.667`, not `0.66`), so those don't need listing.

## Reading & Writing rules

* **Show the passage, never describe it.** Put the full text in `passage`. A prompt like "The passage discusses X…
  what does the author think?" is banned.
* Length per text is **25–160 words** (the real test uses 25–150). Targets:
  * words-in-context, text-structure-purpose, central-ideas, inferences, evidence-textual: 70–150 words
  * cross-text: `Text 1` on its own line, its text, a blank line, `Text 2` on its own line, its text. Each text 50–110 words.
  * transitions and all conventions skills: 40–100 words, with the blank `______` in the passage
  * rhetorical-synthesis: "While researching a topic, a student has taken the following notes:" then 4–6 lines
    starting with `• `, and the prompt states the student's goal
  * evidence-quantitative: a short text (40–120 words) plus a table written in pipe format, one row per line:
    `| Year | Sales (millions) |` then the data rows. No separator row. The table must hold the data the question needs.
* Stems follow Digital SAT wording ("Which choice completes the text with the most logical and precise word or phrase?",
  "Which choice best states the main purpose of the text?", "Which choice most effectively uses data from the table
  to complete the statement?", "Which choice completes the text so that it conforms to the conventions of Standard English?").
* **Original writing only.** Do not copy or lightly paraphrase College Board, Khan Academy, Bluebook, test-prep books
  or the existing `pdf-*` and `rw-hard-*` items. Write new passages on science, history, social science, arts and
  literature. Use fictional researchers and authors ("a team led by ecologist Mara Okafor"), or state well-established
  facts. Never attribute invented findings or quotes to real, named people. Literary passages are original fiction or
  poetry written in a period style.
* There is exactly one defensible answer. Distractors must be tempting for a real reason (half-right, too strong,
  wrong relationship, true but irrelevant, grammatically broken in one specific way).
* Conventions items test one rule each. The three wrong choices break it in different, realistic ways.

## Math rules

* LaTeX goes in `$...$` (JSON-escaped: `"$\\frac{3}{4}$"`). Money goes **inside math** with an escaped dollar sign:
  `"$\\$12.50$"`. A bare `$5` breaks rendering. The checker counts `$` delimiters.
* No figures are shown, so every geometry question must be fully solvable from its words. Never write "in the figure above".
  You may describe a figure in words ("In triangle $ABC$, angle $C$ is a right angle…").
* About 25% of math questions in each skill are free-response. The rest are 4-choice multiple choice whose distractors
  come from real mistakes (sign error, forgot to distribute, solved for the wrong variable, used diameter for radius).
* **Verify every answer by computation** (Python is available, sympy is not; use `fractions.Fraction` or brute force).
  The explanation is a complete worked solution.
* Stay inside Digital SAT scope. No calculus, matrices, complex-number division beyond SAT level, or logarithms beyond
  the basics.

## Quality bar (what the checker and reviewers reject)

* Ambiguous or two-answer items; wrong keys; answer giveaways (the longest choice is always right; it repeats the passage verbatim)
* Explanations that restate the answer without reasoning; rationales that say only "incorrect"
* Near-duplicates (same passage, or the same math with only the numbers changed more than twice per skill)
* Factual errors in passages; offensive or sensitive content (violence, politics, religion, tragedy)
