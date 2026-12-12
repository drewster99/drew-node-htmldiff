# Changelog

## 1.0.1 — 2026-12-11

### Fixed

- A `template` in a document's head (an HTML5 document that writes no `<head>`, or a written
  head with `head` left out of the atomic list) was head content only up to its start tag. A
  change there could split it: deleting the template moved the following `link` and `script`
  into it (inert), and inserting one as the last head element put a deleted body paragraph
  inside it (never shown). The template's content and end tag are now head content, the head
  continues after it, and head content never ends between a start tag and its end tag.
- A deleted start tag with many renamed attributes (`id`, `on…` handlers, `disabled` on a
  control, a source's selection attributes) took time quadratic in their number (about 14 s for
  100,000); it is linear.

### Documentation

- README *Tokens* lists `impliedStart`.

## 1.0.0 — 2026-12-11

First release as `drew-node-htmldiff`, a maintained fork of `node-htmldiff` 0.9.4
(idesis-gmbh/htmldiff.js). Major version: some outputs differ from 0.9.4 and invalid options and
inputs now throw. Details and measurements: README, *Changes from node-htmldiff 0.9.4*, and
`docs/plans/2026-12-11-review-fixes.md` in the repository.

### Breaking

- Invalid `className`, `dataPrefix` or `atomicTags` throws `InvalidOptionError` (exported as
  `diff.InvalidOptionError`, a `TypeError` subclass) before any work. `className` is
  HTML-escaped; `dataPrefix` accepts letters, digits and hyphens; `atomicTags` is a comma
  separated list of tag names (an ASCII letter, then ASCII letters and custom element name
  characters: digits, `-`, `.`, `_`, non-ASCII letters) and is never used as a regular
  expression; `''` means the default list, as in 0.9.4.
- `before` or `after` that is not a string throws `TypeError` (0.9.4 returned `''` or `null`, or
  failed inside the tokenizer); `htmlToTokens` likewise for a non-string document.
- An input start tag carrying `data-diff-node`, `data-diff-doctype`, an attribute beginning with
  `data-diff-deleted-`, or the call's operation index attribute (names compared in ASCII lower
  case, whatever the `dataPrefix` case) throws `ReservedAttributeError` (exported, a
  `TypeError` subclass), also for identical inputs.
- Links are compared by `href` presence and value plus their content (text with character
  references decoded and whitespace runs compared as one space, not trimmed; inner markup
  verbatim; comments ignored). An `iframe` is compared by `src`, `srcdoc` and content, an
  `object` by `data` (present or not) and fallback content; an `img` by `src` and `srcset`, an
  `embed` and `audio` by `src`, a `video` by `src` and `poster`, a `source` by `src` and
  `srcset`, an `input` by `value`. Whitespace counts in script, style, textarea, xmp and pre
  content.
- Raw text elements (`script`, `style`, `textarea`, `title`, `xmp`, `iframe`, `noembed`,
  `noframes`, `noscript`, `plaintext`) are always single tokens, whatever the atomic list.
- Character references are decoded as HTML decodes them (the `entities` package, the first
  runtime dependency): `&copy;` equals `©`.
- Tag and attribute names fold ASCII case only.
- Whitespace: HTML whitespace and non-breaking spaces (literal or `&nbsp;`) collapse to one
  space in keys, so a space ↔ non-breaking space swap shows no marker; other Unicode spaces
  compare as themselves. Inside `pre` and `listing` whitespace compares exactly (a
  non-breaking space as a space) and a change of whitespace alone is marked; a newline right
  after `<pre>`/`<listing>`, literal or as a reference (`&#10;`), is dropped as HTML drops it.
- Word boundaries come from decoded text: `abc&#65;d` is one word, `AT&T` and `AT&amp;T` both
  split as `AT&`, `T`; a literal `&` that starts no reference is punctuation.
- The operation index attribute is written with the `dataPrefix` in ASCII lower case
  (`data-myprefix-operation-index` for `myPrefix`), as HTML reads it.
- `htmlToTokens` includes a token with no text (`implied: true`) for each end tag HTML implies
  (optional end tags, every element left open when an enclosing element or the input ends,
  formatting elements where the parser stops reopening them),
  marks a token the input ends inside `unterminated: true`, a raw text element the end of the
  input closes `closedByEndOfInput: true`, and whitespace inside `pre`/`listing`
  `preformatted: true`. The newline HTML drops after `<pre>`/`<listing>` is part of the start
  tag's token.
