# Planning and writing replacement questions

For planners, plan reviewers, builders and checkers. Read `RUBRIC.md` first: it says what the exam tests and what gets a
question cut. The format is in `content/CONTENT_SPEC.md`.

## Blueprints

A planner writes `content/audit/plans/<topic>-<night>.json`: `{"topic": "...", "blueprints": [ ... ]}`. Each blueprint:

| Field | What it holds |
|---|---|
| `id` | The new question's ID, from the range you are given. Never reuse an ID. |
| `replaces` | The ID of the cut question. |
| `difficulty`, `type` | 1, 2 or 3; `mc` or `free-response` (about a quarter of maths). |
| `subskill` | The one thing tested, stated exactly ("find the constant that makes a system have no solution"). |
| `stem` | The question sentence, in the exam's own wording for that skill. |
| `setup` | Maths: the situation with real numbers. Reading: what the text says, sentence by sentence, with the facts. |
| `solution` | The path to the key, worked out. For maths, computed. |
| `traps` | Three entries, each "mistake → the choice it gives". For free response, the likely wrong entries. |
| `why_this_level` | What makes it that hard, in terms of the rubric's difficulty table. |
| `unlike` | Existing IDs it could be confused with, and what is different. |

A reviewer then marks each one: `"review": {"ok": true, "note": "..."}`. Builders write only from `"ok": true`.

## Original, not remembered

You know many official questions. Don't rebuild one. A standard stem is fine ("Which equation represents this
situation?"), and so is a form the exam uses. The situation, the relationship between the numbers and the set of wrong
choices must be your own. If a set-up feels familiar (a rental that costs one price for the first day and another for each
extra day, two triangles with one equal angle and "which additional information is sufficient", a table with a value of
2k, a graph of f(x) + a constant), it is probably someone else's: change what is related to what, not just the numbers.
Reviewers and checkers reject anything they can trace to a known item.

## Good wrong choices

- Start from a mistake a real student makes, then work out the choice it leads to. If you can't name the mistake, the
  choice is filler.
- All four share the same form, length and tone. In this bank the key is one of the two longest choices in 83% of
  textual-evidence questions and about 70% of main-idea and synthesis questions. Break that: write wrong choices with as
  much detail and as many qualifiers as the key, and let the key be the shortest at least as often as the longest.
- In Reading, the best wrong choices are true or half-true: right detail with the wrong job, right topic with the wrong
  claim, right direction but too strong.
- In maths, a wrong choice is a real intermediate value, a value for the other variable, or the result of one slip.

## Easy and medium, but not drills

Most of what the audit cut in maths was "compute this" with new numbers. An easy question on the exam still asks for a
decision, just a clear one:

- what a number in a model means, or which number answers the question asked;
- which equation, table or description fits a short, believable situation;
- which row, column, unit or group the question is about;
- which form of an expression shows a fact at a glance.

If a bare computation is the best way to test the idea, use a kind of function or equation the inventory doesn't have.
For level 2, add one honest step: a value to find first, a unit to change, a quantity asked for that isn't the variable
solved for. The wrong choices come from stopping early or answering a different question.

## Hard, but still the exam

Maths that is hard on the SAT is short to state and short to solve once you see the idea:

- a constant fixed by a condition: exactly one solution, no solution, infinitely many, a vertex or intercept in terms of
  other constants;
- structure: the asked expression can be read off without solving for each variable;
- a model re-read: a growth factor over a new time unit, what a constant means, which form shows the maximum;
- a chain where the base changes: percent of a changed total, area or volume under a scale factor, unit conversion with
  squared units;
- a two-way table or a sample where the tempting denominator or conclusion is the wrong one;
- a figure described in words where one earlier fact (tangent, similar triangles, complementary angles) unlocks it.

If Desmos answers it directly, change what is asked: use constants instead of numbers, or ask for a relationship.

Reading and Writing that is hard rests on logic, not on rare words:

- **inferences**: two findings that only make sense together, or a result that rules out the obvious explanation;
- **evidence**: the claim is about a mechanism or a comparison, and three choices support only the general topic;
- **words in context**: a common word whose sense is set by a concession or contrast two sentences away;
- **cross-text**: the authors share the facts but differ on what follows from them;
- **structure and purpose**: a text that turns, where one choice describes only the part before the turn;
- **transitions**: the relation isn't cued by a keyword, and the obvious contrast or result word is wrong;
- **synthesis**: all four choices use true notes, and three meet only part of the goal;
- **conventions**: the subject, the verb or the pair of marks is separated by a long, correct interruption.

## Texts

- 60 to 130 words, three to six sentences, plain academic prose. Every sentence does a job. No slogans, no rhetorical
  questions, no "not just X but Y".
- Real facts must be right. Invented studies use invented researchers, with a method and numbers that could be real.
- Look at `inventory` and choose a subject the skill doesn't have yet. Spread over science, history, social science, arts
  and literature.
- Don't use the names this bank already leans on: Ines, Hana, Ruth, Priya, Lindqvist, Lena, Brandt, Clara, Amara, Rosa,
  Daniel, Ilse, Tomas, Tomasz, Varga, Marsh, Odile, Halvorsen, Nadia, Rafael, Okonjo, Okafor, Owen, Ferrante, Achterberg.
- Literary texts are original, in a period style, and introduced as such.

## Building

- Compute every maths answer and every wrong choice with Python. Then solve the finished wording again from scratch,
  because the wording is what the student sees.
- The explanation teaches: it names the idea, shows each step, and says where the tempting route goes wrong.
- Run `python3 content/audit/tools/nightly.py lint <file>` until it prints `clean`.
