# Cheatsheets

Ten sheets, one per SAT content domain plus Desmos and Test Day. The list, the question counts and
the loader are in `www/js/cheatsheets.js`; the look is `www/css/cheatsheets.css`; each body is an
HTML fragment, `www/cheatsheets/<id>.html`. New sheet: add the file, the `CHEATSHEETS` entry and the
`ASSETS` line in `www/sw.js`, and bump `CACHE`.

## A fragment

Only top-level `<section>` elements: no `<h1>`, wrapper, `<style>`, `<script>`, inline `style`, ids
or comments. The header, question count and jump buttons are built around it.

```html
<section data-short="Slope">            <!-- data-short: jump-button label, when the h2 is long -->
  <h2>Slope is rise over run</h2>       <!-- says the idea, not just the topic -->
  <figure class="cs-fig"><svg viewBox="0 0 320 200" role="img" aria-label="what it shows">…</svg>
    <figcaption>One short line.</figcaption></figure>
  <p>…</p>
</section>
```

| Piece | Markup |
|---|---|
| Formula to know | `<div class="cs-rule">$$…$$<small>what the letters mean</small></div>` |
| Name and formula rows | `<dl class="cs-rows"><div><dt>Circle area</dt><dd>$A=\pi r^2$ <span class="cs-given">Given</span></dd></div></dl>` |
| Table (3 columns at most) | `<table class="cs-table"><thead><tr><th>…` with `<th>` for the first cell of each body row |
| Ordered steps | `<ol class="cs-steps"><li>…</li></ol>` |
| Worked example | `<div class="cs-ex"><p>Question</p><ol><li>…</li></ol><p><strong>Answer: …</strong></p></div>` |
| Common mistake | `<div class="cs-trap"><p><b>Trap:</b> …</p></div>` |
| Right and wrong sentences | `<ul class="cs-say"><li class="ok">…<small>why</small></li><li class="no">…</li></ul>` |
| Sentence parts | `<span class="s-subj">` subject, `s-verb` verb, `s-skip` words to ignore, `s-mark` the punctuation or word being tested |
| Short passage | `<div class="cs-text"><p>…</p></div>` |

`cs-given` marks a formula that is on the test's own reference sheet.

**Math** in HTML is LaTeX in `$…$` or `$$…$$`, single backslashes. Money is `$\$12$`. Inside an SVG
use plain characters: x², √3, −, ≤, π.

**Figures** are inline SVG, `viewBox="0 0 320 H"`, so one unit is about one pixel on a phone. Never
set colors or font sizes; use the classes, which follow light and dark mode:
strokes `grid axis line hot blue good` (add `dash`, `thin`), fills `f-hot f-blue f-good f-ink f-card
f-well f-hot-soft f-blue-soft f-good-soft`, text `t-strong t-muted t-hot t-blue t-good t-on mid end`.
`hot` (the accent) is the one thing to look at; `blue` is the thing it is compared with. Curves,
angles and points are computed, not drawn by eye.

## Content rules

- For a student revising on a phone, days before the test. Plain English, second person, short sentences.
- 6 to 9 sections. Each holds one idea: a figure that shows it, the rule, then a worked example or a
  trap, not all of them by reflex. Cut what the Digital SAT doesn't test (complex numbers, series,
  proofs, who/whom, "as used in line 12").
- A figure must teach something the text can't say as fast. No decorative boxes and arrows.
- Every number, example and sentence is original and checked. No claims about the test that the
  College Board doesn't publish (score cut-offs per module, raw-score tables).
- No promises, hype or exclamation marks.
