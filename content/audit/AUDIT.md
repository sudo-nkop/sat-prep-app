# Independent audit of the question bank

Date: 2026-12-22. Auditor: independent audit agent (read-only; nothing in `content/core`, `content/bank` or the app was changed).

## Summary

- **Wrong keys: 0 of 242.** I solved every item blind, without looking at `answer`, `explanation` or `rationales`, and only then compared with the key. All 242 matched. No item had two defensible answers or no correct answer. With 0 errors in 242 items, the 95% upper bound on the true wrong-key rate is about 1.2% (rule of three); for `verified/` alone it is about 1.6% (0 of 182).
- **Content defects (any non-difficulty flag): 5 of 242 (2.1%).** `verified/` 2 of 182 (1.1%); `core/` 3 of 60 (5.0%). That is one construction defect that gives away the answer, one factual slip in a passage, one weak rationale, and two near-duplicates.
- **Difficulty labels are the real problem.** Of the difficulty-3 items I checked, 45 of 114 (39%) are really difficulty 1–2. In `core/` it is **30 of 36 (83%)**: 23 of 26 for math and 7 of 10 for R&W. In `verified/` it is 15 of 78 (19%), and 14 of those 15 are in the first batch of lines-angles-triangles items.
- **The checker's low reject rate is mostly justified for correctness.** It is not justified for difficulty calibration, for balance across difficulties, or for duplicates across tiers. The checker does not appear to check any of those.

## Method

1. **Sample** (`content/audit/sample.json`). I used seed 20261222: one item per topic first (highest difficulty available), then filled by difficulty. Main sample: **150 from `verified/` and 60 from `core/`**, covering all 28 bank topics and all 25 core topics.
   - When I drew the sample, `verified/` held only 46 difficulty-3 items, all of them lines-angles-triangles. I took all 46, so the verified draw was 46 d3, 84 d2 and 20 d1. The 60% d3 target was impossible to reach.
   - `verified/` kept growing during the audit, from 1,710 to 2,422 items, and gained d3 items in circles, area-volume, boundaries and agreement. So I added a **supplement of 32 d3 items** (8 per topic, seed 7), for **242 items in total**.
   - Core draw: 36 d3, 18 d2, 6 d1.
2. **Blind solve.** I dumped each item without its key, explanation or rationales and solved it. Math: algebra and geometry worked step by step, with numeric checks in Python where needed. R&W: answered as a top scorer, and checked facts in real-world passages. My answers were recorded before I opened the keys (`content/audit/auditor_answers.json`).
3. **Key comparison and review.** For every item I then read the explanation and every rationale, checked the numbers in each distractor rationale, and checked passage facts.
4. **Mechanical checks** over the sample:
   - passage word counts against the spec ranges: all within range;
   - a rationale for every wrong choice: all present;
   - bare letter references: none;
   - longest-choice giveaway: the key is the unique longest choice in 14 of 203 multiple-choice items, which is below chance;
   - a near-duplicate scan against all of `core/`, `verified/` and `www/data/questions.json`.
5. **Deviation from the brief.** The brief asked me to split the sample across 4–6 helper subagents. No subagent-spawning tool was available in this session, so I audited all 242 items myself with the same blind procedure. One caveat follows from this: the auditor and the builder are similar models, so we may share blind spots. Independent human spot-checks of the hard R&W items would still add value.

## Error rates

| Slice | Items | Wrong key / 2 answers / no answer | Content defects (all non-difficulty flags) | Difficulty-3 items that are really 1–2 | Any flag |
|---|---|---|---|---|---|
| All audited (main 210 + supplement 32) | 242 | 0 | 5/242 (2.1%) | 45/114 (39.5%) | 47/242 (19.4%) |
| Main sample (210) | 210 | 0 | 5/210 (2.4%) | 44/82 (53.7%) | 46/210 (21.9%) |
| verified/ main (150) | 150 | 0 | 2/150 (1.3%) | 14/46 (30.4%) | 15/150 (10.0%) |
| verified/ supplement (32, all d3) | 32 | 0 | 0/32 (0.0%) | 1/32 (3.1%) | 1/32 (3.1%) |
| verified/ combined (182) | 182 | 0 | 2/182 (1.1%) | 15/78 (19.2%) | 16/182 (8.8%) |
| core/ (60) | 60 | 0 | 3/60 (5.0%) | 30/36 (83.3%) | 31/60 (51.7%) |