- A changed head is emitted once, as the new head with `data-diff-node="changed"`; head content
  of a document (written or implied head) is never wrapped: deleted, it is inert; inserted, it
  is marked on its start tag. The new document's doctype is emitted first, unwrapped, and a
  changed doctype is recorded as `<html data-diff-doctype="ins|del|changed">`. Deleted active
  and embedded elements (`style`, `script`, `link`, `meta`, `base`, svg `style`/`script`,
  `iframe`, `embed`, `object`, `frame`) are emitted inside an inert
  `<template data-diff-node="del">` (in svg/MathML inside a marked `foreignObject`/`mtext`);
  inside a deleted whole element only those descendants are inert and the rest shows. In every
  deleted start tag (inside atomic elements too) `id` becomes `data-diff-deleted-id` and `on…`
  handlers, `autoplay` and `autofocus` become `data-diff-deleted-…`. `col`, `source`,
  `track`, `param`, `area`, inserted `link`, `meta`, `base`, and whole (atomic) `tr`, `td`,
  `th`, `tbody`, `thead`, `tfoot`, `caption`, `colgroup`, `li`, `dt`, `dd`, `option`,
  `optgroup` are marked by attribute, never wrapped; a change inside a `select` is shown as
  whole old and new options.
- Word tokens follow Unicode: letters, digits and combining marks of every script, iterated by
  code point.
- `textarea` is atomic by default; the default list is
  `iframe,object,math,svg,script,video,head,style,a,textarea`.
- Structural changes render as balanced regions: replaced elements keep their tags marked with
  `data-diff-node="del"`/`"ins"`, their text in `<del>`/`<ins>`.
- Popular tokens in an after document of at least 200 tokens do not start a match (difflib
  autojunk). Every unit of matching work is charged to a budget of 64 per token; once it is
  spent, the ranges left are matched by Myers' O(ND) algorithm, and only a range with more than
  222 insertions and deletions is shown as one balanced replacement.
- Command line: the program calls itself `htmldiff` (its installed name) in messages and the
  usage; an input that is not valid UTF-8 is refused (exit 1) instead of having invalid bytes
  replaced; an output file is replaced by renaming a complete temporary file over it (same
  directory, permissions kept; a symbolic link stays and its target is replaced; other hard
  links keep the old content); the diff is written to stdout without an added newline; usage
  and argument errors go to stderr (exit 1); `--help` prints to stdout and exits 0, and
  describes every marker form.
- The internal stages `findMatchingBlocks`, `calculateOperations` and `renderOperations` moved
  from `diff` to `diff._internal`, which is not part of the supported API (not in the typings).
- Requires Node.js 10.5 or later (bigint `fstat` in the command line interface).
- A document's html, head and body tags pair with nothing: the output's root, head and body
  attributes are the new document's, and new head content stays in the head.
- A leading byte order mark is not content (left out of both documents; the output begins with
  the new document's). A doctype after bogus comments (an XML prolog) still counts.
- A change inside svg or MathML content (outside integration points) shows the whole old and
  new svg or math element in HTML `<del>`/`<ins>`.
- `htmlToTokens` includes a token with no text (`impliedStart: true`) for the tbody, tr or
  colgroup HTML implies around table parts written directly in their parent; a row group whose
  rows are all deleted is marked.
- Deleted `input`, `select`, `textarea`, `button` and `fieldset` get `disabled` (an existing one
  becomes `data-diff-deleted-disabled`); a deleted `source` has `src`, `srcset`, `media` and
  `type` renamed `data-diff-deleted-…`.
- Line endings never count (CR LF, CR and LF are equal in every key); `svg`, `math` and atomic
  `video` are compared like other atomic content (whitespace runs and non-breaking spaces as
  one space).

### Fixed

- Atomic tags match their exact name (`a` no longer swallows `<article>`, `<aside>`, …).
- Atomic elements other than links are compared by content; atomic element ends (`</a >`,
  nesting, comments inside, raw text children, `<svg />`, unclosed start tags) are recognized.
- The atomic tag list applies per call; `htmlToTokens` works before the first `diff` call.
- Tokenizer: tags and attributes follow the HTML tokenizer states (quoted `>`, `=` at the start
  of a name, unquoted values ending in `/`); an unclosed quote or a tag without `>` runs to the
  end of the input as one unterminated token, emitted last and never wrapped; an unclosed raw
  text element (`<textarea>old` at the end) is closed by the end of the input and diffed like a
  closed one, so its changes are marked; a deleted `plaintext` is shown as deleted text, an
  inserted one in an `<ins>`; script content follows the HTML script data (escaped,
  double-escaped) states; svg and MathML namespaces and their HTML integration points
  (`foreignObject`, `desc`, `title`, MathML text integration points, HTML `annotation-xml`)
  are tracked in every scan; a comment after a literal `<` or `&` or a reference without `;`
  is kept, so removing it cannot turn text into markup (`<<!-- -->b>`); tag keys come from the
  tag state machine (`<div/>` equals `<div>`; names with U+1680); literal `<` in text; HTML comment-end rules, an unterminated comment runs to
  the end and is removed; text joined around removed comments for comparison while the output
  keeps the comment's bytes; CDATA as one token in svg/math, a bogus comment elsewhere; linear
  time.
- One attribute parser for all keys (quoted, unquoted, valueless, case-insensitive names);
  exact `data-uuid` removal.
- Tag pairing follows the HTML parser's tree construction: optional end tags (`li`, `p`, `td`,
  `tr`, `dt`, `dd`, `option`, `colgroup`, …), elements ended by an enclosing element or the end
  of the input, end tags the parser ignores (which pair with nothing; a deleted one is left out
  of the output), and misnested formatting elements (reopened by the parser, restructured by
  the adoption agency algorithm), so deleting an item whose end tag is omitted marks the item,
  a removed unclosed `<b>` is marked, and misnested input is rebuilt by the parser as the
  documents are; implied end tags are written out before a change; a `/` on a non-void HTML
  element is ignored.
