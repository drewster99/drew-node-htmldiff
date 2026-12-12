# Review fixes (2026-12-11)

Two independent reviews of commit `41ca241` found the issues below; each was reproduced with
Node against `js/htmldiff.js`. Sources: A = first reviewer, B = second reviewer (Review 1).
Every fix gets a regression test written first and shown failing.

Rules for every phase: existing tests are not modified or deleted (if a fix conflicts with an
existing test, stop and report the conflict); `npm test` and `npm run make` (lint + build) pass;
commit at the end of the phase.

## Phase 1 — Caller options (security)

| # | Finding | Fix |
|---|---|---|
| 1.1 | `className` is inserted into `class="…"` unescaped: `"><script>…` injects markup (A1, B4) | Escape `&`, `"`, `<`, `>` in the value |
| 1.2 | `dataPrefix` is inserted into an attribute name unescaped, and `$&`/`$'` act as `String.replace` patterns (A1, B4) | Validate `^[A-Za-z0-9-]*$`, throw `TypeError` otherwise; replace with a function |
| 1.3 | `atomicTags` is regex source: `a(` throws, `.` makes every one-letter tag atomic, `(a\|aa)+` backtracks exponentially, `x.note` matches `x-note` (A7, B5) | Split on commas, trim, require `^[A-Za-z][A-Za-z0-9-]*$` (throw `TypeError` otherwise), compare the parsed lowercase tag name against a `Set` — no caller text reaches `RegExp` |
| 1.4 | The atomic-tag setting is module-global: a `diff` call with `atomicTags` changes later `htmlToTokens` calls (A18, B16) | Pass the configuration per call; `htmlToTokens(html, atomicTags?)` defaults to the default list |

## Phase 2 — Tokenizer

| # | Finding | Fix |
|---|---|---|
| 2.1 | A `>` inside a quoted attribute ends the tag; diff markup then lands inside the attribute and can turn inert attribute text into live markup (`<img onerror>`) (A4, B3) | Track `"…"` and `'…'` in tag mode; a tag ends only at an unquoted `>` |
| 2.2 | A literal `<` in text starts a tag; changes after it are dropped or text from both sides is emitted (A9, B10) | Enter tag mode only when `<` is followed by `[A-Za-z/!?]` |
| 2.3 | Atomic end detection: `</a >` and `</script >` not recognized; nested same-name elements (`svg` in `svg`) end at the inner close; `<!-- </a> -->` inside a link ends it; `<svg />` swallows the rest; an unclosed atomic tag swallows to the end of input (A8, B8) | Close on `</name\s*>`; count same-name nesting depth; skip comments while in an atomic element; a start tag ending in `/>` is complete; at end of input with no close, re-tokenize from after the start tag as ordinary markup |
| 2.4 | Comments: `<!-->`/`<!--->` and an unterminated `<!--` swallow the rest; removing a comment leaves a token boundary on one side only, so `a<!-- -->b` → `ab` shows a change (A19, B9) | Follow the HTML comment-end rules; an unterminated comment is kept as text; text tokens on both sides of a removed comment are joined. Comments remain removed from the output (documented, tested behavior) |
| 2.5 | `<![CDATA[ a > b ]]>` split at the first `>`; diff markup inserted inside CDATA (A10, B9) | A CDATA section is one token |
| 2.6 | `<textarea>` content gets `<ins>`/`<del>` that the control shows as literal text (A10) | `textarea` joins the default atomic tags (whole-element key, see 3.2) |
| 2.7 | Code points: emoji split into invalid UTF-16 halves; accented letters each become a token because the word class is `[\w\d#@]` (B14) | Iterate by code point; word characters are `[\p{L}\p{N}\p{M}_#@]` |
| 2.8 | Quadratic tokenizer time: the atomic check runs on the growing tag for every character; `/--\>$/` on a growing comment; string concatenation (B2: 400 K-char `data:` image 13 s, 400 K-char comment 14 s, 80 K `<` 4.6 s) | Decide atomic/comment status once when the tag name ends; `endsWith`; build tokens from start index + `slice` |

Measured (`htmlToTokens`, Node 22, before → after Phase 2): 400,000-char `data:` image
8,754 ms → 1 ms; 400,000-char comment 8,067 ms → 0 ms; 80,000 `<` 4,665 ms → 20 ms.
DPLA v1 → v2: `del 22 wifi dels 11`, output byte-identical to before Phase 2, 2,770 ms.

## Phase 3 — Comparison keys

| # | Finding | Fix |
|---|---|---|
| 3.1 | Attribute lookups are unanchored and case-sensitive: `data-src` read as `src`, `href=` found inside another attribute's value, unquoted values ignored, `<IMG SRC>`/`<IFRAME SRC>`/`<SVG>` fall back to the tag-name key (A6, A11, B6, B11, B13) | One attribute parser (quoted, unquoted, empty, valueless; case-insensitive names; values taken from the parsed attribute, never from inside another value) used by every key |
| 3.2 | Atomic `script`, `style`, `head` and custom atomic tags compare by tag name only: content changes dropped (A5, B7) | Any atomic token without a specific rule is keyed by its whole text with whitespace collapsed |
| 3.3 | Link key: `<a>x</a>` vs `<a href="">x</a>` equal; entity spellings (`&amp;` vs `&#38;`, `&nbsp;`) differ; `<a title="İ">` breaks the inner-text slice because the offset comes from the lowercased string (A6, A17, B13) | Key records `href` presence and value from the parser; inner text with character references decoded and whitespace collapsed; offsets from the original string. Decision (Andrew, 2026-12-11): inner markup (tags inside the link, e.g. an `<img>` or `<b>`) stays in the key verbatim, so a change to it is a link change |
| 3.4 | `data-uuid` removal assumes a fixed 44-character span; real content leaks out of or into the SVG/math/video key (A11, B15) | Remove exactly the parsed `data-uuid` attribute |
| 3.5 | A non-atomic `<a href>` start tag key accepts `data-href` and requires quotes (B13) | Same parser |

## Phase 4 — Matching (memory and time)

| # | Finding | Fix |
|---|---|---|
| 4.1 | Every `Match` keeps its segment (copied token slices + two maps): a 62 KB input exhausts the heap (B1, A2) | Segments are index ranges over the original arrays; `Match` keeps no segment; maps are built per range without copying arrays |
| 4.2 | `toArray` recursion depth equals the number of matches (B1, A2) | Iterative in-order traversal |
| 4.3 | Matching time is superlinear on many small changes (A2) | Measure after 4.1/4.2 with the reviewers' inputs; record numbers in this plan. A work bound with a whole-region replacement fallback is a design change: propose separately if still needed |

Measured (`diff`, Node 22, one child process per input, `--max-old-space-size=4096`, peak RSS from
`/usr/bin/time -l`; before → after Phase 4):

| Input | Size | Time | Peak RSS |
|---|---|---|---|
| `w0 X w1 X …` → `… Y`, k = 2,000 | 15 KB | 1,549 ms → 109 ms | 769 MB → 61 MB |
| k = 4,000 | 30 KB | 4,422 ms → 406 ms | 2,855 MB → 70 MB |
| k = 8,000 | 61 KB | heap exhausted (4 GB) → 1,576 ms | 4,251 MB → 86 MB |
| `<p>Paragraph N is a draft.</p>` × 32, draft → final | 1 KB | 12 ms → 5 ms | 49 MB → 50 MB |
| × 64 | 2 KB | 28 ms → 13 ms | 52 MB → 49 MB |
| × 128 | 4 KB | 141 ms → 59 ms | 70 MB → 52 MB |
| × 256 | 8 KB | 1,679 ms → 388 ms | 101 MB → 55 MB |
| × 512 | 16 KB | 5,687 ms → 3,193 ms | 152 MB → 56 MB |

Memory is now linear. Time is still superlinear: about ×4 per doubling (quadratic) on the
repeated-word input, about ×8 per doubling (cubic) on the paragraphs. Profile: `findBestMatch`
rescans the whole remaining range for every match (quadratic in the number of matches); on the
paragraphs each repeated token (`<p>`, `Paragraph`, `is`, `a`) has one candidate start per
paragraph in every segment (a further factor of n); inserting each match into the unbalanced
match tree walks a chain as long as the matches found so far (quadratic). Proposal, not done
here: keep the matches in a list and sort once (matches from disjoint segments never cross, so
the result is unchanged), and bound the candidate starts per segment with a whole-segment
replacement when the bound is hit (the design change above).
DPLA v1 → v2: `del 22 wifi dels 11`, output byte-identical to before Phase 4, 2,254 ms.

4.3 done (decision below):
- Matches are kept in a list and sorted once by before position; a check after sorting throws
  if two matches overlap or cross (only a matching defect can cause it). Output identical: the
  whole baseline fixture passed unchanged.
- difflib's autojunk rule, as in CPython `SequenceMatcher.__chain_b`: in an after list of at
  least 200 tokens, a key occurring more than floor(n / 100) + 1 times is popular and does not
  start a match. As in difflib, where popular elements are dropped from `b2j`, the start
  candidates come from a start map without whitespace and popular keys, so one lookup per token
  decides both.
- Matches extend over popular tokens: forwards as before; backwards over any run of equal
  tokens that cannot start a match (whitespace, popular), as difflib's `find_longest_match`
  extends its best match. This replaces the one-whitespace look-behind. Any equal token that
  can start a match was already tried as the start of a longer match.
- Not in difflib: in a segment whose after range is shorter than 200 tokens, popular keys may
  start a match (difflib's own floor, applied to the range; the range bounds the cost). Without
  this, a popular token alone after the last change (the document's closing `</p>`) never
  matched, and the output had both `</p>` tags: `<del>draft.</del></p><ins>final.</ins></p>`.
- Baseline: 2 of 170 cases changed (103, 138; both under 200 tokens): the backward extension
  now covers `&nbsp;` followed by spaces, so an unchanged `&nbsp;` is no longer shown deleted
  and inserted. Reviewed; fixture regenerated by `test/fixtures/regenerate_matching_baseline.js`.
- New spec `test/review_phase4_autojunk.spec.js`: the rule and its thresholds, time bounds, the
  exact 512-paragraph output, and a rebuild property for every baseline case and 8 seeded
  random documents of up to 1,200 words: removing `<ins>` and inserted elements and unwrapping
  `<del>` gives the before document, and the reverse gives the after document. Restricted
  where the renderer cannot be exact today: unchanged tokens show the after spelling (before
  side compared by token keys), whitespace that only the before side has is not shown (5.1;
  whitespace excluded), comments are removed (compared with the tokenized input), and when a
  deleted or inserted run is not a balanced fragment its unpaired tags are emitted unmarked
  (Phase 7; only text and atomic tokens compared). The property held for all cases before 4.3.

Measured (`diff`, Node 22, one child process per input, `--max-old-space-size=4096`, peak RSS from
`/usr/bin/time -l`; after Phase 5 `4e0d5ab` → after 4.3; every run marked every change):

| Input | Size | Time | Peak RSS |
|---|---|---|---|
| `w0 X w1 X …` → `… Y`, k = 2,000 | 15 KB | 109 ms → 105 ms | 60 MB → 60 MB |
| k = 4,000 | 30 KB | 433 ms → 395 ms | 70 MB → 70 MB |
| k = 8,000 | 61 KB | 1,576 ms → 1,536 ms | 87 MB → 86 MB |
| `<p>Paragraph N is a draft.</p>` × 32, draft → final | 1 KB | 6 ms → 4 ms | 49 MB → 48 MB |
| × 64 | 2 KB | 14 ms → 6 ms | 49 MB → 49 MB |
| × 128 | 4 KB | 58 ms → 9 ms | 52 MB → 53 MB |
| × 256 | 8 KB | 393 ms → 13 ms | 55 MB → 55 MB |
| × 512 | 16 KB | 3,237 ms → 28 ms | 55 MB → 56 MB |
| × 1,024 | 32 KB | 25,044 ms → 84 ms | 64 MB → 62 MB |
| × 2,048 | 65 KB | 226,223 ms → 290 ms | 84 MB → 67 MB |

The paragraphs are no longer cubic; both inputs remain quadratic (about ×3–4 per doubling),
because `findBestMatch` rescans the rest of a segment for every match. Autojunk does not help
the repeated-word input (its words are unique). A first version tested popularity with a `Set`
per token and was 15–25% slower on that input; the start map removed the cost.
DPLA v1 → v2: `del 22 wifi dels 11`, output byte-identical to before 4.3 (after 5.1), 2,341 ms.
Popular keys there: whitespace, `You`, `to`, `the`, `or`, `and`, `of`.

## Phase 5 — Rendering

| # | Finding | Fix |
|---|---|---|
| 5.1 | A whitespace-only change is dropped from the output, losing the new text (`<pre>x</pre>` → `<pre>x </pre>` outputs `<pre>x</pre>`) (A12) | Emit the after side's whitespace even when no marker is drawn |
| 5.2 | Void elements (`<br>`, `<img>` without `/`) wait for a closing tag in the pairing stack, so inserted `<br>` and its parent go unmarked (A13) | Recognize HTML void elements by lowercase name; keep them off the stack |
| 5.3 | Tag pairing is case-sensitive and splits on spaces only (`<P>…</p>`, `<p\nclass=x>`) (B18) | Parse the tag name once (case-insensitive, any whitespace) |
| 5.4 | `isSingleWhitespace` tests an array of objects, so the whitespace merge in `calculateOperations` never runs (B17) | Test the token string. If this changes the output of an existing test, stop and report |

Result: 5.1–5.4 are fixed. 5.1 changed one existing test, with Andrew's permission (decision
below): `renderOperations empty tokens should not be wrapped` now expects `text` → `text ` to
render `text ` (it had pinned the lost whitespace). DPLA v1 → v2 after 5.1: `del 22 wifi dels 11`;
the output differs from before only by 120 added whitespace characters (the after document's
newlines and tabs between inserted elements); with whitespace removed it is byte-identical. 5.4 changes no existing test
and no output: the matcher never starts a match at a whitespace key, so with the library's own
tokens a single-whitespace `equal` cannot occur; only caller-made tokens reach the merge.
DPLA v1 → v2: `del 22 wifi dels 11`, output byte-identical to before Phase 5, 2,239 ms.

Decisions (Andrew, 2026-12-11):
- 5.1: change the existing test `render_operations.spec.js` "empty tokens should not be
  wrapped" to expect `text ` (the test pinned the bug: the output lost text that is in the new
  document). Then apply the saved fix.