| Section × tier | Items | Wrong key etc. | Content defects | d3 really 1–2 | Any flag |
|---|---|---|---|---|---|
| math – verified (main+supp) | 124 | 0 | 1/124 (0.8%) | 15/62 (24.2%) | 15/124 (12.1%) |
| math – core | 43 | 0 | 2/43 (4.7%) | 23/26 (88.5%) | 24/43 (55.8%) |
| rw – verified (main+supp) | 58 | 0 | 1/58 (1.7%) | 0/16 (0.0%) | 1/58 (1.7%) |
| rw – core | 17 | 0 | 1/17 (5.9%) | 7/10 (70.0%) | 7/17 (41.2%) |

| Labelled difficulty | Items | Wrong key etc. | Content defects | d3 really 1–2 | Any flag |
|---|---|---|---|---|---|
| d1 – verified | 20 | 0 | 0/20 (0.0%) | – | 0/20 (0.0%) |
| d1 – core | 6 | 0 | 1/6 (16.7%) | – | 1/6 (16.7%) |
| d2 – verified | 84 | 0 | 1/84 (1.2%) | – | 1/84 (1.2%) |
| d2 – core | 18 | 0 | 0/18 (0.0%) | – | 0/18 (0.0%) |
| d3 – verified | 78 | 0 | 1/78 (1.3%) | 15/78 (19.2%) | 15/78 (19.2%) |
| d3 – core | 36 | 0 | 2/36 (5.6%) | 30/36 (83.3%) | 30/36 (83.3%) |

| Category (primary) | Count of 242 |
|---|---|
| ok | 195 |
| wrong-key | 0 |
| two-defensible-answers | 0 |
| no-correct-answer | 0 |
| explanation-error | 0 |
| rationale-error | 1 |
| passage-problem | 1 |
| too-easy-for-labelled-difficulty | 42 |
| near-duplicate | 2 |
| other | 1 |

"Difficulty-3 items that are really 1–2" counts each d3 item that I judge is not hard by Digital SAT standards. That means it is a single routine step or a two-step template with weak distractors. Each item gets one primary category. Where an item had both a content defect and an inflated label, the content defect is primary and the label is noted.

## Bad ids

### other (1)

- `b-boundaries-0064`: choices A-C end in 'a' but the passage already has 'a' after the blank, so they read 'together, a a pidgin'; only D is even readable, which gives the answer away

### passage-problem (1)

- `c-boundaries-025`: the passage is about Arctic ice cores and then says some cores hold air over 800,000 years old; cores that old come from Antarctica (Greenland cores reach about 130,000 years). Also too easy for difficulty 3: B, C and D are plainly broken

### rationale-error (1)

- `c-two-variable-data-006`: the rationale for 268 says the student 'raises 1.12 to the power 6 incorrectly as 1.072', which names no real mistake (268 is about 250 times 1.012 to the sixth, i.e. reading 12% as 1.2%). Also only difficulty 1: substitute into the model

### near-duplicate (2)

- `b-lines-angles-triangles-0151`: same item as core c-lines-angles-triangles-009 (altitude to hypotenuse, AD=4, DB=9, same four distractors 13/2, 36, 6, sqrt97) with letters renamed; also only difficulty 2
- `c-ratios-rates-units-001`: same recipe item as existing app question m-fr-012 (flour:sugar ratio, 'How many cups of flour are needed if ... cups of sugar'), with the numbers swapped

### too-easy-for-labelled-difficulty (42)

