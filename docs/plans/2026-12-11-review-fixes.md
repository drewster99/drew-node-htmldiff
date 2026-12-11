# Review fixes (2026-12-11)

Two independent reviews of commit `41ca241` (Codex; a fresh Claude Code session) found the
issues below; each was reproduced with Node against `js/htmldiff.js`. Sources: C = Codex,
K = Claude. Every fix gets a regression test written first and shown failing.

Rules for every phase: existing tests are not modified or deleted (if a fix conflicts with an
existing test, stop and report the conflict); `npm test` and `npm run make` (lint + build) pass;
commit at the end of the phase.

## Phase 1 — Caller options (security)

| # | Finding | Fix |
|---|---|---|
| 1.1 | `className` is inserted into `class="…"` unescaped: `"><script>…` injects markup (C1, K4) | Escape `&`, `"`, `<`, `>` in the value |
| 1.2 | `dataPrefix` is inserted into an attribute name unescaped, and `$&`/`$'` act as `String.replace` patterns (C1, K4) | Validate `^[A-Za-z0-9-]*$`, throw `TypeError` otherwise; replace with a function |
| 1.3 | `atomicTags` is regex source: `a(` throws, `.` makes every one-letter tag atomic, `(a\|aa)+` backtracks exponentially, `x.note` matches `x-note` (C7, K5) | Split on commas, trim, require `^[A-Za-z][A-Za-z0-9-]*$` (throw `TypeError` otherwise), compare the parsed lowercase tag name against a `Set` — no caller text reaches `RegExp` |
| 1.4 | The atomic-tag setting is module-global: a `diff` call with `atomicTags` changes later `htmlToTokens` calls (C18, K16) | Pass the configuration per call; `htmlToTokens(html, atomicTags?)` defaults to the default list |

## Phase 2 — Tokenizer

| # | Finding | Fix |
|---|---|---|
| 2.1 | A `>` inside a quoted attribute ends the tag; diff markup then lands inside the attribute and can turn inert attribute text into live markup (`<img onerror>`) (C4, K3) | Track `"…"` and `'…'` in tag mode; a tag ends only at an unquoted `>` |
| 2.2 | A literal `<` in text starts a tag; changes after it are dropped or text from both sides is emitted (C9, K10) | Enter tag mode only when `<` is followed by `[A-Za-z/!?]` |
| 2.3 | Atomic end detection: `</a >` and `</script >` not recognized; nested same-name elements (`svg` in `svg`) end at the inner close; `<!-- </a> -->` inside a link ends it; `<svg />` swallows the rest; an unclosed atomic tag swallows to the end of input (C8, K8) | Close on `</name\s*>`; count same-name nesting depth; skip comments while in an atomic element; a start tag ending in `/>` is complete; at end of input with no close, re-tokenize from after the start tag as ordinary markup |
| 2.4 | Comments: `<!-->`/`<!--->` and an unterminated `<!--` swallow the rest; removing a comment leaves a token boundary on one side only, so `a<!-- -->b` → `ab` shows a change (C19, K9) | Follow the HTML comment-end rules; an unterminated comment is kept as text; text tokens on both sides of a removed comment are joined. Comments remain removed from the output (documented, tested behavior) |
| 2.5 | `<![CDATA[ a > b ]]>` split at the first `>`; diff markup inserted inside CDATA (C10, K9) | A CDATA section is one token |
| 2.6 | `<textarea>` content gets `<ins>`/`<del>` that the control shows as literal text (C10) | `textarea` joins the default atomic tags (whole-element key, see 3.2) |
| 2.7 | Code points: emoji split into invalid UTF-16 halves; accented letters each become a token because the word class is `[\w\d#@]` (K14) | Iterate by code point; word characters are `[\p{L}\p{N}\p{M}_#@]` |
| 2.8 | Quadratic tokenizer time: the atomic check runs on the growing tag for every character; `/--\>$/` on a growing comment; string concatenation (K2: 400 K-char `data:` image 13 s, 400 K-char comment 14 s, 80 K `<` 4.6 s) | Decide atomic/comment status once when the tag name ends; `endsWith`; build tokens from start index + `slice` |

Measured (`htmlToTokens`, Node 22, before → after Phase 2): 400,000-char `data:` image
8,754 ms → 1 ms; 400,000-char comment 8,067 ms → 0 ms; 80,000 `<` 4,665 ms → 20 ms.
DPLA v1 → v2: `del 22 wifi dels 11`, output byte-identical to before Phase 2, 2,770 ms.

## Phase 3 — Comparison keys

| # | Finding | Fix |
|---|---|---|
| 3.1 | Attribute lookups are unanchored and case-sensitive: `data-src` read as `src`, `href=` found inside another attribute's value, unquoted values ignored, `<IMG SRC>`/`<IFRAME SRC>`/`<SVG>` fall back to the tag-name key (C6, C11, K6, K11, K13) | One attribute parser (quoted, unquoted, empty, valueless; case-insensitive names; values taken from the parsed attribute, never from inside another value) used by every key |
| 3.2 | Atomic `script`, `style`, `head` and custom atomic tags compare by tag name only: content changes dropped (C5, K7) | Any atomic token without a specific rule is keyed by its whole text with whitespace collapsed |
| 3.3 | Link key: `<a>x</a>` vs `<a href="">x</a>` equal; entity spellings (`&amp;` vs `&#38;`, `&nbsp;`) differ; `<a title="İ">` breaks the inner-text slice because the offset comes from the lowercased string (C6, C17, K13) | Key records `href` presence and value from the parser; inner text with character references decoded and whitespace collapsed; offsets from the original string |
| 3.4 | `data-uuid` removal assumes a fixed 44-character span; real content leaks out of or into the SVG/math/video key (C11, K15) | Remove exactly the parsed `data-uuid` attribute |
| 3.5 | A non-atomic `<a href>` start tag key accepts `data-href` and requires quotes (K13) | Same parser |

