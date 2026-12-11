# drew-node-htmldiff

Diff and markup HTML with `<ins>` and `<del>` tags.

This is a maintained fork of [idesis-gmbh/htmldiff.js](https://github.com/idesis-gmbh/htmldiff.js),
published as [`node-htmldiff`](https://www.npmjs.com/package/node-htmldiff), whose last release,
0.9.4, was in August 2022. 0.9.4 silently left many changes unmarked, accepted options that
could inject markup, and produced improperly nested HTML for structural changes. This fork fixes
those defects; see *Changes from node-htmldiff 0.9.4*.

## Install

```bash
npm i drew-node-htmldiff
```

Requires Node.js 10 or later (the tokenizer uses Unicode property escapes, `\p{…}`).

```javascript
const diff = require('drew-node-htmldiff');

console.log(diff('<p>This is some text</p>', '<p>That is some more text</p>', 'myClass'));
```

```typescript
import diff = require("drew-node-htmldiff");
// or, with esModuleInterop:
import diff from "drew-node-htmldiff";
```

Migrating from `node-htmldiff`: change the package name in `require`/`import`. The function and
its parameters are the same; the behaviour changes are listed below. Version 1.0.0 is a major
version because some outputs differ and invalid options now throw.

## Changes from node-htmldiff 0.9.4

### Atomic tags

- **Exact names.** 0.9.4 recognized atomic tags with the pattern `^<(iframe|…|style|a)`, which has
  no boundary after the name, so `a` also matched `<article>`, `<aside>`, `<abbr>` and
  `<address>`. Everything from such a tag to the next `</a` became one token compared by its tag
  name, and **every change inside it was dropped**. Names now match the parsed tag name exactly,
  ignoring case: `a` matches `<a href="…">` but not `<article>`.
- **`textarea` is atomic by default.** A textarea shows its content as literal text, so `<ins>`
  and `<del>` inside it would be shown, not rendered; a changed textarea is now deleted and
  inserted whole. The default list is `iframe,object,math,svg,script,video,head,style,a,textarea`.
- **Content counts.** An atomic element without a specific rule (`script`, `style`, `head`,
  `textarea`, caller-listed tags) is compared by its content; 0.9.4 compared it by tag name
  only, so a changed script or style showed nothing. Its tags count as written; in its text,
  runs of whitespace compare as one space, except where whitespace counts: the source of
  `script` and `style`, the value of a `textarea`, `xmp`, and text inside `pre` and `listing`
  are compared exactly (the one newline HTML drops after `<textarea>`, `<pre>` and `<listing>`
  is ignored). A `title` collapses whitespace, as the browser does when it shows it.
- **Atomic element ends.** `</a >`, nested same-name elements (`<svg>` in `<svg>`), comments
  inside an atomic element, `<svg />`, and an atomic start tag that is never closed (now
  tokenized as ordinary markup instead of swallowing the rest of the document) are all handled.
- **Per call.** The atomic tag list applies to that call only; in 0.9.4 it was module-global and
  leaked into later `htmlToTokens` calls.

### Links, images and embedded objects

- **A link is its address and its content.** 0.9.4 compared links by `href` alone, so a changed
  link text (`Section 3.3.5` → `Section 3.3.6`) was not shown, and a bookmark (`<a name="…">`)
  never showed a change. A link's key is now whether it has an `href`, the `href` value, and its
  content: text with character references decoded (`&amp;` and `&#38;` are equal) and each run
  of whitespace compared as one space (not trimmed: `pre<a> fix</a>` and `pre<a>fix</a>` read
  differently), comments ignored, and **inner markup kept verbatim** (an `<img>` inside the
  link, or `<b>` around its text, counts, whitespace in its attributes included). A changed link shows as the old link deleted and
  the new one inserted. Other attributes of the link (`name`, `class`, `target`) do not count.
- **One attribute parser** for every key: quoted, unquoted, empty and valueless values;
  case-insensitive names (`<IMG SRC>`); a value is never read from inside another attribute
  (`data-src` is not `src`). `svg`, `math` and `video` drop exactly their `data-uuid` attribute.
- An `iframe` is its `src`, its `srcdoc` (the document it shows) and its content; an `object` is
  its `data` and its fallback content.

### Options

- **Validation.** `className` must be a string, `null` or `undefined`, and is HTML-escaped (0.9.4
  inserted it raw, so `"><script>` injected markup). `dataPrefix` must consist of letters,
  digits and hyphens. `atomicTags` must be a comma separated list of names, each a letter
  followed by letters, digits or hyphens; it never reaches a regular expression (0.9.4 used it
  as regular-expression source: `a(` threw, `.` matched every one-letter tag, `(a|aa)+`
  backtracked exponentially). An invalid option throws a `TypeError` before any work, whatever
  the inputs.

### Tokenizer

- A `>` inside a quoted attribute value no longer ends the tag (0.9.4 could put diff markup
  inside an attribute and turn inert attribute text into live markup).
- A `<` not followed by a letter, `/`, `!` or `?` is text (`a < b`), not the start of a tag.
- **Comments** follow the HTML comment-end rules (`<!-->`, `<!--->`); an unterminated `<!--` is
  kept as text instead of swallowing the rest; text on both sides of a removed comment is joined,
  so `a<!-- -->b` → `ab` is no change.
- **CDATA**: `<![CDATA[ a > b ]]>` is one token, compared by its text; no diff markup inside it.
- **Unicode words**: iteration is by code point (emoji are no longer split into invalid UTF-16
  halves), and word characters are letters, digits and combining marks of every script plus
  `_`, `#` and `@`, so `naïve` or `Ångström` is one word, not several.
- Tokenizing is linear in the input size (see the measurements below).

### Rendering

- **Whitespace-only additions are kept.** 0.9.4 dropped a whitespace-only change from the output,
  losing text of the new document (`<pre>x</pre>` → `<pre>x </pre>` gave `<pre>x</pre>`). The new
  document's whitespace is now always emitted; no marker is drawn around it.
- **Void elements** (`<br>`, `<img>` without `/`, …) are recognized by name, so an inserted `<br>`
  is marked. Tag pairing parses the name case-insensitively (`<P>…</p>`, `<p\nclass=x>`).
- **Balanced change regions.** 0.9.4 emitted old and new tags interleaved when a tag was replaced
  around unchanged text (`<p>x</p>` → `<div>x</div>` gave `<p><div>x</p></div>`), and showed no
  marker when only formatting changed. A change whose tokens are not a balanced fragment is now
  first slid to the nearest balanced position, then widened until both sides are balanced, and
  rendered as the old elements followed by the new ones. A deleted or inserted element keeps its
  tags, marked with `data-diff-node`, and its text is wrapped in `<del>` or `<ins>` (wrapping
  `<li>`, `<tr>` or `<td>` itself in `<del>` would be invalid HTML):

  ```html
  <!-- <p>x</p> → <div>x</div> -->
  <p data-diff-node="del" data-operation-index="0"><del data-operation-index="0">x</del></p><div data-diff-node="ins" data-operation-index="0"><ins data-operation-index="0">x</ins></div>
  <!-- <p><b>x</b></p> → <p>x</p> -->
  <p><b data-diff-node="del" data-operation-index="1"><del data-operation-index="1">x</del></b><ins data-operation-index="1">x</ins></p>
  ```

  The output is properly nested whenever both inputs are.
- **Optional end tags.** Tags pair as HTML pairs them: an end tag the document leaves out
  (`<li>` ended by the next `<li>` or by `</ul>`, `<p>` by a `<div>`, `td`, `tr`, `dt`, `dd`,
  `option`, `colgroup`, …) is implied, and the tokens include it as a token with no text. So
  `<ul><li>A</ul>` → `<ul></ul>` marks the item itself deleted, and `<li>A</ul>` equals
  `<li>A</li></ul>`. In a change, an implied end tag is written out. A `/` on an HTML element
  that is not void (`<div/>`) is ignored, as in HTML; in `svg` and `math` it ends the element.
- **One head.** When the head changes, only the new head is emitted, with
  `data-diff-node="changed"` on its start tag (two heads made the browser move both into the
  body). A head only inserted is marked `data-diff-node="ins"` on its start tag.
- **Deleted active elements are inert.** A deleted `style`, `script`, `link`, `meta` or `base`,
  a deleted head, and a deleted element holding one of these (a `style` in an `svg`) are emitted
  inside `<template data-diff-node="del" data-operation-index="…">`: a deleted style sheet in a
  `<del>` still styled the page.
- **Restricted void elements** (`col`, `source`, `track`, `param`, `area`, and inserted `link`,
  `meta`, `base`) are marked with `data-diff-node` on the tag, never wrapped:
  `<colgroup><ins><col></ins>` is reparsed into two column groups.
- **No duplicate ids.** In an element emitted as deleted, `id` is renamed `data-diff-deleted-id`.
- **Reserved attributes.** `data-diff-node`, `data-diff-deleted-id` and the call's operation
  index attribute (`data-operation-index`, or `data-<prefix>-operation-index`) are the diff's
  own markup: an input start tag carrying one makes `diff` throw a `TypeError` (text, comments
  and script source may contain the names).

### Matching and performance

- **Popular tokens do not start a match** (Python difflib's "autojunk" rule): in an after document
  of at least 200 tokens, a token occurring more than floor(n / 100) + 1 times (such as `<p>` or
  `the`) can extend a match but not start one. Within a range shorter than 200 tokens popular
  tokens may still start a match.
- **Memory is linear.** 0.9.4 kept a copy of its segment in every match: a 61 KB input exhausted
  a 4 GB heap. Match traversal is iterative (no deep recursion).
- Measured with Node 22; "before" is the code immediately before the fix:

  | Input | Size | Time, before → now | Peak memory, before → now |
  |---|---|---|---|
  | `w0 X w1 X …` → `… Y`, 2,000 changes | 15 KB | 1,549 ms → 105 ms | 769 MB → 60 MB |
  | the same, 8,000 changes | 61 KB | heap exhausted (4 GB) → 1,536 ms | 4,251 MB → 86 MB |
  | `<p>Paragraph N is a draft.</p>` × 256, draft → final | 8 KB | 1,679 ms → 13 ms | 101 MB → 55 MB |
  | the same × 512 | 16 KB | 5,687 ms → 28 ms | 152 MB → 56 MB |
  | 400,000-character `data:` image, tokenizing | 391 KB | 8,754 ms → 1 ms | |
  | 400,000-character comment, tokenizing | 391 KB | 8,067 ms → 0 ms | |
  | 80,000 `<`, tokenizing | 78 KB | 4,665 ms → 20 ms | |

  Time is still roughly quadratic in the number of separate changes.

### Other

- `diff.htmlToTokens(html, atomicTags?)` no longer throws when called before the first `diff`
  call, and is declared in the TypeScript typings with its token type `{ string, key }`.
- Command line: an empty input file is an empty document; an invalid option or a failed write
  prints a message (no stack trace) and exits with code 1; an output path that is one of the
  inputs (by any spelling, symbolic link or hard link) is refused; `--version` prints the
  package version.

## Known behaviour

- **Attribute-only changes show no marker**: `<p class="a">x</p>` → `<p class="b">x</p>` outputs
  `<p class="b">x</p>`. Tags are compared by name; the output carries the new document's
  attributes. The exceptions are a link's `href`, an image's or iframe's `src`, an object's
  `data`, an iframe's `srcdoc`, and atomic elements other than links (`svg`, `math`, `video`,
  `script`, …), which are compared by their content.
- **Comments are removed** from the output, except a comment inside a word (`a<!-- -->b`), which
  stays in the word's text so that the output keeps the input's bytes.
- **Unchanged tokens are emitted in the new document's spelling**, and whitespace that only the old
  document has is not shown.
- **The output is not sanitized.** It contains the markup of both inputs, including inserted
  scripts, event handler attributes and links (deleted active elements are inert, see above). If either input is untrusted, sanitize the output
  before rendering it.

## Origin

Quote from the original source of this fork:

*`htmldiff.js` is a JavaScript port of [https://github.com/myobie/htmldiff](https://github.com/myobie/htmldiff) by
[Keanu Lee](http://keanulee.com) at [Inkling](https://www.inkling.com/).*

**htmldiff.js** is based on [this fork](https://github.com/inkling/htmldiff.js) and adds a few things:

- Diffing of video, math, widget, iframe, img and svg tags.
- Ability to set atomic tags via the API.
- A command line interface.
- TypeScript support.
- Better documentation.

See also *Credits* below.

## Description

htmldiff takes two HTML snippets or files and marks the differences between them with
`<ins>` and `<del>` tags. The diffing understands HTML so it doesn't do a pure text diff,
instead it will insert the appropriate tags for changed/added/deleted text nodes, single 
tags or tag hierarchies.

The module can be used as module in Node.js, with RequireJS, or even just as a script tag. It
depends on the [`entities`](https://github.com/fb55/entities) package to decode character
references: Node.js and bundlers install and load it as a dependency, and RequireJS loads it by
the module name `entities`. As a plain script tag, load `entities` first as the global `entities`
(an object with `decodeHTML` and `decodeHTMLAttribute`); without it, loading htmldiff throws an
error.

## API

The module exports a single default function:

JavaScript:

````javascript
diff(before, after, className, dataPrefix, atomicTags);
````

TypeScript:

````typescript
function diff(before: string, after: string, className?: string | null, dataPrefix?: string | null, atomicTags?: string | null): string;
````

### Parameters

- `before` (string) is the original HTML text.
- `after` (string) is the HTML text after the changes have been applied.

The return value is a string with the diff result, marked by `<ins>` and `<del>` tags. The
function has three optional parameters. `null` and `undefined` mean the parameter is not used,
and so does an empty string for `className` and `dataPrefix`:

- `className` (string) className will be added as a class attribute on every inserted 
  `<ins>` and `<del>` tag. It is HTML-escaped.
- `dataPrefix` (string) The data prefix to use for data attributes: letters, digits and
  hyphens. The so called *operation index data attribute* will be named
  `data-${dataPrefix-}operation-index`. If not used, the default attribute name
  `data-operation-index` will be added on every inserted `<ins>` and `<del>` tag. The value of
  this attribute is an auto incremented counter.
- `atomicTags` (string) Comma separated list of tag names. The list has to be in the form 
  `tag1,tag2,...` e. g. `head,script,style`. An atomic tag is one whose child nodes should 
  not be compared - the entire tag should be treated as one token. This is useful for tags 
  where it does not make sense to insert `<ins>` and `<del>` tags. Each name must match a
  tag name exactly (case-insensitively): `a` matches `<a href="…">` but not `<article>`. If
  not used, the default list will be used:
  `iframe,object,math,svg,script,video,head,style,a,textarea`.

`diff` throws a `TypeError` if `className`, `dataPrefix` or `atomicTags` is invalid.

`diff.htmlToTokens(html, atomicTags?)` returns the tokens `diff` compares, as
`{ string, key }` objects: `string` is the token's text, `key` the value it is compared by.

### Example

JavaScript:

```javascript
const diff = require('drew-node-htmldiff');

console.log(diff('<p>This is some text</p>', '<p>That is some more text</p>', 'myClass'));
```

TypeScript:

```typescript
import diff = require("drew-node-htmldiff");

console.log(diff("<p>This is some text</p>", "<p>That is some more text</p>", "myClass"));
```

Please note that `diff` is only an arbitrary name; since the module exports only one default 
function you can use whatever name you like, e. g., `diffHTML`.

Result:

```html
<p><del data-operation-index="1" class="myClass">This</del><ins data-operation-index="1" class="myClass">That</ins> is some <ins data-operation-index="3" class="myClass">more </ins>text</p>
```


## Command line interface

```bash
htmldiff beforeFile afterFile diffedFile [-c className] [-p dataPrefix] [-t atomicTags]
htmldiff --version
```

Parameters: 

- `beforeFile` An HTML input file in its original form. An empty file is an empty document.

- `afterFile` An HTML input file, based on `beforeFile` but with changes.

- `diffedFile` Name of the diffed HTML output file. All differences between
  `beforeFile` and `afterFile` will be surrounded with `<ins>` and `<del>`
  tags. If diffedFile is `-` (minus) the result will be written with 
  `console.log()` to stdout. It must not be one of the input files.

Options:

`-c className`, `-p dataPrefix` and `-t atomicTags` are all optional. For a
description please see API documentation above.

On an invalid option, an unreadable input, an output that is an input, or a failed write, the
command prints a message to stderr and exits with code 1.


## Development

After cloning the repository run `npm i` or `npm install` to install the necessary 
dependencies. `npm run build` compiles the command line interface, `htmldiff-cli.ts`, to
`htmldiff-cli.js`; `npm run make` lints with ESLint, then builds. `npm test` builds, type-checks
the typings (`npm run typingstest`) and runs all the tests from the `test` directory.
`npm run testsample` diffs the HTML sample files from the directory `sample` and logs the result
to the console. `npm pack` and `npm publish` run `npm run make` first.

See `CHANGELOG.md` for the release history.


## Credits

This module wouldn't have been possible without code from the following projects/persons:

- Original project: [The Network Inc.](http://www.tninetwork.com), [Github](https://github.com/tnwinc/htmldiff.js)
- Massive improvements of the original code: [Inkling](https://www.inkling.com), [Github](https://github.com/inkling/htmldiff.js)
- Support of more tags: Ian White, [Github](https://github.com/ian97531)
- `node-htmldiff` 0.9.x: [idesis GmbH](https://www.idesis.de), [Github](https://github.com/idesis-gmbh/htmldiff.js)


## License

MIT © [idesis GmbH](https://www.idesis.de), Max-Keith-Straße 66 (E 11), D-45136 Essen;
changes in drew-node-htmldiff © 2026 Andrew Benson.

See the `LICENSE` file for details.