- `b-circles-0135`: radius = distance to the x-axis, write the equation (difficulty 2)
- `b-lines-angles-triangles-0135`: angle sum makes A=90 immediately (difficulty 2)
- `b-lines-angles-triangles-0136`: two-equation angle sum, routine (difficulty 2)
- `b-lines-angles-triangles-0140`: basic facts about similar triangles; no computation (difficulty 1-2)
- `b-lines-angles-triangles-0152`: regular pentagon angle chase, two routine steps (difficulty 2)
- `b-lines-angles-triangles-0154`: set corresponding sides equal, add (difficulty 2)
- `b-lines-angles-triangles-0155`: multiply two given scale factors (difficulty 2)
- `b-lines-angles-triangles-0156`: recall the interior-angle formula; one step (difficulty 2)
- `b-lines-angles-triangles-0160`: set corresponding sides equal, add four sides (difficulty 2)
- `b-lines-angles-triangles-0164`: regular hexagon angle chase, two routine steps (difficulty 2)
- `b-lines-angles-triangles-0166`: congruent angles equal, then angle sum (difficulty 2)
- `b-lines-angles-triangles-0167`: unit conversion plus two given scale factors (difficulty 2)
- `b-lines-angles-triangles-0172`: congruence: set PQ=PR and solve a one-step linear equation (difficulty 2)
- `b-lines-angles-triangles-0173`: perimeter scales by the given ratio, subtract (difficulty 2)
- `c-agreement-012`: singular subject with one intervening phrase and clause; distractors all plural (difficulty 2)
- `c-area-volume-009`: plug into the given cone formula (difficulty 1)
- `c-area-volume-010`: one multiplication of three dimensions (difficulty 1)
- `c-circles-008`: distance formula then standard form (difficulty 2)
- `c-equivalent-expressions-017`: factor and cancel a textbook rational expression (difficulty 2)
- `c-equivalent-expressions-022`: rewrite 4^x as 2^(2x) (difficulty 2)
- `c-linear-equations-one-var-013`: spot equal slopes with different constants (difficulty 2)
- `c-linear-equations-two-var-013`: substitute and solve a linear system (difficulty 2)
- `c-linear-functions-016`: slope from two points, then the zero (difficulty 2)
- `c-linear-inequalities-010`: one linear inequality (difficulty 2)
- `c-linear-inequalities-014`: distribute and solve one inequality (difficulty 1-2)
- `c-linear-systems-015`: match slopes for no solution, routine (difficulty 2)
- `c-lines-angles-triangles-009`: altitude-to-hypotenuse geometric mean, direct (difficulty 2)
- `c-modifiers-008`: standard dangling-modifier item (difficulty 2)
- `c-nonlinear-equations-022`: quadratic formula on a plain quadratic (difficulty 2)
- `c-nonlinear-functions-023`: pick the tripling-every-4-days model (difficulty 2)
- `c-one-variable-data-006`: sum = mean times count, subtract (difficulty 2)
- `c-percentages-008`: find the total, then 35% (difficulty 2)
- `c-possessives-plurals-006`: plural possessive 'tapes'' with obvious distractors (difficulty 2)
- `c-probability-006`: two draws without replacement (difficulty 2)
- `c-ratios-rates-units-008`: machine-hour rate (difficulty 2)
- `c-right-triangles-trig-008`: 3-4-5 from tan, scale (difficulty 2)
- `c-right-triangles-trig-010`: 3-4-5 similar triangles (difficulty 2)
- `c-sample-statistics-004`: larger sample, smaller margin of error (difficulty 1)
- `c-sample-statistics-005`: association vs causation, standard (difficulty 2)
- `c-transitions-019`: contrast/qualification with weak distractors 'Likewise', 'Hence', 'To illustrate' (difficulty 2)
- `c-verb-forms-008`: 'next month' makes 'will announce' immediate (difficulty 1)
- `c-verb-forms-010`: past counterfactual 'would have missed' (difficulty 2)

The same list is in `content/audit/bad_ids.json`.

## Systemic patterns

1. **Answer keys, worked solutions and rationales are solid.**
   - The keys were 242 for 242, and I found no explanation errors.
   - Math explanations are full worked solutions with checks. Every distractor rationale I recomputed reproduces its distractor from a named, realistic mistake.
   - R&W rationales name the specific trap (possessive trap, interrupter, unmatched punctuation pair).
   - On correctness alone, the checker's near-zero reject rate is consistent with what I found.