- 4.3: keep matches in a list sorted once (identical output), and adopt Python difflib's
  "autojunk" rule: a token that is very common in the after side (difflib: more than 1% of the
  tokens, with at least 200 tokens) does not START a match, though it can extend one. Measure
  the output differences on the baseline fixture and real data; review them.

## Phase 7 — Structural changes (balanced change regions)

Decision (Andrew, 2026-12-11): this fork is the diff we own; structural defects are fixed here,
not documented as limitations.

| # | Finding | Fix |
|---|---|---|
| 7.1 | A tag replaced around unchanged text (`<p>x</p>` → `<div>x</div>`) gives invalid HTML, `<p><div>x</p></div>`: old and new tags are emitted interleaved (A3, B12) | After operations are computed, widen every non-equal operation whose old or new tokens are not a balanced fragment (an end tag without its start, or a start without its end, within the operation) outward through neighbouring operations until both sides are balanced; render it as `<del>`(old fragment)`<ins>`(new fragment). Old tags are emitted only inside `<del>`, as whole elements |
| 7.2 | A formatting-only change (removing `<b>` around unchanged text) shows no marker (A3) | Same widening: `<p><b>x</b></p>` → `<p>x</p>` renders `<p><del><b>x</b></del><ins>x</ins></p>` |

Edge cases to test: nested changes; a widened region that meets another change (merge them);
void elements and atomic tokens inside a region (already balanced); whitespace at region edges;
a wrapper rename spanning the whole document (one large del/ins, correct); attribute-only change
on a start tag (`<p class=a>` → `<p class=b>`: tag keys ignore most attributes; record what
shows); the DPLA real-data output must still mark every Wi-Fi removal.

Result: 7.1 and 7.2 are fixed, after matching, at the end of `calculateOperations` (matching and
`test/fixtures/matching_baseline.json` are unchanged). Decisions:
- One tag pairing, `tagPartners`, computed once per side with a stack: an end tag closes the
  innermost open element of its name (elements left open inside it are unpaired, as an implied
  end); an end tag with no open element of its name is unpaired. `TokenWrapper` now uses it too
  (it paired only with the top of its stack, so a stray end tag inside an inserted element left
  that element unmarked), so the renderer and the balancing cannot disagree.
- 7.3 (added): an insertion or deletion that is not balanced is first slid, within the two
  unchanged runs around it, to the nearest balanced position (the "slider" normalization of
  line diffs; ties go earlier; each unchanged neighbour keeps at least one token). The matcher
  often places an inserted paragraph one boundary off (`b</p> <p>` between `…<p>` and `c…`);
  widening that would show an unchanged neighbouring paragraph as deleted and reinserted.
- Then `balanceOperations` widens each remaining unbalanced change to the smallest range that
  holds the partner of every tag inside it, on both sides: into an unchanged run only up to the
  needed tag (the run is split; its two sides correspond one to one); rightwards into a later
  change only up to the needed tag on that side (the remainder is a change of its own, so
  renamed siblings `<p>a</p><p>b</p>` → `<div>a</div><div>b</div>` are separate changes, though
  the matcher gave `</p><p>` → `</div><div>` as one replacement); leftwards into an earlier
  change, which is balanced, whole. Changes that only touch stay separate (not merged: merging
  would chain every renamed sibling into one change). Never outside the document. A tag with no
  partner in its own document (input not properly nested) needs nothing and is emitted as
  before.
- Rendering is unchanged: a widened change is a replace, rendered as the existing `TokenWrapper`
  does for any balanced run — deleted elements keep their tags with `data-diff-node="del"`,
  their text in `<del>`; then the inserted side likewise. So `<p>x</p>` → `<div>x</div>` gives
  `<p data-diff-node="del" data-operation-index="0"><del data-operation-index="0">x</del></p>`
  `<div data-diff-node="ins" data-operation-index="0"><ins data-operation-index="0">x</ins></div>`,
  not `<del><p>x</p></del>`: `<del>`/`<ins>` around `<li>`, `<tr>` or `<td>` is invalid there, and
  an HTML parser moves it out of a table. Old tags appear only in elements marked deleted.
- Attribute-only change of a start tag (`<p class="a">x</p>` → `<p class="b">x</p>`): the keys
  are equal, the output is the after document `<p class="b">x</p>` with no marker. A changed
  `href` on a non-atomic `<a>` is a key change and shows the whole element deleted and inserted.
- Linear time: partners once per side; each token is scanned once when it joins a change; an
  earlier change taken in is not rescanned; each slide step is O(1) (a count of tokens whose
  partner is outside the run). Measured `calculateOperations` on nested `<span>` × n with the
  outer element renamed (one change of the whole document): 40,003 tokens 24 ms, 80,003 47 ms,
  160,003 92 ms, 320,003 191 ms, 640,003 378 ms. On DPLA v1 → v2 (184 K tokens) the added time is
  within run-to-run noise of matching.

Tests: `test/review_phase7.spec.js` (7.1, 7.2, 7.3 slides, edge cases, and for every baseline
case, the 8 seeded random documents and 14 structural pairs in both directions: output properly
nested, checked by an independent tokenizer in `test/helpers/structure.js`; every change balanced;
both documents rebuilt). The 4.3 rebuild property in `test/review_phase4_autojunk.spec.js` is now
the full structural form for every case (its "unbalanced: text and atomic tokens only" branch is
gone). Remaining documented losses: comments (removed by the tokenizer), the before document's
spelling of unchanged tokens, whitespace only the before document has (5.1), and, only for inputs
that are not properly nested, the tags without a partner in their own document (compared
without those tags). Before the fix 63 tests of the two specs failed. A scratch fuzz (6,000
diffs of nested random documents, average 1,341 tokens, with renames, wraps, unwraps, inserts
and deletes) found no failure; the old output was improperly nested in 2,898 of 3,000.

Real data: DPLA v11 → v12 output byte-identical; "Botswana" and "Rwanda" each inside an `<ins>`.
DPLA v1 → v2: `del 22 wifi dels 11` → `del 23 wifi dels 11` (`<ins>` 43 → 45), 1.8–2.2 s (2.0 s
before); old output improperly nested (5 errors), new output properly nested, both sides rebuilt.
Six changes differ, every other operation is identical:
1. Inserted "Accessory Notifications Framework" / "Accessory Live Activities Framework"
   definitions: the insertion began `</p> <p>…` (lone tags emitted unmarked); slid one token
   later, the new paragraphs are marked as inserted elements. The adjacent "Wi-Fi " deletion is
   unchanged.
2. Inserted "Family Controls Framework" / "Forwarding Information": the insertion began inside
   the next term's `<p>“<strong>`; slid earlier to begin at its own `<p>`.
3. Inserted "Foveated Streaming Framework" / "Foveated Streaming Information": as 2.
4. Deleted "FOSS" definition: the deletion left FOSS's own `<p>“<strong>` unmarked and deleted
   the next paragraph's; slid earlier, the FOSS paragraph is one deleted element.
5. `<strong>Section 3.3.8(J)</strong>` → `Section <strong>3.3.8(J)</strong>`: the old output had
   no marker and an unclosed `<strong>` (bold to the end of the document); now one change, the
   old strong element deleted, `Section ` and the new strong element inserted.
6. Inserted "Attachment 13" heading: its `<h3>` was matched with Schedule 1's (tag keys ignore
   attributes) and left unmarked; slid earlier, the new heading is an inserted element.

## Phase 6 — CLI, typings, packaging, metadata

| # | Finding | Fix |
|---|---|---|
| 6.1 | Empty input files rejected (A16, B) | A zero-byte read is a valid empty document |
| 6.2 | Invalid `-t` and write failures crash with a stack trace (B) | Clear message, exit code 1 |
| 6.3 | Output path can be one of the inputs (A14) | Reject when the output resolves to an input (`realpath`, and same device + inode when it exists) |
| 6.4 | `htmldiff-cli.js` is git-ignored and never built on publish (A15, B) | `prepack` builds it; verify with `npm pack --dry-run` |
| 6.5 | `files` ships `test/*` and `sample/*` (B) | Ship only `js/htmldiff.js`, `js/htmldiff.d.ts`, `htmldiff-cli.js`, `README.md`, `LICENSE` |
| 6.6 | Typings omit exported helpers; typings, doc comment and CLI help list the default atomic tags without `a` (A20, B) | Declare `htmlToTokens` and token type; correct the lists; CLI version read from `package.json` |
| 6.7 | Package identity | Name `drew-node-htmldiff`, version `1.0.0` (breaking: link keys, word tokens, option validation), repository/homepage/bugs → `github.com/drewster99/drew-node-htmldiff`, maintainer Andrew Benson; original author and contributors kept; `LICENSE` keeps idesis's notice and adds a line for the fork's changes |

Result: 6.1–6.7 are done.
- 6.1–6.3, CLI (`htmldiff-cli.ts`): a zero-byte input is an empty document; an unreadable input,
  an invalid option (the library's `TypeError` message), a repeated or unknown option, and a
  failed write print `htmldiff-cli: <message>` to stderr and exit 1 without a stack trace (an
  exception other than `TypeError` from `diff` is a defect and still shows its stack); an
  existing output is refused when its real path or its device + inode equals an input's
  (spellings with `..`, absolute paths, symbolic links either way, hard links). A missing output
  path cannot be an input (both were just read). The check and the write are not atomic: a link
  created between them is not caught. `--version` prints the version from `package.json`, which
  the usage header reads too; `pkg.json` lists `package.json` as an asset for the binaries.
- 6.4/6.5: scripts `build` (tsc), `make` (lint via `premake`, then `build`), `prepack`
  (`npm run make`), `pretest` (`build`, then `typingstest`). `npm pack --dry-run` lists exactly
  `LICENSE`, `README.md`, `htmldiff-cli.js`, `js/htmldiff.d.ts`, `js/htmldiff.js`,
  `package.json`; with `htmldiff-cli.js` absent, `prepack` rebuilt it and it was listed.
- 6.6: `js/htmldiff.d.ts` declares `diff.htmlToTokens(html, atomicTags?)` and `diff.Token`
  (`{ string; key }`), documents the `TypeError`, and lists the default atomic tags with `a` and
  `textarea` (CLI help likewise; README fixed). Other exports (`findMatchingBlocks`,
  `calculateOperations`, `renderOperations`) are internal: used by the tests, not documented,
  not declared. Typings test: `test/typings/usage.ts`, compiled by `npm run typingstest`
  (`tsc --noEmit`, part of `npm test`); against the old typings it fails (no `htmlToTokens`, no
  `diff.Token`).
- 6.7: name `drew-node-htmldiff`, version 1.0.0, maintainer Andrew Benson (no email), repository,
  homepage and bugs (issues URL only) on GitHub; `identifier` and `companyname` removed (used by
  no script); `copyright` gains the fork's line; `LICENSE` keeps idesis's notice and adds
  `Copyright (c) 2026 Andrew Benson (changes in drew-node-htmldiff)`. `engines.node` is
  `>=10.0.0`: the tokenizer's `/[\p{L}\p{N}\p{M}_#@]/u` needs Unicode property escapes, shipped
  without a flag in V8 6.4 / Node 10.0.0; everything else is ES2015 (`Set`, `Map`,
  `codePointAt`, `String.fromCodePoint`, `startsWith`, sticky regular expressions) and the CLI
  compiles to ES2015-level syntax. Determined from the source; not run on Node 10 here.
  `package-lock.json` regenerated with `npm install --package-lock-only` for the new
  name, version and engines.
- Tests: `test/review_phase6_cli.spec.js` (20 cases; against the old CLI 16 failed, the 4 that
  passed cover behaviour that is unchanged) and the typings test. No existing test changed.
- README rewritten for release (install, changes from 0.9.4, known behaviour); `CHANGELOG.md`
  added.

## Validation

- Each finding above has a regression test that fails before its fix and passes after.
- `npm test`, `npm run make`, `npm run testsample` pass; `npm pack --dry-run` lists exactly the
  shipped files.
- Performance: the reviewers' inputs (62 KB repeated-word change; 400 K-char `data:` image and
  comment; 80 K `<`) finish, with times recorded here.
