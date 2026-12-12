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

or, from GitHub, at a commit or tag:

```bash
npm install github:drewster99/drew-node-htmldiff#<commit-or-tag>
```

A git install builds the command line interface (`htmldiff`) during installation: npm runs the
package's `prepare` script, which compiles `htmldiff-cli.ts` with the development dependencies.

Requires Node.js 10.5 or later (the tokenizer uses Unicode property escapes, `\p{…}`, from
Node.js 10.0; the command line interface compares files by exact device and inode numbers with
`fstat`'s `bigint` option, from Node.js 10.5). The one
runtime dependency is [`entities`](https://github.com/fb55/entities) 7.x, which decodes HTML
character references as browsers do; npm installs it. (`entities` 8 and later are ES modules only
and need Node.js 20.19 or later, so this package stays on 7, the last major version with a
CommonJS build.)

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
- **Raw text elements are always single tokens**, whatever the atomic list: `script`, `style`,
  `textarea`, `title`, `xmp`, `iframe`, `noembed`, `noframes`, `noscript` and `plaintext` (in HTML
  content: outside `svg`/`math` or inside their integration points). Their content is text, so `<ins>` inside a `<title>` would be shown as literal
  text and inside a `<script>` would change the script. A changed one is deleted and inserted
  whole. An atomic element's scan skips over raw text children (`<a><script>"</a>"</script></a>`
  is one link).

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
- **`svg`, `math` and (atomic) `video`** are compared like other atomic content: the start tag
  as written (without `data-uuid`), inner tags as written, text with whitespace runs and
  non-breaking spaces compared as one space, comments ignored. Until Phase 10 the whole token
  counted verbatim, so a reindented icon, CR LF line endings or a space swapped for `&nbsp;` in
  an svg label showed the whole element replaced.
- **Line endings never count.** HTML turns CR LF and a lone CR into LF before it reads
  anything, so every key does too (text, raw text such as `script`, `style` and `textarea`,
  atomic content, attribute values such as `srcset` and `srcdoc`). A CR written as a reference
  (`&#13;`) is a CR and is compared as one: in a `textarea` it is not the newline HTML drops.
- An `iframe` is its `src`, its `srcdoc` (the document it shows) and its content; an `object` is
  its `data` (present or not) and its fallback content, in a key no written markup can produce
  (`<object src="x">T</object>` → `<object data="x">T</object>` is a change).
- **What an element shows or plays counts**: an `img` is its `src` and `srcset`, an `embed` its
  `src`, an `audio` its `src`, a `video` its `src` and `poster`, a `source` its `src` and
  `srcset`, an `input` its `value`. Other attributes of these elements do not count.

### Options

- **Validation.** `className` must be a string, `null` or `undefined`, and is HTML-escaped (0.9.4
  inserted it raw, so `"><script>` injected markup). `dataPrefix` must consist of letters,
  digits and hyphens. `atomicTags` must be a comma separated list of tag names; it never
  reaches a regular expression (0.9.4 used it as regular-expression source: `a(` threw, `.`
  matched every one-letter tag, `(a|aa)+` backtracked exponentially). Each name is an ASCII
  letter followed by ASCII letters and the characters HTML allows in a custom element name
  (digits, `-`, `.`, `_`, and non-ASCII letters such as `é` or `α`), so every HTML tag name and
  every custom element name is accepted (`my-widget`, `my_widget`, `x.y`); names compare
  ignoring ASCII case only. An empty string means the default list, as in 0.9.4. An invalid
  option throws an `InvalidOptionError` (a `TypeError`) before any work, whatever the inputs.
- **Inputs must be strings.** `before` and `after` that are not strings throw a `TypeError`
  (0.9.4 returned `''` for `diff(123, 456)`, `null` for `diff(null, null)`, and failed inside the
  tokenizer for `undefined`).

### Tokenizer

- **Tags are read as HTML reads them**: one state machine for tag names and attributes (before
  name, name, after name, before value, quoted and unquoted values, self-closing), shared by the
  tokenizer, the keys and tag pairing. A `>` inside a quoted attribute value no longer ends the
  tag (0.9.4 could put diff markup inside an attribute and turn inert attribute text into live
  markup); `=` at the start of an attribute name is part of the name; `<div data-url=/a/>` is not
  self-closing (the `/` belongs to the value).
- **Constructs the input ends inside** (an unclosed attribute quote, a tag without `>`,
  `plaintext`, an unclosed bogus comment or CDATA section) run to the end of the input, as in
  HTML, and are one token marked `unterminated`. Such a token is never wrapped and is emitted
  last: anything written after it would be read as part of it (a quote in a later marker would
  close its open value and turn the text after it into live markup). A change inside such a
  token is not marked; the browser shows none of it (except `plaintext`, below), and the output
  holds the new document's token, or the old one when the new document has none.
- **A raw text element the input ends inside** (`<textarea>old` at the end) is closed by the end
  of the input and shown by the browser, so it is a whole element like a closed one (token
  `closedByEndOfInput`): compared with the closed element of the same content, diffed, wrapped,
  and written with its end tag. A deleted `plaintext` (which no end tag closes) is shown as its
  text in a `<del>`; an inserted one is emitted in an `<ins>` that the end of the input closes. A
  `script` that ends double-escaped (`<script><!--<script>…`), which `</script>` would not
  close, stays `unterminated`.

  ```html
  <!-- <textarea>old → <textarea>new -->
  <del data-operation-index="0"><textarea disabled>old</textarea></del><ins data-operation-index="0"><textarea>new</textarea></ins>
  ```
- A `<` not followed by a letter, `/`, `!` or `?` is text (`a < b`), not the start of a tag.
- **Comments** follow the HTML comment-end rules (`<!-->`, `<!--->`); an unterminated `<!--` runs
  to the end of the input and is removed, as the browser hides everything after it. Text on both
  sides of a removed comment is compared joined, so `a<!-- -->b` → `ab` is no change; the
  comment stays in the word's text in the output, so the output keeps the input's bytes
  (`&<!--x-->copy;` is not turned into `&copy;`). A comment right after a literal `<` or `&` or
  a character reference without `;` is kept too, so that removing it never turns text into
  markup (`<<!-- -->b>` is the text `<b>`, not a bold element) or into another reference.
- **Script content** is read with the HTML script data states: after `<!--` a `<script>` makes
  the script "double escaped", where `</script>` does not end it
  (`<script><!--<script></script>x--></script>` is one script).
- **svg and MathML namespaces** are tracked in every scan, with the HTML integration points
  (`foreignObject`, `desc` and `title` in svg; `mi`, `mo`, `mn`, `ms`, `mtext`, and
  `annotation-xml` with an HTML encoding, in MathML): a `textarea` in a `foreignObject` is raw
  text, a `style` in svg holds markup, a `<p>` in a `foreignObject` has optional end tags. HTML's
  breakout start tags (a `<p>` directly in svg ends the svg) are not modeled.
- **CDATA**: in `svg` and `math` content, `<![CDATA[ a > b ]]>` is one token, compared by its
  text. Elsewhere HTML reads `<![CDATA[` as a bogus comment ending at the first `>`, and so does
  the tokenizer.
- **ASCII case folding**: tag and attribute names compare ignoring ASCII case only, as in HTML
  (`<X-Å>` and `<x-å>` are different elements).
- **Character references** are decoded as HTML decodes them, with the full named-reference table
  and the numeric remapping (`&copy;` equals `©`; `&#128;` is `€`), using `entities`. Word
  boundaries come from the decoded text: a reference counts as the character it shows, so
  `abc&#65;d` is one word like `abcAd`, `AT&amp;T` splits like `AT&T` (`AT&`, `T`), and
  `&nbsp;` is whitespace. A literal `&` that starts no reference is punctuation. A reference for
  a newline right after `<pre>` or `<listing>` (`&#10;`) is dropped like a literal newline: the
  HTML parser sees the same newline character.
- **Unicode words**: iteration is by code point (emoji are no longer split into invalid UTF-16
  halves), and word characters are letters, digits and combining marks of every script plus
  `_`, `#` and `@`, so `naïve` or `Ångström` is one word, not several.
- **Whitespace**: runs of HTML whitespace (space, tab, newline, form feed, carriage return) and
  non-breaking spaces (literal or `&nbsp;`) compare as one space, so swapping a space for a
  non-breaking space (`Kids Category` → `Kids&nbsp;Category`) is no change; the output keeps
  the new document's spelling. Other Unicode spaces compare as themselves. Inside `pre` and
  `listing` whitespace compares exactly (a CR LF is the LF HTML makes of it; a non-breaking
  space is a space there too), and the one newline HTML drops right after `<pre>` or `<listing>`
  stays with the start tag, so `<pre>a</pre>` equals `<pre>\na</pre>` and a wrapper never makes
  that newline visible.
- Tokenizing is linear in the input size (see the measurements below).

### Rendering

- **Whitespace-only additions are kept.** 0.9.4 dropped a whitespace-only change from the output,
  losing text of the new document (`<pre>x</pre>` → `<pre>x </pre>` gave `<pre>x</pre>`). The new
  document's whitespace is now always emitted. A change of collapsible whitespace alone gets no
  marker; whitespace that shows (inside `pre` or `listing`) is marked:

  ```html
  <!-- <pre>A  B</pre> → <pre>A B</pre> -->
  <pre>A<del data-operation-index="1">  </del><ins data-operation-index="1"> </ins>B</pre>
  ```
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
- **Elements end where HTML ends them.** Tags pair as the HTML parser's tree construction pairs
  them. An end tag the document leaves out is implied, and the tokens include it as a token
  with no text: an optional end tag (`<li>` ended by the next `<li>` or by `</ul>`, `<p>` by a
  `<div>`, `td`, `tr`, `dt`, `dd`, `option`, `colgroup`, …), and the end of any element left
  open when an enclosing element ends or the input ends (`<div><span>x</div>` ends the span at
  `</div>`). So `<li>A</ul>` equals `<li>A</li></ul>`, and deleting an item whose end tag is
  left out marks the item itself deleted. An implied end tag is written out in a change and
  just before one, so that deleted or inserted content never lands inside an element HTML has
  already ended:

  ```html
  <!-- <ul><li>A</ul> → <ul></ul> -->
  <ul><li data-diff-node="del" data-operation-index="1"><del data-operation-index="1">A</del></li></ul>
  <!-- <p>a</p>x<div>y</div> → <p>a<div>y</div> -->
  <p>a</p><del data-operation-index="1">x</del><div>y</div>
  ```

  An end tag the parser ignores (`</b>` with no open `b`, `</span>` across a `div`) pairs with
  nothing; deleted, it is left out of the output (written out it could end an element there).
  Misnested formatting elements are paired as the parser builds them: a formatting element
  (`b`, `i`, `a`, `em`, `font`, …) that another element's end closes is reopened by the parser
  where content follows (`<p><b>x</p><p>y` makes `y` bold too), and the adoption agency
  algorithm moves content out of a misnested one (`<b>a<p>b</b>c</p>`). Such an element ends
  where the parser stops reopening it, so its tags can cross other elements' tags; a change
  that touches one of its tags holds the whole span, and the parser rebuilds the same structure
  from the output.

  A `/` on an HTML element that is not void (`<div/>`) is ignored, as in HTML; in `svg` and
  `math` it ends the element.
- **One head.** When the head changes, only the new head is emitted, with
  `data-diff-node="changed"` on its start tag (two heads made the browser move both into the
  body). A head only inserted is marked `data-diff-node="ins"` on its start tag:

  ```html
  <!-- <html><head><title>A</title></head><body>x</body></html> → <html><head><title>B</title></head><body>x</body></html> -->
  <html><head data-diff-node="changed" data-operation-index="1"><title>B</title></head><body>x</body></html>
  ```
- **Head content stays in the head.** In a document, head content before the body (`title`,
  `meta`, `link`, `style`, `script`, …) goes into the head even when the document writes no
  `<head>`; an `<ins>` or `<del>` there would end the head. So deleted head content is inert
  (see below) and inserted head content is marked on its start tag. A `template` in the head
  is head content up to its end tag, whatever it holds, and nothing is written between the
  start and end tags of an element in the head:

  ```html
  <!-- <!doctype html><title>A</title><p>x</p> → <!doctype html><title>B</title><p>x</p> -->
  <!doctype html><template data-diff-node="del" data-operation-index="1"><title>A</title></template><title data-diff-node="ins" data-operation-index="1">B</title><p>x</p>
  ```
- **The doctype comes first.** Only a doctype at the start of a document sets its mode (an
  `<ins>` around one left the output in quirks mode). The new document's doctype is emitted
  first, unwrapped; when the doctypes differ (one added, removed or changed), an html start
  tag with `data-diff-doctype="ins"`, `"del"` or `"changed"` and the operation index follows it
  (the parser merges it into the document's html element):

  ```html
  <!-- <p>x</p> → <!doctype html><p>x</p> -->
  <!doctype html><html data-diff-doctype="ins" data-operation-index="0"><p>x</p>
  ```
- **Elements that only fit a specific parent are marked on their start tag.** A whole (atomic)
  `tr`, `td`, `th`, `tbody`, `thead`, `tfoot`, `caption`, `colgroup`, `li`, `dt`, `dd`,
  `option` or `optgroup` gets `data-diff-node` instead of a wrapper (the parser moved a `<del>`
  around a row out of the table). Inside a `select` the parser ignores `<ins>` and `<del>`, so a
  change there holds the whole option (or option group, or select), shown as the old and the
  new option:

  ```html
  <!-- <select><option>Red</option></select> → <select><option>Blue</option></select> -->
  <select><option data-diff-node="del" data-operation-index="1">Red</option><option data-diff-node="ins" data-operation-index="1">Blue</option></select>
  ```
- **A document's html, head and body are the after document's.** The parser makes these
  elements whether or not their tags are written, so their tags pair with nothing: a tag only
  one document writes is no change, a deleted one is left out (the old root's `lang` does not
  stay on the output's root), and the output's root, head and body attributes are the new
  document's. Attribute changes on them are not marked. Deleted body content that comes before
  the new document's head content is emitted where the new head ends, so that the new head
  content stays in the head.
- **A byte order mark is not content.** A leading U+FEFF is left out of both documents (the
  decoder of a page's bytes drops it, and the doctype after it then counts); the output begins
  with the new document's mark, if it has one. A mark on one side only is no change.
- **The doctype after bogus comments.** A doctype after whitespace, comments and bogus comments
  (an XML prolog `<?xml …?>`) still sets the document's mode, as in HTML, and is emitted first.
- **A change inside svg or MathML content shows the whole svg or math element**, old and new,
  in HTML `<del>` and `<ins>` (a `<del>` inside svg is an svg element, which svg does not
  render, so the change showed nowhere). Inside an HTML integration point (`foreignObject`,
  svg `desc`/`title`, MathML `mi`/`mo`/`mn`/`ms`/`mtext`) content is HTML and changes are
  marked there as usual. (With the default atomic list `svg` and `math` are single tokens
  anyway; this applies when the list leaves them out, or when an svg is never closed.)

  ```html
  <!-- <p><svg><text>2025</text></svg></p> → <p><svg><text>2026</text></svg></p> -->
  <p><del data-operation-index="1"><svg><text>2025</text></svg></del><ins data-operation-index="1"><svg><text>2026</text></svg></ins></p>
  ```
- **Table structure HTML implies.** Rows written directly in a table get the `tbody` the parser
  makes, cells written directly in a row group the `tr`, a `col` written directly in a table
  the `colgroup`; each is a token with no text (`impliedStart`, see *Tokens*), so `<table><tr>`
  and `<table><tbody><tr>` compare equal and a row group whose rows are all deleted is marked
  with them. Table parts in a `template` are read as the template's table content.

  ```html
  <!-- <table><tr><td>A</td></tr></table> → <table></table> -->
  <table><tbody data-diff-node="del" data-operation-index="1"><tr data-diff-node="del" data-operation-index="1"><td data-diff-node="del" data-operation-index="1"><del data-operation-index="1">A</del></td></tr></tbody></table>
  ```
- **Deleted content does not act.** A deleted `style`, `script`, `link`, `meta`, `base`, svg
  `style` or `script`, `iframe`, `embed`, `object` or `frame`, and a deleted head, are emitted
  inside `<template data-diff-node="del" data-operation-index="…">`, whose content the browser
  never renders or runs (a deleted style sheet in a `<del>` still styled the page; a deleted
  iframe still loaded). In svg or MathML content, where `<template>` is not an HTML template,
  the template is inside a `foreignObject` (svg) or `mtext` (MathML) marked
  `data-diff-node="del"`. Inside a deleted whole element (an atomic `svg` icon with a `style`,
  a link holding a `script`) only those descendants are made inert; the rest still shows. In
  every deleted start tag, event handler attributes (`on…`), `autoplay` and `autofocus` are
  renamed `data-diff-deleted-…` (`onerror` → `data-diff-deleted-onerror`). A deleted `input`,
  `select`, `textarea`, `button` or `fieldset` gets `disabled`, so that a form in the output
  submits only the new values (a `disabled` it had becomes `data-diff-deleted-disabled`), and
  a deleted `source` has its `src`, `srcset`, `media` and `type` renamed, so that a picture,
  video or audio element never chooses the old source. A stray `</template>` in deleted markup
  is left out of the inert template, so no deleted markup can end it early.

  ```html
  <!-- <p>a</p><style>p{}</style> → <p>a</p> -->
  <p>a</p><template data-diff-node="del" data-operation-index="1"><style>p{}</style></template>
  <!-- <iframe srcdoc="old"></iframe><p>x</p> → <p>x</p> -->
  <template data-diff-node="del" data-operation-index="0"><iframe srcdoc="old"></iframe></template><p>x</p>
  ```
- **Restricted void elements** (`col`, `source`, `track`, `param`, `area`, and inserted `link`,
  `meta`, `base`) are marked with `data-diff-node` on the tag, never wrapped:
  `<colgroup><ins><col></ins>` is reparsed into two column groups.

  ```html
  <!-- <table><colgroup></colgroup></table> → <table><colgroup><col></colgroup></table> -->
  <table><colgroup><col data-diff-node="ins" data-operation-index="1"></colgroup></table>
  ```
- **No duplicate ids.** In every start tag of deleted content, including tags inside a deleted
  atomic element (not inside attribute values or raw text), `id` is renamed
  `data-diff-deleted-id`.
- **Reserved attributes.** `data-diff-node`, `data-diff-doctype`, every attribute beginning with
  `data-diff-deleted-`, and the call's operation index attribute (`data-operation-index`, or
  `data-<prefix>-operation-index` with the prefix in ASCII lower case, as HTML reads attribute
  names) are the diff's own markup: an input start tag carrying one makes `diff` throw a
  `ReservedAttributeError` (a `TypeError`), even when the inputs are identical. Text, comments,
  script source and unterminated tags may contain the names.

### Matching and performance

- **Popular tokens do not start a match** (Python difflib's "autojunk" rule): in an after document
  of at least 200 tokens, a token occurring more than floor(n / 100) + 1 times (such as `<p>` or
  `the`) can extend a match but not start one. Within a range shorter than 200 tokens popular
  tokens may still start a match. In a range of 200 or more tokens, the equal tokens at its
  start and end are matched first, and a range with no match under the rule is searched again
  with popular tokens allowed, so a table of `Yes`/`No` cells or text of common words shows only
  what changed.
- **Anchors first.** In a range of 1,000 or more tokens, tokens (or runs of 4 or 16 tokens) that
  occur once in each document and in the same order (patience diff) split the range; the
  longest-match search runs only between them.
- **Work budget.** Matching is bounded by 64 units of work per token of both documents, and
  every unit is counted: each token visited, each start candidate, each token comparison while
  a match is extended, peeling and anchor searches. Typical documents use under 13 (the most
  among the real documents tested: 48, a heavily rewritten page).
- **Myers fallback.** When very repetitive text without anchors (a long table of weekdays and
  `Open`, one word repeated thousands of times with scattered edits) spends the budget, the
  ranges left are matched by Myers' O(ND) difference algorithm (linear space), which is cheap
  exactly when a range has few edits: a 1,000-row table with 20 changed cells shows exactly
  those 20 cells. Each range may cost at most 1,024 units per token of its length, which caps
  its edit distance at 222 insertions and deletions; a range above that is shown as one change,
  the old text deleted and the new text inserted, as a balanced region. Nothing is lost; the
  output is less precise there. So matching costs at most about 1,100 units of work per token
  whatever the input.
- **Memory is linear.** 0.9.4 kept a copy of its segment in every match: a 61 KB input exhausted
  a 4 GB heap. Match traversal is iterative (no deep recursion).
- Measured with Node 22, `diff`, best of 3 in a fresh process; "before anchoring" is this fork
  before the anchors and budget were added (it already had linear memory and autojunk):

  | Input | Size | Before anchoring | Now |
  |---|---|---|---|
  | Every 10th paragraph replaced, filler text (70 words) × 800 | 141 KB | 1,767 ms | 55 ms |
  | the same × 3,200 | 563 KB | 72,151 ms | 196 ms |
  | Every 10th paragraph replaced, prose (600 words) × 800 | 151 KB | 583 ms | 42 ms |
  | the same × 3,200 | 605 KB | 16,088 ms | 250 ms |
  | `w0 X w1 X …` → `… Y`, 8,000 changes | 61 KB | 1,306 ms | 23 ms |
  | the same, 16,000 changes | 130 KB | 6,230 ms | 65 ms |
  | `<p>Paragraph N is a draft.</p>` × 4,096, draft → final | 131 KB | 976 ms | 27 ms |
  | Paragraphs twice each, every 10th second copy replaced, × 1,600 | 609 KB | 14,039 ms | 291 ms |
  | One word × 8,000, every 50th changed (both: one replacement; budget spent; 160 words changed: 320 insertions and deletions, above the Myers cap) | 16 KB | 5 ms | 86 ms |
  | A legal agreement, two versions | 184 K tokens | 1,911 ms | 104 ms |

  On typical documents the time grows about ×1.7–2.3 when the input doubles (near-linear).
  Earlier fixes, measured against the code immediately before each fix:

  | Input | Size | Time, before → now | Peak memory, before → after the fix |
  |---|---|---|---|
  | `w0 X w1 X …` → `… Y`, 2,000 changes | 15 KB | 1,549 ms → 6 ms | 769 MB → 60 MB |
  | the same, 8,000 changes | 61 KB | heap exhausted (4 GB) → 23 ms | 4,251 MB → 86 MB |
  | `<p>Paragraph N is a draft.</p>` × 512, draft → final | 16 KB | 5,687 ms → 4 ms | 152 MB → 56 MB |
  | 400,000-character `data:` image, tokenizing | 391 KB | 8,754 ms → 1 ms | |
  | 400,000-character comment, tokenizing | 391 KB | 8,067 ms → 0 ms | |
  | 80,000 `<`, tokenizing | 78 KB | 4,665 ms → 20 ms | |

### Other

- `diff.htmlToTokens(html, atomicTags?)` no longer throws when called before the first `diff`
  call, and is declared in the TypeScript typings with its token type (see *API*).
- Error classes: `diff.InvalidOptionError` and `diff.ReservedAttributeError`, both `TypeError`
  subclasses, are exported and declared in the typings.
- The UMD wrapper checks `define.amd`, so a page with an unrelated global `define` still gets
  `module.exports` or the global.
- Command line (see *Command line interface*): the program calls itself `htmldiff`, its
  installed name; an empty input file is an empty document; an input that is not valid UTF-8 is
  refused (0.9.4 replaced invalid bytes silently); the diff is written to stdout exactly (0.9.4
  added a newline with `console.log`); every write is checked; an output file is replaced by
  renaming a complete temporary file over it, so a failed write leaves the previous output
  intact; an output that is one of the inputs is refused; errors print a message to stderr (no
  stack trace) and exit with code 1; `--help` prints the usage to stdout and exits with code 0;
  `--version` prints the package version.

## Known behaviour

- **Attribute-only changes show no marker**: `<p class="a">x</p>` → `<p class="b">x</p>` outputs
  `<p class="b">x</p>`. Tags are compared by name; the output carries the new document's
  attributes. The exceptions are a link's `href`, an iframe's `src` and `srcdoc`, an object's
  `data`, the attributes that decide what an `img`, `embed`, `audio`, `video`, `source` or
  `input` shows (see above), and atomic elements other than links (`svg`, `math`, `video`,
  `script`, …), which are compared by their content. The root, head and body attributes are the
  new document's, unmarked (a removed `lang` is simply gone).
- **Comments are removed** from the output, except a comment inside a word (`a<!-- -->b`), which
  stays in the word's text so that the output keeps the input's bytes, a comment right after a
  literal `<` or `&` or a reference without `;` (see Tokenizer), and a comment inside an atomic
  element, which stays in that element. Identical inputs are returned unchanged,
  comments included.
- **Unchanged tokens are emitted in the new document's spelling**, and collapsible whitespace that
  only the old document has is not shown. Where that whitespace is the only content after a
  formatting element was closed, the element the parser would reopen around it is not shown
  either. Deleted body content that the old document had before head content is shown after
  the new document's head (see *Rendering*).
- **Structure the model leaves out**: content written directly in a table outside its cells,
  which the parser moves before the table (foster parenting); a `template` whose deleted and
  inserted content are table parts of different levels (a cell, then a row: the parser reads
  a template's content at the level of its first element); breakout start tags in svg or
  MathML content (`<svg><p>`); misnesting inside an atomic
  element (`<a href="x"><b>1</a>2`: the link is one token); tags other than options inside a
  `select`; quirks mode, where a `table` does not end an open `p`; and end tags the parser
  ignores that still restructure misnested formatting elements. On such input a change can be
  shown in a slightly different structure than the documents have. Misnesting that nests many
  levels deep makes the HTML parser itself do quadratic work, and the diff too.
- **The output is not sanitized.** It contains the markup of both inputs, including inserted
  scripts, event handler attributes and links (deleted content does not act, see above). If
  either input is untrusted, sanitize the output before rendering it.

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
depends on the [`entities`](https://github.com/fb55/entities) package, version 7, to decode
character references: Node.js (CommonJS, Node.js 10.5 or later) and bundlers install and load it
as a dependency, and RequireJS (AMD, detected by `define.amd`) loads it by the module name
`entities`. As a plain script tag, load `entities` first as the global `entities` (an object
with `decodeHTML` and `decodeHTMLAttribute`); without it, loading htmldiff throws an `Error`
naming the package.

## API

The module exports a single default function, with `diff.htmlToTokens`,
`diff.InvalidOptionError` and `diff.ReservedAttributeError` as its properties (declared in the
typings). `diff._internal` is not part of the supported API: it holds the stages of `diff`
(`findMatchingBlocks`, `calculateOperations`, `renderOperations`) for the tests, is not declared
in the typings, and may change in any release.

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

- `className` (string) is added as a class attribute to the `<ins>` and `<del>` elements the
  diff inserts, and to no other marker (see *Markers*). It is HTML-escaped.
- `dataPrefix` (string) The data prefix to use for data attributes: letters, digits and
  hyphens. The so called *operation index data attribute* will be named
  `data-${dataPrefix-}operation-index`, with the prefix in ASCII lower case; if not used,
  `data-operation-index`. Every marker carries it (see *Markers*). Its value numbers the
  change: the deleted and the inserted parts of one change have the same value.
- `atomicTags` (string) Comma separated list of tag names. The list has to be in the form 
  `tag1,tag2,...` e. g. `head,script,style`. An atomic tag is one whose child nodes should 
  not be compared - the entire tag should be treated as one token. This is useful for tags 
  where it does not make sense to insert `<ins>` and `<del>` tags. Each name is an ASCII letter
  followed by ASCII letters, digits, `-`, `.`, `_` or the other characters of a custom element
  name, and must match a tag name exactly, ignoring ASCII case: `a` matches `<a href="…">` but
  not `<article>`. If not used (`null`, `undefined` or `''`), the default list will be used:
  `iframe,object,math,svg,script,video,head,style,a,textarea`.

### Errors

- `diff.InvalidOptionError` (a `TypeError`): `className`, `dataPrefix` or `atomicTags` is invalid.
  Options are checked first, before the inputs.
- `TypeError`: `before` or `after` is not a string.
- `diff.ReservedAttributeError` (a `TypeError`): a start tag in either input carries
  `data-diff-node`, `data-diff-doctype`, an attribute beginning with `data-diff-deleted-`, or the
  call's operation index attribute (see *Reserved attributes* above).

Any other exception is a defect; please report it.

```javascript
try {
    output = diff(before, after, className, dataPrefix, atomicTags);
} catch (error) {
    if (error instanceof diff.InvalidOptionError || error instanceof diff.ReservedAttributeError) {
        // The caller's options or input; error.message says which.
    } else {
        throw error;
    }
}
```

### Markers

The output is the new document with the old document's deleted content added, and each change
marked in one of these forms (details and examples under *Rendering* above):

- `<del>` and `<ins>` around deleted and inserted text and whole elements (they carry the
  `className` and the operation index).
- `data-diff-node="del"` or `"ins"` on the start tag of a deleted or inserted element whose
  text is wrapped in `<del>` or `<ins>` (a renamed or removed wrapper, a structural change); of
  a whole (atomic) `tr`, `td`, `th`, `tbody`, `thead`, `tfoot`, `caption`, `colgroup`, `li`, `dt`,
  `dd`, `option` or `optgroup`; of `col`, `source`, `track`, `param`, `area`; of inserted head
  content; and of an old or new option, when a change inside a `select` shows whole options.
- `data-diff-node="changed"` on the one head emitted when the head changed.
- `<html data-diff-doctype="ins|del|changed">` right after the new doctype (emitted first) when
  the doctype was added, removed or changed.
- `<template data-diff-node="del">` around deleted content that would act: style, script, link,
  meta, base, iframe, embed, object, frame, a deleted head. In svg it is inside
  `<foreignObject data-diff-node="del">`, in MathML inside `<mtext data-diff-node="del">`.
  Inside a deleted whole element only those parts are inert; the rest still shows.
- `data-diff-deleted-id`, `data-diff-deleted-on…`, `data-diff-deleted-autoplay` and
  `data-diff-deleted-autofocus`: `id`, event handler, `autoplay` and `autofocus` attributes
  renamed in every deleted start tag; `data-diff-deleted-src`, `-srcset`, `-media` and `-type`
  in a deleted `source`.
- `disabled` on a deleted `input`, `select`, `textarea`, `button` or `fieldset`, and
  `data-diff-deleted-disabled` when it was disabled already.

```html
<!-- <p>a</p><p id="x" onclick="f()">b</p> → <p>a</p> -->
<p>a</p><p data-diff-deleted-id="x" data-diff-deleted-onclick="f()" data-diff-node="del" data-operation-index="1"><del data-operation-index="1">b</del></p>
<!-- <table><tr><td>a</td></tr></table> → <table><tr><td>a</td></tr><tr><td>b</td></tr></table> -->
<table><tr><td>a</td></tr><tr data-diff-node="ins" data-operation-index="1"><td data-diff-node="ins" data-operation-index="1"><ins data-operation-index="1">b</ins></td></tr></table>
<!-- <p>a</p><plaintext>old → <p>a</p><plaintext>new -->
<p>a</p><del data-operation-index="1">old</del><ins data-operation-index="1"><plaintext>new
<!-- <p>Kids Category</p> → <p>Kids&nbsp;Category</p> -->
<p>Kids&nbsp;Category</p>
<!-- <p class="a">x</p> → <p class="b">x</p> -->
<p class="b">x</p>
```

### Tokens

`diff.htmlToTokens(html, atomicTags?)` returns the tokens `diff` compares, in document order
(`atomicTags` as for `diff`; it throws `InvalidOptionError` for an invalid list and `TypeError`
when `html` is not a string). Each token is an object:

- `string`: the token's source text. The strings of all tokens, joined, give the document back,
  except comments between tokens, which are not in any token. A comment inside a word
  (`a<!--x-->b`) stays in that word's `string`, as does a comment right after a literal `<` or
  `&` or a reference without `;`; a comment inside an atomic element stays in its `string`.
- `key`: the value tokens are compared by; tokens with equal keys are the same. For text,
  character references are decoded (`&copy;` and `©` have the same key), comments are left out
  (`a<!--x-->b` has the key `ab`) and runs of HTML whitespace and non-breaking spaces are one
  space (inside `pre` and `listing` whitespace is kept as written, a non-breaking space as a
  space). Tags and whole elements have the keys described above: a link's `href` and content,
  an image's `src` and `srcset`, an atomic element's content; a doctype its text; any other tag
  its name.
- `unterminated: true` (only when true): the input ends inside this token (an unclosed attribute
  quote, a tag without `>`, `plaintext`, a `script` that ends double-escaped, an unclosed bogus
  comment or CDATA section). It runs to the end of the input and is the last token (or follows
  a `closedByEndOfInput` token whose end tag the input ends inside); `diff` never wraps it.
- `closedByEndOfInput: true` (only when true): a raw text element the input ends inside
  (`<textarea>old`). Its `string` is the input's; its `key` is that of the closed element, and
  `diff` writes the end tag after it.
- `preformatted: true` (only when true): a whitespace token inside `pre` or `listing`, keyed by
  its exact text.
- `implied: true` (only when true): an end tag HTML implies where the document leaves it out (an
  `li` ended by the next `li` or by `</ul>`, any element left open when an enclosing element or
  the input ends, a formatting element where the parser stops reopening it). Its `string` is
  `''` and its `key` is that of the written end tag (`</li>`).
- `impliedStart: true` (only when true): a start tag HTML implies where the document leaves it
  out: the `tbody` around rows written directly in a table, the `tr` around cells written
  directly in a row group, the `colgroup` around a `col` written directly in a table. Its
  `string` is `''` and its `key` is that of the written start tag (`<tbody>`).

```javascript
diff.htmlToTokens('<ul><li>A</ul>');
// [{string: '<ul>', key: '<ul>'}, {string: '<li>', key: '<li>'}, {string: 'A', key: 'A'},
//  {string: '', key: '</li>', implied: true}, {string: '</ul>', key: '</ul>'}]
```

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
htmldiff --help
```

Parameters:

- `beforeFile` An HTML input file in its original form, in UTF-8. An empty file is an empty
  document.

- `afterFile` An HTML input file, based on `beforeFile` but with changes, in UTF-8.

- `diffedFile` Name of the diffed HTML output file: the after document with the changes marked
  (see *Markers*). If diffedFile is `-` (minus) the result is written to stdout exactly as
  `diff` returns it (no newline is added). It must not be one of the input files, by any
  spelling, symbolic link or hard link.

Options:

`-c className`, `-p dataPrefix` and `-t atomicTags` are all optional. For a
description please see API documentation above.

Input files are read as UTF-8; a file that is not valid UTF-8 (including a sequence cut off at
the end) is refused, rather than having its invalid bytes replaced. A byte order mark is not
content (see *Rendering*): the output begins with the after file's.

Writing the output file:

- An existing regular file, or a missing one, is never written in place. The diff is written to
  a temporary file in the same directory (`.<name>.<pid>.<random>.tmp`), flushed to disk, and
  renamed over `diffedFile`. If anything fails, the previous file is left exactly as it was and
  the temporary file is removed. The directory must be writable.
- An existing file is first opened for writing (a read-only file is refused) and that opened
  file's device and inode are compared with the inputs, so another spelling, a symbolic link or
  a hard link to an input, made before the run or while it runs, is refused. A rename replaces
  the name and never writes into the file the name named, so nothing that happens between the
  check and the rename can make the diff overwrite an input.
- The replaced file's permissions are kept; its owner becomes the user running `htmldiff`, and
  other hard links to it keep the old content (they name the old file).
- If `diffedFile` is a symbolic link, the link stays and the file it reaches is replaced (or
  created, for a dangling link). The name is resolved as the operating system resolves it:
  each link before a `..` that follows it (`alias/../report` with `alias` a link to
  `real/sub` is `real/report`), and a dangling link's target relative to the link's own
  directory.
- A file that is not a regular file (a device such as `/dev/null`, a named pipe) is opened and
  written directly; a directory is an error.

Messages begin with `htmldiff:`. On an invalid command line (missing file names, an unknown or
repeated option, an option without its value), the command prints a message and the usage to
stderr and exits with code 1. On an invalid option value, an input with a reserved attribute,
an unreadable input or one that is not valid UTF-8, an output that is an input, or a failed write
(to a file or to stdout, such as a closed pipe), it prints a message to stderr and exits with
code 1. `--help` prints the usage, which also lists the markers, to stdout and exits with code
0. Any other error is a defect and is reported with its stack trace.


## Development

After cloning the repository run `npm i` or `npm install` to install the necessary 
dependencies. `npm run build` compiles the command line interface, `htmldiff-cli.ts`, to
`htmldiff-cli.js`; `npm run make` lints with ESLint, then builds. `npm test` builds, type-checks
the typings (`npm run typingstest`) and runs all the tests from the `test` directory.
`npm run testsample` diffs the HTML sample files from the directory `sample` and logs the result
to the console. `npm pack` and `npm publish` run `npm run make` first; `npm install` in a clone
and a git install run `npm run build` (the `prepare` script).

See [`CHANGELOG.md`](CHANGELOG.md) for the release history.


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