2. **Difficulty 3 in `core/` is mostly difficulty 2, and sometimes 1.** Examples:
   - `c-area-volume-010`: length × width × 80% of the depth.
   - `c-area-volume-009`: plug into a given cone formula.
   - `c-sample-statistics-004`: a larger sample has a smaller margin of error.
   - `c-verb-forms-008`: "next month" makes "will announce" the only option.

   Only 6 of the 36 core d3 items are hard by Digital SAT standards. The rest are standard one- or two-step textbook items. Anyone who trusts the d3 label for adaptive or "hard mode" practice will get medium questions.

3. **Early `verified/` lines-angles-triangles d3 items lean on easy templates.**
   - The templates are: set corresponding parts of congruent triangles equal (`0154`, `0160`, `0166`, `0172`), multiply given scale factors (`0155`, `0167`, `0173`), and recall a formula (`0156`). About 30% of that batch is really d2.
   - The later d3 batches (circles, area-volume, boundaries, agreement) are genuinely harder. Only 1 of the 32 sampled was too easy. Calibration improved over time, but the first batch was never relabelled.

4. **The bank is badly skewed by difficulty and skill.**
   - Current `verified/` counts by difficulty are 1,198 / 842 / 382 (d1 / d2 / d3). The spec asks for an even spread.
   - 23 of the 28 topics have no d3 items at all. These include every R&W reading skill: central-ideas, cross-text, inferences, evidence-textual, text-structure-purpose, words-in-context and evidence-quantitative.
   - Nine topics are d1-only: evidence-textual, inferences, text-structure-purpose, transitions, verb-forms, evaluating-claims, linear-equations-one-var, linear-equations-two-var and linear-systems.
   - `core/` has no R&W reading skills at all. Its only R&W topics are conventions and transitions.
   - So the riskiest item type, hard inference or cross-text items where two answers are often defensible, does not exist yet and could not be audited. It needs the closest review when it is written.

5. **Duplicates and template reuse are not checked across tiers or against the app bank.**
   - `b-lines-angles-triangles-0151` is `c-lines-angles-triangles-009` with the letters renamed: same numbers, same four distractors.
   - `c-ratios-rates-units-001` is existing app item `m-fr-012` with the numbers swapped.
   - Template siblings are common in equivalent-expressions, linear-functions and similar-triangle items. They are within the "numbers changed at most twice" rule as far as I sampled, but close to it.
   - The checker should run a similarity check against `core/`, `verified/` and `www/data/questions.json`, not only within a batch.

6. **Small construction defects slip through, and a lint would catch them.**
   - `b-boundaries-0064` has a stray "a" in three of its choices, which leaves only one choice readable.
   - A mechanical test would catch this class of defect: substitute each choice into the blank and flag doubled words, or flag choices whose last token equals the passage's next token.

7. **Core real-world passages can carry factual slips.**
   - `c-boundaries-025` puts 800,000-year-old air in Arctic ice. Cores that old come from Antarctica.
   - The bank passages I checked on real topics were accurate. Examples: Harrison's H4, the Great Exhibition, Palitzsch and Halley's comet, the Hanseatic kontors, the 2019 kilogram redefinition, the Tate Modern and the transcontinental railroad.

8. **Minor, not counted: some d2 items are really d1.** Examples: `b-one-variable-data-0075` and `0081`, `b-nonlinear-functions-0063`, and `b-possessives-plurals-0073` and `0075`. R&W conventions items labelled d2 are often one-rule items with obviously broken distractors.

## Would I trust the checker's approvals?

- **For correctness: yes.** The approved items have correct keys, sound explanations and accurate rationales. I found no item a student would get marked wrong for answering correctly.
- **For difficulty labels and balance: no.**
  - Relabel `core/` d3. Most of it should be d2.
  - Re-rate the first lines-angles-triangles d3 batch.
  - Have the checker reject d3 items that are a single routine step.
  - Make the builder fill the missing d2 and d3 cells. Hard R&W reading items matter most, and they need their own blind two-answer review when they arrive.
- **Add two mechanical checks to the checker:** duplicates across tiers and against the app bank, and doubled words after substituting a choice into the blank.