## Phase 4 — Matching (memory and time)

| # | Finding | Fix |
|---|---|---|
| 4.1 | Every `Match` keeps its segment (copied token slices + two maps): a 62 KB input exhausts the heap (K1, C2) | Segments are index ranges over the original arrays; `Match` keeps no segment; maps are built per range without copying arrays |
| 4.2 | `toArray` recursion depth equals the number of matches (K1, C2) | Iterative in-order traversal |
| 4.3 | Matching time is superlinear on many small changes (C2) | Measure after 4.1/4.2 with the reviewers' inputs; record numbers in this plan. A work bound with a whole-region replacement fallback is a design change: propose separately if still needed |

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

## Phase 5 — Rendering

| # | Finding | Fix |
|---|---|---|
| 5.1 | A whitespace-only change is dropped from the output, losing the new text (`<pre>x</pre>` → `<pre>x </pre>` outputs `<pre>x</pre>`) (C12) | Emit the after side's whitespace even when no marker is drawn |
| 5.2 | Void elements (`<br>`, `<img>` without `/`) wait for a closing tag in the pairing stack, so inserted `<br>` and its parent go unmarked (C13) | Recognize HTML void elements by lowercase name; keep them off the stack |
| 5.3 | Tag pairing is case-sensitive and splits on spaces only (`<P>…</p>`, `<p\nclass=x>`) (K18) | Parse the tag name once (case-insensitive, any whitespace) |
| 5.4 | `isSingleWhitespace` tests an array of objects, so the whitespace merge in `calculateOperations` never runs (K17) | Test the token string. If this changes the output of an existing test, stop and report |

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
| 7.1 | A tag replaced around unchanged text (`<p>x</p>` → `<div>x</div>`) gives invalid HTML, `<p><div>x</p></div>`: old and new tags are emitted interleaved (C3, K12) | After operations are computed, widen every non-equal operation whose old or new tokens are not a balanced fragment (an end tag without its start, or a start without its end, within the operation) outward through neighbouring operations until both sides are balanced; render it as `<del>`(old fragment)`<ins>`(new fragment). Old tags are emitted only inside `<del>`, as whole elements |
| 7.2 | A formatting-only change (removing `<b>` around unchanged text) shows no marker (C3) | Same widening: `<p><b>x</b></p>` → `<p>x</p>` renders `<p><del><b>x</b></del><ins>x</ins></p>` |

Edge cases to test: nested changes; a widened region that meets another change (merge them);
void elements and atomic tokens inside a region (already balanced); whitespace at region edges;
a wrapper rename spanning the whole document (one large del/ins, correct); attribute-only change
on a start tag (`<p class=a>` → `<p class=b>`: tag keys ignore most attributes; record what
shows); the DPLA real-data output must still mark every Wi-Fi removal.

## Phase 6 — CLI, typings, packaging, metadata

| # | Finding | Fix |
|---|---|---|
| 6.1 | Empty input files rejected (C16, K) | A zero-byte read is a valid empty document |
| 6.2 | Invalid `-t` and write failures crash with a stack trace (K) | Clear message, exit code 1 |
| 6.3 | Output path can be one of the inputs (C14) | Reject when the output resolves to an input (`realpath`, and same device + inode when it exists) |
| 6.4 | `htmldiff-cli.js` is git-ignored and never built on publish (C15, K) | `prepack` builds it; verify with `npm pack --dry-run` |
| 6.5 | `files` ships `test/*` and `sample/*` (K) | Ship only `js/htmldiff.js`, `js/htmldiff.d.ts`, `htmldiff-cli.js`, `README.md`, `LICENSE` |
| 6.6 | Typings omit exported helpers; typings, doc comment and CLI help list the default atomic tags without `a` (C20, K) | Declare `htmlToTokens` and token type; correct the lists; CLI version read from `package.json` |
| 6.7 | Package identity | Name `drew-node-htmldiff`, version `1.0.0` (breaking: link keys, word tokens, option validation), repository/homepage/bugs → `github.com/drewster99/drew-node-htmldiff`, maintainer Andrew Benson; original author and contributors kept; `LICENSE` keeps idesis's notice and adds a line for the fork's changes |

## Validation

- Each finding above has a regression test that fails before its fix and passes after.
- `npm test`, `npm run make`, `npm run testsample` pass; `npm pack --dry-run` lists exactly the
  shipped files.
- Performance: the reviewers' inputs (62 KB repeated-word change; 400 K-char `data:` image and
  comment; 80 K `<`) finish, with times recorded here.
- Real data: DPLA v1 → v2 still marks all 10 "Wi-Fi" removals; time recorded.
- A second independent review (Codex + fresh Claude) of the finished fork finds no new High.