- Matching: linear memory, iterative traversal, matches sorted once; equal ends of large ranges
  peeled and ranges of only popular tokens retried, so repetitive tables and common-word text
  show only what changed; large ranges anchored on tokens unique in both documents (patience
  diff) with a work budget: near-linear time on typical documents (a 563 KB document with every
  10th paragraph replaced: 72 s → 0.2 s). The budget charges every token comparison, so no input
  makes matching quadratic (two passages of one repeated word: ×4 time per doubling before);
  past it, Myers' algorithm keeps repetitive tables and lists exact (a 100-row table with 10
  changed cells showed 163 cells replaced; a 100-item list with 50 changed items, 97).
- Rendering: whitespace that only the new document has is kept; void elements recognized by
  name; case-insensitive tag pairing; the whitespace merge works; output is properly nested
  when both inputs are.
- UMD wrapper checks `define.amd`.
- CLI: empty input files are empty documents; invalid options, reserved attributes, unreadable
  inputs and write failures print a message to stderr and exit 1 without a stack trace (other
  exceptions keep theirs); writes to stdout are checked (closed pipe, unwritable descriptor);
  an output that is an input (any spelling, symbolic link or hard link) is refused by comparing
  the opened output with the opened inputs, and the diff reaches the output name only by a
  rename, so a link made during the run cannot redirect the write onto an input; a failed write
  leaves the previous output intact and removes its temporary file; `--version` and the usage
  read the version from `package.json`; a symbolic link output is resolved as the operating
  system resolves it (a link before a following `..`), so an unrelated file is never replaced.
- A newline after `<pre>` written as `&#10;`, or after a comment that follows `<pre>`, keeps the
  pre's structure and text; a `&#13;` in a textarea is a change; a stray `</template>` in
  deleted markup cannot end its inert template; a run of kept comments tokenizes in linear
  time; table parts in a `template` keep their rows and cells.

### Packaging

- Package name `drew-node-htmldiff`; repository, homepage and issues on
  github.com/drewster99/drew-node-htmldiff; maintainer Andrew Benson; original author and
  contributors kept.
- Dependency: `entities` `^7.0.1` (the last major version with a CommonJS build). A plain
  `<script>` needs the global `entities` loaded first; AMD loads it by name.
- Ships only `js/htmldiff.js`, `js/htmldiff.d.ts`, `htmldiff-cli.js`, `README.md`,
  `CHANGELOG.md`, `LICENSE` and `package.json`; `prepack` lints and builds the CLI, and
  `prepare` builds it, so a git install (`npm install github:drewster99/drew-node-htmldiff#<sha>`)
  gets the `htmldiff` command.
- Typings declare the public surface: `diff`, `htmlToTokens`, the token type (`string`, `key`,
  `unterminated`, `implied`, `closedByEndOfInput`, `preformatted`), `InvalidOptionError` and
  `ReservedAttributeError`, and list the correct default atomic tags.