- Real data: DPLA v1 → v2 still marks all 10 "Wi-Fi" removals; time recorded.
- A second independent review (two reviewers) of the finished fork finds no new High.

## Phase 8 — Second review (Review 2: A2 = first reviewer, B2 = second reviewer), 2026-12-11

Both reviews of `3ce6b89` found no improper nesting from properly nested inputs over ~19,600
randomized diffs; the findings below come from targeted inputs. All are fixed here (the fork is
ours; no limitation is left documented-but-unfixed unless stated as a decision).

### 8A — Tokenizer
| # | Finding | Fix |
|---|---|---|
| 8A.1 | Unclosed attribute quote: markers land inside the attribute; inert input becomes live script (B2-1, High) | As in the HTML tokenizer: an unclosed quoted value runs to the end of input; the whole rest is one tag token, never split or wrapped |
| 8A.2 | `=` at the start of an attribute name (`<p ="x>…`) read as a value: text changes hidden (B2-2); `<div data-url=/a/>` treated as self-closing, crossing tags (A2-1) | One attribute state machine (HTML tokenizer states: before name, name, after name, before value, quoted/unquoted value, self-closing start tag) shared by `endOfTag`, `parseStartTag`, void/self-closing detection and atomic scanning |
| 8A.3 | Comment removal concatenates text: `&<!--x-->copy;` becomes `&copy;` (renders ©) (A2-2) | Text joined across a removed comment keeps the comment in its token `string` (output reproduces the input bytes); only the `key` is joined |
| 8A.4 | Raw-text elements outside the atomic list (`title`, `xmp`, `noscript`, `noembed`, `noframes`, `plaintext`, and `script`/`style` when a caller list omits them) get markers inside; an atomic scan does not skip raw-text children (`<a><script>"</a>"</script></a>`) (A2-3, B2-6) | Raw-text and escapable-raw-text elements are always single tokens regardless of the atomic list; atomic end scanning jumps over raw-text children; `plaintext` runs to end of input |
| 8A.5 | Unterminated `<!--` / `<![CDATA[` emitted raw: the browser comments out the rest, hiding later changes (B2-5) | Follow HTML: an unterminated comment runs to end of input (and is removed like any comment); `<![CDATA[` outside foreign content is a bogus comment ending at the first `>`; inside svg/math CDATA follows its own rule |
| 8A.6 | Tag-name case folding uses Unicode lowercasing (`<x-Å>` = `<x-å>`) (A2-10) | ASCII-only case folding everywhere (names, keys, pairing) |
| 8A.7 | Character references: only a few named references decoded; `&copy;` ≠ `©`; numeric 0x80–0x9F not remapped (A2-11) | Use the `entities` package (`decodeHTML`, `decodeHTMLAttribute`) — the library's first runtime dependency, chosen over embedding the 2,231-entry table |

Result: 8A.1–8A.7 are fixed. Tests: `test/review_phase8a.spec.js` (63 cases). Before the fix 46 of
the first 62 failed; the other 16 pin behaviour that already held and must keep holding. The 63rd
(a word holding 50,000 comments keyed in linear time) guards a quadratic slip made and fixed
during this phase.
- 8A.2: `scanTag` follows the HTML tokenizer's tag states (tag name, before/after attribute name,
  attribute name, before attribute value, double/single/unquoted value, after quoted value,
  self-closing start tag). `readMarkupAt` (comment, CDATA, bogus comment, tag) is built on it, and
  every consumer uses them: the tokenizer, the atomic and raw-text element scans, `parseStartTag`,
  the link content key, and `readTag` (`isTag`, `isVoidTag`, `pairingTag`). Self-closing only when
  `/` is read in the self-closing start tag state. `endOfTag`, the `TAG_NAME` regex and the old end
  tag check (`</name\s*>` only) are gone: an end tag ends where `scanTag` ends it
  (`</a title=">">`, `</title/>`). Whole-element keys find the end tag with the tokenizer's own
  element scans.
- 8A.1: a tag the input ends inside (unclosed quote, no `>`) is one token to the end of input.
  Such tokens, and the other constructs that run to the end of input (raw-text element without its
  end tag, `plaintext`, unclosed bogus comment, unclosed CDATA in svg/math), carry
  `unterminated: true` and are keyed by their exact text. Decision (not in the table): whatever
  follows such a token in the output is read as part of it (a quote in a later marker closes its
  open value and turns the text after it into live markup), so `render` never wraps one and emits
  it last, and emits at most one: the after document's, else the before document's when it was
  deleted. Neither shows anything in a browser, so dropping the before one when both exist hides
  nothing. Typings declare `Token.unterminated?: true`.
- 8A.3: a word keeps the comment inside it in its `string`; `textKey` decodes each piece between
  comments separately, so `&<!--x-->copy;` keys as the text `&copy;`. A comment after a word's last
  character is still removed.
- 8A.4: `RAW_TEXT_TAG_NAMES` gains `noscript`. Raw-text elements and `plaintext` are single tokens
  whatever the atomic list (outside svg/math); an unclosed one runs to the end of input (was: start
  tag, then text tokens). Atomic scans of HTML elements jump over raw-text children; in svg/math
  (`<svg><title>`) children are markup. Foreign content is tracked by counting svg/math start and
  end tags; HTML's tree-construction breakouts and the script-data escape states
  (`<!--<script>` inside a script) are not modeled.
- 8A.5: an unterminated comment runs to the end of input and is removed. `<![CDATA[` is a CDATA
  section only in svg/math content; elsewhere it is a bogus comment ending at the first `>`, kept as
  a token like `<!DOCTYPE>` and `<?…?>`. Bogus comments inside atomic scans end at their `>`. `</`
  at the end of input is text.
- 8A.6: `asciiLowerCase` for tag names, attribute names, keys and pairing.
- 8A.7: `entities` `^7.0.1` (7.0.1, the latest major with a CommonJS build; 8.x and 9.x are ES
  modules only and need Node ≥ 20.19, which would break the `engines` `>=10.0.0` promise and the
  `pkg` node18 binaries). Text keys: `decodeHTML`, then `&`, `<`, `>` re-escaped, whitespace
  (U+00A0 included) collapsed; attribute values: `decodeHTMLAttribute`. Loading: CommonJS
  `require('entities')`; AMD `define(['entities'], …)`, detected by `define.amd` (so 8D.3 is done);
  a plain script needs the global `entities` and otherwise throws an `Error` at load naming the
  package (no fallback). README says so.
- Existing tests changed to pin the more correct behaviour (standing permission): 2.1 an unclosed
  quote runs to the end of input; 2.3 an unclosed `<script>` is one token (an `<svg>` case added
  for the non-raw path); 2.4 an unterminated comment is removed, and a comment inside a word stays
  in its string (its key, still joined, is asserted); 2.5 CDATA cases moved into svg content, an
  unterminated CDATA is one token; 2.6 a textarea is one token when a caller list omits it;
  `matching_baseline.json` cases 37 and 41 (the 2.4/2.5 inputs) regenerated. Test helpers made to
  follow HTML too: `structure.js` (a quote opens only a value, state-based self-closing, ASCII
  folding, `noscript`/`plaintext`, CDATA in svg/math, raw-text tokens treated as single tokens) and
  Phase 7's `isBalanced`. Phase 7's structural cases gained 9 adversarial pairs; the new spec runs
  10 through the same rebuild check.
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, output byte-identical to before 8A, 2.0 s; every
  token string and key of both documents is identical (no comments, no `/>`; references are only
  `&nbsp;` and `&amp;`). The last two snapshots of every other site: tokens, keys and diffs
  identical.
- Tokenizer time stays linear on adversarial shapes (unclosed `<a>` and `<svg>`, raw-text children,
  runs of `</`, long attribute names, runs of `&`, many comments inside one word): 400 K characters
  in at most 80 ms.

### 8B — Keys and rendering structure
| # | Finding | Fix |
|---|---|---|
| 8B.1 | `<head>` change renders two heads; browser moves them into body; deleted `<style>`/`<link>`/`<script>` in a `<del>` still act on the page (A2-4, B2-7) | A changed `head` emits only the after head with `data-diff-node="changed"` on its start tag. Deleted active elements (`style`, `link`, `script`, `meta`, `base`) are emitted inside `<template data-diff-node="del">` (inert, not rendered) |
| 8B.2 | `<colgroup><ins><col></ins>` is reparsed into two colgroups (A2-4) | Void elements whose parents restrict content (`col`, `source`, `track`, `param`, `area`, `base`, `link`, `meta`) are marked by a `data-diff-node` attribute, never wrapped |
| 8B.3 | Link key trims and collapses inside inner tags: `pre<a> fix</a>` → `pre<a>fix</a>` unmarked; inner `alt="one  two"` changes hidden (A2-5) | Collapse whitespace runs in text to one space without trimming; inner tags are kept verbatim |
| 8B.4 | `iframe srcdoc` and `object` fallback content not in keys (A2-6) | Include `srcdoc` (presence + value) and the element's content |
| 8B.5 | Optional end tags (`<ul><li>A</ul>`) not paired: deletion leaves an empty `li` (A2-7) | Tag pairing applies HTML's implied end tags (li, dt, dd, p, option, optgroup, tr, td, th, thead, tbody, tfoot, colgroup, rt, rp): implicit closes are zero-width partners |
| 8B.6 | Input already carrying `data-diff-node` / the operation-index attribute: ambiguous output (A2-8) | These attribute names are reserved: an input start tag carrying one throws `TypeError` (documented) |
| 8B.7 | Whitespace-sensitive atomic content (`textarea`, `script`, `style`, `pre` inside atomic) compared with whitespace collapsed (A2-9, B2-10) | Whitespace-sensitive elements compare their raw content |
| 8B.8 | Deleted elements keep their `id`: duplicate ids (B2-13) | In elements emitted as deleted (`data-diff-node="del"`), `id` becomes `data-diff-deleted-id` |

Result: 8B.1–8B.8 are fixed, with the 8A notes (deleted unterminated script, whitespace-sensitive
raw text outside the atomic list, `/` on HTML elements). Tests: `test/review_phase8b.spec.js` (72
cases); against `e3ff265` 56 failed, the other 16 pin behaviour that already held (inserted active
elements stay active, other voids still wrapped, title whitespace, names in text/raw text, …).
Phase 7's structural property gained 9 pairs (all 9 failed before).
- 8B.5 (decision): an implied end is a zero-width **token**, not only a pairing position:
  `readStructure` (the one pairing, replacing `tagPartners`/`pairingTag`/`isVoidTag`/
  `isWrappable`) finds the implied ends, and `tokenize` inserts `{string: '', key: '</li>',
  implied: true}` there. Positions alone were not enough: in a replace the deleted side renders
  first, so a deleted `<li>` that implicitly closes the shared li put the inserted text outside it
  (`<ul><li>A<li>B</ul>` → `<ul><li>A X</ul>`), and the matcher could not align an implied end
  with a written one. As tokens, `<li>A</ul>` and `<li>A</li></ul>` are equal, and in a change the
  renderer writes the end tag out (same DOM; whatever follows cannot land inside). Rules: the
  table of the optional-tags section (li, dt, dd, p with its block list, rt, rp, optgroup,
  option, thead, tbody, tfoot, tr, td, th; colgroup ended by any start tag but col/template; hr
  ends p, option, optgroup); a start tag ends the deepest such element it can reach through
  elements that may end with their parent (`<li><p>a<li>`, `<optgroup><option>a<optgroup>`); a
  parent's end tag, and the end of the document (before a final unterminated token), end them;
  a p inside a, audio, del, ins, map, noscript, video or a custom element is not implied (input
  not properly nested). Elements in svg/math content never get implied ends. Not modeled: the
  parser's refusal to close special elements at "any other" end tags, adoption agency, caption,
  implied tbody start tags. `O(n log n)`: the element a start tag ends is found by binary search
  over per-name stacks (80,000 nested `<thead>` then 80,000 `<br>`: 98 ms).
- `/` on a non-void HTML element is ignored (`<div/>` needs `</div>`; atomic `<a/>` scans to
  `</a>`); in svg/math and on svg/math themselves it completes the element.
- Rendering (`renderChange` replaces `TokenWrapper`/`wrap`/`OPS`) uses the document-level
  partners, so a change marks exactly the elements balancing kept whole. An unpaired start tag
  (an unclosed atomic `<a>`) is now emitted unwrapped (was inside `<ins>`).
- 8B.1: applies to whole (atomic) head tokens: both heads in changes → only the after head, with
  `data-diff-node="changed"`; head only deleted → inert; only inserted → `data-diff-node="ins"` on
  its start tag. Deleted style/script/link/meta/base, and deleted whole elements **holding** one
  (an svg icon with a `<style>`, a link with a script), go into
  `<template data-diff-node="del" data-operation-index="N">` per token (decision: inert beats
  visible for a deleted svg whose style would restyle the page). A deleted unterminated
  script/style is emitted after an open `<template …>` (nothing may follow it).
