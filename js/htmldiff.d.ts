/**
 * Compares two pieces of HTML content and returns the combined content with the differences
 * marked: wrapped in `<ins>` and `<del>`, or, where a wrapper would be invalid or moved by the
 * HTML parser, marked by `data-diff-node`, `data-diff-doctype`, an inert
 * `<template data-diff-node="del">` or renamed `data-diff-deleted-*` attributes (README,
 * *Markers*).
 * @param before The HTML content before the changes.
 * @param after The HTML content after the changes.
 * @param className (Optional) The class attribute to include in the `<ins>` and `<del>` elements
 * (no other marker gets it). It is HTML-escaped. `null`, `undefined` and `''` mean no class.
 * @param dataPrefix (Optional) The data prefix to use for data attributes. The operation index data
 * attribute will be named `data-${dataPrefix-}operation-index`. Only letters, digits and hyphens
 * are accepted. `null`, `undefined` and `''` mean no prefix.
 * @param atomicTags (Optional) Comma separated list of tag names. The list has to be in the form
 * `tag1,tag2,...` e. g. `head,script,style`; each name is an ASCII letter followed by ASCII
 * letters and the characters of an HTML custom element name (digits, `-`, `.`, `_` and the
 * non-ASCII PCENChar ranges), and matches a tag name exactly, ignoring ASCII case. An atomic tag
 * is one whose child nodes should not be compared - the entire tag should be treated as one
 * token. This is useful for tags where it does not make sense to insert `<ins>` and `<del>` tags.
 * If `null`, `undefined` or `''`, the default list
 * `iframe,object,math,svg,script,video,head,style,a,textarea` is used. The list applies to this
 * call only.
 * @return The combined HTML content with the differences marked.
 * @throws {diff.InvalidOptionError} If `className`, `dataPrefix` or `atomicTags` is invalid
 * (options are validated before any work, whatever the inputs).
 * @throws {TypeError} If `before` or `after` is not a string.
 * @throws {diff.ReservedAttributeError} If a start tag in either document carries an attribute
 * the diff adds itself: `data-diff-node`, `data-diff-doctype`, any attribute beginning with
 * `data-diff-deleted-`, or the operation index attribute of this call (`data-operation-index`,
 * or `data-${dataPrefix}-operation-index`).
 */
declare function diff(before: string, after: string, className?: string | null, dataPrefix?: string | null, atomicTags?: string | null): string;

declare namespace diff {
    /**
     * Thrown by `diff` and `htmlToTokens` for an invalid `className`, `dataPrefix` or
     * `atomicTags`. A `TypeError`, so code that catches `TypeError` still catches it.
     */
    class InvalidOptionError extends TypeError {
        name: "InvalidOptionError";
    }

    /**
     * Thrown by `diff` when a start tag in either document carries an attribute the diff adds
     * itself (`data-diff-node`, `data-diff-doctype`, an attribute beginning with
     * `data-diff-deleted-`, or the call's operation index attribute).
     * A `TypeError`, so code that catches `TypeError` still catches it.
     */
    class ReservedAttributeError extends TypeError {
        name: "ReservedAttributeError";
    }

    /**
     * One token of a tokenized HTML document.
     */
    interface Token {
        /**
         * The token's source text: the tokens' strings, joined, give the document back, except
         * comments between tokens, which are removed. A comment inside a word (`a<!--x-->b`)
         * stays in that word's `string`, and so does a comment right after a literal `<` or
         * `&` or a character reference without `;` (removing it would join the text into
         * markup or a different reference). An implied end or start tag's `string` is `''`.
         */
        string: string;
        /**
         * The value tokens are compared by: tokens with equal keys are the same. For text,
         * character references are decoded (`&copy;` and `©` are equal), comments are left out
         * and runs of HTML whitespace and non-breaking spaces are one space; inside `pre` and
         * `listing` whitespace is kept as written (a non-breaking space as a space). Tags and
         * whole elements have keys described in the README (a link's `href` and content, an
         * image's `src` and `srcset`, …).
         */
        key: string;
        /**
         * Present, and `true`, on a token the input ends inside (an unclosed attribute quote, a
         * tag without `>`, a `plaintext` element, a `script` that ends double-escaped, an
         * unclosed bogus comment or CDATA section). As in HTML, such a token runs to the end of
         * the input; `diff` emits it last and never wraps it.
         */
        unterminated?: true;
        /**
         * Present, and `true`, on a raw text element the input ends inside (`<textarea>old` at
         * the end): the browser closes it at the end of the input and shows it, so it is a whole
         * element, compared as if its end tag were written, and `diff` writes the end tag out
         * after it. Its `string` is the input's (start tag and content, without an end tag).
         */
        closedByEndOfInput?: true;
        /**
         * Present, and `true`, on a whitespace token inside `pre` or `listing`, where whitespace
         * shows: its `key` is its exact text, and `diff` marks a change of such whitespace alone.
         */
        preformatted?: true;
        /**
         * Present, and `true`, on an end tag that HTML implies where the document leaves it out
         * (an `li` ended by the next `li` or by `</ul>`, a `p` ended by a `div`, any element left
         * open when an enclosing element or the input ends, a formatting element where the
         * parser stops reopening it). Its `string`
         * is `''`, so the tokens' strings still join to the document, and its `key` is that of
         * the written end tag (`</li>`).
         */
        implied?: true;
        /**
         * Present, and `true`, on a start tag that HTML implies where the document leaves it
         * out: the `tbody` around rows written directly in a table, the `tr` around cells
         * written directly in a row group, the `colgroup` around a `col` written directly in a
         * table. Its `string` is `''` and its `key` is that of the written start tag
         * (`<tbody>`).
         */
        impliedStart?: true;
    }

    /**
     * Tokenizes a string of HTML into the tokens `diff` compares.
     * @param html The HTML to tokenize.
     * @param atomicTags (Optional) Comma separated list of atomic tag names, as for `diff`. If
     * `null`, `undefined` or `''`, the default list is used. The list applies to this call only.
     * @return The tokens, in document order. Comments are removed, except a comment inside a
     * word, which stays in that word's `string` and is left out of its `key`. Each end tag HTML
     * implies is a token of its own (see `Token.implied`), and so is each table start tag it
     * implies (see `Token.impliedStart`).
     * @throws {diff.InvalidOptionError} If `atomicTags` is invalid.
     * @throws {TypeError} If `html` is not a string.
     */
    function htmlToTokens(html: string, atomicTags?: string | null): Token[];
}

export = diff;
