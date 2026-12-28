# Audit rubric

Every agent on the nightly question work reads this first. The aim: each live question could sit in a real
Digital SAT module, has exactly one defensible answer, and teaches something to a student who misses it.

## Verdicts

- **keep**: correct, one defensible answer, fair wrong choices, sound explanation. Most questions end here.
  Don't flag taste and don't rewrite what already works.
- **fix**: a specific defect that a small edit repairs. The question still asks the same thing, the same letter
  stays correct and the choices keep their order. You must give the patch.
- **cut**: the defect is in the idea, and no small edit makes it a good question. A replacement with a new ID is
  written later, so a cut must be worth that work.

For every question ask: would a College Board editor let this through? If not, name the exact reason.

## Flags

| Flag | Use it when |
|---|---|
| `wrong-key` | You solved it again and the keyed answer is wrong. Show the proof. |
| `two-answers` | Another choice is also defensible on a careful reading. Quote the words that allow it. |
| `no-answer` | No choice is right. |
| `ambiguous` | The wording allows two readings that lead to different answers. |
| `factual-error` | A real-world claim is false. State the true fact. Search when you aren't sure. |
| `real-person` | An invented finding, quotation or work is credited to a real, named person or institution. |
| `giveaway` | The key can be picked without the text or the maths. Cover the text and read the four choices: the key must not be the only careful, balanced or sensible one beside sweeping or odd ones, the only one that is true in the real world, or much longer or more detailed than the rest. |
| `weak-distractors` | Two or more wrong choices that nobody who understood the question would pick. |
| `out-of-scope` | Tests something the Digital SAT doesn't (list below). |
| `not-sat-style` | A contest puzzle, a worksheet drill, trick wording, or a stem the SAT never uses. |
| `published` | Follows a problem you recognise from a test, book or contest. Name it. |
| `near-duplicate` | A student who has done one has done the other. Reading: the same passage idea told again (across skills, only when the text repeats the other almost sentence for sentence). Math: the same maths and set-up with the same, or nearly the same, numbers or answer. List the one that stays in `dup_of`; it must be at least as good. |
| `template` | Math only: the same maths with new numbers or a new story, when at least two others like it stay. The bank allows a template twice, so a pair is fine. The exam's standard one-step forms ("what is $f(4)$?") may appear once for each kind of function or equation. List in `dup_of` the two or more that stay. |
| `thin-explanation` | Restates the answer, skips the step students miss, or a rationale doesn't say why *that* choice fails. |
| `wrong-explanation` | A false statement, a wrong number, or a described mistake that doesn't actually produce that choice. |
| `language` | Grammar, typo, unnatural wording or a LaTeX problem. |
| `unrealistic` | Numbers or a situation that couldn't happen. |
| `wrong-skill` | Tests a different skill from the one it's filed under. Patch `topic`. |
| `format` | Breaks the format in `content/CONTENT_SPEC.md`. |

A wrong difficulty label is not a flag. You rate difficulty before you see the label. The tool raises a label on
two independent blind ratings that are both higher; lower ratings go to a separate calibration of each skill.

## What the exam tests

### Math

Students have a graphing calculator (Desmos) for every question, so nothing it settles in a few keystrokes is hard.

- **Not on the test** (`out-of-scope`): complex numbers, logarithms, matrices, vectors, trig identities, the laws of
  sines and cosines, permutations and combinations, expected value, the 1.5 × IQR outlier rule, calculating a standard
  deviation or a margin of error from a formula, conics other than circles and parabolas, calculus, formal proofs.
- **Probability** is one random selection from counts, a table or areas, including "given that". Two or more draws or
  spins, or "at least one" tricks, are `not-sat-style`.
- **Statistics** is conceptual: what a margin of error means, who a sample represents, why only random assignment
  supports cause and effect, how a change moves the mean, median or spread.
- **Hard on the SAT** means unknown constants, seeing structure, linking two ideas, or turning a condition into an
  equation ("exactly one solution", "for all values of x"). It never means long arithmetic, an optimisation puzzle,
  chasing cases, or a story with five conditions. Those are `not-sat-style`.

### Reading and Writing

One text of 25 to 150 words (cross-text has two), one question, four choices that all fit grammatically unless the
skill is a convention. What makes or breaks each skill:

- **words-in-context**: the text must force the key. Wrong choices fit the sentence but clash with its logic, strength
  or tone. The obstacle is the logic, not a rare word.
- **text-structure-purpose**: the key names the job of the whole text (or of the named sentence). Wrong choices take a
  detail for the point, use the wrong verb ("argue" for "describe") or put the parts in the wrong order.
- **cross-text**: the key states how one author would meet a specific claim of the other. Wrong choices give an author
  a view they don't hold, or one that is too strong.
- **central-ideas**: the key covers the whole text. Wrong choices are a true detail, an overreach or a reversed link.
- **evidence-textual**: the key bears on the exact claim, including its comparison or mechanism. Wrong choices are on
  topic but beside the claim, or help a rival explanation.
- **evidence-quantitative**: check every number. The best wrong choices are true of the table but don't serve the claim.
- **inferences**: the key follows from the text alone. Wrong choices overreach, reverse the logic or need outside facts.
- **transitions**: the relation between the two ideas decides. If two choices signal the same relation and both fit,
  that is `two-answers`.
- **rhetorical-synthesis**: every choice is true to the notes; only one meets the whole goal in the stem.
- **conventions** (boundaries, agreement, verb-forms, modifiers, possessives-plurals): one rule, and each wrong choice
  breaks it in its own realistic way. If a careful style guide would accept another choice, that is `two-answers`.

Real people and events must be described correctly. Invented researchers are fine. Literary texts are original.

## Difficulty

Rate against the real exam, where roughly a third of the questions are labelled hard. Hard there means most students miss
it. You will find nearly all of them easy, as top scorers do, so don't rate your own effort. If almost everything in a
batch looks like a 1 or a 2 to you, you are rating too low.

| | Math | Reading and Writing |
|---|---|---|
| **1** most get it | One idea, one or two routine steps, nothing to misread. | The answer is close to something said outright; wrong choices clash with the text. Conventions: the rule is in plain sight. |
| **2** about half | Two or three steps or one translation from words; a common slip lands on a listed choice. | Needs the whole text; one wrong choice is tempting. |
| **3** most miss it | Any one of these: an unknown constant or a condition to turn into an equation; two linked ideas; reasoning about how a change moves a mean, median or spread; a claim that must hold in every case; a base or unit that changes along the way; an answer in terms of other constants. The natural shortcut lands on a wrong choice. | Two wrong choices survive a careful first read, and a qualification, scope or unstated step decides; or the prose is dense or literary. Conventions: the structure hides the rule and two choices sound right. |

Never 3: a textbook template with ugly numbers, a question Desmos answers directly, a long story with simple arithmetic,
or a text whose only obstacle is vocabulary.

## Writing a patch

`"patch": {"<field>": <value>}`. Fields: `passage`, `prompt`, `explanation`, `choices.A`…`choices.D`, `rationales.A`…
`rationales.D`, `answer`, `accept`, `topic`. The value is the whole new text, or a list of `[find, replace]` pairs where
each `find` occurs exactly once: `"explanation": [["Greenland", "Antarctica"]]`.

- Explanations and rationales never name a choice by a bare letter: quote its text, or write `[[B]]`.
- If you change a wrong choice, rewrite its rationale too. Explanations need 25+ words, rationales 8+.
- Math goes in `$...$`; money is `$\\$12.50$`. In JSON, every backslash is doubled.
- Change as little as possible, and never create a second right answer.