- 8B.2: col, source, track, param, area and inserted link/meta/base get `data-diff-node` and the
  operation index on the tag (before the `/` of `/>`), never a wrapper.
- 8B.3/8B.4/8B.7: one `contentKey` for links, object fallback content, head and caller-listed
  atomic elements: text canonical, each whitespace run one space, not trimmed (kept inside
  pre/listing); tags verbatim (decision: also the element's own start tag in the fallback key,
  which collapsed before); comments ignored; raw-text children by `rawTextKey`. Raw text: script,
  style, textarea, xmp raw; title, iframe, noembed, noframes, noscript collapsed (decision for
  title: the browser strips and collapses it when shown); the newline HTML drops after
  `<textarea>`, `<pre>`, `<listing>` is ignored; textarea/title references decoded. iframe key:
  `src` and `srcdoc` (presence + decoded value) and content, other attributes ignored (an iframe
  without src was keyed by its whole text). object key: `data` and content.
- 8B.6: checked on both input strings before the identical-input shortcut (identical inputs throw
  too), for every complete start tag outside comments and raw text, inside atomic elements too;
  an unterminated tag never becomes an element and is not checked. `renderOperations` checks its
  tokens. Non-string inputs are skipped (8D.1 will reject them).
- 8B.8: renamed on start tags marked `del`, on marked voids, and on the leading start tag of
  deleted wrapped tokens (img, atomic link, svg); ids inside an atomic token and in inert
  templates are left alone.
- Existing tests changed to pin the more correct behaviour (standing permission): `diff.spec.js`
  widget-equality now differs only by `class` (fallback content counts); 2.6 textarea "unchanged"
  case uses equal whitespace; 3.2 deleted script is inert, and the whitespace-equality case uses
  a custom atomic tag (script whitespace counts); Phase 7 nesting check uses `<b><i>x</b></i>` and
  `<div>x` (`<p><div>` and `<p>x` are now properly nested); Phase 7 `isBalanced` reads implied
  tokens and ignores `/` on HTML elements; 8A.4 deleted style/script and the link holding a script
  are inert, the atomic head case shows one changed head. `matching_baseline.json` regenerated:
  37 cases changed, 36 by implied end tokens, case 43 by textarea whitespace (8B.7); no other key
  changed. `structure.js` now models implied ends, HTML/foreign self-closing and the new markers
  (template unwrap, `data-diff-deleted-id`, `changed`); the after document is compared with
  implied ends written out (`explicitEndTags`).
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, output byte-identical to before 8B, 1.9 s. All
  consecutive snapshot pairs of every site with two or more snapshots plus 30 changed HIG pages
  (66 documents; 2 DPLA snapshots without `.main-content` skipped): 6 outputs changed, every
  difference an `id` → `data-diff-deleted-id` rename (142 in all); all 66 outputs properly
  nested. A scratch fuzz of 4,500 random documents with omitted end tags (lists, tables, dl, p,
  `<div/>`), both directions: no nesting or rebuild failure.

### 8C — Matching
| # | Finding | Fix |
|---|---|---|
| 8C.1 | Autojunk regression: ranges made only of popular tokens shown wholly replaced (a Yes/No table: 16 → 1,455 cells marked; 120 repeated words) (A2-12, B2-3) | Peel equal prefix/suffix of every range before matching; a range of 200+ tokens with no match under the popular rule is retried with popular tokens allowed to start |
| 8C.2 | Matching time grows 4–8× per doubling (138 KB: 10.7 s; 275 KB: 43 s with every 10th paragraph replaced) (B2-4, A2) | Anchor large ranges first with tokens unique in both sides (patience-diff anchors, longest increasing subsequence), then run the existing matcher between anchors. Measure the growth; target near-linear on typical documents |

Result: 8C.1 and 8C.2 are fixed in `findMatchingBlocks`; `findBestMatch`, the popular-token rule
and rendering are unchanged. Each range is handled in three steps:
1. 8C.1 peel: in a range of 200 or more after tokens (where popular tokens may not start a
   match) the equal prefix and suffix are matches. Decision: not below 200 — there every key may
   start a match and the longest-match search already finds them; peeling there only changed
   which of two equal matches won (an equal suffix `</p>` taken from a later paragraph, so two
   existing `renderOperations` tests and a ported Ruby test would have changed for the worse).
2. 8C.2 anchors (`findAnchors`), for a range of 1,000 or more tokens on either side
   (`ANCHORED_RANGE_MINIMUM_TOKENS`): tokens unique in both sides, reduced to a longest increasing
   subsequence; each anchor is extended over the equal tokens around it (`anchorMatches`), and
   the gaps are ranges. Whitespace and implied end tokens never anchor (their keys still count).
   Decisions beyond the row, each forced by a measured failure:
   - Runs as anchors (`ANCHOR_KINDS`): when single tokens are not good enough, unique runs of 4,
     then 16 tokens, then runs of 16 occurring equally often (≤ 8 times) in both sides, paired
     in order. Filler text from a 70-word vocabulary has almost no unique token (2.3 s at 141 KB,
     83 s at 563 KB with single-token anchors only); a document whose paragraphs all occur twice
     has no unique run at all. Runs are hashed from per-key numbers (`numberKeys`, `runHash`);
     every kept pair is compared key by key, so a hash collision can only lose an anchor.
   - "Good enough" (`GOOD_ANCHORED_SHARE`): anchors whose matches cover a quarter of the shorter
     side. In the doubled document two rare words were the only unique tokens and tied the start
     of one document to the middle of the other; the coverage test rejects such sets.
   - Strong anchors (`strongAnchorMatches`): when anchors with matches of 16+ tokens are good
     enough, only they split the range. In App Review Guidelines 2025-06 → 2025-11 the word
     "Creator", moved from a deleted sentence to a new one, was unique in both sides; anchoring it
     showed section 1.2.1 wholly replaced (327 unchanged tokens marked). Short anchors are left to
     the longest-match search inside the (small) gap. Pinned by a synthetic test.
   - Threshold 1,000: below it the longest-match search runs unbudgeted; its worst range
     (490 repeated words with edits) costs 58 ms at 1,000 and 5.1 s at 4,000; at 250 the budget
     replaced such ranges whole. On the real data and the shapes below 250–4,000 gave the same
     output and times within noise, and no baseline case changed at any of them.
3. Otherwise `findBestMatch`, and 8C.1's retry: a range of 200+ after tokens with no match under
   the popular rule is searched again with popular tokens allowed to start.
- Work budget (decision; the row allowed one if needed): adversarial shapes without anchors
  stayed quadratic or worse — one word repeated with 40 edits: 2,000 words 7.3 s, 4,000 words
  66 s; two-word text 16,000 words 16 s; 200 blocks of 480 repeated words, each below the
  anchoring size, 10 s. `WORK_BUDGET_PER_TOKEN` = 64 units per token of both documents, charged
  for start candidates in large unanchored ranges, for every retry search, and for anchor
  searches that find no good anchors. Once spent, large unanchored ranges and retries are
  skipped: such a range has no matches, so `calculateOperations` makes it one change and the
  Phase 7 balancing makes it balanced (the same treatment those ranges had before 8C.1).
  Budget used: typical documents and every real document except two ≈ 0; the most, 46 units
  per token, by HIG shareplay (heavily rewritten). The fallback is pinned by a rebuild test.
- `sortedMatches` now joins matches that touch in both documents (one unchanged run, one match).
- Matching baseline: 0 of 170 cases changed (every case is below the anchoring size or peels to
  the same matches), so `matching_baseline.json` was not regenerated.

Measured (`diff`, Node 22, best of 3 in a fresh process, load average 7–10; before = `64619ea`,
after = 8C; every run marked every change; markers equal unless noted):

| Input | Size | Before | After |
|---|---|---|---|
| Every 10th paragraph replaced, filler (70 words) × 200 | 36 KB | 130 ms | 12 ms |
| × 400 | 70 KB | 484 ms | 24 ms |
| × 800 | 141 KB | 1,767 ms | 55 ms |
| × 1,600 | 281 KB | 8,354 ms | 100 ms |
| × 3,200 | 563 KB | 72,151 ms | 196 ms |
| Every 10th paragraph replaced, prose (600 words, skewed) × 200 | 38 KB | 65 ms | 13 ms |
| × 400 | 76 KB | 193 ms | 21 ms |
| × 800 | 151 KB | 583 ms | 42 ms |
| × 1,600 | 301 KB | 2,210 ms | 86 ms |
| × 3,200 | 605 KB | 16,088 ms | 250 ms |
| `w0 X w1 X …` → `… Y`, k = 2,000 | 15 KB | 92 ms | 6 ms |
| k = 4,000 | 30 KB | 342 ms | 16 ms |
| k = 8,000 | 61 KB | 1,306 ms | 23 ms |
| k = 16,000 | 130 KB | 6,230 ms | 65 ms |
| `<p>Paragraph N is a draft.</p>` × 512, draft → final | 16 KB | 19 ms | 4 ms |
| × 1,024 | 32 KB | 67 ms | 7 ms |
| × 2,048 | 65 KB | 249 ms | 19 ms |
| × 4,096 | 131 KB | 976 ms | 27 ms |
| Paragraphs twice each, every 10th second copy replaced, × 400 | 151 KB | 1,008 ms | 63 ms |
| × 1,600 | 609 KB | 14,039 ms | 291 ms |
| Paragraph order reversed × 1,600 | 303 KB | 926 ms | 290 ms (`<ins>` 1,616 → 1,599; budget spent) |
| One word × 2,000 / 4,000 / 8,000, every 50th changed | 4–16 KB | 2 / 3 / 5 ms | 23 / 46 / 86 ms (both: one whole replacement; budget spent) |
| Two words at random × 4,000, 1% changed | 8 KB | 3 ms (one whole replacement) | 8 ms (40 insertions, 38 deletions) |
| Two words × 16,000 | 31 KB | 13 ms | 62 ms (both one whole replacement; budget spent) |
| 200 blocks of 480 repeated words with edits | 189 KB | — | 880 ms (329 insertions; budget spent) |
| DPLA v1 → v2 | 184 K tokens | 1,911 ms | 104 ms |

