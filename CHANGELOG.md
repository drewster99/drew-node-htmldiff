# Changelog

## 1.0.0 — 2026-12-11

First release as `drew-node-htmldiff`, a maintained fork of `node-htmldiff` 0.9.4
(idesis-gmbh/htmldiff.js). Major version: some outputs differ from 0.9.4 and invalid options now
throw. Details and measurements: README, *Changes from node-htmldiff 0.9.4*, and
`docs/plans/2026-12-11-review-fixes.md`.

### Breaking

- Invalid `className`, `dataPrefix` or `atomicTags` throws `TypeError` before any work.
  `className` is HTML-escaped; `dataPrefix` accepts letters, digits and hyphens; `atomicTags` is
  a comma separated list of tag names and is never used as a regular expression.
- Links are compared by `href` presence and value plus their content (text with character
  references decoded and whitespace runs compared as one space, not trimmed; inner markup
  verbatim; comments ignored). Whitespace counts in script, style, textarea, xmp and pre content.
- An input start tag carrying `data-diff-node`, `data-diff-deleted-id` or the call's operation
  index attribute throws `TypeError`.
- `htmlToTokens` includes a token with no text (`implied: true`) for each end tag HTML implies.
- A changed head is emitted once, as the new head with `data-diff-node="changed"`; deleted
  active elements (`style`, `script`, `link`, `meta`, `base`) are emitted inside an inert
  `<template data-diff-node="del">`; `col`, `source`, `track`, `param`, `area` are marked by
  attribute; in deleted elements `id` becomes `data-diff-deleted-id`.
- Word tokens follow Unicode: letters, digits and combining marks of every script, iterated by
  code point.
- `textarea` is atomic by default; the default list is
  `iframe,object,math,svg,script,video,head,style,a,textarea`.
- Structural changes render as balanced regions: replaced elements keep their tags marked with
  `data-diff-node="del"`/`"ins"`, their text in `<del>`/`<ins>`.
- Popular tokens in an after document of at least 200 tokens do not start a match (difflib
  autojunk).
- Requires Node.js 10 or later.

### Fixed

- Atomic tags match their exact name (`a` no longer swallows `<article>`, `<aside>`, …).
- Atomic elements other than links are compared by content; atomic element ends (`</a >`,
  nesting, comments inside, `<svg />`, unclosed start tags) are recognized.
- The atomic tag list applies per call; `htmlToTokens` works before the first `diff` call.
- Tokenizer: quoted `>` in attributes, literal `<` in text, HTML comment-end rules and
  unterminated comments, text joined around removed comments, CDATA as one token; linear time.
- One attribute parser for all keys (quoted, unquoted, valueless, case-insensitive names);
  exact `data-uuid` removal.
- Matching: linear memory, iterative traversal, matches sorted once.
- Rendering: whitespace that only the new document has is kept; void elements recognized by
  name; case-insensitive tag pairing; the whitespace merge works; output is properly nested
  when both inputs are.
- CLI: empty input files are empty documents; invalid options and write failures print a
  message and exit 1 without a stack trace; an output path that is an input (any spelling,
  symbolic link or hard link) is refused; `--version` and the usage read the version from
  `package.json`.

### Packaging

- Package name `drew-node-htmldiff`; repository, homepage and issues on
  github.com/drewster99/drew-node-htmldiff; maintainer Andrew Benson; original author and
  contributors kept.
- Ships only `js/htmldiff.js`, `js/htmldiff.d.ts`, `htmldiff-cli.js`, `README.md`, `LICENSE` and
  `package.json`; `prepack` builds the CLI.
- Typings declare `htmlToTokens` and the token type, document the `TypeError`, and list the
  correct default atomic tags.