Growth from the smallest to the largest typical input is ×1.7–2.3 per doubling (near-linear); the
step in the prose rows between 1,600 and 3,200 paragraphs is where single words stop being unique
and runs are hashed (linear beyond it). Quality: the Yes/No table (30/100/300 rows, 5 columns, 2
cells edited) marks exactly the 2 edited cells (before: 65/205/605 with this generator; the
reviewer's 105/455/1,455; commit `1bf10c1` 2); 3,000 common words with 2 edits: 2 words deleted
(before 1,201); `"x ".repeat(120) + "A"` → `+ "B"`: only A and B marked.

Tests: `test/review_phase8c.spec.js` (36 cases). Against `64619ea` 24 of 34 failed (the run
before the blocks cases were added); the 10 that passed pin behaviour that held (rebuild of each
shape, one match per unchanged run, the "Creator" case — which failed with single-token anchors
before strong anchors were added — and the growth of shapes the old matcher replaced whole).
Growth tests compare the best of 3 runs at sizes n and 4n (linear ≈ ×4, quadratic ≈ ×16; bound
×8) through `test/helpers/timing.js`. Existing timing tests changed (standing permission), none
loosened in what they detect:
- Growth ratio instead of an absolute limit: Phase 4 62 KB repeated-word (10 s), Phase 4.3
  512 paragraphs (1 s) and repeated-word (5 s), Phase 7 widening (2 s; failed at load 65–80).
- Best of 3 with the same limit: Phase 2 unclosed atomic tags and 2.8 tokenizer (1 s), Phase 3
  key computation (100 ms), Phase 8A comments in a word (1 s).
- Phase 1 backtracking pattern: best of 3, limit 100 → 20 ms — matching that input against
  `(a|aa)+` backtracks for about 45 ms, so the old limit could not detect it.

Real data: DPLA v1 → v2 `del 23 wifi dels 11`, `<ins>` 45, 101–104 ms (was 1.9 s); one
difference: the deleted "FOSS" paragraph's change takes the newline after it instead of the one
before (a one-token slide; same text marked). All snapshot pairs (66 documents; 2 DPLA snapshots
without `.main-content` skipped): 50.2 s → 1.7 s in all; 22 outputs changed, all 66 properly
nested, both documents rebuilt from every output, and no change between snapshots lost: 20 mark
exactly the same text (whitespace or one token at a change's edge moved; `<ins>`/`<del>` counts
equal, unchanged-token counts equal except DPLA 2026-06-08, one whitespace token inside a
replacement), 2 mark less: Enterprise Agreement 2026-10-14 (146 more unchanged tokens shown
unchanged; `<ins>` 170 → 182, `<del>` 206 → 218 as large replacements split) and HIG shareplay
(17 more; `<ins>`/`<del>` +5 each). No document's `<ins>` or `<del>` count decreased.

### 8D — API, CLI, packaging, docs
| # | Finding | Fix |
|---|---|---|
| 8D.1 | Non-string `before`/`after` accepted or crash internally (B2-8) | `TypeError` unless both are strings |
| 8D.2 | `atomicTags`: valid custom element names (`my_widget`, `x.y`) rejected; `''` throws although 0.9.4 treated it as the default (B2-11) | Accept HTML custom-element name characters; `''` means the default list (as 0.9.4) |
| 8D.3 | UMD wrapper ignores `define.amd` (B2-12) | Check `define.amd` |
| 8D.4 | CLI: stdout write failure exits 0 (A2-13); check-then-write race (A2-14); argument errors on stdout; `--help` exits 1; extra trailing newline; any `TypeError` from `diff` shown as an option error (B2-9, B2-14) | Checked writes for stdout; open the output without truncation, compare identity of the opened file with the opened inputs, then truncate and write through the descriptor; diagnostics on stderr; `--help` exit 0; exact output bytes; options validated by an exported `InvalidOptionError` (a `TypeError` subclass) |
| 8D.5 | README performance claim understated; README links a changelog not shipped; token `string` documentation (A2, B2) | Correct the claims with the 8C measurements; ship `CHANGELOG.md`; document token `string`/`key` precisely |

Result: 8D.1, 8D.2, 8D.4 and 8D.5 are done (8D.3 was done in 8A). Tests:
`test/review_phase8d.spec.js` (37 cases); against `8301eb5` 28 failed, the 9 that passed pin
behaviour that already held (options checked before inputs, a reserved attribute already gave a
clean CLI message, directory/read-only/`/dev/null` outputs, a longer output fully replaced, an
unreadable input, the two README example checks). The typings test gained the error classes
(7 errors against the old typings).
- 8D.1: `diff` throws `TypeError` (`before must be a string; got number`) unless both inputs are
  string primitives (a `String` object is rejected), after the options and before
  `rejectReservedAttributes`; `htmlToTokens` likewise for `html` (decision: the same rule for
  the other public entry point). `diff(null, null)` no longer returns `null` through the
  identical-input shortcut. Plain `TypeError`, not `InvalidOptionError`: a wrong argument type,
  not a rejected option.
- 8D.2: a name is an ASCII letter followed by ASCII letters and PCENChar (`-`, `.`, digits, `_`,
  the spec's non-ASCII ranges), so every HTML tag name, every valid custom element name and the
  reviewer's `my_widget`, `x.y` are accepted; ASCII case folding only (`x-É` does not match
  `<x-é>`). `''` is the default list (0.9.4 source checked: `atomicTags ? … : default`); `' '`,
  `'a,'` and other empty names still throw.
- 8D.4: `InvalidOptionError` and `ReservedAttributeError` (ES2015 classes extending `TypeError`,
  `name` on the prototype) are exported as `diff.InvalidOptionError`/`diff.ReservedAttributeError`
  and declared in the typings; every option check throws the first, `rejectReservedAttributes`
  the second (decision per the 8B.6 note: an input error, reported cleanly by the CLI). CLI
  (`htmldiff-cli.ts`, rewritten around `main`): inputs are opened, `fstat`ed (bigint, exact
  inode numbers) and read through their descriptors, which stay open (so an inode cannot be
  reused before the comparison); the output is opened `O_WRONLY|O_CREAT` without truncation,
  its descriptor `fstat`ed and compared by device + inode with the inputs, then (regular files
  only; a device such as `/dev/null` is not truncated) `ftruncate`d and written through the
  descriptor; the `realpath` check is gone (device + inode covers every spelling and link). The
  race is tested by a preload that swaps the output path for a hard link to the before file at
  the moment the CLI opens it (old CLI: before file overwritten). stdout: `process.stdout.write`
  of the exact bytes with an `error` listener and a completion callback (EPIPE from a closed
  pipe, EBADF from a read-only descriptor → `Couldn't write to stdout: …`, exit 1); diagnostics
  are written with `writeSync(2, …)` so they are complete before `process.exit`. Invalid
  command lines (fewer than three file names, unknown, repeated or value-less option) print a
  message and the usage to stderr, exit 1; `--help` and `-h` (decision: `-h` added) print the
  usage to stdout, exit 0. A `TypeError` that is neither error class still propagates with its
  stack (tested with a preload replacing the library). Decision: interfaces and object literals
  instead of classes in the CLI, because `tsc` (target ESNext) emits class fields, which need
  Node 12 and would break `engines` `>=10.0.0`.
- 8D.5: README: performance section rewritten from the 8C table (before anchoring → now, growth
  ×1.7–2.3 per doubling, the work budget and its balanced-replacement fallback) with the earlier
  table kept for memory and tokenizing; `entities` 7 (CommonJS, Node ≥ 10; AMD by name; plain
  script needs the global); Tokenizer section rewritten for 8A (tag state machine, unterminated
  tokens, unterminated comments removed, CDATA only in svg/math, ASCII folding, references);
  raw-text elements, the error classes, token `string`/`key`/`unterminated`/`implied`, the CLI
  behaviour, comments kept in identical inputs and atomic tokens; four new
  `<!-- before → after -->` examples. Every such example and the API example are checked byte
  for byte by the new spec. `CHANGELOG.md`: complete 1.0.0 entry (Phases 1–8), in `files`;
  README links it. `npm pack --dry-run`: `CHANGELOG.md`, `LICENSE`, `README.md`,
  `htmldiff-cli.js`, `js/htmldiff.d.ts`, `js/htmldiff.js`, `package.json` (7 files).
- Existing tests changed (standing permission): Phase 1 "x.note" now read as a name that does
  not match `x-note` (was: rejected); Phase 1 empty-names list no longer contains `''` (now the
  default list); Phase 6 three stdout expectations without the trailing newline; Phase 6 usage
  test reads stderr (no arguments is an invalid command line).
- Not done (decision): no way to turn atomic tags off (no row asked for it; `''` keeps 0.9.4's
  meaning).

## Phase 9 — Third review (Review 3: A3 = first reviewer, B3 = second reviewer), 2026-12-11

Reports: A3 and B3 (kept outside the repository). Both found no
failure in ~40,000 randomized nested diffs with default options and no crash in 200,000 fragment
diffs; the findings come from targeted inputs. All are fixed.

### 9A — Tokenizer and comparison
| # | Finding | Fix |
|---|---|---|
| 9A.1 | Unclosed `textarea`/`xmp`/`title`/`plaintext` at end of input: changes unmarked, deleted text shown as current or twice (A3-3, B3-1) | An unclosed raw-text element (not `plaintext`) is a whole element whose end tag the end of input implies; it is diffed and rendered like a closed one (`</name>` written out). Unclosed `plaintext`: old content rendered as escaped text in `<del>`, new in an `<ins>` that the end of input closes |
| 9A.2 | Removing a comment between tokens turns text into markup (`<<!-- -->b>old`) (A3-1) | A literal `<` in text is always serialized so that it cannot start markup in the output (emit `&lt;` for text `<` adjacent to a removed comment), or the comment is kept; choose and test with a parse of the output |
| 9A.3 | Script end detection ignores the script-data escaped/double-escaped states (A3-2) | `script` content scanned with the HTML script-data states; shared by atomic scanning, keys and the reserved-attribute scan |
| 9A.4 | SVG/MathML namespace and HTML integration points (`foreignObject`, `annotation-xml`, `desc`, `title` in svg) not tracked: raw text, nesting and reserved-attribute checks break (A3-5) | Track the namespace stack and integration points in every scan |
| 9A.5 | Whitespace: `<pre>`/`<listing>` whitespace changes unmarked; nbsp ≡ space; `<pre>` leading newline inserted visibly (A3-8, B3-4) | Inside `pre`/`listing`, whitespace tokens compare exactly and whitespace-only changes are marked; nbsp and space are different keys; a wrapper never makes the newline HTML drops after `<pre>` significant |
| 9A.6 | Entity spellings split words differently (`abc&#65;d` vs `abcAd`; `AT&T` vs `AT&amp;T`) (A3, B3-11) | Word boundaries from decoded text; source spans kept for output |
| 9A.7 | Fallback tag-name key regex disagrees with the state machine (U+1680 names; `<div/>`) (A3) | All tag keys from the state machine's parsed name |
| 9A.8 | Uppercase `dataPrefix` bypasses the reserved-attribute check (A3-7, B3-7) | ASCII-lowercase the generated attribute name for comparison and output |

Result: 9A.1–9A.8 are fixed. Tests: `test/review_phase9a.spec.js` (64 cases); against `334ba49`
48 failed, the other 16 pin behaviour that held (unchanged plaintext, CRLF in pre, `&nbsp;` equal
to a literal non-breaking space, comments after words removed, linear-time scans, …).
Verification standard (new): `test/helpers/dom.js` checks every 9A case with parse5 (7.3.0, the
last major with a CommonJS build; devDependency only): (a) every marker name in the output source
is an element or attribute in the parsed output, never text in raw text, an attribute value, a
comment or CDATA, and never dropped by the parser (count in source = attribute names + data
occurrences; data occurrences ≤ the inputs'); (b) the parsed output projected to each side equals
the parsed input — before side: remove marker `<ins>` and `data-diff-node="ins"` elements, unwrap
marker `<del>` and inert templates, keep `data-diff-node="del"` elements; after side: the reverse;
a `changed` head is the after head (head content left out on the before side). The after side is
compared exactly (namespaces, names, sorted attributes, text); the before side by names and text
without whitespace (the documented losses: after spelling of unchanged tokens, before-only
whitespace, template namespace, a deleted plaintext shown as text). Fragments are parsed in a body
context, documents (html/head/body tag or doctype) as documents with html/head/body transparent.
`dom.modeledAsHtml` restricts the property use to inputs the HTML parser reads as the library
models them (it rejects the adoption agency case `<b>a<p>b</b>`, which neither models). The check
runs in the new spec over the matching baseline (138 of the 340 directed pairs qualify) and
the seeded random documents, and inside `structure.expectBothSidesRebuilt` (Phases 4.3, 7, 8A,
8B, 8C property suites), except inputs with a `<select>` (9B.1: the parser ignores `<ins>` there).
A scratch fuzz of 31,700 diffs of the new constructs (unclosed tails, pre, nbsp, references,
kept comments, foreignObject, script escapes) found no failure; the old library failed 80 of 7,916.
- 9A.1: an unclosed raw text element (not plaintext) is a `closedByEndOfInput` token: keyed as if
  its end tag were written, rendered with `</name>` appended (`renderedString`), a whole element
  in `readStructure`. Decisions: an end tag the input ends inside (`<textarea>a</textarea x="`)
  is split off as an unterminated token after the element (HTML drops it; writing `</textarea>`
  inside its open quote would swallow the rest); a script that ends double-escaped stays
  unterminated (`</script>` would not close it; the deleted one keeps the open inert template).
  `endOfRawTextElement` now returns `{complete, endTagStart, end, closable}`. Plaintext: deleted
  → `<del>` + escaped content (also before an after document's own unterminated token); inserted
  → `<ins>` left open, closed by the end of input; the dead "deleted unterminated script" path
  remains only for double-escaped scripts.
- 9A.2 (choice: keep the comment, not `&lt;`): a complete comment right after a unit that
  "joins" — a literal `<`, a literal `&`, a character reference without `;` — stays in that
  token's string (key unchanged), so the output keeps the input bytes and the parse. The `&`
  and reference cases became necessary with 9A.6 (`&<!--x-->copy;`, `&not<!---->in;`).
- 9A.3: `endOfScriptElement` follows the script data, escaped and double-escaped states; every
  scan reaches it through `endOfRawTextElement`.
- 9A.4: `NamespaceStack` (svg/MathML frames; HTML integration points `foreignObject`, `desc`,
  `title`; MathML text integration points with the `mglyph`/`malignmark` exception;
  `annotation-xml` by its `encoding`; `<svg>` in annotation-xml) is used by the tokenizer, the
  atomic scan, `contentKey`, `someStartTag` (reserved attributes, active elements) and keys
  (whole-element tokens carry their start context into `getKeyForToken`); `readStructure` uses
  the same `namespaceOfStartTag`/`elementHoldsHTML` per open element. Decision: breakout start
  tags (`<p>` directly in svg) are not modeled; in HTML content inside an integration point only
  its own end tag pops it. A deleted active element in foreign content (a start tag, content and
  end tag) is put whole into the template (was: the start tag alone, crossing tags).
- 9A.5: keys collapse only HTML whitespace; nbsp and other Unicode spaces stay in keys.
  Whitespace tokens inside pre/listing are `preformatted`, keyed exactly (CR LF → LF); rendering
  marks a run unless it is only collapsible whitespace (`key === ' '`, not preformatted). The
  newline after `<pre>`/`<listing>` is part of the start tag's token. A link inside pre keeps
  its whitespace (`contentKey` gets the preformatted context). The matcher's whitespace tests
  use `isWhitespaceKey` where a whitespace key could otherwise start or anchor a match.
- 9A.6: `readTextUnit`/`characterReferenceLength`: numeric references by digits; named ones by
  the longest table name, found by decoding growing prefixes with `entities.decodeHTML` (a prefix
  is a name when decoding it does not just append its last character; at most 32 letters). A
  reference counts as the first character it shows; a literal `&` is punctuation (was: always
  started a word).
- 9A.7: start and end tags without a specific key are keyed by `scanTag`'s name; the regex stays
  only for doctype and bogus comments.
- 9A.8: `operationIndexAttributeName` lower-cases the prefix (output and reserved check).
- Existing tests changed to pin the more correct behaviour (standing permission): `diff.spec.js`
  nbsp vs space now a marked change; Phase 1 prefix `my-Prefix2` written lower case; Phase 3
  link key `a&nbsp;b` equals `a\u00A0b`, not `a b`; Phase 5 whitespace inserted/deleted alone
  in pre is marked (a `<p>` case added for the unmarked collapsible deletion); Phase 8B deleted
  unclosed script/style closed inside a closed template. `matching_baseline.json` regenerated:
  50 cases' match indexes changed (token boundaries of `&…` and nbsp runs), 13 in matched text,
  12 in output — each from nbsp ≠ space (case 13 `Hello&nbsp;world` → `Hello world` now marked;
  whitespace runs holding nbsp compared exactly) or from a reference counted as punctuation
  joining the next word after whitespace (`&amp;über`). Test helpers: `structure.js` compares
  before-side whitespace keys without HTML whitespace (`comparableKey`: a run `&nbsp; ` is one
  token now) and runs the parse5 check in `expectBothSidesRebuilt`.
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, output byte-identical, 151 ms. All snapshot
  pairs (66 documents): 58 outputs byte-identical, 8 changed, all 66 pass the parse5 check
  (before and after the change). Every difference is a space ↔ `&nbsp;` edit Apple made, now
  marked (App Review 2024-03-06/11/12 "Kids&nbsp;Category", 2026-06-08 seven, 2026-10-17 one;
  DPLA 2026-06-08 one, 2026-06-18 one, 2026-10-26 25); with spaces and nbsp removed both sides
  are unchanged and all other markers are equal, except DPLA 2026-06-18 where one inserted
  sentence is aligned one phrase differently (same text inserted).
- Reversed in part by 9B.9 (Andrew, 2026-12-11): a non-breaking space and a space compare equal
  everywhere; the rest of 9A.5 stands (pre/listing whitespace exact apart from that, the
  dropped newline after `<pre>`). The 8 documents above return to their pre-9A marking (see
  9B Result).

### 9B — Rendering and keys
| # | Finding | Fix |
|---|---|---|
| 9B.1 | Atomic or wrapped elements that only fit a specific parent (`tr`, `td`, `th`, `tbody`, `li`, `dt`, `dd`, `option`, `caption`, …) wrapped in `<ins>`/`<del>`: parser moves markers out (A3-6, B3-5); `<ins>`/`<del>` inside `<option>`/`<select>` ignored by the parser (B3-6) | Mark such elements with `data-diff-node` on their own start tag; a changed option is shown as old and new options, each marked |
| 9B.2 | Unpaired deleted start/end tags written out live, unmarked (B3-2) | Implied end tokens for every element left open when an enclosing element closes or input ends (as the HTML parser does); never emit a deleted unpaired tag live |
| 9B.3 | Implied end rendered as nothing before a change: deleted content moves into the previous element (B3-8) | Write the implied end tag out when a change follows it |
| 9B.4 | Omitted `<head>` (implied by `<title>` etc.) not handled by the single-head rule (A3-10); inserted/changed doctype emitted inside `<ins>`, changing document mode (A3-11) | Recognize the implied head; the after document's doctype is emitted first, unwrapped, and its change recorded on a legal element |
| 9B.5 | Deleted atomic descendants keep live duplicate ids (A3-12) | Rename ids on every start tag in a deleted subtree (not in attribute values or raw text) |
| 9B.6 | Deleted content still acts (iframes load, autoplay media play, `on*` handlers run); the inert template hides all text of a deleted element that contains a style/script (A3-13, B3-10) | In deleted content: iframe/embed/object/frame elements go into inert templates; `on*` attributes and `autoplay` are renamed `data-diff-deleted-…`; a deleted element containing an active descendant keeps its visible text — only the active descendants are made inert |
| 9B.7 | Keys: `object` `data` key collides with markup (A3-9); attribute-only changes to embedded/visible content (`img srcset`, `embed src`, `audio`/`video`/`source src`/`srcset`, `input value`) unmarked (B3-9) | Structured keys for object (data presence/value/content) and for these resource/value attributes |
| 9B.8 | (added) Misnested formatting elements (`<b>a<p>b</b>c</p>`): HTML's adoption agency algorithm and reopening of formatting elements; `dom.modeledAsHtml` filtered such inputs out of the parse5 checks | Model the parser's structure in the pairing so outputs project correctly; remove the filter or narrow it to a documented, tested remainder, so the projection runs on all baseline pairs |
| 9B.9 | (added, decision Andrew 2026-12-11) A space ↔ non-breaking space swap is marked (9A.5); the site must not record a version or highlight a change for that alone | A non-breaking space and a space compare equal everywhere: text, pre/listing, link and atomic content keys; output keeps the after spelling |

Result: 9B.1–9B.9 are done. Tests: `test/review_phase9b.spec.js` (69 cases); against `96bc438`
45 failed, the other 24 pin behaviour that held (text-only changes inside misnested input,
inserted handlers stay, datalist options, an unchanged doctype, …). Among them are 6 growth
tests of the new model's time; 3 failed against `96bc438` too (×8.8–12 per ×4 input), and two
other shapes (distinct open formatting elements, nested tables) went quadratic in the new model
during the phase (Noah's Ark scan, `shift()` of waiting implied ends) and were fixed. Every case
also passes the parse5 checks.

- 9B.2/9B.8 (one design): `readStructure` is rewritten as a model of the HTML parser's tree
  construction: a stack of open elements with O(1) scope tests through index stacks, the list
  of active formatting elements with markers, reconstruction, Noah's Ark (for start tags written
  identically), the adoption agency algorithm, the "in body" start and end tag rules (p
  closing, li/dd/dt, headings, buttons, `a` and `nobr`, ruby, special elements stopping "any
  other end tag"), table parts (a td ends the open cell, a tr the open row, …; outside a table
  they are ignored), select (only options, option groups and hr are elements; other tags
  ignored), foreign content end tags (the innermost foreign element of the name above every
  HTML element, else HTML rules), and the head phases of a document. Every element ends where
  the parser pops it (an implied end token unless an explicit end tag ends it): elements left
  open at an ancestor's end or at the end of the input included (9B.2). A formatting element and
  every copy the parser makes of it are one element ("family") that ends when no copy is open
  and it has left the formatting list, so its pair can cross other pairs
  (`<b>…<p>…</b>…</p>`); `balanceOperations` already handles crossing pairs (it widens to
  contain partners), and the renderer writes implied ends innermost first. An end tag the
  parser ignores has no partner; deleted, it is left out of the output (9B.2); a `</p>` with
  no open p and `</br>` are elements. `</h2>` closing an h1 and `</td>` closing a th pair with
  the element they end (otherwise the written-out implied end and the explicit tag each closed
  one heading). Implied end tokens already in the input are matched with the ends the model
  finds there (reading twice adds nothing). At the end of the input the formatting list is
  emptied before the stack is popped, so an element still open ends innermost first
  (`<p>keep <i>old` deletes only the i).
- 9B.3: in an equal operation the implied end tokens just before the next operation are
  written out.
- 9B.1: whole (atomic) `tr`, `td`, `th`, `tbody`, `thead`, `tfoot`, `caption`, `colgroup`, `li`,
  `dt`, `dd`, `option`, `optgroup` are marked by `data-diff-node`. Inside a select,
  `readStructure` gives each token that is not an option/option group element (collapsible
  whitespace excepted) the start of its option, option group or select; `balanceOperations`
  widens the change to hold that element, and `renderChange` emits its content unwrapped. The
  `<select>` exclusion in `structure.expectBothSidesRebuilt` is removed.
- 9B.4: `readStructure` marks tokens the parser puts into the head (written or implied) when the
  input is a document (doctype or html/head/body tag; both inputs read as documents if either
  is); there deleted content is inert and inserted content is marked on its start tag
  (decision: per element, rather than the whole-head "changed" rule, which needs a head
  token). Doctypes: keyed by their whole text (ASCII lower case, whitespace collapsed); never
  rendered where their operations are; the after document's leading doctype is emitted first;
  a differing leading doctype is recorded as `<html data-diff-doctype="ins|del|changed"
  data-operation-index="N">` right after it (decision: the old doctype text is not recorded).
  `data-diff-doctype` is reserved. `test/helpers/dom.js` checks the document mode (quirks,
  limited-quirks, no-quirks) of a document's output against the after document.
- 9B.5/9B.6: `renamedDeletedAttributes` renames `id`, `on…`, `autoplay` and (decision)
  `autofocus` in every deleted start tag; `deactivatedMarkup` does it inside deleted whole
  tokens and wraps active (HTML style/script/link/meta/base, svg style/script) and embedded
  (iframe/embed/object/frame) descendants whole in an inert container, so the rest still
  shows; such elements as tokens or whole elements in a change are inert. The container
  (`inertMarkup`, 9A note): a template in HTML content; in svg content
  `<foreignObject data-diff-node="del"><template data-diff-node="del">…</template></foreignObject>`,
  in MathML `<mtext>` likewise (both HTML integration points, so the template is an HTML template;
  checked with parse5: the style is in the template's content fragment). Every
  `data-diff-deleted-*` name is reserved. html and body start tags are never marked (the parser
  merges them into one element; a marked one marked the whole document).
- 9B.7: `object` always has the structured key `<object[ data=…]>content</object>`;
  `RESOURCE_ATTRIBUTE_NAMES` (img src/srcset, embed src, audio src, video src/poster (decision:
  poster added), source src/srcset, input value) key those elements by presence and value.
- 9B.9: `collapseWhitespace` collapses U+00A0 with HTML whitespace; preformatted whitespace keys,
  pre content in `contentKey`, and textarea/xmp raw text keys write U+00A0 as a space (decision:
  script and style source stay exact). A non-breaking space alone is collapsible whitespace.
- `<pre>&#10;x` (decision, against the task note): HTML drops the newline here too: a character
  reference makes the same LF character token the tree builder drops after `<pre>`/`<listing>`
  (parse5 agrees), so `droppedNewlineLength` makes an LF reference part of the start tag's
  token, like a literal newline. A CR reference is kept.
- Wrappers and reopening (found by fuzzing): a wrapper's start tag makes the parser reopen
  waiting formatting elements, which the wrapped content may not (a script, an hr, a lone
  `</p>`); where some wait (`reconstructionPending` from `readStructure`) such elements are
  marked by attribute, a lone `</p>` as `<p data-diff-node>…</p>`.
- Performance: `documentStructures` reads both structures once per `diff` and passes them to
  balancing and rendering (`calculateOperations` takes them as an optional third argument).
  DPLA v1 → v2 in the same run under load 130–200: 431–443 ms before, 493–502 ms after.
- Test helpers: `dom.outsideModel(html, atomicTags)` replaces `dom.modeledAsHtml`: an input is
  outside the model when the parser puts an element whose start tag lies inside an atomic token,
  an outermost svg/math element or a table outside that element (misnesting inside an atomic
  element, foreign breakouts, foster parenting). Check (a) counts marker attributes once per
  source start tag (the parser copies formatting elements, attributes and all); the before
  projection unwraps the inert foreignObject/mtext holder. `structure.js`: a formatting
  element's end tag implies no end inside it (such input is not properly nested);
  `reconstruct` restores deleted markup inside tokens (inert containers unwrapped,
  `data-diff-deleted-` names restored) and reads `data-diff-node` from a token's leading start
  tag only; the parse5 checks run for every input outside the model, nested or not.
- Remainder (documented in README *Known behaviour*, tested by `dom.outsideModel` and the
  growth tests): foster parenting; an implied tbody when a deleted row is followed by an
  inserted caption or column group; foreign breakouts; misnesting inside atomic elements; tags
  other than options in a select; quirks mode (a table does not end an open p); ignored end
  tags that still restructure misnested formatting elements; before-only whitespace that is
  the only content after a formatting element was closed (the reopened element is not shown,
  part of the before-only whitespace loss); adversarial misnesting nested n deep is quadratic,
  as in the HTML parser itself (parse5 runs out of memory at n = 20,000).
- Existing tests changed to pin the more correct behaviour (standing permission): `diff.spec.js`
  and Phase 3/9A nbsp cases now equal (9B.9); `render_operations.spec.js` deleted iframe inert;
  Phase 2 unclosed atomic elements, the unclosed outer `<a>`, the unterminated CDATA in svg and
  the run of incomplete end tags gain implied end tokens, 20,000 `<a>x` give 60,000 tokens
  (each `<a>` ends the open one); Phase 8A iframe raw text inert, the link holding a script shows
  with only the script inert, CDATA in svg and the Kelvin-sign element gain implied ends; Phase
  8B svg icon and link keep their visible parts, deleted srcdoc iframe inert, implied `</li>` and
  `</p>` written before a change, `<x-y><p>a</x-y>` ends p and x-y at the end (the parser
  ignores `</x-y>`), `<p><xmp>` ends the p; Phase 9A deleted svg style in a foreignObject
  holder, `</foreignObject></svg>` after an open p are ignored (the p, foreignObject and svg end
  at the end; parse5 agrees), the baseline projection runs for every pair outside the model;
  timeouts (not limits on growth) on the 9A linear-time scan test and the 8C rebuild suite
  (load averages near 200). `matching_baseline.json` regenerated: 66 cases' match indexes
  changed (implied end tokens shift indexes), 13 in matched text, every one gaining a
  whitespace or nbsp token (none lost); 41 outputs changed, all improvements (equal whitespace
  no longer inside a change, unpaired deleted end tags dropped, spans paired, inert iframes,
  nbsp swaps unmarked); all 340 directed pairs pass the parse5 checks (138 were checked
  before), and none is outside the model.
- Fuzz (scratch): the 9A generator, 8,000 diffs: no failure. Valid tables, lists, selects,
  definition lists and paragraphs with omitted end tags and formatting, 3,978 diffs: 20 failures
  (the implied-tbody remainder). Random misnested formatting/block fragments, 2,880 diffs per
  seed: about 1.7% fail (before-only whitespace and restructuring ignored end tags). Random
  fragments of every construct (tables, selects, forms, documents, svg): about 18% fail, almost
  all with misplaced table content, select content or forms. No exception in any run.
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, output byte-identical. All snapshot pairs (66
  documents; 2 DPLA snapshots without `.main-content` skipped): 58 outputs byte-identical, 8
  changed, exactly the 8 that 9A changed through space ↔ nbsp edits; 7 are byte-identical to
  their pre-9A output; DPLA 2026-06-08 differs from its pre-9A output by one marker: Apple's
  `&nbsp;` → `&nbsp;&nbsp;` is no longer marked (non-breaking spaces collapse like spaces now;
  before 9A they did not collapse). All 66 outputs pass the parse5 checks, none outside the model.

### 9C — Matching
| # | Finding | Fix |
|---|---|---|
| 9C.1 | Budget charges one unit per candidate although extension loops compare long runs: quadratic (A3-4) | Charge every token comparison in both extension loops; assert counted work in tests (not wall time) |
| 9C.2 | Budget exhausted on small repetitive tables/lists: whole table shown replaced (100 rows: 163 cells instead of 10) (B3-3) | Replace the whole-range-replacement fallback with Myers' O(ND) diff (linear-space, D capped); only when D exceeds its cap is the range one balanced replacement |

Result: 9C.1 and 9C.2 are done. Tests: `test/review_phase9c.spec.js` (27 cases). Against `24aaba5`
(instrumented in scratch so that `work.used` counted every unit 9C charges while the old charge
still gated the budget, and `myersUsed` was 0) 11 failed; the 16 that passed pin behaviour that
held or that the new path must keep: the counted-work growth of the 7 shapes the 8C budget
already bounded (one word with every 50th changed, two-word text, repeated-word blocks, the
opening-hours table, the list, prose, reversed paragraphs), the 30-row table (already exact), a
range above the cap and a densely edited one shown as one replacement, and the rebuild of 6
randomly edited opening-hours tables (they spend the budget before and after; after, their
ranges go to Myers).
- 9C.1: every unit of matching work is charged to `segment.work.used`: in `findBestMatch` each
  before token visited and each start candidate, in `getFullMatch` each comparison of both
  extension loops (counted locally, charged once per candidate), the comparisons of peeling
  (`equalPrefixLength`/`equalSuffixLength`) and of `anchorMatches`, and every anchor kind tried in
  `findAnchors` (before: only kinds of searches that found no good anchors). All searches are
  budgeted (the `budgeted` parameter is gone): `findBestMatch` checks the budget before every
  candidate and stops, returning nothing, once it is spent; a search that completes past the
  limit keeps its match. So matching costs at most 64 units per token plus one extension, plus
  the Myers allowance below, whatever the input. The tests assert counted work, not time
  (`segment.work`, reached through the existing internal `findMatchingBlocks.createSegment`;
  no new export): work(4n)/work(n) < 6 for 9 shapes, and `used` ≤ `limit` + tokens,
  `myersUsed` ≤ `myersLimit` on the largest adversarial inputs.
- 9C.2: once the budget is spent, the range at hand and every range still waiting go to
  `differenceMatches`: Myers' O(ND) algorithm over the range's key numbers (`keyNumbers`), in
  linear space (middle snake, Myers 1986 §4b, `middleSnake`; an explicit stack instead of
  recursion; equal ends trimmed in every call, so a middle snake is only searched with two or
  more edits). Its matches go into the same list as the matcher's, then `sortedMatches`,
  `calculateOperations` and Phase 7 balancing as before.
- The cap (decision): each range may cost `MYERS_WORK_PER_TOKEN` = 1,024 units per token of its
  own length (ranges are disjoint, so all of them together stay within 1,024 per token of both
  documents, `work.myersLimit`, and a range's result does not depend on the order ranges are
  matched in). `differenceStepLimit` turns that into a step cap from a proven bound of the counted
  work: a call whose snake is found by step s costs at most (4s + 6) · L (per direction at most
  (s+1)(s+2)/2 diagonal visits; the furthest point on a diagonal only moves forward from step to
  step, so at most min(N, M) snake comparisons per diagonal; trimming ≤ L + 2); the halves of a
  call have at most as many edits as it took steps, so depth j costs at most
  (4 · steps / 2^j + 10) · L, over at most ceil(log2(steps + 1)) + 2 depths; in all at most
  L · (8 · steps + 10 · ceil(log2(steps + 1)) + 26). With 1,024 per token that is 111 steps: an
  edit distance of at most 222 in any range is matched exactly; above it the first middle-snake
  search stops at step 111 and the range keeps only its equal ends (one balanced change). A part
  of a range that met within the cap failing to meet throws (only a defect can cause it).
  Measured: the counted work never exceeded 6.3% of the allowance (3,000 random ranges up to
  3,000 tokens, alphabets of 1–6 keys, any edit density; ranges at the cap; 400,000-token
  ranges); every result with D ≤ 222 was a longest common subsequence (checked by dynamic
  programming), pinned by a 300-case property test.
- Counted work (`used + myersUsed`), before (instrumented `24aaba5`) → after, and `<ins>` markers:

  | Input | n | 2n | 4n | `<ins>` before → after |
  |---|---|---|---|---|
  | Two passages of one repeated word, edits at start/middle/end (A3-4), 1,250 / 2,500 / 5,000 words each | 8.8 M → 0.67 M | 33.3 M → 1.34 M | 129.3 M → 2.67 M | 2 → 6 (whole paragraphs → the 6 words) |
  | One word, 3 edits, 2,500 / 5,000 / 10,000 words | 144.8 M → 0.67 M | 577.2 M → 1.34 M | 2,304 M → 2.67 M | 1 → 3 |
  | Opening-hours table, rows/50 cells changed, 250 / 500 / 1,000 rows | 3.0 M → 0.30 M | 6.1 M → 0.60 M | 12.1 M → 1.20 M | 402/902/1,902 → 5/10/20 |
  | List, every second item changed, 100 / 200 / 400 items | 0.53 M → 0.09 M | 0.49 M → 0.19 M | 0.98 M → 0.33 M | 97/199/399 → 50/100/399 |

  The 400-item list has D = 400 > 222: one replacement, as before. The reviewer's tables: 30 rows
  15, 100 rows 10 (was 163), 1,000 rows 20 (was 1,902) `<ins>`, each exactly a changed cell.
- Budget (unchanged at 64 units per token): with comparisons now charged, HIG shareplay uses
  48.1 units per token (was 46.1), layout 12.2 (8.4), Enterprise Agreement 2026-10-14 8.9
  (5.8), every other document under 7. No real document spends the budget, so none reaches
  Myers or a replacement; the 30-row opening-hours table now does (exact either way).
- Timing tests: none converted or loosened. Five full runs of `npm test` at load averages
  404–457 passed every wall-clock test (1,206 passing, 14 s each); no timing test failed during
  the phase. The new matching tests count work instead of timing it.
- Existing tests: none changed.
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, output byte-identical, 512–516 ms before and
  after (same run, load ~430). All snapshot pairs (66 documents): 66 outputs byte-identical,
  all 66 pass the parse5 checks.

### 9D — CLI, API, docs
| # | Finding | Fix |
|---|---|---|
| 9D.1 | A failed write destroys the previous output file (A3-14) | Regular files: write a temporary file in the destination directory, then rename over the destination on success; the input-alias refusal stays (checked on the destination's identity before rename); document behaviour for symlinked destinations |
| 9D.2 | Program named `htmldiff-cli` in messages, installed as `htmldiff`; invalid UTF-8 silently replaced (B3-12) | Name `htmldiff`; invalid UTF-8 input is an error (exit 1) |
| 9D.3 | `engines >=10` but `fstat` bigint needs 10.5 (A3) | `engines >=10.5.0` (state the reason) |
| 9D.4 | Exported helpers not in typings (A3) | Decide public surface: declare supported helpers; mark test-only exports internal (`_internal` namespace) |
| 9D.5 | README/`--help` overpromise wrappers; README calls unclosed-construct changes invisible (A3, B3-1) | Describe wrapper and attribute forms and every rule changed in Phase 9 |
| 9D.6 | (added, Andrew 2026-12-11) A git install (`npm install github:drewster99/drew-node-htmldiff#<sha>`) has no `htmldiff` bin: `htmldiff-cli.js` is git-ignored and only `prepack` builds it | A `prepare` script that builds the CLI (npm runs `prepare` for git dependencies, with devDependencies installed); `prepack` unchanged for publish |
| 9D.7 | (added, Andrew 2026-12-11) The plan and test comments name the tools that wrote the reviews; the owner's rules forbid crediting such tools anywhere | Neutral labels: Review 1 (A, B), Review 2 (A2, B2), Review 3 (A3, B3); finding references renamed to match (C→A, K→B) in the plan and the tests; scratch file names removed. History not rewritten |

Result: 9D.1–9D.7 are done. Tests: `test/review_phase9d.spec.js` (28 cases); against `f3942ad`
(CLI rebuilt from it) 20 failed; the 8 that passed pin behaviour the new writing must keep: no
temporary file left after success, permissions of a replaced file, a symbolic link kept with its
target replaced (also a dangling one), the input intact when the output name becomes a hard link
to it right before the rename, a valid UTF-8 input with a byte order mark, the internals absent
from the typings, the Known behaviour list. The typings test gained three `@ts-expect-error`
lines (internals not declared).
- 9D.1 (`writeOutputFile`): the output name is resolved through symbolic links (at most 40;
  decision: the link stays and its target is replaced, a dangling link creates its target). An
  existing regular file is opened `O_WRONLY` without truncation, `fstat`ed and compared with the
  inputs (so a read-only output is still refused and the 8D race check still runs on an opened
  descriptor), then closed; the diff goes to `.<name>.<pid>.<12 hex>.tmp` in the same directory
  (`O_CREAT|O_EXCL`), which gets the old file's permission bits (decision: `0o777` bits only, no
  setuid/setgid), is written, `fsync`ed, closed and renamed over the resolved path. Any failure
  unlinks the temporary file (a failed unlink is reported with its path) and leaves the previous
  output. A rename never writes into the file the name named, so a hard link made between the
  check and the rename cannot redirect the diff onto an input. A file that is not regular
  (`/dev/null`, a pipe) is written through its descriptor as before; a directory is an error.
  Decisions: the directory must be writable (no in-place fallback); other hard links to a
  replaced file keep the old content; owner and group become the running user's. No directory
  `fsync` (not portable).
- 9D.2: the program name is the constant `htmldiff` (was the script's file name). Inputs are
  read as bytes and decoded with `TextDecoder("utf-8", {fatal: true, ignoreBOM: true})`
  (`util`, Node ≥ 8.3): invalid or truncated UTF-8 → `htmldiff: Couldn't read file "x": not valid
  UTF-8`, exit 1, nothing written; a byte order mark is kept, as `readFileSync(…, "utf-8")` kept it.
- 9D.3: `engines.node` `>=10.5.0` (bigint `fstat`, Node 10.5; `BigInt` itself 10.4);
  `package-lock.json` regenerated with `--package-lock-only`. README states both reasons.
- 9D.4 (decision): the public surface is `diff`, `diff.htmlToTokens`, `diff.Token` and the two
  error classes, as declared. `findMatchingBlocks` (with its helper properties),
  `calculateOperations` (and its third argument) and `renderOperations` moved to
  `diff._internal`, not declared in the typings, documented in the README as unsupported. No
  aliases at the old names (1.0.0 is unpublished and already breaking).
- 9D.5: `--help` rewritten: inputs in UTF-8, how the output file is written, `-c` on `<ins>`/`<del>`
  only, the operation index on every marker, and an *Output* section listing every marker form
  (`<ins>`/`<del>`, `data-diff-node` del/ins/changed and where it is used, `data-diff-doctype`,
  the inert template and its foreignObject/mtext holders, `data-diff-deleted-*`), the reserved
  attributes, and that the output is not sanitized. README: install from git, Node 10.5, a
  *Markers* section under API with five more byte-checked examples (deleted id and handler
  renamed, inserted table row, unclosed plaintext, nbsp swap, attribute-only change), the
  `_internal` note, `className`/`dataPrefix` corrected, the reserved list in *Errors* completed,
  a change inside an unterminated token stated as unmarked (none of it shows), the command line
  section rewritten for the new writing, name and UTF-8. The *Known behaviour* list already
  matched the 9B remainder; a test now pins its items. Doc comments of `diff` (source and
  typings) no longer say every difference is wrapped. `CHANGELOG.md` 1.0.0 entry completed
  through Phase 9.
- 9D.6: `"prepare": "npm run build"`. Verified: a scratch clone with this phase's changes
  committed, installed into a scratch project with `npm install git+file://…/clone#<sha>`,
  gives `node_modules/.bin/htmldiff` (`htmldiff --version` → `1.0.0`, a diff written to
  stdout); the same install of `f3942ad` has no `.bin` directory. `npm pack --dry-run` still
  lists exactly the 7 shipped files.
- 9D.7: `git grep -i` for the tool and vendor names returns nothing outside `node_modules`;
  a test runs that grep (pattern built from pieces, skipped outside a git work tree).
- Existing tests changed (standing permission): every use of `diff.findMatchingBlocks`,
  `diff.calculateOperations`, `diff.renderOperations` (18 specs and
  `test/fixtures/regenerate_matching_baseline.js`) reads them from `diff._internal`; Phase 6 and
  8D expectations of the `htmldiff-cli:` prefix and `Usage: htmldiff-cli` now expect `htmldiff`;
  the 8D race test creates the output first (only an existing output is opened, which is where
  the swap is made; the swap at the rename is a new 9D test); finding labels in comments and
  test names of Phases 8A–9C renamed (9D.7).

## Phase 10 — Fourth review (Review 4: A4 = first reviewer, B4 = second reviewer), 2026-12-11

Reports: A4 and B4 (kept outside the repository), both of `23f0c37`. A4 ran 11,000 seeded
differential comparisons with parse5 and found two High and ten Medium findings from targeted
inputs; B4 ran about 13,000 randomized diffs and found three Medium findings and one Low. Row
10.15 was added during the phase (Andrew, 2026-12-11). All are fixed.

| # | Finding | Fix |
|---|---|---|
| 10.1 | (High) `<pre>&#10;old</pre>` → `<p>new</p>`: the pre start tag's token `<pre>&#10;` was not read as a tag, so the deleted pre lost its end tag and the new paragraph went inside the deletion (A4-1) | `readTag` reads a pre/listing start tag followed by the dropped newline in any spelling (the tree builder drops an LF reference too, 9B) |
| 10.2 | (High) CLI output through a symbolic link: `out` → `alias/../report`, `alias` → `real/sub`: `report` overwritten, `real/report` untouched, exit 0 (A4-2) | Resolve as the OS does: `realpath(3)` (`fs.realpathSync.native`) of an existing destination; for a missing one or a dangling link, the real path of its directory, and a link's target read relative to the link's directory without lexical `..` resolution; test with the reviewer's layout |
| 10.3 | A change spanning html/head/body: the root kept the deleted `lang`, the new title went into the body (A4-3) | html/head/body tags pair with nothing (the parser always makes the elements): a deleted one is left out, the output's root/head/body attributes are the after document's; deleted body content is held back until the after document's head ends; `test/helpers/dom.js` compares html/head/body (attributes, head content) exactly on the after side |
| 10.4 | A byte order mark before the doctype: the doctype dropped, output in quirks mode; a mark on one side only marked as a change (A4-4, B4-2) | A leading U+FEFF is left out of both documents and the output begins with the after document's; CLI consistent (it passes the mark through) |
| 10.5 | An XML prolog or other bogus comment before the doctype: the doctype dropped (B4-2) | `leadingDoctypeIndex` skips whitespace and bogus comments, as the initial insertion mode does |
| 10.6 | `<pre><!--c-->\nA</pre>`: removing the comment exposed the newline to the pre rule, showing "A" for "\nA" (A4-5) | Comments right after a pre/listing start tag that a newline follows stay in the start tag's token; `contentKey` keeps that newline |
| 10.7 | `<textarea>&#13;A</textarea>` equal to `<textarea>A</textarea>` (A4-6) | Line endings normalized in source before references are decoded; only a leading LF is dropped |
| 10.8 | Changes inside svg/MathML content wrapped in `<del>`/`<ins>` that parse as foreign elements and render nothing (A4-7, B4-1) | `readStructure` records the outermost svg/math element of each token in foreign content (`foreignContainers`); balancing widens a change to it; it is rendered whole in HTML `<del>`/`<ins>`, deactivated when deleted. Integration-point content stays HTML |
| 10.9 | Template content read without its table context: a deleted template row lost its row and cell (A4-8) | Table parts in a template whose open content is table parts are read as the template's table content |
| 10.10 | Implied tbody: deleting the only row left an unmarked tbody (A4-9) | Implied start tokens (`impliedStart`) for the tbody of rows, the tr of cells and the colgroup of a col written directly in their parent; written out marked when their element is whole in a change; README Known behaviour updated |
| 10.11 | Deleted form controls still submit their old values (A4-10) | `disabled` added to deleted input/select/textarea/button/fieldset (an existing one renamed `data-diff-deleted-disabled`), also inside deleted atomic elements |
| 10.12 | A deleted picture source is chosen over its replacement (A4-11) | `src`, `srcset`, `media`, `type` of a deleted source renamed `data-diff-deleted-*` |
| 10.13 | Consecutive kept comments tokenize in quadratic time (A4-12) | A kept comment is appended to the joining token's string; its key is unchanged by construction |
| 10.14 | CR LF vs LF marks textareas, styles, svg, srcset, srcdoc…; reindented svg/math/video replaced whole (B4-3) | Every key normalizes `\r\n?` → `\n` first; svg/math/(atomic) video keyed like other atomic content (start tag as written without data-uuid, content through `contentKey`) |
| 10.15 | (added) A space ↔ nbsp swap in svg/MathML (and HTML in a foreignObject) marks the whole element, against 9B.9 | Follows from 10.14's `contentKey` keys |
| 10.16 | (Low) A stray `</template>` in deleted markup closed the inert template early; a script after it ran (B4) | `inertMarkup` drops end tags that would close the inert template (none opened inside the markup) and closes templates the markup leaves open |

Result: 10.1–10.16 are done. Tests: `test/review_phase10.spec.js` (56 cases); against
`23f0c37` (library, README and a CLI built from it) 44 failed; the 12 that passed pin behaviour
the fixes must keep (a pre with a literal dropped newline, a textarea's leading newline in every
spelling, unchanged or inserted controls left enabled, an implied row group unmarked when only
some rows change, HTML markers inside integration points, a written template inside deleted
content, …). Each case is also checked with parse5 (`test/helpers/dom.js`), both directions.
- 10.1/10.6: `preformattedStartTagTailLength` (dropped newline, else comments followed by one);
  `readTag` accepts either tail. A scratch fuzz found `<pre><!--c-->&#10;a</pre>` → `<p>a</p>`
  losing its `</pre>` in an intermediate version (the token held only the comments); pinned.
- 10.2: `resolvedOutputPath` in `htmldiff-cli.ts`; the temporary file sits in the resolved
  (canonical) directory.
- 10.3 (decisions): deleted root/head/body attributes are not recorded (attribute-only changes
  show no marker, as elsewhere; documented); deleted body content before the after document's
  head content is shown after the head, a before-side ordering loss (documented, and the spec
  checks that case's after side only). A scratch fuzz of random documents (doctype, html, head,
  head content, body, body content; 15,000 diffs): after-side failures 1,287 of 3,000 before,
  0 after; no before-side failure.
- 10.4 (decision): the mark is stripped in `diff`, not only in the CLI, so the API and the CLI
  agree; identical inputs still return the input unchanged.
- 10.8: a deleted outermost svg goes through `deactivatedMarkup` (ids, handlers, svg style and
  script inert). Default options are unaffected (svg and math are atomic); this applies with a
  custom atomic list or an unclosed svg.
- 10.10: implied starts are tokens of no text read as start tags; `withImpliedEndTokens`
  inserts them after the implied ends at the same position. Not in a template (its mode needs
  no row group). Remainder (README): a template whose deleted and inserted content are table
  parts of different levels.
- 10.11/10.12: `renamedDeletedAttributes` takes the start tag (name and attributes); a token
  deactivated whole is not renamed twice.
- 10.14 (decision): collapse whitespace in svg/math/video like other atomic content, rather
  than keying them by structure; tags inside still count as written.
- 10.16: `withoutStrayTemplateEndTags`, reading the markup as the template's content is read
  (HTML content, raw text skipped, a foreign `template` closed by its own end tag).
- Existing tests changed to pin the more correct behaviour (standing permission): Phase 2, 8A,
  8B, 9A and the README example: a deleted textarea is `<textarea disabled>`; Phase 2 CDATA in
  svg, Phase 8B self-closing circle, Phase 9A deleted svg style: the whole svg old and new;
  Phase 8B optional end tags list `</tbody>`, and the comparison with the helper's model leaves
  out implied table starts and their ends; Phase 9D Known behaviour phrase `tbody` → `template`.
  Helpers: `dom.js` (after side compares html/head/body, ignores `data-diff-doctype`),
  `structure.js` (the before side drops the added `disabled` of a deleted control).
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, 524 ms. All snapshot pairs (66 documents):
  66 outputs byte-identical to `23f0c37`, all 66 pass the parse5 checks (with the stricter
  after side). `npm run testsample` output identical.
- Scratch fuzz of the new constructs (svg/MathML with a custom atomic list, tables with direct
  rows, templates, forms, pre with comments, pictures, CR LF; 12,000 diffs): 0 failures; the old
  library failed 957 of 4,000 (after side).

## Phase 11 — Fifth review (Review 5), 2026-12-11

Report: one reviewer (kept outside the repository), of `fd18c85` (v1.0.0). About 30,000 random
well-formed pairs through the parse5 checks, 3.7 million crash cases and about 50 growth
patterns; two Medium findings and one note below Medium. All are fixed; release 1.0.1.

| # | Finding | Fix |
|---|---|---|
| 11.1 | (Medium) A head `<template>`: only its start tag was head content, so `headEnd` could fall between it and its content. Deleting a head template wrote the following `link` and `script` inside it (inert); inserting one as the last head element wrote a held-back deleted body paragraph inside it (never shown). HTML5 documents without `<head>`, or a written head when `head` is not atomic | `readStructure` records the template opened in the head (`headTemplate`); while it is open every token is head content (foreign content included) and the head phase does not move (end tags are not ignored as before the body; html/head/body start tags are ignored, as in a template); after its end tag the head continues. `headEnd` never returns a position between a start tag and its partner (moves it after the partner, at most to the range end) |
| 11.2 | (Medium) `renamedDeletedAttributes` rebuilt the whole string for each renamed attribute: quadratic (14 s for 100,000 `id=1`) | One pass in source order collecting pieces, joined once |
| 11.3 | (Note) README *Tokens* did not list `impliedStart` | Listed, worded as the typings; every `Token` field of `js/htmldiff.d.ts` (`string`, `key`, `unterminated`, `closedByEndOfInput`, `preformatted`, `implied`, `impliedStart`) is now in the README |

Result: 11.1–11.3 are done. Tests: `test/review_phase11.spec.js` (15 cases); against `fd18c85`
10 failed (the seven head-template cases and the three growth cases); the 5 that passed pin
behaviour the fixes must keep (head content inserted after a head template, a change inside a
head template's content staying inside it, the renamed attribute text of controls and sources,
`disabled` before `/>`). Each head-template case is checked with parse5 both directions.
- 11.1: the deleted head template is now one deletion, `<template data-diff-node="del">` with
  its content marked, closed before the following head content. The partner rule of `headEnd`
  is what keeps a head template the input leaves open whole (its implied `</template>` is read
  after the template closes); the spec fails without it.
- 11.2: the growth test quadruples n (two doublings: linear ×4, quadratic ×16; bound ×8) for
  `id`, `on…` and `disabled` on an input; against `fd18c85` the ratios were ×44–×65.
- Existing tests changed (standing permission): helper `test/helpers/dom.js` only. Its before
  projection unwrapped every `<template data-diff-node="del">` as the inert container, which
  turned a deleted template element of the input into its content. `isInertTemplate` tells
  them apart: the container holds the deleted markup as written (no marker inside, never
  empty); a deleted template element's content holds markers. No spec changed.
- Open question (not changed): the output does not distinguish an empty deleted template
  element from an inert container by markup alone; both are `<template data-diff-node="del">`.
- Real data: DPLA v1 → v2 `del 23 wifi dels 11`, 787 ms. All snapshot pairs (66 documents):
  66 outputs byte-identical to `fd18c85`, all 66 pass the parse5 checks. `npm run testsample`
  output identical.
- Scratch fuzz of head templates (implicit and written heads, default and custom atomic lists,
  template content with implied ends, tables, nested templates, svg, an unclosed template;
  4,000 diffs): `fd18c85` failed 386 (379 after side); now 9, all before side and of the
  documented classes (deleted head content before an inserted written head; deleted content
  held back until after the new head), each also failing on `fd18c85`.
