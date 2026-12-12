/**
 * htmldiff.js is a library that compares HTML content. It creates a diff between two
 * HTML documents by combining the two documents and wrapping the differences with
 * <ins> and <del> tags. Here is a high-level overview of how the diff works.
 *
 * 1. Tokenize the before and after HTML with htmlToTokens.
 * 2. Generate a list of operations that convert the before list of tokens to the after
 *    list of tokens with calculateOperations, which does the following:
 *      a. Find all the matching blocks of tokens between the before and after lists of
 *         tokens with findMatchingBlocks. This is done by finding the single longest
 *         matching block with findMatch, then iteratively finding the next longest
 *         matching blocks that precede and follow the longest matching block.
 *      b. Determine insertions, deletions, and replacements from the matching blocks.
 *         This is done in calculateOperations.
 * 3. Render the list of operations by wrapping tokens with <ins> and <del> tags where
 *    appropriate with renderOperations.
 *
 * Example usage:
 *
 *   var htmldiff = require('htmldiff.js');
 *
 *   htmldiff('<p>this is some text</p>', '<p>this is some more text</p>')
 *   == '<p>this is some <ins>more </ins>text</p>'
 *
 *   htmldiff('<p>this is some text</p>', '<p>this is some more text</p>', 'diff-class')
 *   == '<p>this is some <ins class="diff-class">more </ins>text</p>'
 */
(function(root, factory){
    'use strict';
    // The HTML character reference decoders come from the `entities` package: CommonJS and AMD
    // loaders provide it by name; a plain <script> needs it as the global `entities`, loaded
    // first. Without it, the comparison keys could not decode references as HTML does, so
    // loading fails at once with a clear message rather than diffing differently.
    if (typeof define === 'function' && define.amd){
        define(['entities'], factory);
    } else if (typeof module !== 'undefined' && module !== null && module.exports){
        module.exports = factory(require('entities'));
    } else {
        var entities = root.entities;
        if (!entities || typeof entities.decodeHTML !== 'function' ||
                typeof entities.decodeHTMLAttribute !== 'function'){
            throw new Error('htmldiff needs the "entities" package ' +
                '(https://github.com/fb55/entities): load it as the global "entities", with ' +
                'decodeHTML and decodeHTMLAttribute, before htmldiff.js');
        }
        root.htmldiff = factory(entities);
    }
})(this, function(entities){
    'use strict';

    /**
     * Checks for a character HTML treats as whitespace between attributes.
     *
     * @param {string} char One character.
     *
     * @return {boolean} True for space, tab, line feed, form feed and carriage return.
     */
    function isHTMLWhitespace(char){
        return char === ' ' || char === '\t' || char === '\n' || char === '\f' || char === '\r';
    }

    /**
     * Checks for an ASCII letter, the only characters that can start a tag name in HTML.
     *
     * @param {string} char One character, or '' past the end of the input.
     *
     * @return {boolean} True for A-Z and a-z.
     */
    function isASCIILetter(char){
        return (char >= 'a' && char <= 'z') || (char >= 'A' && char <= 'Z');
    }

    /**
     * Lower-cases ASCII letters only. HTML folds the case of tag and attribute names in ASCII
     * only; String.prototype.toLowerCase would make distinct names equal ('<x-Å>' and '<x-å>',
     * or the Kelvin sign and 'k') and can change a string's length ('İ').
     *
     * @param {string} text A tag or attribute name.
     *
     * @return {string} The name with A-Z replaced by a-z.
     */
    function asciiLowerCase(text){
        return /[A-Z]/.test(text) ? text.replace(/[A-Z]/g, function(letter){
            return String.fromCharCode(letter.charCodeAt(0) + 32);
        }) : text;
    }

    /**
     * Finds the end of a tag name that starts at `start`, where the HTML tag name state ends it.
     *
     * @param {string} html The document.
     * @param {number} start The index of the name's first character.
     *
     * @return {number} The index just after the name.
     */
    function endOfTagName(html, start){
        var i = start;
        while (i < html.length && !isHTMLWhitespace(html[i]) && html[i] !== '/' && html[i] !== '>'){
            i++;
        }
        return i;
    }

    /**
     * Checks whether a start or end tag begins at `start`: '<' then an ASCII letter, or '</' then
     * an ASCII letter. Anything else after '<' is text or other markup.
     *
     * @param {string} html The document.
     * @param {number} start The index of the '<'.
     *
     * @return {boolean} True if a tag begins there.
     */
    function startsTag(html, start){
        return html[start] === '<' && (isASCIILetter(html.charAt(start + 1)) ||
            (html[start + 1] === '/' && isASCIILetter(html.charAt(start + 2))));
    }

    /**
     * The states of the HTML tokenizer that scanTag goes through after a tag's name. Named after
     * the states of the HTML standard (13.2.5), whose rules they follow.
     */
    var TagState = {
        beforeAttributeName: 1,
        attributeName: 2,
        afterAttributeName: 3,
        beforeAttributeValue: 4,
        attributeValueDoubleQuoted: 5,
        attributeValueSingleQuoted: 6,
        attributeValueUnquoted: 7,
        afterAttributeValueQuoted: 8,
        selfClosingStartTag: 9
    };

    /**
     * Reads the start or end tag at `start` with the HTML tokenizer's tag states. This is the one
     * reading of tags: the tokenizer, the atomic-element scan, the keys (attributes), void and
     * self-closing detection and tag pairing all use it, so they cannot disagree about where a
     * tag ends, what its attributes are, or whether it is self-closing. Separate ad hoc readers
     * did disagree: '=' at the start of an attribute name was read as a value, so text changes
     * were hidden, and the '/' of an unquoted value ('<div data-url=/a/>') made a tag
     * self-closing.
     *
     * @param {string} html The document.
     * @param {number} start The index of the '<'; a tag must begin there (see startsTag).
     * @param {Array.<Object>|null} attributes If an array, the attributes are appended to it in
     *    document order, each {name, value, removalStart, end}: name lower-cased in ASCII, value
     *    the raw text ('' for a valueless attribute), and [removalStart, end) the attribute with
     *    the whitespace before it. Null when only the tag's extent is needed.
     *
     * @return {Object} {isEndTag, name, nameEnd, end, complete, selfClosing}: name lower-cased in
     *    ASCII; end the index after the '>'. A tag the input ends inside (an unclosed quote, no
     *    '>') is not complete and ends at the end of the input, as in HTML, where such a tag
     *    takes the rest of the document with it. selfClosing is true only when the '/' is read
     *    in the self-closing start tag state, right before '>'.
     */
    function scanTag(html, start, attributes){
        var isEndTag = html[start + 1] === '/';
        var nameStart = start + (isEndTag ? 2 : 1);
        var nameEnd = endOfTagName(html, nameStart);
        var result = {
            isEndTag: isEndTag,
            name: asciiLowerCase(html.slice(nameStart, nameEnd)),
            nameEnd: nameEnd,
            end: html.length,
            complete: false,
            selfClosing: false
        };
        var attribute = null;
        var boundary = nameEnd;

        function startAttribute(position){
            if (attribute && attributes){
                attributes.push(attribute);
            }
            attribute = {nameStart: position, nameEnd: position, valueStart: -1, valueEnd: -1,
                removalStart: boundary, end: position};
        }

        function finish(end, selfClosing){
            result.end = end;
            result.complete = true;
            result.selfClosing = selfClosing;
        }

        var state = TagState.beforeAttributeName;
        var i = nameEnd;
        if (html[i] === '/'){
            state = TagState.selfClosingStartTag;
            i++;
        } else if (html[i] === '>'){
            finish(i + 1, false);
        }
        while (!result.complete && i < html.length){
            var char = html[i];
            switch (state){
            case TagState.beforeAttributeName:
                if (isHTMLWhitespace(char)){
                    i++;
                } else if (char === '/' || char === '>'){
                    state = TagState.afterAttributeName;
                } else {
                    // An '=' here starts the name, as in HTML.
                    startAttribute(i);
                    state = TagState.attributeName;
                    i++;
                }
                break;
            case TagState.attributeName:
                if (isHTMLWhitespace(char) || char === '/' || char === '>'){
                    attribute.nameEnd = attribute.end = boundary = i;
                    state = TagState.afterAttributeName;
                } else if (char === '='){
                    attribute.nameEnd = attribute.end = boundary = i;
                    state = TagState.beforeAttributeValue;
                    i++;
                } else {
                    i++;
                }
                break;
            case TagState.afterAttributeName:
                if (isHTMLWhitespace(char)){
                    i++;
                } else if (char === '/'){
                    state = TagState.selfClosingStartTag;
                    i++;
                } else if (char === '='){
                    state = TagState.beforeAttributeValue;
                    i++;
                } else if (char === '>'){
                    finish(i + 1, false);
                } else {
                    startAttribute(i);
                    state = TagState.attributeName;
                    i++;
                }
                break;
            case TagState.beforeAttributeValue:
                if (isHTMLWhitespace(char)){
                    i++;
                } else if (char === '"' || char === '\''){
                    state = char === '"' ? TagState.attributeValueDoubleQuoted :
                        TagState.attributeValueSingleQuoted;
                    attribute.valueStart = i + 1;
                    i++;
                } else if (char === '>'){
                    // A missing value: the attribute is valueless and the tag ends.
                    finish(i + 1, false);
                } else {
                    attribute.valueStart = i;
                    state = TagState.attributeValueUnquoted;
                }
                break;
            case TagState.attributeValueDoubleQuoted:
            case TagState.attributeValueSingleQuoted:
                var close = html.indexOf(state === TagState.attributeValueDoubleQuoted ? '"' : '\'', i);
                if (close === -1){
                    i = html.length;
                } else {
                    attribute.valueEnd = close;
                    attribute.end = boundary = close + 1;
                    state = TagState.afterAttributeValueQuoted;
                    i = close + 1;
                }
                break;
            case TagState.attributeValueUnquoted:
                if (isHTMLWhitespace(char) || char === '>'){
                    attribute.valueEnd = attribute.end = boundary = i;
                    state = TagState.beforeAttributeName;
                } else {
                    i++;
                }
                break;
            case TagState.afterAttributeValueQuoted:
                if (isHTMLWhitespace(char)){
                    state = TagState.beforeAttributeName;
                    i++;
                } else if (char === '/'){
                    state = TagState.selfClosingStartTag;
                    i++;
                } else if (char === '>'){
                    finish(i + 1, false);
                } else {
                    state = TagState.beforeAttributeName;
                }
                break;
            case TagState.selfClosingStartTag:
                if (char === '>'){
                    finish(i + 1, true);
                } else {
                    state = TagState.beforeAttributeName;
                }
                break;
            }
        }
        if (attribute && attributes){
            if (!result.complete){
                // The input ended inside the attribute: it runs to the end.
                if (attribute.valueStart !== -1 && attribute.valueEnd === -1){
                    attribute.valueEnd = html.length;
                } else if (state === TagState.attributeName){
                    attribute.nameEnd = html.length;
                }
                attribute.end = html.length;
            }
            attributes.push(attribute);
        }
        return result;
    }

    /**
     * Finds the end of a comment that starts at `start` by the HTML rules: '<!-->' and '<!--->'
     * are complete comments, and a comment ends at the first '-->' or '--!>'.
     *
     * @param {string} html The document.
     * @param {number} start The index of the '<!--'.
     * @param {Object} finder The memoized searches of the document, see createFinder.
     *
     * @return {number} The index just after the comment, or -1 if it is never closed.
     */
    function endOfComment(html, start, finder){
        var bodyStart = start + 4;
        if (html[bodyStart] === '>'){
            return bodyStart + 1;
        }
        if (html[bodyStart] === '-' && html[bodyStart + 1] === '>'){
            return bodyStart + 2;
        }
        var dashes = finder.find('-->', bodyStart);
        var bang = finder.find('--!>', bodyStart);
        if (dashes !== -1 && (bang === -1 || dashes < bang)){
            return dashes + 3;
        }
        return bang === -1 ? -1 : bang + 4;
    }

    /**
     * Creates memoized forward searches over one document. Comments, quoted values and
     * unclosed elements each search ahead; without the memo, a document with many of them
     * would be searched to its end once per occurrence, which is quadratic.
     *
     * @param {string} html The document.
     *
     * @return {Object} An object whose find(needle, from) returns the index of the first
     *    occurrence of needle at or after from, or -1, like String.prototype.indexOf.
     */
    function createFinder(html){
        var lastSearch = Object.create(null);
        return {
            find: function(needle, from){
                var last = lastSearch[needle];
                if (last && from >= last.from && (last.found === -1 || last.found >= from)){
                    return last.found;
                }
                var found = html.indexOf(needle, from);
                lastSearch[needle] = {from: from, found: found};
                return found;
            }
        };
    }

    /**
     * The kinds of markup readMarkupAt recognizes.
     */
    var MarkupKind = {
        comment: 'comment',
        cdata: 'cdata',
        bogusComment: 'bogusComment',
        tag: 'tag'
    };

    /**
     * Reads the markup that starts at a '<' by the HTML tokenizer's rules, so that the
     * tokenizer, the atomic-element scan and the link key all see the same markup.
     *
     * - '<' followed by anything but an ASCII letter, '/', '!' or '?', and '</' at the end of
     *   the input, are text.
     * - '<!--' is a comment. A comment that is never closed runs to the end of the input, as in
     *   HTML, where it hides the rest of the document; emitted as text, it made the browser
     *   hide the rest of the diff, changes included.
     * - '<![CDATA[' is a CDATA section in svg or math content, ending at ']]>' or the end of
     *   the input; elsewhere it is a bogus comment, as in HTML.
     * - Other '<!', '<?' and '</' not followed by a letter are bogus comments (doctypes
     *   included), ending at the first '>' or the end of the input.
     * - Otherwise it is a start or end tag, see scanTag.
     *
     * @param {string} html The document.
     * @param {number} start The index of the '<'.
     * @param {boolean} inForeignContent Whether the '<' is inside svg or math content.
     * @param {Object} finder The memoized searches of the document, see createFinder.
     *
     * @return {Object|null} null for text; otherwise {kind, end, complete, tag}: the kind from
     *    MarkupKind, the index after the markup, whether its terminator was found before the
     *    end of the input, and for a tag the result of scanTag.
     */
    function readMarkupAt(html, start, inForeignContent, finder){
        var next = html.charAt(start + 1);
        if (isASCIILetter(next) || (next === '/' && isASCIILetter(html.charAt(start + 2)))){
            var tag = scanTag(html, start, null);
            return {kind: MarkupKind.tag, end: tag.end, complete: tag.complete, tag: tag};
        }
        if (next === '!' && html.startsWith('<!--', start)){
            var commentEnd = endOfComment(html, start, finder);
            return commentEnd === -1 ?
                {kind: MarkupKind.comment, end: html.length, complete: false, tag: null} :
                {kind: MarkupKind.comment, end: commentEnd, complete: true, tag: null};
        }
        if (inForeignContent && html.startsWith('<![CDATA[', start)){
            var cdataClose = finder.find(']]>', start + 9);
            return cdataClose === -1 ?
                {kind: MarkupKind.cdata, end: html.length, complete: false, tag: null} :
                {kind: MarkupKind.cdata, end: cdataClose + 3, complete: true, tag: null};
        }
        if (next === '!' || next === '?' || (next === '/' && start + 2 < html.length)){
            var close = finder.find('>', start + 2);
            return close === -1 ?
                {kind: MarkupKind.bogusComment, end: html.length, complete: false, tag: null} :
                {kind: MarkupKind.bogusComment, end: close + 1, complete: true, tag: null};
        }
        return null;
    }

    /**
     * Reads a token that consists of exactly one complete start or end tag.
     *
     * @param {string} token The token in question.
     *
     * @return {Object|null} The tag from scanTag, or null if the token is not exactly one
     *    complete tag (text, other markup, a whole element, or a tag the input ends inside).
     */
    function readTag(token){
        var trimmed = token.trim();
        if (!startsTag(trimmed, 0)){
            return null;
        }
        var tag = scanTag(trimmed, 0, null);
        return tag.complete && tag.end === trimmed.length ? tag : null;
    }

    /**
     * Elements whose content is text, not markup, in HTML content: the raw text elements, the
     * escapable raw text elements (textarea, title), and noscript, which browsers read as raw
     * text when scripting is on. Their content ends at the first matching end tag, whatever it
     * contains. They are always single tokens, whatever the atomic list: <ins> and <del>
     * inside them would be shown as literal text or would change a script.
     */
    var RAW_TEXT_TAG_NAMES = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe',
        'noembed', 'noframes', 'noscript']);

    /**
     * The element whose content is text up to the end of the input: no end tag closes it.
     */
    var PLAINTEXT_TAG_NAME = 'plaintext';

    /**
     * The namespaces an element can be in. Raw text elements, CDATA sections, self-closing tags
     * and optional end tags all depend on it: `<style>` holds text in HTML and markup in svg,
     * `<![CDATA[` is a CDATA section only in svg and math.
     */
    var Namespace = {
        html: 'html',
        svg: 'svg',
        mathml: 'math'
    };

    /**
     * The svg elements whose content is HTML content (HTML integration points).
     */
    var SVG_HTML_INTEGRATION_POINT_NAMES = new Set(['foreignobject', 'desc', 'title']);

    /**
     * The MathML elements whose content is HTML content (MathML text integration points), except
     * for the start tags in MATHML_TEXT_INTEGRATION_POINT_MATHML_CHILDREN.
     */
    var MATHML_TEXT_INTEGRATION_POINT_NAMES = new Set(['mi', 'mo', 'mn', 'ms', 'mtext']);

    /**
     * The start tags that stay MathML inside a MathML text integration point.
     */
    var MATHML_TEXT_INTEGRATION_POINT_MATHML_CHILDREN = new Set(['mglyph', 'malignmark']);

    /**
     * The MathML element that is an HTML integration point when its encoding attribute is one of
     * ANNOTATION_XML_HTML_ENCODINGS, and in which `<svg>` starts svg content.
     */
    var ANNOTATION_XML_TAG_NAME = 'annotation-xml';
    var ANNOTATION_XML_HTML_ENCODINGS = new Set(['text/html', 'application/xhtml+xml']);

    /**
     * The namespace of an element whose start tag appears inside `parent`, as the HTML parser
     * decides it (tree construction, "insert a foreign element" and the dispatcher): in HTML
     * content only `<svg>` and `<math>` start foreign elements; in foreign content an element
     * takes its parent's namespace, except `<svg>` in an annotation-xml. HTML's breakout start
     * tags (a `<p>` inside svg ends the svg) are not modeled.
     *
     * @param {Object|null} parent The element the start tag is in, {name, namespace, holdsHTML},
     *    or null at the top.
     * @param {string} name The lower-case tag name.
     *
     * @return {string} A Namespace.
     */
    function namespaceOfStartTag(parent, name){
        if (!parent || parent.holdsHTML){
            if (name === 'svg'){
                return Namespace.svg;
            }
            if (name === 'math'){
                return Namespace.mathml;
            }
            if (parent && parent.namespace === Namespace.mathml &&
                    MATHML_TEXT_INTEGRATION_POINT_NAMES.has(parent.name) &&
                    MATHML_TEXT_INTEGRATION_POINT_MATHML_CHILDREN.has(name)){
                return Namespace.mathml;
            }
            return Namespace.html;
        }
        if (name === 'svg' && parent.namespace === Namespace.mathml &&
                parent.name === ANNOTATION_XML_TAG_NAME){
            return Namespace.svg;
        }
        return parent.namespace;
    }

    /**
     * Checks whether an element's content is HTML content: every HTML element, and the HTML and
     * MathML text integration points of svg and MathML.
     *
     * @param {string} namespace The element's Namespace.
     * @param {string} name The lower-case tag name.
     * @param {string} html The text holding the start tag (for annotation-xml's encoding).
     * @param {number} start The index of the start tag's '<'.
     *
     * @return {boolean} True if the element's children are read as HTML.
     */
    function elementHoldsHTML(namespace, name, html, start){
        if (namespace === Namespace.html){
            return true;
        }
        if (namespace === Namespace.svg){
            return SVG_HTML_INTEGRATION_POINT_NAMES.has(name);
        }
        if (MATHML_TEXT_INTEGRATION_POINT_NAMES.has(name)){
            return true;
        }
        if (name !== ANNOTATION_XML_TAG_NAME){
            return false;
        }
        var attributes = [];
        scanTag(html, start, attributes);
        for (var i = 0; i < attributes.length; i++){
            var attribute = attributes[i];
            if (asciiLowerCase(html.slice(attribute.nameStart, attribute.nameEnd)) === 'encoding'){
                var value = attribute.valueStart === -1 ? '' :
                    html.slice(attribute.valueStart, attribute.valueEnd);
                return ANNOTATION_XML_HTML_ENCODINGS.has(
                    asciiLowerCase(entities.decodeHTMLAttribute(value)));
            }
        }
        return false;
    }

    /**
     * The svg and MathML elements open at a point of a document, as the scans of markup see
     * them: enough to tell foreign content (where CDATA sections exist, raw text elements do not
     * and '/' completes an element) from HTML content, including HTML content inside an
     * integration point (a textarea in a foreignObject is raw text). HTML elements are not
     * recorded; only an integration point's own end tag ends HTML content inside it.
     *
     * Every scan that reads markup (the tokenizer, the atomic element scan, the content keys and
     * the reserved attribute check) tracks the namespaces with this, so they cannot disagree
     * about what is text and what is markup.
     *
     * @param {Array.<Object>} [frames] The open foreign elements, outermost first, each {name,
     *    namespace, holdsHTML}.
     */
    function NamespaceStack(frames){
        this.frames = frames || [];
    }

    /**
     * @return {NamespaceStack} An independent copy, for a scan that starts here.
     */
    NamespaceStack.prototype.copy = function(){
        return new NamespaceStack(this.frames.slice());
    };

    /**
     * @return {Object|null} The innermost open foreign element, or null.
     */
    NamespaceStack.prototype.top = function(){
        return this.frames.length ? this.frames[this.frames.length - 1] : null;
    };

    /**
     * @return {boolean} True if markup read here is in foreign content.
     */
    NamespaceStack.prototype.inForeignContent = function(){
        var top = this.top();
        return !!top && !top.holdsHTML;
    };

    /**
     * @param {string} name The lower-case name of a start tag read here.
     *
     * @return {string} The Namespace of the element it starts.
     */
    NamespaceStack.prototype.namespaceOf = function(name){
        return namespaceOfStartTag(this.top(), name);
    };

    /**
     * Records a start tag. A foreign element that is not self-closing is opened; HTML elements
     * are not recorded.
     *
     * @param {Object} tag The start tag, from scanTag or parseStartTag ({name, selfClosing}).
     * @param {string} html The text holding it.
     * @param {number} start The index of its '<'.
     */
    NamespaceStack.prototype.startTag = function(tag, html, start){
        var namespace = this.namespaceOf(tag.name);
        if (namespace === Namespace.html || tag.selfClosing){
            return;
        }
        this.frames.push({name: tag.name, namespace: namespace,
            holdsHTML: elementHoldsHTML(namespace, tag.name, html, start)});
    };

    /**
     * Records an end tag. In foreign content it closes the innermost open foreign element of its
     * name, looking no further than an integration point (the HTML parser's foreign end tag
     * rule); in HTML content inside an integration point only that element's end tag counts.
     *
     * @param {string} name The lower-case tag name.
     */
    NamespaceStack.prototype.endTag = function(name){
        var frames = this.frames;
        var top = this.top();
        if (!top){
            return;
        }
        if (top.holdsHTML){
            if (top.name === name){
                frames.pop();
            }
            return;
        }
        for (var index = frames.length - 1; index >= 0; index--){
            if (frames[index].name === name){
                frames.length = index;
                return;
            }
            if (frames[index].holdsHTML){
                return;
            }
        }
    };

    /**
     * The length of the longest named character reference name (`CounterClockwiseContourIntegral`)
     * with a margin, so that the search for a reference's end stays bounded.
     */
    var LONGEST_NAMED_REFERENCE_NAME = 32;

    function isASCIIDigit(char){
        return char >= '0' && char <= '9';
    }

    function isASCIIHexDigit(char){
        return isASCIIDigit(char) || (char >= 'a' && char <= 'f') || (char >= 'A' && char <= 'F');
    }

    function isASCIIAlphanumeric(char){
        return isASCIILetter(char) || isASCIIDigit(char);
    }

    /**
     * Finds the character reference that starts at an '&' in text, by the HTML tokenizer's rules:
     * a numeric reference is '&#' and decimal digits, or '&#x' and hex digits, with an optional
     * ';'; a named reference is the longest name in HTML's table that the text starts with,
     * with or without ';' (in text, legacy names such as `&not` count without one, so
     * `&notit;` is `&not` and `it;`). The table is the `entities` package's: a prefix of the
     * text is a name when decoding it does not just append its last character to the decoding
     * of the shorter prefix.
     *
     * @param {string} html The document.
     * @param {number} index The index of the '&'.
     *
     * @return {number} The reference's length, or 0 if the '&' is a literal ampersand.
     */
    function characterReferenceLength(html, index){
        var next = html.charAt(index + 1);
        if (next === '#'){
            var position = index + 2;
            var isHex = html[position] === 'x' || html[position] === 'X';
            if (isHex){
                position++;
            }
            var digitsStart = position;
            while (position < html.length &&
                    (isHex ? isASCIIHexDigit(html[position]) : isASCIIDigit(html[position]))){
                position++;
            }
            if (position === digitsStart){
                return 0;
            }
            return position + (html[position] === ';' ? 1 : 0) - index;
        }
        if (!isASCIIAlphanumeric(next)){
            return 0;
        }
        var limit = Math.min(html.length, index + 1 + LONGEST_NAMED_REFERENCE_NAME);
        var nameEnd = index + 1;
        while (nameEnd < limit && isASCIIAlphanumeric(html[nameEnd])){
            nameEnd++;
        }
        var candidateEnd = html[nameEnd] === ';' ? nameEnd + 1 : nameEnd;
        var longest = 0;
        var previous = '&';
        for (var end = index + 2; end <= candidateEnd; end++){
            var decoded = entities.decodeHTML(html.slice(index, end));
            if (decoded !== previous + html[end - 1]){
                longest = end - index;
            }
            previous = decoded;
        }
        return longest;
    }

    /**
     * The kinds of text unit the tokenizer reads, by the character a unit shows.
     */
    var TextUnitKind = {
        whitespace: 'whitespace',
        word: 'word',
        other: 'other'
    };

    /**
     * Reads one unit of text: a character reference, or one character (a code point). Word
     * boundaries come from what a unit shows, not how it is written, so `abc&#65;d` is one word
     * like `abcAd`, and `AT&amp;T` splits like `AT&T`.
     *
     * A unit "joins" when the text after it could change what it is: a literal '<' (followed
     * by a letter, '/', '!' or '?' it starts markup), a literal '&' (followed by a name it
     * starts a reference) and a reference without ';' (`&not` followed by `in;` is `&notin;`).
     * A comment after such a unit is never removed (see tokenize).
     *
     * @param {string} html The document.
     * @param {number} index The index of the unit's first character; not markup.
     *
     * @return {Object} {length, kind, joins}: kind a TextUnitKind.
     */
    function readTextUnit(html, index){
        var length;
        var shown;
        var joins;
        if (html[index] === '&'){
            length = characterReferenceLength(html, index);
            if (length){
                shown = entities.decodeHTML(html.substr(index, length));
                joins = html[index + length - 1] !== ';';
            } else {
                length = 1;
                shown = '&';
                joins = true;
            }
        } else {
            length = html.codePointAt(index) > 0xFFFF ? 2 : 1;
            shown = html.substr(index, length);
            joins = shown === '<';
        }
        var first = String.fromCodePoint(shown.codePointAt(0));
        var kind = WHITESPACE.test(first) ? TextUnitKind.whitespace :
            WORD_CHARACTER.test(first) ? TextUnitKind.word : TextUnitKind.other;
        return {length: length, kind: kind, joins: joins};
    }

    /**
     * The characters of a word. Letters, digits and combining marks of every script count, so
     * that 'naïve' or 'Ångström' is one word, not several.
     */
    var WORD_CHARACTER = /^[\p{L}\p{N}\p{M}_#@]+$/u;

    /**
     * Whitespace in text, which becomes its own token. Wider than isHTMLWhitespace, as before.
     */
    var WHITESPACE = /^\s+$/;

    /**
     * Checks whether a key is the key of a whitespace token: ' ' for collapsible whitespace,
     * the exact text for whitespace inside pre (see createPreformattedWhitespaceToken), or a
     * non-breaking or other Unicode space. Such a key never starts or anchors a match: a match
     * made of whitespace alone aligns nothing.
     *
     * @param {string} key A token key.
     *
     * @return {boolean} True for a whitespace key.
     */
    function isWhitespaceKey(key){
        return key === ' ' || WHITESPACE.test(key);
    }

    /**
     * The error thrown for an invalid option (className, dataPrefix or atomicTags). A TypeError,
     * as before it existed, so that callers catching TypeError still catch it; its own class lets
     * a caller tell a rejected option from a defect.
     */
    class InvalidOptionError extends TypeError {}
    Object.defineProperty(InvalidOptionError.prototype, 'name', {value: 'InvalidOptionError',
        writable: true, configurable: true});

    /**
     * The error thrown when an input start tag carries an attribute the diff adds itself (see
     * rejectReservedAttributes). A TypeError: the input cannot be diffed as given.
     */
    class ReservedAttributeError extends TypeError {}
    Object.defineProperty(ReservedAttributeError.prototype, 'name',
        {value: 'ReservedAttributeError', writable: true, configurable: true});

    /**
     * An atomic tag name: an ASCII letter, then ASCII letters (compared ignoring ASCII case, as
     * tag names are) and the characters HTML allows in a custom element name after its first
     * letter (PCENChar: '-', '.', digits, '_', and the listed non-ASCII ranges). So every
     * built-in tag name and every valid custom element name (`my-widget`, `math-α`) is
     * accepted, as are names such as `my_widget` or `x.y` that the tokenizer reads as tag
     * names; markup and pattern characters are not.
     */
    var ATOMIC_TAG_NAME = /^[A-Za-z][-.0-9_A-Za-z\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C\u200D\u203F\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\u{10000}-\u{EFFFF}]*$/u;

    /**
     * Parses a caller-supplied list of atomic tag names into a set of lower-case names.
     *
     * The names are compared against parsed tag names and never reach a RegExp, so a caller
     * cannot make every tag atomic with '.', match 'x-note' with 'x.note', or hang the
     * tokenizer with a backtracking pattern. Anything that is not a tag name (see
     * ATOMIC_TAG_NAME) is rejected rather than ignored, so a typo cannot silently change what
     * is compared.
     *
     * @param {string|null|undefined} atomicTags Comma separated list of tag names, e.g.
     *    'head,script,style'; null, undefined and '' select the default list ('' as in
     *    node-htmldiff 0.9.4, which treated any falsy list as none given).
     *
     * @return {Set.<string>} The tag names, ASCII lower-cased.
     *
     * @throws {InvalidOptionError} If atomicTags is not a string, null or undefined, or a name
     *    in it is not a tag name.
     */
    function parseAtomicTags(atomicTags){
        if (atomicTags === null || atomicTags === undefined || atomicTags === ''){
            return defaultAtomicTagNames;
        }
        if (typeof atomicTags !== 'string'){
            throw new InvalidOptionError('atomicTags must be a comma separated string of tag ' +
                'names, null or undefined; got ' + typeof atomicTags);
        }
        var names = new Set();
        atomicTags.split(',').forEach(function(name){
            var trimmed = name.trim();
            if (!ATOMIC_TAG_NAME.test(trimmed)){
                throw new InvalidOptionError('atomicTags must be a comma separated list of tag ' +
                    'names (an ASCII letter followed by letters, digits, hyphens, periods, ' +
                    'underscores or other custom element name characters); invalid name ' +
                    JSON.stringify(trimmed) + ' in ' + JSON.stringify(atomicTags));
            }
            names.add(asciiLowerCase(trimmed));
        });
        return names;
    }

    /**
     * The tags treated as atomic when the caller supplies no list.
     * @see function diff.
     */
    // Added head and style (for style tags inside the body). A textarea shows its content as
    // literal text, so <ins> and <del> inside it would be shown, not rendered.
    var defaultAtomicTagNames =
        parseAtomicTags('iframe,object,math,svg,script,video,head,style,a,textarea');

    /**
     * Rejects a document that is not a string. Other values were diffed as if they were text
     * (`diff(123, 456)` gave ''), returned as they were (`diff(null, null)` gave null), or failed
     * deep inside the tokenizer.
     *
     * @param {*} html The value passed as a document.
     * @param {string} parameterName The parameter's name, for the message.
     *
     * @throws {TypeError} If html is not a string primitive. Not an InvalidOptionError: the
     *    caller passed a wrong type, not an option the diff rejects.
     */
    function rejectNonString(html, parameterName){
        if (typeof html !== 'string'){
            throw new TypeError(parameterName + ' must be a string; got ' +
                (html === null ? 'null' : typeof html));
        }
    }

    /**
     * Validates the class name for the <ins> and <del> tags and escapes it for the attribute
     * value, so that a class name cannot end the attribute and inject markup.
     *
     * @param {string|null|undefined} className The caller's class name; null, undefined and
     *    the empty string mean no class attribute.
     *
     * @return {string} The escaped class name, or '' for none.
     */
    function escapedClassName(className){
        if (className === null || className === undefined){
            return '';
        }
        if (typeof className !== 'string'){
            throw new InvalidOptionError('className must be a string, null or undefined; got ' +
                typeof className);
        }
        return className.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
            .replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /**
     * Validates the data attribute prefix. The prefix becomes part of an attribute name, which
     * cannot be escaped, so only characters that are safe in a name are accepted.
     *
     * @param {string|null|undefined} dataPrefix The caller's prefix; null, undefined and the
     *    empty string mean no prefix.
     *
     * @return {string} The prefix, or '' for none.
     */
    function validatedDataPrefix(dataPrefix){
        if (dataPrefix === null || dataPrefix === undefined){
            return '';
        }
        if (typeof dataPrefix !== 'string' || !/^[A-Za-z0-9-]*$/.test(dataPrefix)){
            throw new InvalidOptionError('dataPrefix must be a string of letters, digits and ' +
                'hyphens, null or undefined; got ' + (typeof dataPrefix === 'string' ?
                    JSON.stringify(dataPrefix) : typeof dataPrefix));
        }
        return dataPrefix;
    }

    /**
     * The HTML elements that never have content or an end tag (the serialization list of the
     * HTML standard). Their start tags need no slash, so they are recognized by name.
     */
    var VOID_ELEMENT_NAMES = new Set(['area', 'base', 'basefont', 'bgsound', 'br', 'col',
        'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source',
        'track', 'wbr']);

    /**
     * HTML's optional end tags (the "Optional tags" rules of the HTML standard): for each element
     * whose end tag may be omitted, the start tags that end it when they follow it. Each of these
     * elements also ends when its parent ends (a p only when the parent is not one of
     * P_PARENTS_KEEPING_IT_OPEN). colgroup is not listed: any start tag but col and template ends
     * it (see endsColgroup).
     */
    var CLOSED_BY_START_TAGS = {
        li: ['li'],
        dt: ['dt', 'dd'],
        dd: ['dd', 'dt'],
        p: ['address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl',
            'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5',
            'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'search',
            'section', 'table', 'ul'],
        rt: ['rt', 'rp'],
        rp: ['rt', 'rp'],
        optgroup: ['optgroup', 'hr'],
        option: ['option', 'optgroup', 'hr'],
        thead: ['tbody', 'tfoot'],
        tbody: ['tbody', 'tfoot'],
        tfoot: [],
        tr: ['tr'],
        td: ['td', 'th'],
        th: ['td', 'th']
    };

    /**
     * The element whose end tag is implied by every start tag but col and template.
     */
    var COLGROUP_TAG_NAME = 'colgroup';

    /**
     * The elements a p cannot end with: a p in one of these, or in an autonomous custom element
     * (a name with '-'), needs its end tag, as the HTML standard's p rule says.
     */
    var P_PARENTS_KEEPING_IT_OPEN = new Set(['a', 'audio', 'del', 'ins', 'map', 'noscript',
        'video']);

    /**
     * For each start tag name, the names of the elements it ends: CLOSED_BY_START_TAGS turned
     * around, so that a start tag looks up only the elements it can end.
     */
    var ELEMENTS_ENDED_BY_START_TAG = (function(){
        var ended = new Map();
        Object.keys(CLOSED_BY_START_TAGS).forEach(function(element){
            CLOSED_BY_START_TAGS[element].forEach(function(startTag){
                if (!ended.has(startTag)){
                    ended.set(startTag, []);
                }
                ended.get(startTag).push(element);
            });
        });
        return ended;
    })();

    /**
     * Checks whether an element with an optional end tag may end because its parent ends.
     *
     * @param {string} name The element's name.
     * @param {string|null} parentName The name of the element it is in, or null at the top.
     *
     * @return {boolean} True if the element's end tag may be omitted at its parent's end.
     */
    function mayEndWithParent(name, parentName){
        if (name !== COLGROUP_TAG_NAME && !CLOSED_BY_START_TAGS.hasOwnProperty(name)){
            return false;
        }
        return name !== 'p' || parentName === null ||
            (!P_PARENTS_KEEPING_IT_OPEN.has(parentName) && parentName.indexOf('-') === -1);
    }

    /**
     * What a token is in the element structure, see readStructure.
     */
    var TagRole = {
        // A start tag that needs an end tag.
        start: 'start',
        // An end tag, written or implied.
        end: 'end',
        // A start tag that is a whole element: a void element, or a self-closing foreign one.
        complete: 'complete'
    };

    /**
     * Reads the element structure of a token list: which start tag each end tag closes, and where
     * HTML implies end tags the document leaves out. This is the one definition of tag pairing:
     * the tokenizer adds the implied end tags it finds (see tokenize), balanceOperations keeps
     * changes balanced with the partners, and render marks whole changed elements with them, so
     * none of these can disagree about which tags belong together.
     *
     * - A start tag is complete (needs no end tag) if it is a void element, or self-closing in
     *   svg or math content or of svg or math themselves. Inside an integration point (an svg
     *   foreignObject, desc or title; a MathML text integration point or HTML annotation-xml) the
     *   content is HTML again (see elementHoldsHTML). HTML ignores the '/' of any other
     *   start tag: `<div/>` needs `</div>`, and treating it as complete crossed tags.
     * - In HTML content a start tag ends the open element it implies the end of (an li before
     *   another li, a p before a div, a td before the next td; see CLOSED_BY_START_TAGS), with
     *   any elements inside it that may end with their parent. Without this, `<ul><li>A</ul>`
     *   deleted left an empty li behind.
     * - An end tag closes the innermost open element of its name, as an HTML parser does. The
     *   elements opened inside it and left open end there implicitly if they may end with their
     *   parent (an li at `</ul>`); otherwise they are unpaired (input not properly nested). An end
     *   tag with no open element of its name is unpaired.
     * - At the end of the tokens, open elements that may end with their parent end implicitly;
     *   others are unpaired. A last token that is unterminated (see createUnterminatedToken) stays
     *   last: the implied ends come before it.
     * - A token the tokenizer added for an implied end tag (implied: true) is an end tag. Once
     *   they are added, reading the tokens again implies nothing more.
     *
     * Each start tag is pushed and popped once, and the element a start tag ends is found with a
     * binary search, so the time is O(n log n) in the number of tokens, whatever the nesting.
     *
     * @param {Array.<Object>} tokens The tokens.
     *
     * @return {Object} {partners, roles, impliedEnds}: for each token the index of its partner tag
     *    or -1, and its TagRole or null (text, whole elements, other markup); and the implied end
     *    tags, in document order, each {position, name}: it goes just before the token at
     *    `position` (tokens.length for the end).
     */
    function readStructure(tokens){
        var partners = [];
        var roles = [];
        var impliedEnds = [];
        // Open elements: {name, position, foreign, namespace, holdsHTML, reach}. foreign: in svg
        // or MathML; holdsHTML: its content is HTML content (an HTML element or an integration
        // point, see elementHoldsHTML). reach is the lowest stack index at which a start tag
        // arriving while this element is on top may find an element to end: a start tag ends an
        // element only through the elements above it, and only if each of them may end with its
        // parent.
        var open = [];
        // For each name, the stack indexes of the open elements of that name, ascending.
        var openIndexesByName = new Map();

        function push(name, position, namespace, holdsHTML){
            var parent = open.length ? open[open.length - 1] : null;
            var index = open.length;
            var reach = index;
            var foreign = namespace !== Namespace.html;
            if (!foreign && mayEndWithParent(name, parent ? parent.name : null)){
                reach = parent ? parent.reach : 0;
            }
            open.push({name: name, position: position, foreign: foreign, namespace: namespace,
                holdsHTML: holdsHTML, reach: reach});
            if (!openIndexesByName.has(name)){
                openIndexesByName.set(name, []);
            }
            openIndexesByName.get(name).push(index);
        }
        function pop(){
            var element = open.pop();
            openIndexesByName.get(element.name).pop();
            return element;
        }
        // Whether the open element at `index` may end where its parent does.
        function mayEndHere(index){
            var element = open[index];
            return !element.foreign &&
                mayEndWithParent(element.name, index > 0 ? open[index - 1].name : null);
        }
        // Ends the open elements above stack index `depth` at the token `position`: implicitly
        // where HTML allows it, otherwise they are left unpaired.
        function endDownTo(depth, position){
            while (open.length > depth){
                var allowed = mayEndHere(open.length - 1);
                var element = pop();
                if (allowed){
                    impliedEnds.push({position: position, name: element.name});
                }
            }
        }
        // The lowest stack index at or above `reach` of an open element named `name`, or -1.
        function lowestOpenAtOrAbove(name, reach){
            var indexes = openIndexesByName.get(name);
            if (!indexes || !indexes.length || indexes[indexes.length - 1] < reach){
                return -1;
            }
            var low = 0;
            var high = indexes.length - 1;
            while (low < high){
                var middle = (low + high) >> 1;
                if (indexes[middle] < reach){
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            return indexes[low];
        }
        // Ends the elements a start tag implies the end of (see CLOSED_BY_START_TAGS).
        function startTagEnds(name, position){
            var top = open.length ? open[open.length - 1] : null;
            if (!top || !top.holdsHTML){
                return;
            }
            var target = -1;
            function consider(candidate){
                var index = lowestOpenAtOrAbove(candidate, top.reach);
                if (index !== -1 && !open[index].foreign && (target === -1 || index < target)){
                    target = index;
                }
            }
            (ELEMENTS_ENDED_BY_START_TAG.get(name) || []).forEach(consider);
            if (name !== 'col' && name !== 'template'){
                consider(COLGROUP_TAG_NAME);
            }
            if (target !== -1){
                // The target ends because the start tag follows it, whatever its parent; the
                // elements above it end with it.
                while (open.length > target + 1){
                    impliedEnds.push({position: position, name: pop().name});
                }
                impliedEnds.push({position: position, name: pop().name});
            }
        }

        for (var index = 0; index < tokens.length; index++){
            partners.push(-1);
            roles.push(null);
            var token = tokens[index];
            // A raw text element the input ends inside is a whole element (see
            // createClosedByEndOfInputToken), even when its string is a start tag alone.
            var tag = token.implied ? {isEndTag: true, name: token.key.slice(2, -1)} :
                token.closedByEndOfInput ? null : readTag(token.string);
            if (!tag){
                continue;
            }
            if (!tag.isEndTag){
                startTagEnds(tag.name, index);
                var namespace = namespaceOfStartTag(open.length ? open[open.length - 1] : null,
                    tag.name);
                if (VOID_ELEMENT_NAMES.has(tag.name) ||
                        (tag.selfClosing && namespace !== Namespace.html)){
                    roles[index] = TagRole.complete;
                } else {
                    roles[index] = TagRole.start;
                    var leading = token.string.length - token.string.trimStart().length;
                    push(tag.name, index, namespace,
                        elementHoldsHTML(namespace, tag.name, token.string, leading));
                }
                continue;
            }
            roles[index] = TagRole.end;
            var indexes = openIndexesByName.get(tag.name);
            if (!indexes || !indexes.length){
                continue;
            }
            endDownTo(indexes[indexes.length - 1] + 1, index);
            var element = pop();
            partners[element.position] = index;
            partners[index] = element.position;
        }
        var last = tokens[tokens.length - 1];
        endDownTo(0, last && last.unterminated ? tokens.length - 1 : tokens.length);
        return {partners: partners, roles: roles, impliedEnds: impliedEnds};
    }

    /**
     * Creates the token of an end tag that HTML implies where the document leaves it out (see
     * readStructure). It has no text, so the document's tokens still join to the document, and
     * the key of the written end tag, so that `<li>a</ul>` and `<li>a</li></ul>` compare equal.
     * In a change, render writes it out: whatever the change puts after it must not land inside
     * the element.
     *
     * @param {string} name The lower-case element name.
     *
     * @return {Object} A token with string '', key '</name>' and implied: true.
     */
    function createImpliedEndToken(name){
        return {
            string: '',
            key: '</' + name + '>',
            implied: true
        };
    }

    /**
     * Adds the end tags HTML implies to a token list, see readStructure.
     *
     * @param {Array.<Object>} tokens The tokens of a document.
     *
     * @return {Array.<Object>} The tokens with an implied end token before each position where
     *    HTML ends an element without an end tag.
     */
    function withImpliedEndTokens(tokens){
        var impliedEnds = readStructure(tokens).impliedEnds;
        if (!impliedEnds.length){
            return tokens;
        }
        var result = [];
        var next = 0;
        for (var index = 0; index <= tokens.length; index++){
            while (next < impliedEnds.length && impliedEnds[next].position === index){
                result.push(createImpliedEndToken(impliedEnds[next].name));
                next++;
            }
            if (index < tokens.length){
                result.push(tokens[index]);
            }
        }
        return result;
    }

    /**
     * Creates a token that holds a string and key representation. The key is used for diffing
     * comparisons and the string is used to recompose the document after the diff is complete.
     *
     * @param {string} currentWord The section of the document to create a token for.
     * @param {Object} [context] For a whole element, where it starts: {namespaces, preformatted}
     *    (see getKeyForToken).
     *
     * @return {Object} A token object with a string and key property.
     */
    function createToken(currentWord, context){
        return {
            string: currentWord,
            key: getKeyForToken(currentWord, context)
        };
    }

    /**
     * Creates the token of a whitespace run inside pre or listing, where whitespace shows as
     * written: its key is its exact text (references decoded, comments left out, a CR LF pair
     * or a lone CR read as the LF HTML makes of it), so that a changed indentation or a removed
     * blank line is a change, and it is marked preformatted, so that rendering marks a change
     * of whitespace alone (see renderChange).
     *
     * @param {string} string The whitespace run.
     *
     * @return {Object} A token with string, key and preformatted: true.
     */
    function createPreformattedWhitespaceToken(string){
        return {
            string: string,
            key: textWithoutComments(string).replace(/\r\n?/g, '\n'),
            preformatted: true
        };
    }

    /**
     * Creates the token of a raw text element the input ends inside (`<textarea>old` at the end
     * of the input). The browser closes such an element at the end of the input and shows it,
     * so it is a whole element like a closed one: keyed as if its end tag were written, and
     * rendered with its end tag written out (see renderedString), so that it can be diffed,
     * wrapped and followed by the rest of the diff. Its content cannot contain the end tag
     * (that would have closed it), so the written end tag closes it.
     *
     * @param {string} string The element: its start tag and content, up to the end of the input
     *    or to an end tag the input ends inside (which becomes an unterminated token).
     * @param {string} name The lower-case element name.
     * @param {Object} context Where it starts, see createToken.
     *
     * @return {Object} A token with string, key and closedByEndOfInput: true.
     */
    function createClosedByEndOfInputToken(string, name, context){
        return {
            string: string,
            key: getKeyForToken(string + '</' + name + '>', context),
            closedByEndOfInput: true
        };
    }

    /**
     * The text a token is rendered as: its string, with the end tag written out for a raw text
     * element the input ends inside (see createClosedByEndOfInputToken).
     *
     * @param {Object} token The token.
     *
     * @return {string} The text to emit.
     */
    function renderedString(token){
        return token.closedByEndOfInput ?
            token.string + '</' + leadingStartTagName(token.string) + '>' : token.string;
    }

    /**
     * Creates the token of a construct the input ends inside: a tag with an unclosed quote or
     * no '>', a raw text element without its end tag, an unclosed bogus comment or CDATA
     * section. In HTML such a construct takes the rest of the document, so the token runs to
     * the end of its input. It is compared by its exact text, and marked, so that rendering
     * never places anything after it: whatever followed would be read as part of it (see
     * render).
     *
     * @param {string} string The rest of the input from the construct's '<'.
     *
     * @return {Object} A token with string, key and unterminated: true.
     */
    function createUnterminatedToken(string){
        return {
            string: string,
            key: string,
            unterminated: true
        };
    }

    /**
     * A Match stores the information of a matching block. A matching block is a list of
     * consecutive tokens that appear in both the before and after lists of tokens.
     *
     * A Match holds only indexes into the whole token lists, never the segment it was found in:
     * every match lives until the diff is done, so a reference to its segment kept that
     * segment's data alive too, and memory grew with the square of the input.
     *
     * @param {number} startInBefore The index of the first token in the list of before tokens.
     * @param {number} startInAfter The index of the first token in the list of after tokens.
     * @param {number} length The number of consecutive matching tokens in this block.
     */
    function Match(startInBefore, startInAfter, length){
        this.length = length;

        this.startInBefore = startInBefore;
        this.startInAfter = startInAfter;
        this.endInBefore = this.startInBefore + this.length - 1;
        this.endInAfter = this.startInAfter + this.length - 1;
    }

    /**
     * Tokenizes a string of HTML.
     *
     * @param {string} html The string to tokenize.
     * @param {string|null|undefined} atomicTags (Optional) Comma separated list of atomic tag
     *    names; null, undefined or '' selects the default list. The list applies to this call
     *    only.
     *
     * @return {Array.<Object>} The list of tokens. An end tag that HTML implies where the
     *    document leaves it out (an li ended by the next li) is a token of its own with no text,
     *    see createImpliedEndToken.
     *
     * @throws {InvalidOptionError} If atomicTags is invalid.
     * @throws {TypeError} If html is not a string.
     */
    function htmlToTokens(html, atomicTags){
        var atomicTagNames = parseAtomicTags(atomicTags);
        rejectNonString(html, 'html');
        return tokenize(html, atomicTagNames);
    }

    /**
     * Creates the scans that find where elements end in one document. The tokenizer uses them to
     * make whole-element tokens, and the keys use them on a token to find its end tag, so both
     * read an element the same way.
     *
     * Every scan that reaches the end of the document records the result for each start tag it
     * saw, so a document of many unclosed elements is scanned once, not once per element.
     *
     * @param {string} html The document.
     * @param {Object} finder The memoized searches of the document, see createFinder.
     *
     * @return {Object} {endOfRawTextElement, endOfAtomicElement}, see below.
     */
    function createElementReader(html, finder){
        var atomicElementEnds = Object.create(null);
        // For each raw text element name (not script), the earliest content start a scan found
        // no end tag from, and what it found; any later start finds the same.
        var rawTextUnclosed = Object.create(null);
        var scriptEnds = Object.create(null);

        /**
         * Checks for an end tag of `name` at `start`: '</name' (ASCII case-insensitive) followed
         * by whitespace, '/' or '>', HTML's "appropriate end tag" for a raw text element.
         *
         * @param {string} name The lower-case tag name.
         * @param {number} start The index of a '<'.
         *
         * @return {boolean} True if such an end tag begins there.
         */
        function isAppropriateEndTagAt(name, start){
            if (html[start + 1] !== '/'){
                return false;
            }
            var nameEnd = start + 2 + name.length;
            var after = html.charAt(nameEnd);
            return asciiLowerCase(html.slice(start + 2, nameEnd)) === name &&
                (isHTMLWhitespace(after) || after === '/' || after === '>');
        }

        /**
         * The result for an end tag of a raw text element found at `endTagStart`: complete, or,
         * when the input ends inside it, an element whose content ends there (HTML drops a tag
         * the input ends inside, so the element holds only the text before it).
         */
        function endTagResult(endTagStart){
            var endTag = scanTag(html, endTagStart, null);
            return endTag.complete ?
                {complete: true, endTagStart: endTagStart, end: endTag.end, closable: true} :
                {complete: false, endTagStart: endTagStart, end: html.length, closable: true};
        }

        /**
         * Finds the end tag of a raw text element. For script, see endOfScriptElement; for the
         * others it is the first appropriate end tag (see isAppropriateEndTagAt), which ends
         * where scanTag ends it, attributes and all.
         *
         * @param {string} name The lower-case tag name.
         * @param {number} contentStart The index after the start tag.
         *
         * @return {Object} {complete, endTagStart, end, closable}. complete: the end tag was
         *    found and ends before the end of the input; then the content is
         *    [contentStart, endTagStart) and end is the index after the end tag. Otherwise, as in
         *    HTML, the element runs to the end of the input: its content is
         *    [contentStart, endTagStart), endTagStart being the start of an end tag the input
         *    ends inside or the end of the input, and closable tells whether writing `</name>`
         *    after that content closes the element (always, except for a script that ends in
         *    the double-escaped state).
         */
        function endOfRawTextElement(name, contentStart){
            if (name === 'script'){
                return endOfScriptElement(contentStart);
            }
            var unclosed = rawTextUnclosed[name];
            if (unclosed && contentStart >= unclosed.from){
                return unclosed.result;
            }
            var position = contentStart;
            var result = null;
            while (!result){
                var endTagStart = finder.find('</', position);
                if (endTagStart === -1){
                    result = {complete: false, endTagStart: html.length, end: html.length,
                        closable: true};
                } else if (isAppropriateEndTagAt(name, endTagStart)){
                    result = endTagResult(endTagStart);
                } else {
                    position = endTagStart + 2;
                }
            }
            if (!result.complete){
                rawTextUnclosed[name] = {from: contentStart, result: result};
            }
            return result;
        }

        /**
         * Finds the end tag of a script by the HTML tokenizer's script data states: after
         * `<!--` the script is "escaped", and there `<script` followed by whitespace, '/' or '>'
         * makes it "double escaped", where `</script>` does not end it but returns to escaped;
         * `-->` returns to plain script data. So in
         * `<script><!--<script></script>x--></script>` the first `</script>` is script text.
         * Reading the first `</script` as the end put diff markers inside the script.
         *
         * @param {number} contentStart The index after the start tag.
         *
         * @return {Object} As endOfRawTextElement.
         */
        function endOfScriptElement(contentStart){
            if (contentStart in scriptEnds){
                return scriptEnds[contentStart];
            }
            var ScriptState = {data: 0, escaped: 1, escapedDash: 2, escapedDashDash: 3,
                doubleEscaped: 4, doubleEscapedDash: 5, doubleEscapedDashDash: 6};
            var state = ScriptState.data;
            var position = contentStart;
            var result = null;
            // Reads 'script' then whitespace, '/' or '>' at `start`; returns the index after
            // the name if so, else -1.
            function scriptNameAt(start){
                var nameEnd = start + 6;
                var after = html.charAt(nameEnd);
                return asciiLowerCase(html.slice(start, nameEnd)) === 'script' &&
                    (isHTMLWhitespace(after) || after === '/' || after === '>') ? nameEnd : -1;
            }
            while (!result && position < html.length){
                var char = html[position];
                var isDoubleEscaped = state >= ScriptState.doubleEscaped;
                if (char === '<'){
                    if (state === ScriptState.data && html.startsWith('<!--', position)){
                        state = ScriptState.escapedDashDash;
                        position += 4;
                        continue;
                    }
                    if (!isDoubleEscaped && isAppropriateEndTagAt('script', position)){
                        result = endTagResult(position);
                        continue;
                    }
                    if (state !== ScriptState.data && !isDoubleEscaped &&
                            scriptNameAt(position + 1) !== -1){
                        state = ScriptState.doubleEscaped;
                        position = scriptNameAt(position + 1);
                        continue;
                    }
                    if (isDoubleEscaped && html[position + 1] === '/' &&
                            scriptNameAt(position + 2) !== -1){
                        state = ScriptState.escaped;
                        position = scriptNameAt(position + 2);
                        continue;
                    }
                    if (state !== ScriptState.data){
                        state = isDoubleEscaped ? ScriptState.doubleEscaped : ScriptState.escaped;
                    }
                } else if (char === '-' && state !== ScriptState.data){
                    if (state === ScriptState.escaped || state === ScriptState.doubleEscaped){
                        state++;
                    } else if (state === ScriptState.escapedDash ||
                            state === ScriptState.doubleEscapedDash){
                        state++;
                    }
                } else if (char === '>' && (state === ScriptState.escapedDashDash ||
                        state === ScriptState.doubleEscapedDashDash)){
                    state = ScriptState.data;
                } else if (state !== ScriptState.data){
                    state = isDoubleEscaped ? ScriptState.doubleEscaped : ScriptState.escaped;
                }
                position++;
            }
            if (!result){
                result = {complete: false, endTagStart: html.length, end: html.length,
                    closable: state < ScriptState.doubleEscaped};
            }
            scriptEnds[contentStart] = result;
            return result;
        }

        /**
         * Finds the end of an atomic element that is not a raw text element. Nested elements of
         * the same name are counted, and comments, CDATA sections, bogus comments, the insides
         * of tags and, in HTML content, raw text children are skipped, so '<svg>' in '<svg>',
         * '<!-- </a> -->', '<span title="</a>">' and '<script>"</a>"</script>' do not end the
         * element early. The namespaces are tracked (see NamespaceStack): in svg and math,
         * children named like raw text elements (an svg <title> or <style>) hold markup, and
         * inside an integration point (a foreignObject) they are raw text again.
         *
         * An element without an end tag is not atomic: its start tag becomes an ordinary token
         * and its content is tokenized as usual, instead of swallowing the rest of the document.
         * A construct inside it that the input ends inside (an unclosed comment, quote or raw
         * text child) leaves it without an end tag.
         *
         * @param {Object} startTag The element's start tag ({name, end, selfClosing}, from
         *    scanTag or parseStartTag).
         * @param {number} start The index of the start tag.
         * @param {NamespaceStack|null} outerNamespaces The namespaces where the element starts,
         *    or null for HTML content at the top; not changed.
         *
         * @return {Object|null} {endTagStart, end}: where the element's end tag starts and the
         *    index after it; null if it has none.
         */
        function endOfAtomicElement(startTag, start, outerNamespaces){
            if (start in atomicElementEnds){
                return atomicElementEnds[start];
            }
            var name = startTag.name;
            var namespaces = outerNamespaces ? outerNamespaces.copy() : new NamespaceStack();
            namespaces.startTag(startTag, html, start);
            var openStarts = [start];
            var position = startTag.end;
            while (true){
                var lessThan = html.indexOf('<', position);
                if (lessThan === -1){
                    break;
                }
                var markup = readMarkupAt(html, lessThan, namespaces.inForeignContent(), finder);
                if (!markup){
                    position = lessThan + 1;
                    continue;
                }
                if (!markup.complete){
                    break;
                }
                position = markup.end;
                var tag = markup.tag;
                if (!tag){
                    continue;
                }
                if (tag.isEndTag){
                    namespaces.endTag(tag.name);
                    if (tag.name === name){
                        atomicElementEnds[openStarts.pop()] = {endTagStart: lessThan, end: tag.end};
                        if (!openStarts.length){
                            return atomicElementEnds[start];
                        }
                    }
                    continue;
                }
                var inHTMLContent = !namespaces.inForeignContent();
                if (inHTMLContent && RAW_TEXT_TAG_NAMES.has(tag.name)){
                    var rawText = endOfRawTextElement(tag.name, tag.end);
                    if (!rawText.complete){
                        break;
                    }
                    position = rawText.end;
                } else if (inHTMLContent && tag.name === PLAINTEXT_TAG_NAME){
                    break;
                } else {
                    // '/' completes an element only in svg and math; `<a/>` is a start tag.
                    if (tag.name === name &&
                            !(tag.selfClosing && namespaces.namespaceOf(name) !== Namespace.html)){
                        openStarts.push(lessThan);
                    }
                    namespaces.startTag(tag, html, lessThan);
                }
            }
            openStarts.forEach(function(openStart){
                atomicElementEnds[openStart] = null;
            });
            return null;
        }

        return {
            endOfRawTextElement: endOfRawTextElement,
            endOfAtomicElement: endOfAtomicElement
        };
    }

    /**
     * Tokenizes a string of HTML with an already parsed atomic tag list, so that diff parses
     * the caller's list once for both documents.
     *
     * Text is read in units (see readTextUnit): a run of whitespace units is a whitespace token;
     * word units make a word; any other unit ends the word it is in, except right after
     * whitespace, where it starts one, as it always has. Comments are removed, except where
     * removing one would change the text around it:
     * - a comment inside a word stays in the word's string (joining the text would make
     *   '&<!--x-->copy;' read as '&copy;'); its key leaves the comment out;
     * - a comment right after a unit that joins (a literal '<' or '&', a reference without ';',
     *   see readTextUnit) stays in that token's string: removing it turned the text
     *   `<<!-- -->b>` into a b element;
     * - a comment after a word's last character is removed when the word ends at whitespace,
     *   markup or the end of the input, none of which can join with it.
     *
     * Whitespace inside pre and listing shows as written, so there a whitespace token is keyed by
     * its exact text (see createPreformattedWhitespaceToken). The newline HTML drops right after
     * a pre or listing start tag belongs to the start tag's token, so that it is always written
     * right after the tag, where the browser drops it again.
     *
     * @param {string} html The string to tokenize.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {Array.<Object>} The list of tokens, with a token of no text for each end tag
     *    HTML implies (see readStructure).
     */
    function tokenize(html, atomicTagNames){
        var tokens = [];
        var finder = createFinder(html);
        var elements = createElementReader(html, finder);
        var namespaces = new NamespaceStack();
        // The number of open pre and listing elements in HTML content.
        var preformattedDepth = 0;

        // The text token being read: a TextUnitKind (word or whitespace) or null, and where it
        // starts; the start of the comments that follow the word's last character, or -1; and
        // whether the last unit read joins (see readTextUnit).
        var textKind = null;
        var textStart = 0;
        var trailingCommentStart = -1;
        var lastUnitJoins = false;
        // Where the last text token ends if its last unit joins and nothing has been read since
        // but comments, else -1: a comment starting there is kept in that token.
        var joiningTextEnd = -1;

        /**
         * Creates a text token: in pre and listing a whitespace token keeps its whitespace.
         *
         * @param {string} string The token's text.
         * @param {boolean} isWhitespace Whether it is a whitespace token.
         *
         * @return {Object} The token.
         */
        function createTextToken(string, isWhitespace){
            return isWhitespace && preformattedDepth > 0 ?
                createPreformattedWhitespaceToken(string) : createToken(string);
        }

        /**
         * The context of a whole element starting here, for its key (see getKeyForToken).
         *
         * @return {Object} {namespaces, preformatted}.
         */
        function elementContext(){
            return {namespaces: namespaces.copy(), preformatted: preformattedDepth > 0};
        }

        /**
         * Ends the text token being read, if any, at `end`.
         *
         * @param {number} end The index just after the token's last character.
         */
        function endText(end){
            if (textKind !== null){
                var tokenEnd = trailingCommentStart === -1 ? end : trailingCommentStart;
                tokens.push(createTextToken(html.slice(textStart, tokenEnd),
                    textKind === TextUnitKind.whitespace));
                joiningTextEnd = lastUnitJoins && trailingCommentStart === -1 ? tokenEnd : -1;
            }
            textKind = null;
            trailingCommentStart = -1;
        }

        /**
         * Starts reading a text token.
         *
         * @param {string} kind TextUnitKind.word or TextUnitKind.whitespace.
         * @param {number} start The index of its first character.
         */
        function startText(kind, start){
            textKind = kind;
            textStart = start;
        }

        /**
         * Continues the word being read with the current unit, so that a comment before it is
         * inside the word.
         */
        function continueWord(){
            trailingCommentStart = -1;
        }

        var index = 0;
        while (index < html.length){
            var markupEnd = html[index] === '<' ? readMarkup(index) : -1;
            if (markupEnd !== -1){
                index = markupEnd;
                continue;
            }
            var unit = readTextUnit(html, index);
            var unitEnd = index + unit.length;
            var followsWhitespace = false;
            if (unit.kind === TextUnitKind.whitespace){
                if (textKind !== TextUnitKind.whitespace){
                    endText(index);
                    startText(TextUnitKind.whitespace, index);
                }
            } else if (textKind === TextUnitKind.whitespace){
                // Whatever follows whitespace starts a word, as it always has.
                endText(index);
                startText(TextUnitKind.word, index);
                followsWhitespace = true;
            } else if (textKind === null){
                startText(TextUnitKind.word, index);
            } else {
                continueWord();
            }
            lastUnitJoins = unit.joins;
            if (unit.kind === TextUnitKind.other && !followsWhitespace){
                endText(unitEnd);
            }
            index = unitEnd;
        }
        endText(html.length);
        return withImpliedEndTokens(tokens);

        /**
         * Reads the markup that starts at a '<' (see readMarkupAt), pushing its token. Comments
         * are removed or kept (see above), including one that runs to the end of the input,
         * which is always removed. A start tag of a raw text element takes its content and end
         * tag, and one of an atomic element its whole element. A construct the input ends
         * inside becomes one unterminated token to the end of the input, except a raw text
         * element, which the end of the input closes (see createClosedByEndOfInputToken).
         *
         * @param {number} start The index of the '<'.
         *
         * @return {number} The index after the markup, or -1 if it is text.
         */
        function readMarkup(start){
            var markup = readMarkupAt(html, start, namespaces.inForeignContent(), finder);
            if (!markup){
                return -1;
            }
            if (markup.kind === MarkupKind.comment){
                if (textKind === TextUnitKind.word){
                    if (trailingCommentStart === -1){
                        trailingCommentStart = start;
                    }
                    return markup.end;
                }
                endText(start);
                if (markup.complete && joiningTextEnd === start){
                    var joining = tokens.pop();
                    tokens.push(createTextToken(joining.string + html.slice(start, markup.end),
                        !!joining.preformatted));
                    joiningTextEnd = markup.end;
                }
                return markup.end;
            }
            endText(start);
            joiningTextEnd = -1;
            if (!markup.complete){
                tokens.push(createUnterminatedToken(html.slice(start)));
                return html.length;
            }
            var tag = markup.tag;
            if (!tag){
                tokens.push(createToken(html.slice(start, markup.end)));
                return markup.end;
            }
            var name = tag.name;
            var inHTMLContent = !namespaces.inForeignContent();
            if (tag.isEndTag){
                namespaces.endTag(name);
                if (inHTMLContent && PREFORMATTED_TAG_NAMES.has(name) && preformattedDepth > 0){
                    preformattedDepth--;
                }
                tokens.push(createToken(html.slice(start, tag.end)));
                return tag.end;
            }
            if (inHTMLContent && name === PLAINTEXT_TAG_NAME){
                tokens.push(createUnterminatedToken(html.slice(start)));
                return html.length;
            }
            if (inHTMLContent && RAW_TEXT_TAG_NAMES.has(name)){
                var rawText = elements.endOfRawTextElement(name, tag.end);
                if (rawText.complete){
                    tokens.push(createToken(html.slice(start, rawText.end), elementContext()));
                    return rawText.end;
                }
                if (!rawText.closable){
                    tokens.push(createUnterminatedToken(html.slice(start)));
                    return html.length;
                }
                tokens.push(createClosedByEndOfInputToken(html.slice(start, rawText.endTagStart),
                    name, elementContext()));
                if (rawText.endTagStart < html.length){
                    tokens.push(createUnterminatedToken(html.slice(rawText.endTagStart)));
                }
                return html.length;
            }
            // HTML ignores the '/' of a start tag outside svg and math: `<a/>` starts a link that
            // its `</a>` ends.
            var isComplete = tag.selfClosing && namespaces.namespaceOf(name) !== Namespace.html;
            if (atomicTagNames.has(name) && !isComplete){
                var element = elements.endOfAtomicElement(tag, start, namespaces);
                if (element){
                    tokens.push(createToken(html.slice(start, element.end), elementContext()));
                    return element.end;
                }
            }
            namespaces.startTag(tag, html, start);
            var end = tag.end;
            if (inHTMLContent && PREFORMATTED_TAG_NAMES.has(name)){
                preformattedDepth++;
                end += leadingNewlineLength(html, end);
            }
            tokens.push(createToken(html.slice(start, end)));
            return end;
        }
    }

    /**
     * The length of the newline at `index`, which HTML drops when it directly follows a pre,
     * listing or textarea start tag (a CR LF pair or a lone CR is one newline).
     *
     * @param {string} text The text.
     * @param {number} index The index after the start tag.
     *
     * @return {number} 2 for CR LF, 1 for LF or CR, else 0.
     */
    function leadingNewlineLength(text, index){
        if (text.startsWith('\r\n', index)){
            return 2;
        }
        return text[index] === '\n' || text[index] === '\r' ? 1 : 0;
    }

    /**
     * Parses the start tag at the beginning of a token into its name and attributes with
     * scanTag, the way an HTML parser reads them, so that every key reads an attribute from the
     * attribute itself: never from inside another attribute's value (title=" href=x"), never
     * from a longer name (data-src, data-href), and whatever the case of the names or the
     * quoting of the value.
     *
     * @param {string} token The token to inspect.
     *
     * @return {Object|null} null if the token does not begin with a start tag; otherwise
     *    {name, end, selfClosing, attributes}: the lower-case tag name, the index just after the
     *    start tag, whether it ends in a self-closing '/>' (see scanTag), and the attributes in
     *    document order, each {name, value, nameStart, nameEnd, removalStart, end} where name is
     *    lower-cased in ASCII, value is the raw value text ('' for a valueless attribute),
     *    [nameStart, nameEnd) spans the name as written, and [removalStart, end) spans the
     *    attribute with the whitespace before it.
     */
    function parseStartTag(token){
        if (token[0] !== '<' || !isASCIILetter(token.charAt(1))){
            return null;
        }
        var scanned = [];
        var tag = scanTag(token, 0, scanned);
        var attributes = scanned.map(function(attribute){
            return {
                name: asciiLowerCase(token.slice(attribute.nameStart, attribute.nameEnd)),
                value: attribute.valueStart === -1 ? '' :
                    token.slice(attribute.valueStart, attribute.valueEnd),
                nameStart: attribute.nameStart,
                nameEnd: attribute.nameEnd,
                removalStart: attribute.removalStart,
                end: attribute.end
            };
        });
        return {name: tag.name, end: tag.end, selfClosing: tag.selfClosing, attributes: attributes};
    }

    /**
     * Finds an attribute of a parsed start tag. HTML keeps the first of two same-named
     * attributes and ignores the rest, so this does too.
     *
     * @param {Object} startTag A start tag from parseStartTag.
     * @param {string} name The lower-case attribute name.
     *
     * @return {Object|null} The attribute, or null if the tag does not have it, so that callers
     *    can tell an absent attribute from an empty one.
     */
    function findAttribute(startTag, name){
        for (var i = 0; i < startTag.attributes.length; i++){
            if (startTag.attributes[i].name === name){
                return startTag.attributes[i];
            }
        }
        return null;
    }

    /**
     * Reads the value of an attribute of a parsed start tag as the browser does, with its
     * character references decoded by HTML's rules for attribute values, so that src="a&amp;b"
     * and src="a&#38;b" are one address, while '&ampx' stays as written.
     *
     * @param {Object} startTag A start tag from parseStartTag.
     * @param {string} name The lower-case attribute name.
     *
     * @return {string|null} The decoded value ('' for a valueless attribute), or null if the
     *    tag does not have the attribute.
     */
    function attributeValue(startTag, name){
        var attribute = findAttribute(startTag, name);
        return attribute ? entities.decodeHTMLAttribute(attribute.value) : null;
    }

    /**
     * Finds the end tag that closes a whole-element token, the kind only atomic and raw text
     * elements produce: the element's end, found by the same scans the tokenizer uses, is the
     * end of the token. A lone start tag is not a whole element, even one whose unquoted value
     * ends in '</name>', and neither is an element whose end tag is not the token's end.
     *
     * @param {string} token The token to inspect.
     * @param {Object} startTag The token's start tag from parseStartTag.
     * @param {NamespaceStack|null} namespaces The namespaces where the token starts, or null for
     *    HTML content at the top.
     *
     * @return {number} The index of the end tag's '<', or -1 if the token is not a whole element.
     */
    function endTagStartOfWholeElement(token, startTag, namespaces){
        var inHTMLContent = !namespaces || !namespaces.inForeignContent();
        if (startTag.end >= token.length ||
                (inHTMLContent && startTag.name === PLAINTEXT_TAG_NAME)){
            return -1;
        }
        var elements = createElementReader(token, createFinder(token));
        if (inHTMLContent && RAW_TEXT_TAG_NAMES.has(startTag.name)){
            var rawText = elements.endOfRawTextElement(startTag.name, startTag.end);
            return rawText.complete && rawText.end === token.length ? rawText.endTagStart : -1;
        }
        var element = elements.endOfAtomicElement(startTag, 0, namespaces);
        return element && element.end === token.length ? element.endTagStart : -1;
    }

    /**
     * Escapes the characters that make decoded text read as markup or as a reference.
     *
     * @param {string} text Decoded text.
     *
     * @return {string} The text with '&', '<' and '>' escaped.
     */
    function escapeText(text){
        return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    /**
     * Writes text in one canonical spelling: character references decoded by HTML's rules for
     * text (the full named table, legacy names without ';', numeric references with HTML's
     * remapping of 0x80-0x9F), then only '&', '<' and '>' escaped. Decoded text could otherwise
     * look like markup ('&lt;b&gt;' would read as '<b>').
     *
     * @param {string} text Text between tags.
     *
     * @return {string} The canonical text.
     */
    function canonicalText(text){
        return text.indexOf('&') === -1 ? escapeText(text) : escapeText(entities.decodeHTML(text));
    }

    /**
     * The key of a text token: its text in canonical spelling, without the comments inside it
     * (a word keeps the comments inside it in its string, see tokenize), whitespace collapsed.
     * Each piece between comments is decoded on its own, since a character reference never
     * spans a comment in HTML: '&<!--x-->copy;' is the text '&copy;', not '©'.
     *
     * @param {string} text The token's string.
     *
     * @return {string} The key.
     */
    function textKey(text){
        return collapseWhitespace(textWithoutComments(text));
    }

    /**
     * A text token's text in canonical spelling (see canonicalText), without the comments
     * inside it, each piece between comments decoded on its own.
     *
     * @param {string} text The token's string.
     *
     * @return {string} The canonical text.
     */
    function textWithoutComments(text){
        if (!/[&<>]/.test(text)){
            return text;
        }
        var finder = createFinder(text);
        var pieces = [];
        var position = 0;
        var commentStart = text.indexOf('<!--');
        while (commentStart !== -1){
            var commentEnd = endOfComment(text, commentStart, finder);
            pieces.push(canonicalText(text.slice(position, commentStart)));
            position = commentEnd === -1 ? text.length : commentEnd;
            commentStart = text.indexOf('<!--', position);
        }
        pieces.push(canonicalText(text.slice(position)));
        return pieces.join('');
    }

    /**
     * Collapses each run of HTML whitespace (space, tab, line feed, form feed, carriage return)
     * to one space, so that keys ignore how content is wrapped. Only these collapse when shown;
     * a non-breaking space or another Unicode space keeps its width and stops line breaks, so
     * it stays in the key: `A B` and `A&nbsp;B` are different text.
     *
     * @param {string} text The text to collapse.
     *
     * @return {string} The collapsed text.
     */
    function collapseWhitespace(text){
        return text.replace(/[ \t\n\f\r]+/g, ' ');
    }

    /**
     * Creates a key that should be used to match tokens. This is useful, for example, if we want
     * to consider two open tag tokens as equal, even if they don't have the same attributes. We
     * use a key instead of overwriting the token because we may want to render the original string
     * without losing the attributes.
     *
     * @param {string} token The token to create the key for.
     * @param {Object} [context] For a whole element, where it starts: {namespaces (a
     *    NamespaceStack), preformatted (inside pre or listing)}. Without it, HTML content at the
     *    top. In svg an atomic element's `<style>` child holds markup, and inside pre a link's
     *    whitespace counts.
     *
     * @return {string} The identifying key that should be used to match before and after tokens.
     */
    function getKeyForToken(token, context){
        // A CDATA section is one token, compared like an atomic element.
        if (token.startsWith('<![CDATA[')){
            return collapseWhitespace(token);
        }

        var startTag = parseStartTag(token);
        if (startTag){
            var elementKey = keyForElement(token, startTag, context || null);
            if (elementKey !== null){
                return elementKey;
            }
        }

        // Any other tag is compared by its name, as the tag state machine reads it: a name with
        // U+1680 in it, or `<div/>`, broke a separate regular expression.
        if (startsTag(token, 0)){
            var tag = scanTag(token, 0, null);
            return (tag.isEndTag ? '</' : '<') + tag.name + '>';
        }
        // Other markup (doctype, bogus comments): by the word after '<!', '<?' or '</'.
        if (token[0] === '<' && /[\/!?]/.test(token.charAt(1))){
            var markupName = /^<([^\s>]+)[\s>]/.exec(token);
            if (markupName){
                return '<' + asciiLowerCase(markupName[1]) + '>';
            }
        }

        // Otherwise, the token is text.
        return textKey(token);
    }

    /**
     * The key of a token that begins with a start tag, by the rules for its element. Values go
     * into keys through JSON.stringify, so a quote in a value cannot make two keys collide.
     *
     * @param {string} token The token to create the key for.
     * @param {Object} startTag The token's start tag from parseStartTag.
     * @param {Object|null} context Where the token starts, see getKeyForToken.
     *
     * @return {string|null} The key, or null if the token is a start tag compared by its tag
     *    name alone.
     */
    function keyForElement(token, startTag, context){
        var outerNamespaces = context ? context.namespaces : null;
        var endTagStart = endTagStartOfWholeElement(token, startTag, outerNamespaces);
        // The element's content when the token is a whole element, else null.
        var content = endTagStart === -1 ? null : token.slice(startTag.end, endTagStart);
        // How to read the content: the namespaces inside the element, whether its whitespace
        // shows, and whether HTML drops a newline right after its start tag.
        var contentContext = null;
        if (content !== null){
            var innerNamespaces = outerNamespaces ? outerNamespaces.copy() : new NamespaceStack();
            innerNamespaces.startTag(startTag, token, 0);
            var isPreformatted = PREFORMATTED_TAG_NAMES.has(startTag.name);
            contentContext = {
                namespaces: innerNamespaces,
                preformatted: isPreformatted || !!(context && context.preformatted),
                dropsLeadingNewline: isPreformatted
            };
        }
        var address;
        switch (startTag.name){
        case 'img':
            // An image is its address.
            address = attributeValue(startTag, 'src');
            return address === null ? null : '<img src=' + JSON.stringify(address) + '>';
        case 'a':
            if (content !== null){
                return linkKey(startTag, content, contentContext);
            }
            // A link start tag on its own (when 'a' is not an atomic tag): its address.
            address = attributeValue(startTag, 'href');
            return address === null ? null : '<a href=' + JSON.stringify(address) + '></a>';
        case 'object':
            address = attributeValue(startTag, 'data');
            if (address !== null){
                // The fallback content counts: it is what shows when the object cannot.
                return '<object src=' + JSON.stringify(address) + '>' +
                    (content === null ? '' : contentKey(content, contentContext)) + '</object>';
            }
            break;
        case 'iframe':
            if (content !== null){
                return iframeKey(startTag, content);
            }
            address = attributeValue(startTag, 'src');
            if (address !== null){
                return '<iframe src=' + JSON.stringify(address) + '></iframe>';
            }
            break;
        case 'svg':
        case 'math':
        case 'video':
            // The entire token is compared except the data-uuid, which differs on every render.
            var uuid = findAttribute(startTag, 'data-uuid');
            return uuid ? token.slice(0, uuid.removalStart) + token.slice(uuid.end) : token;
        }
        if (content === null){
            return null;
        }
        // Any other whole element (raw text, atomic) is compared by its content, so that a change
        // inside a script, style, head or caller-listed element shows. Its tags count as written.
        var startTagText = token.slice(0, startTag.end);
        var endTagText = token.slice(endTagStart);
        if (RAW_TEXT_TAG_NAMES.has(startTag.name) &&
                !(outerNamespaces && outerNamespaces.inForeignContent())){
            return startTagText + rawTextKey(startTag.name, content) + endTagText;
        }
        return startTagText + contentKey(content, contentContext) + endTagText;
    }

    /**
     * The key of a whole link: whether it has an href and what it is, and its content (see
     * contentKey). A link whose text changed is a changed link even when its address didn't;
     * other attributes (name, class, target) don't count.
     *
     * @param {Object} startTag The link's start tag from parseStartTag.
     * @param {string} content The markup between the link's start and end tags.
     * @param {Object} contentContext How to read the content, see contentKey.
     *
     * @return {string} The key.
     */
    function linkKey(startTag, content, contentContext){
        var address = attributeValue(startTag, 'href');
        var opening = address === null ? '<a>' : '<a href=' + JSON.stringify(address) + '>';
        return opening + contentKey(content, contentContext) + '</a>';
    }

    /**
     * The key of a whole iframe: its address and its srcdoc, each by presence and decoded value
     * (srcdoc is the document the iframe shows, and overrides src), and its content. Other
     * attributes (size, title) don't count.
     *
     * @param {Object} startTag The iframe's start tag from parseStartTag.
     * @param {string} content The text between the iframe's start and end tags.
     *
     * @return {string} The key.
     */
    function iframeKey(startTag, content){
        var address = attributeValue(startTag, 'src');
        var sourceDocument = attributeValue(startTag, 'srcdoc');
        return '<iframe' + (address === null ? '' : ' src=' + JSON.stringify(address)) +
            (sourceDocument === null ? '' : ' srcdoc=' + JSON.stringify(sourceDocument)) + '>' +
            rawTextKey('iframe', content) + '</iframe>';
    }

    /**
     * Elements whose markup content keeps its whitespace when shown, and after whose start tag
     * HTML drops one newline.
     */
    var PREFORMATTED_TAG_NAMES = new Set(['pre', 'listing']);

    /**
     * Raw text elements whose whitespace counts: a textarea's value, the source of a script or
     * a style sheet (whitespace inside a string or a selector changes it), and xmp, shown
     * preformatted. A title is not here: the browser strips and collapses its whitespace when it
     * shows it; nor are iframe, noembed, noframes and noscript, whose text is not shown as such.
     */
    var WHITESPACE_SENSITIVE_RAW_TEXT_TAG_NAMES = new Set(['script', 'style', 'textarea', 'xmp']);

    /**
     * The escapable raw text elements: their text has character references, unlike script or
     * style source.
     */
    var ESCAPABLE_RAW_TEXT_TAG_NAMES = new Set(['textarea', 'title']);

    /**
     * Removes the one newline HTML drops right after the start tag of a textarea, pre or
     * listing, so that `<textarea>\nA</textarea>` and `<textarea>A</textarea>` compare equal.
     *
     * @param {string} text The element's text.
     *
     * @return {string} The text without a leading newline.
     */
    function withoutLeadingNewline(text){
        return text.slice(leadingNewlineLength(text, 0));
    }

    /**
     * The key of the content of a raw text element: raw where whitespace counts (see
     * WHITESPACE_SENSITIVE_RAW_TEXT_TAG_NAMES), else with whitespace collapsed; character
     * references decoded in escapable raw text.
     *
     * @param {string} name The lower-case element name.
     * @param {string} content The text between the start and end tags.
     *
     * @return {string} The key of the content.
     */
    function rawTextKey(name, content){
        var text = ESCAPABLE_RAW_TEXT_TAG_NAMES.has(name) ? canonicalText(content) : content;
        if (name === 'textarea'){
            text = withoutLeadingNewline(text);
        }
        return WHITESPACE_SENSITIVE_RAW_TEXT_TAG_NAMES.has(name) ? text : collapseWhitespace(text);
    }

    /**
     * The canonical form of an element's markup content, for the keys of whole elements (links,
     * object fallback content, head, caller-listed atomic elements). Markup is found the way the
     * tokenizer finds it, so a '<' that cannot start a tag is text.
     *
     * - Text is in its canonical spelling (see canonicalText), with each run of whitespace
     *   collapsed to one space, not trimmed: `pre<a> fix</a>` and `pre<a>fix</a>` show
     *   different text. Inside pre and listing whitespace counts and is kept.
     * - Tags (and CDATA sections, bogus comments) count as written, whitespace and all: a
     *   changed `alt="one  two"` inside a link is a changed link.
     * - Comments are ignored.
     * - A raw text child (a script in a link) counts by its tags and rawTextKey.
     *
     * @param {string} content The markup between an element's start and end tags.
     * @param {Object} contentContext {namespaces (a NamespaceStack inside the element),
     *    preformatted (its whitespace shows: it is, or is inside, a pre or listing),
     *    dropsLeadingNewline (it is a pre or listing)}.
     *
     * @return {string} The canonical content.
     */
    function contentKey(content, contentContext){
        var finder = createFinder(content);
        var elements = createElementReader(content, finder);
        var parts = [];
        // The canonical text pieces read since the last tag; comments only separate them.
        var textPieces = [];
        var preformattedDepth = contentContext.preformatted ? 1 : 0;
        var dropsNewline = contentContext.dropsLeadingNewline;
        var namespaces = contentContext.namespaces.copy();

        function endText(){
            var text = textPieces.join('');
            textPieces = [];
            if (preformattedDepth > 0){
                parts.push((dropsNewline ? withoutLeadingNewline(text) : text)
                    .replace(/\r\n?/g, '\n'));
            } else {
                parts.push(collapseWhitespace(text));
            }
            dropsNewline = false;
        }

        var textStart = 0;
        var lessThan = content.indexOf('<');
        while (lessThan !== -1){
            var inHTMLContent = !namespaces.inForeignContent();
            var markup = readMarkupAt(content, lessThan, !inHTMLContent, finder);
            if (!markup){
                lessThan = content.indexOf('<', lessThan + 1);
                continue;
            }
            textPieces.push(canonicalText(content.slice(textStart, lessThan)));
            var markupEnd = markup.end;
            var tag = markup.tag;
            if (markup.kind !== MarkupKind.comment){
                endText();
            }
            if (tag && tag.complete && !tag.isEndTag && inHTMLContent &&
                    RAW_TEXT_TAG_NAMES.has(tag.name)){
                var rawText = elements.endOfRawTextElement(tag.name, tag.end);
                markupEnd = rawText.end;
                parts.push(content.slice(lessThan, tag.end),
                    rawTextKey(tag.name, content.slice(tag.end, rawText.endTagStart)),
                    content.slice(rawText.endTagStart, markupEnd));
            } else if (tag && tag.complete && !tag.isEndTag && inHTMLContent &&
                    tag.name === PLAINTEXT_TAG_NAME){
                markupEnd = content.length;
                parts.push(content.slice(lessThan));
            } else if (markup.kind !== MarkupKind.comment){
                parts.push(content.slice(lessThan, markupEnd));
                if (tag && inHTMLContent && PREFORMATTED_TAG_NAMES.has(tag.name)){
                    if (!tag.isEndTag){
                        preformattedDepth++;
                        dropsNewline = true;
                    } else if (preformattedDepth > 0){
                        preformattedDepth--;
                    }
                }
                if (tag && tag.complete){
                    if (tag.isEndTag){
                        namespaces.endTag(tag.name);
                    } else {
                        namespaces.startTag(tag, content, lessThan);
                    }
                }
            }
            textStart = markupEnd;
            lessThan = content.indexOf('<', markupEnd);
        }
        textPieces.push(canonicalText(content.slice(textStart)));
        endText();
        return parts.join('');
    }

    /**
     * Creates a map from token key to an array of indices of locations of the matching token in
     * the list of all tokens.
     *
     * @param {Array.<string>} tokens The list of tokens to be mapped.
     *
     * @return {Object} A mapping that can be used to search for tokens.
     */
    function createMap(tokens){
        return tokens.reduce(function(map, token, index){
            if (map[token.key]){
                map[token.key].push(index);
            } else {
                map[token.key] = [index];
            }
            return map;
        }, Object.create(null));
    }

    /**
     * Puts the matches found by findMatchingBlocks in document order and joins matches that
     * touch in both documents. Each match is found in its own segment, and the segments left and
     * right of a match are disjoint from it in both documents, so matches never cross and
     * sorting by position in the before document orders them in both documents. Sorting once
     * replaces inserting each match into an unbalanced search tree, which walked a chain as long
     * as the matches found so far (quadratic time). Matches touch when an unchanged run was found
     * in pieces (an anchor and the equal prefix of the range after it); one run is one match, so
     * the operations do not depend on how the run was found.
     *
     * @param {Array.<Match>} matches The matches, in the order they were found.
     *
     * @return {Array.<Match>} The matches, ordered by position, none touching another in both
     *    documents.
     * @throws {Error} If two matches overlap or cross, which only a defect in the matching can
     *    cause.
     */
    function sortedMatches(matches){
        var sorted = matches.slice().sort(function(m1, m2){
            return m1.startInBefore - m2.startInBefore;
        });
        var joined = [];
        for (var index = 0; index < sorted.length; index++){
            var current = sorted[index];
            var previous = joined[joined.length - 1];
            if (previous && (current.startInBefore <= previous.endInBefore ||
                    current.startInAfter <= previous.endInAfter)){
                throw new Error('Matches overlap or cross: [' + previous.startInBefore + ', ' +
                    previous.startInAfter + ', ' + previous.length + '] and [' +
                    current.startInBefore + ', ' + current.startInAfter + ', ' +
                    current.length + ']');
            }
            if (previous && current.startInBefore === previous.endInBefore + 1 &&
                    current.startInAfter === previous.endInAfter + 1){
                joined[joined.length - 1] = new Match(previous.startInBefore,
                    previous.startInAfter, previous.length + current.length);
            } else {
                joined.push(current);
            }
        }
        return joined;
    }

    /**
     * Finds the first position in an ascending list of indexes that is at least the given index.
     * Locations of a token are kept for the whole after list, so a segment selects its own by
     * binary search instead of building a map of its range.
     *
     * @param {Array.<number>} indexes Ascending token indexes.
     * @param {number} index The smallest index wanted.
     *
     * @return {number} The position in indexes of the first index not below index, or
     *    indexes.length if there is none.
     */
    function firstPositionAtOrAfter(indexes, index){
        var low = 0;
        var high = indexes.length;
        while (low < high){
            var middle = (low + high) >>> 1;
            if (indexes[middle] < index){
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        return low;
    }

    /**
     * The fewest after tokens for which popular keys apply, as in difflib's autojunk rule.
     */
    var POPULAR_KEYS_MINIMUM_TOKENS = 200;

    /**
     * Finds the keys that are too common in the after document to start a match, by Python
     * difflib's "autojunk" rule (SequenceMatcher.__chain_b): in a list of at least 200 tokens, a
     * key occurring more than floor(n / 100) + 1 times is popular. Each start candidate is tried
     * at every after position of its key, so a key that recurs in every paragraph made the
     * search cubic; popular tokens still join matches by extension. The keys are found once for
     * the whole document, as difflib does; startMapInEffect lifts them in short ranges.
     *
     * @param {Array.<Token>} afterTokens All tokens of the after document.
     * @param {Object} afterMap The map of afterTokens from createMap.
     *
     * @return {Set.<string>} The popular keys; empty for fewer than 200 tokens.
     */
    function findPopularKeys(afterTokens, afterMap){
        var popularKeys = new Set();
        if (afterTokens.length < POPULAR_KEYS_MINIMUM_TOKENS){
            return popularKeys;
        }
        var limit = Math.floor(afterTokens.length / 100) + 1;
        Object.keys(afterMap).forEach(function(key){
            if (afterMap[key].length > limit){
                popularKeys.add(key);
            }
        });
        return popularKeys;
    }

    /**
     * Makes a map of the after positions where a match may start: the after map without the
     * whitespace key and the given keys. Like difflib's b2j, which drops popular elements, one
     * lookup then both finds the start candidates and rejects the tokens that may not start a
     * match; a separate test per token made the matching loop markedly slower.
     *
     * @param {Object} afterMap The map of all after tokens from createMap.
     * @param {Set.<string>} excludedKeys Keys that may not start a match besides whitespace.
     *
     * @return {Object} Key to ascending after positions, for the keys that may start a match.
     */
    function createStartMap(afterMap, excludedKeys){
        var startMap = Object.create(null);
        Object.keys(afterMap).forEach(function(key){
            if (!isWhitespaceKey(key) && !excludedKeys.has(key)){
                startMap[key] = afterMap[key];
            }
        });
        return startMap;
    }

    /**
     * The start map that applies in a segment. Popular keys may start a match in a segment
     * whose after range is shorter than difflib's 200-token floor: the range bounds the cost,
     * and otherwise a popular token left alone between changes (the end tags after the last
     * change of a document) could never match, so its element's tags would be shown on both
     * sides.
     *
     * @param {Segment} segment The segment being searched.
     *
     * @return {Object} Key to ascending after positions, for the keys that may start a match.
     */
    function startMapInEffect(segment){
        return segment.afterEnd - segment.afterStart < POPULAR_KEYS_MINIMUM_TOKENS ?
            segment.shortRangeStartMap : segment.startMap;
    }

    /**
     * Finds and returns the best match between the before and after ranges of the segment
     * provided.
     *
     * @param {Segment} segment The segment in which to look for a match.
     * @param {Object=} startMap The keys that may start a match, with their after positions;
     *    startMapInEffect(segment) when omitted. findMatchingBlocks passes the map without
     *    popular keys removed when a large range has no match otherwise.
     * @param {boolean=} budgeted Whether each start candidate tried is charged to the
     *    segment's work budget (see WORK_BUDGET_PER_TOKEN). When the budget runs out the
     *    search stops, segment.work.exhausted is set and nothing is returned.
     *
     * @return {Match} The best match.
     */
    function findBestMatch(segment, startMap, budgeted){
        var beforeTokens = segment.beforeTokens;
        startMap = startMap || startMapInEffect(segment);
        var bestMatch = null;
        var work = segment.work;

        // Iterate through the entire before range to find the best match.
        for (var beforeIndex = segment.beforeStart; beforeIndex < segment.beforeEnd;
                beforeIndex++){
            // If the current best match is longer than the remaining tokens, we can bail because we
            // won't find a better match.
            var remainingTokens = segment.beforeEnd - beforeIndex;
            if (bestMatch && remainingTokens < bestMatch.length){
                break;
            }

            // A token that is not in the after document, or may not start a match there
            // (whitespace, popular tokens), is skipped; getFullMatch extends a match backwards
            // over the latter instead. Whitespace, about half of all tokens, is tested first
            // because a comparison is much cheaper than a lookup.
            var beforeKey = beforeTokens[beforeIndex].key;
            if (beforeKey === ' '){
                continue;
            }
            var afterTokenLocations = startMap[beforeKey];
            if(!afterTokenLocations){
                continue;
            }

            // For each instance of the current token in the after range, let's see how big of a
            // match we can build.
            for (var position = firstPositionAtOrAfter(afterTokenLocations, segment.afterStart);
                    position < afterTokenLocations.length &&
                    afterTokenLocations[position] < segment.afterEnd;
                    position++){
                if (budgeted){
                    work.used++;
                    if (work.used > work.limit){
                        work.exhausted = true;
                        return null;
                    }
                }
                // getFullMatch will see how far the current token match will go in both
                // beforeTokens and afterTokens.
                var bestMatchLength = bestMatch ? bestMatch.length : 0;
                var match = getFullMatch(segment, beforeIndex, afterTokenLocations[position],
                        bestMatchLength, startMap);

                // If we got a new best match, we'll save it aside.
                if (match && match.length > bestMatchLength){
                    bestMatch = match;
                }
            }
        }

        return bestMatch;
    }

    /**
     * Takes the start of a match, and expands it in the before and after ranges of the
     * current segment as far as it can go.
     *
     * @param {Segment} segment The segment object to search within when expanding the match.
     * @param {number} beforeStart The index within beforeTokens to start looking.
     * @param {number} afterStart The index within afterTokens to start looking.
     * @param {number} minLength The minimum length match that must be found.
     * @param {Object} startMap The segment's start map (startMapInEffect), passed in because
     *    this function runs for every start candidate.
     *
     * @return {Match} The full match.
     */
    function getFullMatch(segment, beforeStart, afterStart, minLength, startMap){
        var beforeTokens = segment.beforeTokens;
        var afterTokens = segment.afterTokens;

        // If we already have a match that goes to the end of the document, no need to keep looking.
        var minBeforeIndex = beforeStart + minLength;
        var minAfterIndex = afterStart + minLength;
        if(minBeforeIndex >= segment.beforeEnd || minAfterIndex >= segment.afterEnd){
            return;
        }

        // If a minLength was provided, we can do a quick check to see if the tokens after that
        // length match. If not, we won't be beating the previous best match, and we can bail out
        // early.
        if (minLength){
            var nextBeforeWord = beforeTokens[minBeforeIndex].key;
            var nextAfterWord = afterTokens[minAfterIndex].key;
            if (nextBeforeWord !== nextAfterWord){
                return;
            }
        }

        // Extend the current match as far foward as it can go, without overflowing the before or
        // after range.
        var searching = true;
        var currentLength = 1;
        var beforeIndex = beforeStart + currentLength;
        var afterIndex = afterStart + currentLength;

        while (searching && beforeIndex < segment.beforeEnd && afterIndex < segment.afterEnd){
            var beforeWord = beforeTokens[beforeIndex].key;
            var afterWord = afterTokens[afterIndex].key;
            if (beforeWord === afterWord){
                currentLength++;
                beforeIndex = beforeStart + currentLength;
                afterIndex = afterStart + currentLength;
            } else {
                searching = false;
            }
        }

        // Tokens that cannot start a match (whitespace, popular tokens) were skipped as starts, so
        // equal ones just before the match belong to it, as in difflib's find_longest_match. Any
        // equal token that can start a match was already tried as the start of a longer match.
        while (beforeStart > segment.beforeStart && afterStart > segment.afterStart){
            var previousKey = beforeTokens[beforeStart - 1].key;
            // Whitespace first: a comparison is much cheaper than the lookup.
            if (previousKey !== afterTokens[afterStart - 1].key ||
                    (previousKey !== ' ' && startMap[previousKey])){
                break;
            }
            beforeStart--;
            afterStart--;
            currentLength++;
        }

        return new Match(beforeStart, afterStart, currentLength);
    }

    /**
     * Creates a segment: the area of the before and after documents that findBestMatch and its
     * helper functions search. A segment runs from the given indexes to the ends of the token
     * lists; findMatchingBlocks narrows it with subsegment.
     *
     * @param {Array.<Token>} beforeTokens All tokens of the before document.
     * @param {Array.<Token>} afterTokens All tokens of the after document.
     * @param {number} beforeIndex The index within the before document where this segment begins.
     * @param {number} afterIndex The index within the after document where this segment begins.
     *
     * @return {Segment} The segment object.
     */
    function createSegment(beforeTokens, afterTokens, beforeIndex, afterIndex){
        var afterMap = createMap(afterTokens);
        return {
            beforeTokens: beforeTokens,
            afterTokens: afterTokens,
            startMap: createStartMap(afterMap, findPopularKeys(afterTokens, afterMap)),
            shortRangeStartMap: createStartMap(afterMap, new Set()),
            keyNumbers: numberKeys(beforeTokens, afterTokens),
            work: {
                used: 0,
                limit: WORK_BUDGET_PER_TOKEN * (beforeTokens.length + afterTokens.length),
                exhausted: false
            },
            beforeStart: beforeIndex,
            beforeEnd: beforeTokens.length,
            afterStart: afterIndex,
            afterEnd: afterTokens.length
        };
    }

    /**
     * Creates a segment for part of another segment. It is index ranges over the same token
     * lists and the same start maps of the whole after list, so that a subsegment costs constant
     * memory: copying the token slices and mapping them for every segment kept memory and time
     * growing with the square of the input.
     *
     * @param {Segment} segment The segment to narrow.
     * @param {number} beforeStart The first index in the before range.
     * @param {number} beforeEnd The index just past the before range.
     * @param {number} afterStart The first index in the after range.
     * @param {number} afterEnd The index just past the after range.
     *
     * @return {Segment} The narrowed segment.
     */
    function subsegment(segment, beforeStart, beforeEnd, afterStart, afterEnd){
        return {
            beforeTokens: segment.beforeTokens,
            afterTokens: segment.afterTokens,
            startMap: segment.startMap,
            shortRangeStartMap: segment.shortRangeStartMap,
            keyNumbers: segment.keyNumbers,
            work: segment.work,
            beforeStart: beforeStart,
            beforeEnd: beforeEnd,
            afterStart: afterStart,
            afterEnd: afterEnd
        };
    }

    /**
     * Ranges with at least this many tokens on either side are split at anchors (findAnchors)
     * before findBestMatch searches them. findBestMatch rescans its whole range for every match
     * it finds, so its time grows with the square of the range; held below this size, each range
     * costs a bounded amount and the ranges together cost time linear in the input. Smaller
     * ranges keep the longest-match search, which, unlike anchors, prefers long unchanged runs
     * over single unique tokens; most edits of typical documents fall into ranges this small,
     * so their matching is the same as before anchors existed. See row 8C.2 of the plan for the
     * measurements behind the value.
     */
    var ANCHORED_RANGE_MINIMUM_TOKENS = 1000;

    /**
     * The work budget of the searches whose time grows with the square of their range, in
     * units per token of the two documents together: findBestMatch in ranges of
     * ANCHORED_RANGE_MINIMUM_TOKENS or more that have no anchors, findBestMatch's second search
     * with popular tokens allowed to start (in a range of any size), each counted per start
     * candidate tried, and anchor searches that find no good anchors (findAnchors). Ranges with
     * no token and no run of tokens unique in both sides (one word repeated with scattered
     * edits, text of two words) made these searches cost seconds: 2,000 repeated words with 40
     * edits took 7 s, 4,000 took 66 s, and 200 blocks of 480 repeated words, each block below
     * ANCHORED_RANGE_MINIMUM_TOKENS, took 10 s. Once the budget is spent, large ranges without
     * anchors and the second searches are skipped: such a range becomes one change, which
     * balanceOperations makes balanced like any other, as all of them were before row 8C.1.
     * The real-data checks of row 8C.2 used at most 46 units per token (a heavily rewritten
     * page of the Human Interface Guidelines), and typical documents almost none.
     */
    var WORK_BUDGET_PER_TOKEN = 64;

    /**
     * Counts the tokens at the start of a segment that are equal in both documents.
     *
     * @param {Segment} segment The segment.
     *
     * @return {number} The length of the equal prefix.
     */
    function equalPrefixLength(segment){
        var length = 0;
        var limit = Math.min(segment.beforeEnd - segment.beforeStart,
            segment.afterEnd - segment.afterStart);
        while (length < limit && segment.beforeTokens[segment.beforeStart + length].key ===
                segment.afterTokens[segment.afterStart + length].key){
            length++;
        }
        return length;
    }

    /**
     * Counts the tokens at the end of a segment that are equal in both documents, not counting
     * tokens of the equal prefix.
     *
     * @param {Segment} segment The segment.
     * @param {number} prefixLength The length of the segment's equal prefix.
     *
     * @return {number} The length of the equal suffix.
     */
    function equalSuffixLength(segment, prefixLength){
        var length = 0;
        var limit = Math.min(segment.beforeEnd - segment.beforeStart,
            segment.afterEnd - segment.afterStart) - prefixLength;
        while (length < limit && segment.beforeTokens[segment.beforeEnd - 1 - length].key ===
                segment.afterTokens[segment.afterEnd - 1 - length].key){
            length++;
        }
        return length;
    }

    /**
     * The kinds of anchor findAnchors tries in turn, each a run length in tokens and the most
     * times its key may occur in each side. First single tokens unique in both sides, as patience
     * diff does. Then longer runs, for ranges in which no token is unique (text from a small
     * vocabulary, such as filler text or a table of Yes/No cells, where every word recurs
     * hundreds of times but a run of a few words seldom does). Last, runs that occur equally
     * often, at most 8 times, in both sides, paired in order (the first occurrence in one side
     * with the first in the other, and so on): a document whose paragraphs are repeated, such as
     * boilerplate, has no unique run at all. Each try costs time linear in the range times the
     * run length.
     */
    var ANCHOR_KINDS = [
        {runLength: 1, occurrences: 1},
        {runLength: 4, occurrences: 1},
        {runLength: 16, occurrences: 1},
        {runLength: 16, occurrences: 8}
    ];

    /**
     * Whether a run of tokens may serve as an anchor: it does not start with whitespace (which
     * carries no content; the matcher never starts a match on it) and holds no end tag that HTML
     * implies (a zero-width token the tokenizer adds; it shares its key with the written end
     * tag, and anchoring on it would tie a document's structure to where it omits end tags).
     *
     * @param {Array.<Token>} tokens The token list.
     * @param {number} start The index of the run's first token.
     * @param {number} runLength The number of tokens in the run.
     *
     * @return {boolean} Whether the run may anchor.
     */
    function mayAnchor(tokens, start, runLength){
        if (isWhitespaceKey(tokens[start].key)){
            return false;
        }
        for (var index = start; index < start + runLength; index++){
            if (tokens[index].implied){
                return false;
            }
        }
        return true;
    }

    /**
     * Numbers the keys of both documents: equal keys get equal numbers. findAnchors hashes runs
     * of these numbers; joining the keys of every run into a string and mapping the strings
     * took most of the matching time of a 600 KB document.
     *
     * @param {Array.<Token>} beforeTokens All tokens of the before document.
     * @param {Array.<Token>} afterTokens All tokens of the after document.
     *
     * @return {{before: Int32Array, after: Int32Array}} The number of each token's key.
     */
    function numberKeys(beforeTokens, afterTokens){
        var numbers = new Map();
        function numbered(tokens){
            var result = new Int32Array(tokens.length);
            for (var index = 0; index < tokens.length; index++){
                var key = tokens[index].key;
                var number = numbers.get(key);
                if (number === undefined){
                    number = numbers.size;
                    numbers.set(key, number);
                }
                result[index] = number;
            }
            return result;
        }
        return {before: numbered(beforeTokens), after: numbered(afterTokens)};
    }

    /**
     * Hashes a run of key numbers to a number below 2^53 (two 32-bit multiplicative hashes, one
     * shortened to 21 bits). A single key is its own number. Different runs can share a hash;
     * findAnchorsOfKind compares the keys of every pair it keeps, so a collision can only lose
     * an anchor, never make a false one.
     *
     * @param {Int32Array} numbers The key numbers of a document.
     * @param {number} start The index of the run's first token.
     * @param {number} runLength The number of tokens in the run.
     *
     * @return {number} The run's hash.
     */
    function runHash(numbers, start, runLength){
        if (runLength === 1){
            return numbers[start];
        }
        var first = 0x811c9dc5;
        var second = 0x9747b28c;
        for (var index = start; index < start + runLength; index++){
            first = Math.imul(first ^ numbers[index], 0x01000193);
            second = Math.imul(second ^ numbers[index], 0x5bd1e995);
            second ^= second >>> 15;
        }
        return (first >>> 0) * 2097152 + (second >>> 11);
    }

    /**
     * Whether two runs of tokens have equal keys.
     *
     * @param {Segment} segment The segment, for the token lists.
     * @param {number} beforeStart The before run's first index.
     * @param {number} afterStart The after run's first index.
     * @param {number} runLength The number of tokens in each run.
     *
     * @return {boolean} Whether the runs are equal.
     */
    function runsEqual(segment, beforeStart, afterStart, runLength){
        for (var offset = 0; offset < runLength; offset++){
            if (segment.beforeTokens[beforeStart + offset].key !==
                    segment.afterTokens[afterStart + offset].key){
                return false;
            }
        }
        return true;
    }

    /**
     * Records, for each run hash in a range of tokens, the start indexes of its occurrences, or
     * null once it occurs more than the given number of times. Every run counts, including those
     * that may not anchor, so that a count is the true count.
     *
     * @param {Int32Array} numbers The key numbers of a document (numberKeys).
     * @param {number} start The first index of the range.
     * @param {number} end The index just past the range.
     * @param {number} runLength The number of tokens in a run.
     * @param {number} maximum The most occurrences recorded.
     *
     * @return {Map.<number, (number|Array.<number>|null)>} Run hash to the start index of its
     *    only occurrence, its ascending start indexes, or null.
     */
    function occurrencesUpTo(numbers, start, end, runLength, maximum){
        var occurrences = new Map();
        for (var index = start; index + runLength <= end; index++){
            var key = runHash(numbers, index, runLength);
            var indexes = occurrences.get(key);
            if (indexes === undefined){
                // Most runs occur once: an index alone until a second occurrence saves
                // allocating an array per run.
                occurrences.set(key, index);
            } else if (typeof indexes === 'number'){
                occurrences.set(key, maximum > 1 ? [indexes, index] : null);
            } else if (indexes !== null){
                if (indexes.length < maximum){
                    indexes.push(index);
                } else {
                    occurrences.set(key, null);
                }
            }
        }
        return occurrences;
    }

    /**
     * Extends anchors into matches: each anchor with the equal tokens around it, up to the
     * previous anchor's match and the range's ends. An anchor inside the previous one's match
     * adds nothing. The gaps between these matches are then searched like any range; a gap
     * holds no token the matches could take, so whitespace next to an anchor, which no match
     * may start on, is not left unmatched in a gap.
     *
     * @param {Segment} segment The segment.
     * @param {Array.<Array.<number>>} anchors The anchors, in document order.
     *
     * @return {Array.<Match>} The matches, in document order, disjoint.
     */
    function anchorMatches(segment, anchors){
        var beforeTokens = segment.beforeTokens;
        var afterTokens = segment.afterTokens;
        var matches = [];
        // The end of the previous match, in each document.
        var beforeLimit = segment.beforeStart;
        var afterLimit = segment.afterStart;
        for (var index = 0; index < anchors.length; index++){
            var beforeStart = anchors[index][0];
            var afterStart = anchors[index][1];
            if (beforeStart < beforeLimit || afterStart < afterLimit){
                continue;
            }
            while (beforeStart > beforeLimit && afterStart > afterLimit &&
                    beforeTokens[beforeStart - 1].key === afterTokens[afterStart - 1].key){
                beforeStart--;
                afterStart--;
            }
            var beforeEnd = anchors[index][0] + 1;
            var afterEnd = anchors[index][1] + 1;
            while (beforeEnd < segment.beforeEnd && afterEnd < segment.afterEnd &&
                    beforeTokens[beforeEnd].key === afterTokens[afterEnd].key){
                beforeEnd++;
                afterEnd++;
            }
            matches.push(new Match(beforeStart, afterStart, beforeEnd - beforeStart));
            beforeLimit = beforeEnd;
            afterLimit = afterEnd;
        }
        return matches;
    }

    /**
     * The share of a range's shorter side that anchors must make equal to be good enough (see
     * findAnchors and strongAnchorMatches). Coincidental anchors make almost nothing equal (in
     * a document whose paragraphs all occur twice, two rare words made a few tokens of 80,000
     * equal); true ones in a document with one paragraph in ten replaced make about half of it
     * equal even when few words are unique, as in long prose from a small vocabulary.
     */
    var GOOD_ANCHORED_SHARE = 0.25;

    /**
     * The number of tokens that anchors must make equal in a segment to be good enough.
     *
     * @param {Segment} segment The segment.
     *
     * @return {number} GOOD_ANCHORED_SHARE of the segment's shorter side.
     */
    function goodAnchoredLength(segment){
        return Math.min(segment.beforeEnd - segment.beforeStart,
            segment.afterEnd - segment.afterStart) * GOOD_ANCHORED_SHARE;
    }

    /**
     * The fewest tokens in an anchor's match for the anchor to count as strong (see
     * strongAnchorMatches): about eight words with the spaces between them.
     */
    var STRONG_ANCHOR_MINIMUM_TOKENS = 16;

    /**
     * Keeps only the strong anchor matches (STRONG_ANCHOR_MINIMUM_TOKENS or more tokens) when
     * they are good enough (goodAnchoredLength), and otherwise all of them. A token unique in
     * both sides can still be a coincidence: in an edited paragraph, the word "Creator" of a
     * deleted sentence was unique in the before range and the word "Creator" of a new sentence
     * in the after range, and anchoring them split the paragraph so that it was shown wholly
     * replaced. A short match is the sign of such an anchor; a true one usually sits in a long
     * unchanged run. Without the short anchors the gaps around an edit are larger, and a gap
     * below ANCHORED_RANGE_MINIMUM_TOKENS gets the longest-match search, which prefers long
     * runs. Where the long runs are too few (one change every few words, as in a list of
     * changed values), all anchors are kept, so the gaps stay small.
     *
     * @param {Segment} segment The segment.
     * @param {Array.<Match>} matches The anchor matches (anchorMatches), in document order.
     *
     * @return {Array.<Match>} The matches to split the segment at, in document order.
     */
    function strongAnchorMatches(segment, matches){
        var strong = matches.filter(function(match){
            return match.length >= STRONG_ANCHOR_MINIMUM_TOKENS;
        });
        var strongLength = strong.reduce(function(total, match){
            return total + match.length;
        }, 0);
        var goodLength = goodAnchoredLength(segment);
        return strongLength >= goodLength ? strong : matches;
    }

    /**
     * Counts the tokens that a set of anchors makes equal (see anchorMatches).
     *
     * @param {Segment} segment The segment.
     * @param {Array.<Array.<number>>} anchors The anchors, in document order.
     *
     * @return {number} The number of tokens in the anchors' matches.
     */
    function anchoredLength(segment, anchors){
        return anchorMatches(segment, anchors).reduce(function(total, match){
            return total + match.length;
        }, 0);
    }

    /**
     * Finds the anchors of a segment, as patience diff does: the tokens whose key occurs exactly
     * once in the before range and once in the after range, reduced to the largest set that is
     * in the same order in both documents (a longest increasing subsequence of their after
     * positions, taken in before order). A token unique in both sides almost always marks the
     * same place in both, and finding them takes time linear in the range, so splitting a large
     * range at them leaves small ranges for findBestMatch. Whitespace and implied end tags never
     * anchor (see mayAnchor); their keys still count.
     *
     * When single tokens make poor anchors, the further ANCHOR_KINDS are tried, and the kind
     * whose anchors make the most tokens equal (anchoredLength) is used; an anchor is then the
     * first token of a run (anchorMatches extends it over the rest).
     * Single tokens are poor anchors where few are unique and those few are chance
     * coincidences: in a document whose paragraphs all occur twice, two rare words tied the
     * start of one document to the middle of the other. The search stops once anchors are good
     * enough (goodAnchoredLength).
     *
     * A search whose anchors are not good enough is charged to the segment's work budget (see
     * WORK_BUDGET_PER_TOKEN): its parts are searched again, so repeated poor searches could
     * otherwise cost quadratic time.
     *
     * @param {Segment} segment The segment.
     *
     * @return {Array.<Array.<number>>} [before index, after index] of each anchor, in document
     *    order; empty if there is none.
     */
    function findAnchors(segment){
        var cost = 0;
        var rangeLength = segment.beforeEnd - segment.beforeStart +
            segment.afterEnd - segment.afterStart;
        var goodLength = goodAnchoredLength(segment);
        var best = [];
        var bestLength = 0;
        for (var index = 0; index < ANCHOR_KINDS.length; index++){
            var kind = ANCHOR_KINDS[index];
            var anchors = findAnchorsOfKind(segment, kind.runLength, kind.occurrences);
            var length = anchors.length ? anchoredLength(segment, anchors) : 0;
            if (length > bestLength){
                best = anchors;
                bestLength = length;
            }
            if (bestLength >= goodLength){
                return best;
            }
            cost += rangeLength * (kind.runLength + 1);
        }
        segment.work.used += cost;
        if (segment.work.used > segment.work.limit){
            segment.work.exhausted = true;
        }
        return best;
    }

    /**
     * Finds the anchors of a segment made of runs of the given length whose key occurs equally
     * often in both sides, at most the given number of times (see findAnchors).
     *
     * @param {Segment} segment The segment.
     * @param {number} runLength The number of tokens in a run.
     * @param {number} maximumOccurrences The most times a run's key may occur in each side.
     *
     * @return {Array.<Array.<number>>} [before index, after index] of each anchor's first token,
     *    in document order.
     */
    function findAnchorsOfKind(segment, runLength, maximumOccurrences){
        var beforeTokens = segment.beforeTokens;
        var afterTokens = segment.afterTokens;
        var numbers = segment.keyNumbers;
        var inBefore = occurrencesUpTo(numbers.before, segment.beforeStart, segment.beforeEnd,
            runLength, maximumOccurrences);
        var inAfter = occurrencesUpTo(numbers.after, segment.afterStart, segment.afterEnd,
            runLength, maximumOccurrences);
        var pairs = [];
        inBefore.forEach(function(beforeOccurrences, key){
            var afterOccurrences = inAfter.get(key);
            if (beforeOccurrences === null || afterOccurrences === null ||
                    afterOccurrences === undefined){
                return;
            }
            var beforeIndexes = typeof beforeOccurrences === 'number' ? [beforeOccurrences] :
                beforeOccurrences;
            var afterIndexes = typeof afterOccurrences === 'number' ? [afterOccurrences] :
                afterOccurrences;
            if (afterIndexes.length !== beforeIndexes.length){
                return;
            }
            for (var occurrence = 0; occurrence < beforeIndexes.length; occurrence++){
                if (mayAnchor(beforeTokens, beforeIndexes[occurrence], runLength) &&
                        mayAnchor(afterTokens, afterIndexes[occurrence], runLength) &&
                        runsEqual(segment, beforeIndexes[occurrence], afterIndexes[occurrence],
                            runLength)){
                    pairs.push([beforeIndexes[occurrence], afterIndexes[occurrence]]);
                }
            }
        });
        pairs.sort(function(first, second){
            return first[0] - second[0];
        });

        // Patience sorting: tails[length - 1] is the pair ending the best increasing run of
        // that length found so far; each pair links to the pair before it in its run.
        var tails = [];
        var previous = [];
        pairs.forEach(function(pair, pairIndex){
            var low = 0;
            var high = tails.length;
            while (low < high){
                var middle = (low + high) >>> 1;
                if (pairs[tails[middle]][1] < pair[1]){
                    low = middle + 1;
                } else {
                    high = middle;
                }
            }
            previous[pairIndex] = low > 0 ? tails[low - 1] : -1;
            tails[low] = pairIndex;
        });
        var anchors = [];
        for (var at = tails.length ? tails[tails.length - 1] : -1; at >= 0; at = previous[at]){
            anchors.push(pairs[at]);
        }
        return anchors.reverse();
    }

    /**
     * Finds all the matching blocks within the given segment in the before and after lists of
     * tokens.
     *
     * Each range is handled in three steps:
     * 1. In a range of 200 or more after tokens (where popular tokens may not start a match),
     *    its equal prefix and suffix are matches. A run of popular tokens (difflib's autojunk
     *    rule, see findPopularKeys) can then still match where it borders the range: without
     *    this, 120 repeated words before a changed one were all shown replaced.
     * 2. A range of ANCHORED_RANGE_MINIMUM_TOKENS or more on either side with anchors
     *    (findAnchors) is split at them: each anchor is a match and each gap between two is a
     *    range; each anchor's match takes the equal tokens around it (anchorMatches).
     * 3. Otherwise findBestMatch finds the longest match, and the ranges left and right of it
     *    follow. In a range of 200 or more after tokens with no match under the popular-token
     *    rule, the search is repeated with popular tokens allowed to start a match: such a range
     *    (the middle of a table of Yes/No cells) was otherwise shown wholly replaced. The
     *    searches in a range of ANCHORED_RANGE_MINIMUM_TOKENS or more (one without anchors),
     *    and every repeated search, are charged to a work budget (WORK_BUDGET_PER_TOKEN); once
     *    it is spent, such ranges are left unmatched and searches are not repeated, so those
     *    ranges become one balanced change each.
     *
     * @param {Segment} The segment that should be searched for matching blocks.
     *
     * @return {Array.<Match>} The list of matching blocks in this range, in document order.
     */
    function findMatchingBlocks(segment){
        var matches = [];
        var segments = [segment];

        function pushRange(beforeStart, beforeEnd, afterStart, afterEnd){
            // A range empty on either side is an insertion or a deletion: nothing can match.
            if (beforeStart < beforeEnd && afterStart < afterEnd){
                segments.push(subsegment(segment, beforeStart, beforeEnd, afterStart, afterEnd));
            }
        }

        while(segments.length){
            segment = segments.pop();

            // Below difflib's floor every key may start a match, and the longest-match search
            // already finds an equal prefix or suffix; peeling there would only change which of
            // several equal matches wins (an equal suffix "</p>" taken from a later paragraph
            // than the one the longest-match search pairs it with).
            var peels = segment.afterEnd - segment.afterStart >= POPULAR_KEYS_MINIMUM_TOKENS;
            var prefixLength = peels ? equalPrefixLength(segment) : 0;
            if (prefixLength){
                matches.push(new Match(segment.beforeStart, segment.afterStart, prefixLength));
            }
            var suffixLength = peels ? equalSuffixLength(segment, prefixLength) : 0;
            if (suffixLength){
                matches.push(new Match(segment.beforeEnd - suffixLength,
                    segment.afterEnd - suffixLength, suffixLength));
            }
            var beforeStart = segment.beforeStart + prefixLength;
            var beforeEnd = segment.beforeEnd - suffixLength;
            var afterStart = segment.afterStart + prefixLength;
            var afterEnd = segment.afterEnd - suffixLength;
            if (beforeStart === beforeEnd || afterStart === afterEnd){
                continue;
            }
            segment = subsegment(segment, beforeStart, beforeEnd, afterStart, afterEnd);

            var large = Math.max(beforeEnd - beforeStart, afterEnd - afterStart) >=
                ANCHORED_RANGE_MINIMUM_TOKENS;
            if (large && segment.work.exhausted){
                continue;
            }
            if (large){
                var anchored = strongAnchorMatches(segment,
                    anchorMatches(segment, findAnchors(segment)));
                if (anchored.length){
                    for (var index = 0; index < anchored.length; index++){
                        var anchor = anchored[index];
                        matches.push(anchor);
                        pushRange(beforeStart, anchor.startInBefore, afterStart,
                            anchor.startInAfter);
                        beforeStart = anchor.endInBefore + 1;
                        afterStart = anchor.endInAfter + 1;
                    }
                    pushRange(beforeStart, beforeEnd, afterStart, afterEnd);
                    continue;
                }
            }

            if (large && segment.work.exhausted){
                continue;
            }
            var match = findBestMatch(segment, null, large);
            if (!match && !segment.work.exhausted &&
                    afterEnd - afterStart >= POPULAR_KEYS_MINIMUM_TOKENS){
                match = findBestMatch(segment, segment.shortRangeStartMap, true);
            }
            if (match){
                matches.push(match);
                pushRange(beforeStart, match.startInBefore, afterStart, match.startInAfter);
                pushRange(match.endInBefore + 1, beforeEnd, match.endInAfter + 1, afterEnd);
            }
        }

        return sortedMatches(matches);
    }

    /**
     * Gets a list of operations required to transform the before list of tokens into the
     * after list of tokens. An operation describes whether a particular list of consecutive
     * tokens are equal, replaced, inserted, or deleted.
     *
     * Every change (replace, insert or delete) is a balanced fragment on each side: it holds
     * both tags of every element it touches, unless a tag has no partner in its own document
     * (see slideToBalancedPositions and balanceOperations). So a rendering never interleaves
     * old and new tags, and a change of tags alone is marked.
     *
     * @param {Array.<string>} beforeTokens The before list of tokens.
     * @param {Array.<string>} afterTokens The after list of tokens.
     *
     * @return {Array.<Object>} The list of operations to transform the before list of
     *      tokens into the after list of tokens, where each operation has the following
     *      keys:
     *      - {string} action One of {'replace', 'insert', 'delete', 'equal'}.
     *      - {number} startInBefore The beginning of the range in the list of before tokens.
     *      - {number} endInBefore The end of the range in the list of before tokens.
     *      - {number} startInAfter The beginning of the range in the list of after tokens.
     *      - {number} endInAfter The end of the range in the list of after tokens.
     */
    function calculateOperations(beforeTokens, afterTokens){
        if (!beforeTokens) throw new Error('Missing beforeTokens');
        if (!afterTokens) throw new Error('Missing afterTokens');

        var positionInBefore = 0;
        var positionInAfter = 0;
        var operations = [];
        var segment = createSegment(beforeTokens, afterTokens, 0, 0);
        var matches = findMatchingBlocks(segment);
        matches.push(new Match(beforeTokens.length, afterTokens.length, 0));

        for (var index = 0; index < matches.length; index++){
            var match = matches[index];
            var actionUpToMatchPositions = 'none';
            if (positionInBefore === match.startInBefore){
                if (positionInAfter !== match.startInAfter){
                    actionUpToMatchPositions = 'insert';
                }
            } else {
                actionUpToMatchPositions = 'delete';
                if (positionInAfter !== match.startInAfter){
                    actionUpToMatchPositions = 'replace';
                }
            }
            if (actionUpToMatchPositions !== 'none'){
                operations.push({
                    action: actionUpToMatchPositions,
                    startInBefore: positionInBefore,
                    endInBefore: (actionUpToMatchPositions !== 'insert' ?
                            match.startInBefore - 1 : null),
                    startInAfter: positionInAfter,
                    endInAfter: (actionUpToMatchPositions !== 'delete' ?
                            match.startInAfter - 1 : null)
                });
            }
            if (match.length !== 0){
                operations.push({
                    action: 'equal',
                    startInBefore: match.startInBefore,
                    endInBefore: match.endInBefore,
                    startInAfter: match.startInAfter,
                    endInAfter: match.endInAfter
                });
            }
            positionInBefore = match.endInBefore + 1;
            positionInAfter = match.endInAfter + 1;
        }

        var postProcessed = [];
        var lastOp = {action: 'none'};

        // Tests the token's string: the tokens are objects, so testing the token itself never
        // matched and the merge below never ran.
        function isSingleWhitespace(op){
            if (op.action !== 'equal'){
                return false;
            }
            if (op.endInBefore - op.startInBefore !== 0){
                return false;
            }
            return /^\s$/.test(beforeTokens[op.startInBefore].string);
        }

        for (var i = 0; i < operations.length; i++){
            var op = operations[i];

            if ((isSingleWhitespace(op) && lastOp.action === 'replace') ||
                    (op.action === 'replace' && lastOp.action === 'replace')){
                lastOp.endInBefore = op.endInBefore;
                lastOp.endInAfter = op.endInAfter;
            } else {
                postProcessed.push(op);
                lastOp = op;
            }
        }
        return balanceOperations(beforeTokens, afterTokens, postProcessed);
    }

    /**
     * Moves each insertion or deletion that is not a balanced fragment to the nearest position
     * where it is one, if the tokens around it allow (the "slider" normalization of line diffs).
     *
     * An inserted run between two unchanged runs can be shifted by one token whenever the token
     * it gives up equals the token it takes in: `<p>a</p> <p>` + [`b</p> <p>`] + `c</p>` is the
     * same change as `<p>a</p> ` + [`<p>b</p> `] + `<p>c</p>`. The matcher has no reason to
     * prefer either; only the second is balanced. Shifting first keeps such a change as small
     * as it really is, where widening (balanceOperations) would also take in an unchanged
     * neighbour. A replacement cannot be shifted: its two sides would have to move together.
     *
     * A run moves only between two unchanged runs and leaves at least one token in each; a run
     * that cannot reach a balanced position that way is left to widening. Each shift is checked
     * in constant time by keeping count of the tokens in the run whose partner is outside it,
     * and a run only moves within the unchanged runs next to it, so the time is linear in the
     * number of tokens.
     *
     * @param {Array.<Object>} operations The operations, see calculateOperations.
     * @param {Array.<Object>} beforeTokens The before list of tokens.
     * @param {Array.<Object>} afterTokens The after list of tokens.
     * @param {Array.<number>} beforePartners The tag partners of the before tokens.
     * @param {Array.<number>} afterPartners The tag partners of the after tokens.
     *
     * @return {Array.<Object>} New operations, with the movable runs moved.
     */
    function slideToBalancedPositions(operations, beforeTokens, afterTokens, beforePartners,
            afterPartners){
        // Copies, as the unchanged runs next to a moved run change.
        var pending = operations.map(function(op){
            return {
                action: op.action,
                startInBefore: op.startInBefore,
                endInBefore: op.endInBefore,
                startInAfter: op.startInAfter,
                endInAfter: op.endInAfter
            };
        });
        function length(op){
            return op.endInBefore - op.startInBefore + 1;
        }
        // The count of tokens with a partner outside the run, after the run [oldStart, oldEnd)
        // gives up the token `removed` and takes in the token `added`.
        function countAfterShift(partners, count, oldStart, oldEnd, newStart, newEnd, removed,
                added){
            var partner = partners[removed];
            if (partner !== -1){
                // A partner inside the run is now left without it; otherwise the removed token
                // itself was counted.
                count += partner >= oldStart && partner < oldEnd ? 1 : -1;
            }
            partner = partners[added];
            if (partner !== -1){
                // A partner inside the run was counted and now has it; otherwise the added token
                // is counted.
                count += partner >= newStart && partner < newEnd && partner !== added ? -1 : 1;
            }
            return count;
        }
        var result = [];
        for (var index = 0; index < pending.length; index++){
            var op = pending[index];
            if (op.action !== 'insert' && op.action !== 'delete'){
                result.push(op);
                continue;
            }
            var isInsert = op.action === 'insert';
            var tokens = isInsert ? afterTokens : beforeTokens;
            var partners = isInsert ? afterPartners : beforePartners;
            var start = isInsert ? op.startInAfter : op.startInBefore;
            var end = (isInsert ? op.endInAfter : op.endInBefore) + 1;

            // Tokens of the run [start, end) whose partner is outside it.
            var outside = 0;
            for (var position = start; position < end; position++){
                if (partners[position] !== -1 &&
                        (partners[position] < start || partners[position] >= end)){
                    outside++;
                }
            }
            if (outside === 0){
                result.push(op);
                continue;
            }

            // The run moves only between two unchanged runs, and leaves at least one token in
            // each, so that every operation keeps its kind and no change comes to touch another.
            var previous = result.length ? result[result.length - 1] : null;
            var next = index + 1 < pending.length ? pending[index + 1] : null;
            if (!previous || previous.action !== 'equal' || !next || next.action !== 'equal'){
                result.push(op);
                continue;
            }

            var shiftLater = 0;
            var count = outside;
            for (var later = 1; later < length(next) &&
                    tokens[start + later - 1].key === tokens[end + later - 1].key; later++){
                count = countAfterShift(partners, count, start + later - 1, end + later - 1,
                    start + later, end + later, start + later - 1, end + later - 1);
                if (count === 0){
                    shiftLater = later;
                    break;
                }
            }
            var shiftEarlier = 0;
            count = outside;
            for (var earlier = 1; earlier < length(previous) &&
                    tokens[start - earlier].key === tokens[end - earlier].key; earlier++){
                count = countAfterShift(partners, count, start - earlier + 1, end - earlier + 1,
                    start - earlier, end - earlier, end - earlier, start - earlier);
                if (count === 0){
                    shiftEarlier = earlier;
                    break;
                }
            }

            // The nearest balanced position; the earlier one when both are as near.
            var shift = shiftEarlier && (!shiftLater || shiftEarlier <= shiftLater) ?
                -shiftEarlier : shiftLater;
            if (shift === 0){
                result.push(op);
                continue;
            }
            // The run, and the boundaries of the unchanged runs on either side, move by the shift.
            op.startInBefore += shift;
            op.startInAfter += shift;
            if (isInsert){
                op.endInAfter += shift;
            } else {
                op.endInBefore += shift;
            }
            previous.endInBefore += shift;
            previous.endInAfter += shift;
            next.startInBefore += shift;
            next.startInAfter += shift;
            result.push(op);
        }
        return result;
    }

    /**
     * Widens changes until each one's old side and new side are balanced fragments.
     *
     * The matcher aligns text and tags independently, so a change can hold a start tag whose end
     * tag is in another operation: `<p>x</p>` → `<div>x</div>` gives a replacement of `<p>` by
     * `<div>`, the equal `x`, and a replacement of `</p>` by `</div>`, which render interleaved
     * (`<p><div>x</p></div>`); `<p><b>x</b></p>` → `<p>x</p>` deletes `<b>` and `</b>` around an
     * equal `x`, and the renderer cannot mark lone tags, so nothing was marked. A change whose
     * sides are balanced renders as whole deleted elements followed by whole inserted ones, and
     * the output is properly nested whenever the after document is.
     *
     * Extent: the smallest range that contains the change and the partner of every tag inside it,
     * on both sides, found by widening until nothing more is needed:
     * - Into an unchanged run, only as far as the needed tag; the rest stays unchanged. Before
     *   and after tokens of an unchanged run correspond one to one, so a boundary there is the
     *   same on both sides.
     * - Rightwards into a later change, only as far as the needed tag on that side and none of
     *   the other side; the remainder is a change of its own, widened in turn. So renamed
     *   sibling elements (`<p>a</p><p>b</p>` → `<div>a</div><div>b</div>`) stay separate changes,
     *   although the matcher put `</p><p>` → `</div><div>` in one replacement.
     * - Leftwards into an earlier change, which is already balanced: it is taken in whole. Changes
     *   that only touch stay separate.
     * - Never outside the document. A tag without a partner in its own document (input that is
     *   not properly nested) cannot be balanced by widening and needs nothing; it is emitted as
     *   before.
     *
     * Time is linear in the number of tokens: partners are found once per side, every token is
     * scanned at most once (when it joins a change), and an earlier change that is taken in is
     * not scanned again, because it is balanced.
     *
     * @param {Array.<Object>} beforeTokens The before list of tokens.
     * @param {Array.<Object>} afterTokens The after list of tokens.
     * @param {Array.<Object>} operations The operations, see calculateOperations; they must cover
     *      both token lists in order.
     *
     * @return {Array.<Object>} The operations, with every change balanced on both sides.
     */
    function balanceOperations(beforeTokens, afterTokens, operations){
        var beforePartners = readStructure(beforeTokens).partners;
        var afterPartners = readStructure(afterTokens).partners;
        operations = slideToBalancedPositions(operations, beforeTokens, afterTokens,
            beforePartners, afterPartners);

        // Half-open ranges of the operations, and the operation of every token.
        var ranges = [];
        var operationOfBefore = [];
        var operationOfAfter = [];
        operations.forEach(function(op, index){
            var range = {
                isEqual: op.action === 'equal',
                beforeStart: op.startInBefore,
                beforeEnd: op.action === 'insert' ? op.startInBefore : op.endInBefore + 1,
                afterStart: op.startInAfter,
                afterEnd: op.action === 'delete' ? op.startInAfter : op.endInAfter + 1
            };
            if (range.beforeStart !== operationOfBefore.length ||
                    range.afterStart !== operationOfAfter.length ||
                    range.beforeEnd < range.beforeStart || range.afterEnd < range.afterStart ||
                    (range.isEqual && range.beforeEnd - range.beforeStart !==
                        range.afterEnd - range.afterStart)){
                throw new Error('Operations do not cover the tokens in order at operation ' +
                    index + ': ' + JSON.stringify(op));
            }
            for (var b = range.beforeStart; b < range.beforeEnd; b++){
                operationOfBefore.push(index);
            }
            for (var a = range.afterStart; a < range.afterEnd; a++){
                operationOfAfter.push(index);
            }
            ranges.push(range);
        });
        if (operationOfBefore.length !== beforeTokens.length ||
                operationOfAfter.length !== afterTokens.length){
            throw new Error('Operations do not cover all tokens');
        }

        // A cut is a boundary between items: a position in each list.
        function earlier(first, second){
            return {before: Math.min(first.before, second.before),
                after: Math.min(first.after, second.after)};
        }
        function later(first, second){
            return {before: Math.max(first.before, second.before),
                after: Math.max(first.after, second.after)};
        }
        // The latest cut before a token: inside an unchanged run at the same offset on both
        // sides; in a change, with none of that change's other side (an earlier change is taken
        // in whole anyway, see below).
        function cutBeforeBeforeToken(position){
            var range = ranges[operationOfBefore[position]];
            return {before: position, after: range.isEqual ?
                range.afterStart + position - range.beforeStart : range.afterEnd};
        }
        function cutBeforeAfterToken(position){
            var range = ranges[operationOfAfter[position]];
            return {before: range.isEqual ?
                range.beforeStart + position - range.afterStart : range.beforeEnd, after: position};
        }
        // The earliest cut after a token, likewise.
        function cutAfterBeforeToken(position){
            var range = ranges[operationOfBefore[position]];
            return {before: position + 1, after: range.isEqual ?
                range.afterStart + position + 1 - range.beforeStart : range.afterStart};
        }
        function cutAfterAfterToken(position){
            var range = ranges[operationOfAfter[position]];
            return {before: range.isEqual ?
                range.beforeStart + position + 1 - range.afterStart : range.beforeStart,
                after: position + 1};
        }

        // Items: {isChange, beforeStart, beforeEnd, afterStart, afterEnd}, contiguous, in order.
        // Every change item in it is balanced.
        var items = [];
        // The partner positions the change being widened needs.
        var needed;
        function scan(beforeStart, beforeEnd, afterStart, afterEnd){
            var position, partner;
            for (position = beforeStart; position < beforeEnd; position++){
                partner = beforePartners[position];
                if (partner !== -1){
                    needed.minBefore = Math.min(needed.minBefore, partner);
                    needed.maxBefore = Math.max(needed.maxBefore, partner);
                }
            }
            for (position = afterStart; position < afterEnd; position++){
                partner = afterPartners[position];
                if (partner !== -1){
                    needed.minAfter = Math.min(needed.minAfter, partner);
                    needed.maxAfter = Math.max(needed.maxAfter, partner);
                }
            }
        }

        // Moves the start of the change back to the given cut, taking in the items it reaches.
        function widenBackwards(change, start){
            while (items.length){
                var last = items[items.length - 1];
                if (last.beforeEnd <= start.before && last.afterEnd <= start.after){
                    break;
                }
                items.pop();
                if (last.isChange){
                    // Balanced already: nothing inside it needs anything outside it.
                    start = earlier(start, {before: last.beforeStart, after: last.afterStart});
                    continue;
                }
                if (last.beforeStart < start.before){
                    if (start.after - last.afterStart !== start.before - last.beforeStart){
                        throw new Error('Unaligned cut in an unchanged run at ' +
                            JSON.stringify(start));
                    }
                    items.push({isChange: false, beforeStart: last.beforeStart,
                        beforeEnd: start.before, afterStart: last.afterStart,
                        afterEnd: start.after});
                    scan(start.before, last.beforeEnd, start.after, last.afterEnd);
                    break;
                }
                scan(last.beforeStart, last.beforeEnd, last.afterStart, last.afterEnd);
            }
            change.beforeStart = start.before;
            change.afterStart = start.after;
        }

        function widen(change){
            for (;;){
                var start = {before: change.beforeStart, after: change.afterStart};
                if (needed.minBefore < start.before){
                    start = earlier(start, cutBeforeBeforeToken(needed.minBefore));
                }
                if (needed.minAfter < start.after){
                    start = earlier(start, cutBeforeAfterToken(needed.minAfter));
                }
                if (start.before < change.beforeStart || start.after < change.afterStart){
                    widenBackwards(change, start);
                    continue;
                }
                var end = {before: change.beforeEnd, after: change.afterEnd};
                if (needed.maxBefore >= end.before){
                    end = later(end, cutAfterBeforeToken(needed.maxBefore));
                }
                if (needed.maxAfter >= end.after){
                    end = later(end, cutAfterAfterToken(needed.maxAfter));
                }
                if (end.before > change.beforeEnd || end.after > change.afterEnd){
                    // Only operations not yet visited lie ahead.
                    scan(change.beforeEnd, end.before, change.afterEnd, end.after);
                    change.beforeEnd = end.before;
                    change.afterEnd = end.after;
                    continue;
                }
                return;
            }
        }

        var cut = {before: 0, after: 0};
        var index = 0;
        while (index < ranges.length){
            var range = ranges[index];
            var item = {isChange: !range.isEqual, beforeStart: cut.before,
                beforeEnd: range.beforeEnd, afterStart: cut.after, afterEnd: range.afterEnd};
            if (item.isChange){
                needed = {minBefore: Infinity, maxBefore: -1, minAfter: Infinity, maxAfter: -1};
                scan(item.beforeStart, item.beforeEnd, item.afterStart, item.afterEnd);
                widen(item);
            }
            items.push(item);
            cut = {before: item.beforeEnd, after: item.afterEnd};
            while (index < ranges.length && cut.before >= ranges[index].beforeEnd &&
                    cut.after >= ranges[index].afterEnd){
                index++;
            }
        }

        return items.map(function(item){
            var hasBefore = item.beforeEnd > item.beforeStart;
            var hasAfter = item.afterEnd > item.afterStart;
            var action = !item.isChange ? 'equal' :
                hasBefore && hasAfter ? 'replace' : hasBefore ? 'delete' : 'insert';
            return {
                action: action,
                startInBefore: item.beforeStart,
                endInBefore: action === 'insert' ? null : item.beforeEnd - 1,
                startInAfter: item.afterStart,
                endInAfter: action === 'delete' ? null : item.afterEnd - 1
            };
        });
    }

    /**
     * The attribute that marks an element shown as changed as a whole: "ins", "del", or, on the
     * one head of a document whose head changed, "changed". Reserved: see
     * rejectReservedAttributes.
     */
    var DIFF_NODE_ATTRIBUTE = 'data-diff-node';

    /**
     * The name an `id` attribute takes in an element emitted as deleted, so that the output has
     * no duplicate ids when the new document has an element with the same id. Reserved.
     */
    var DELETED_ID_ATTRIBUTE = 'data-diff-deleted-id';

    /**
     * Void elements whose parents restrict their content (a col in a colgroup, a source in a
     * picture, a param in an object, an area in a map, and head metadata). An <ins> or <del>
     * around one is invalid there: `<colgroup><ins><col></ins>` is reparsed into two column
     * groups. They are marked by DIFF_NODE_ATTRIBUTE on the tag instead.
     */
    var ATTRIBUTE_MARKED_VOID_TAG_NAMES = new Set(['col', 'source', 'track', 'param', 'area',
        'base', 'link', 'meta']);

    /**
     * Elements that act on the page wherever they are, shown or not: style sheets, scripts, and
     * metadata that changes the base address or reloads the page. A deleted one must not act,
     * so it is emitted inside an inert <template> (see renderChange).
     */
    var ACTIVE_TAG_NAMES = new Set(['style', 'link', 'script', 'meta', 'base']);

    /**
     * The name of the element whose change is shown as one changed element (see render).
     */
    var HEAD_TAG_NAME = 'head';

    /**
     * The name of the operation index attribute for a validated data prefix.
     *
     * @param {string} dataPrefix The validated prefix, or ''.
     *
     * @return {string} 'data-operation-index' or 'data-<prefix>-operation-index', with the
     *    prefix in ASCII lower case.
     */
    function operationIndexAttributeName(dataPrefix){
        // ASCII lower case: HTML lower-cases attribute names, so `data-F-operation-index` is
        // the input's `data-f-operation-index`; comparing the unfolded name let such input
        // through, and the browser then kept the input's value.
        return 'data-' + (dataPrefix ? asciiLowerCase(dataPrefix) + '-' : '') + 'operation-index';
    }

    /**
     * Calls `visit` for each complete start tag in a piece of HTML, reading markup the way the
     * tokenizer does: comments, CDATA sections and bogus comments are skipped, and so is the
     * content of raw text elements in HTML content, which is text, not tags. A construct the
     * input ends inside ends the walk: in HTML it takes the rest of the input, so no element
     * starts after it.
     *
     * @param {string} html The HTML.
     * @param {function(Object, number): boolean} visit Called with the tag from scanTag and the
     *    index of its '<'; returning true stops the walk.
     *
     * @return {boolean} True if visit stopped the walk.
     */
    function someStartTag(html, visit){
        var finder = createFinder(html);
        var elements = createElementReader(html, finder);
        var namespaces = new NamespaceStack();
        var position = 0;
        for (;;){
            var lessThan = html.indexOf('<', position);
            if (lessThan === -1){
                return false;
            }
            var markup = readMarkupAt(html, lessThan, namespaces.inForeignContent(), finder);
            if (!markup){
                position = lessThan + 1;
                continue;
            }
            if (!markup.complete){
                return false;
            }
            position = markup.end;
            var tag = markup.tag;
            if (!tag){
                continue;
            }
            if (tag.isEndTag){
                namespaces.endTag(tag.name);
                continue;
            }
            if (visit(tag, lessThan)){
                return true;
            }
            var inHTMLContent = !namespaces.inForeignContent();
            if (inHTMLContent && tag.name === PLAINTEXT_TAG_NAME){
                return false;
            }
            if (inHTMLContent && RAW_TEXT_TAG_NAMES.has(tag.name)){
                var rawText = elements.endOfRawTextElement(tag.name, tag.end);
                if (!rawText.complete){
                    return false;
                }
                position = rawText.end;
            } else {
                namespaces.startTag(tag, html, lessThan);
            }
        }
    }

    /**
     * Rejects input that already carries an attribute the renderer adds. Such input made the
     * output ambiguous: a deleted `<p data-diff-node="ins">` got a second data-diff-node, and a
     * browser keeps the first, so a deletion read as an insertion. Only complete start tags
     * count (see someStartTag); text, comments and raw text such as script source can hold
     * these names.
     *
     * @param {string} html A document.
     * @param {string} operationIndexAttribute The operation index attribute name of the call.
     *
     * @throws {ReservedAttributeError} If a start tag in the document has data-diff-node,
     *    data-diff-deleted-id or the operation index attribute (names compared in ASCII
     *    lower case, as HTML reads them).
     */
    function rejectReservedAttributes(html, operationIndexAttribute){
        // Every reserved name begins with 'data-'; most documents can be passed at once.
        if (!/data-/i.test(html)){
            return;
        }
        var reserved = [DIFF_NODE_ATTRIBUTE, DELETED_ID_ATTRIBUTE, operationIndexAttribute];
        someStartTag(html, function(tag, start){
            var attributes = [];
            scanTag(html, start, attributes);
            attributes.forEach(function(attribute){
                var name = asciiLowerCase(html.slice(attribute.nameStart, attribute.nameEnd));
                if (reserved.indexOf(name) !== -1){
                    throw new ReservedAttributeError('the input has a start tag with the ' +
                        'attribute "' + name +
                        '", which the diff reserves for its own markup (' + reserved.join(', ') +
                        '): ' + JSON.stringify(html.slice(start, Math.min(tag.end, start + 120))));
                }
            });
            return false;
        });
    }

    /**
     * Checks whether a token is or holds an element that acts on the page (see
     * ACTIVE_TAG_NAMES): a style, script, link, meta or base element, or a whole element with
     * one inside (a style in an svg icon, a script in a link).
     *
     * @param {string} string The token's string.
     *
     * @return {boolean} True if the token holds an active element.
     */
    function holdsActiveElement(string){
        if (string.indexOf('<') === -1){
            return false;
        }
        return someStartTag(string, function(tag){
            return ACTIVE_TAG_NAMES.has(tag.name);
        });
    }

    /**
     * Reads the name of the start tag a token begins with.
     *
     * @param {string} string The token's string.
     *
     * @return {string|null} The lower-case name, or null if the token does not begin with a
     *    start tag.
     */
    function leadingStartTagName(string){
        if (string[0] !== '<' || !isASCIILetter(string.charAt(1))){
            return null;
        }
        return asciiLowerCase(string.slice(1, endOfTagName(string, 1)));
    }

    /**
     * Checks whether a token is a whole head element (the default atomic list makes head one
     * token), as opposed to a head start tag on its own.
     *
     * @param {Object} token The token.
     *
     * @return {boolean} True for a whole head element.
     */
    function isWholeHead(token){
        return !token.unterminated && leadingStartTagName(token.string) === HEAD_TAG_NAME &&
            readTag(token.string) === null;
    }

    /**
     * Rewrites the start tag a token begins with: adds attributes before its end ('>', or the
     * '/' of a self-closing '/>'), and, for an element emitted as deleted, renames every `id`
     * attribute to DELETED_ID_ATTRIBUTE.
     *
     * @param {string} string The token's string; it begins with a complete start tag.
     * @param {string} addedAttributes The attributes to add, each with a space before it, or ''.
     * @param {boolean} renamesIds Whether to rename id attributes.
     *
     * @return {string} The token's string with its start tag rewritten.
     */
    function rewriteStartTag(string, addedAttributes, renamesIds){
        var startTag = parseStartTag(string);
        var insertAt = startTag.end - (startTag.selfClosing ? 2 : 1);
        var result = string.slice(0, insertAt) + addedAttributes + string.slice(insertAt);
        if (renamesIds){
            // From the last, so that the earlier positions still hold; all are before insertAt.
            for (var index = startTag.attributes.length - 1; index >= 0; index--){
                var attribute = startTag.attributes[index];
                if (attribute.name === 'id'){
                    result = result.slice(0, attribute.nameStart) + DELETED_ID_ATTRIBUTE +
                        result.slice(attribute.nameEnd);
                }
            }
        }
        return result;
    }

    /**
     * Renders one side of a change: the deleted tokens of the before document ('del') or the
     * inserted tokens of the after document ('ins'). A change is balanced (see
     * balanceOperations), so every start tag whose element is in it has its end tag in it.
     *
     * - Runs of text, void elements and whole (atomic) elements are wrapped in <del> or <ins>;
     *   a run of collapsible whitespace alone is not marked, and only the after document's is
     *   kept (5.1). Whitespace inside pre or listing, and a non-breaking space, show, so a run
     *   of them alone is marked.
     * - The start tag of an element that is in the change as a whole gets data-diff-node and the
     *   operation index; its content is rendered the same way. Wrapping such an element was
     *   invalid where its parent restricts content (`<del>` around an li or a td).
     * - Void elements whose parents restrict content get the attributes instead of a wrapper
     *   (see ATTRIBUTE_MARKED_VOID_TAG_NAMES).
     * - An end tag HTML implies (an implied token) is written out: what the rendering puts after
     *   it, such as the other side of the change, must not land inside the element.
     * - A deleted active element, or a deleted whole element holding one, is emitted inside
     *   `<template data-diff-node="del">`, where it is inert: a deleted style sheet in a <del>
     *   still styled the page. In svg or MathML an active element is a start tag, content and
     *   end tag, not one token: the whole element goes into the template, so that the template
     *   never ends inside it.
     * - A whole head: see render.
     * - In elements emitted as deleted, `id` becomes data-diff-deleted-id.
     * - Any other tag (an end tag, a tag without a partner in its document) is emitted as is.
     *
     * @param {string} side 'del' or 'ins'.
     * @param {Array.<Object>} tokens The tokens of that side's document.
     * @param {number} start The index of the change's first token.
     * @param {number} end The index of the change's last token.
     * @param {Object} structure The document's structure from readStructure.
     * @param {number} opIndex The operation's index.
     * @param {Object} context The call's rendering context, see render.
     *
     * @return {string} The rendering.
     */
    function renderChange(side, tokens, start, end, structure, opIndex, context){
        var isDeleted = side === 'del';
        var operationIndex = ' ' + context.operationIndexAttribute + '="' + opIndex + '"';
        var wrapperStart = markerStart(side, opIndex, context);
        var output = '';
        var wrapped = '';
        // Whether the wrapped run holds anything but collapsible whitespace.
        var wrappedShows = false;

        function endWrapped(){
            if (wrappedShows){
                output += wrapperStart + wrapped + '</' + side + '>';
            } else if (!isDeleted){
                // Collapsible whitespace alone gets no marker, but the after document's
                // whitespace is still its text (between elements, say); the before document's is
                // gone.
                output += wrapped;
            }
            wrapped = '';
            wrappedShows = false;
        }
        function emit(string){
            endWrapped();
            output += string;
        }
        function marked(string, kind){
            return rewriteStartTag(string, ' ' + DIFF_NODE_ATTRIBUTE + '="' + kind + '"' +
                operationIndex, isDeleted);
        }
        function inert(string){
            return '<template ' + DIFF_NODE_ATTRIBUTE + '="del"' + operationIndex + '>' + string +
                '</template>';
        }

        for (var index = start; index <= end; index++){
            var token = tokens[index];
            var string = renderedString(token);
            var role = structure.roles[index];
            var partner = structure.partners[index];
            var isWholeElementInChange = role === TagRole.start && partner > index &&
                partner <= end;
            if (token.implied){
                emit('</' + token.key.slice(2, -1) + '>');
            } else if (isWholeHead(token)){
                if (!isDeleted){
                    emit(marked(string, context.headChanged ? 'changed' : 'ins'));
                } else if (!context.headChanged){
                    emit(inert(string));
                }
            } else if (isDeleted && isWholeElementInChange &&
                    ACTIVE_TAG_NAMES.has(leadingStartTagName(string))){
                emit(inert(renderedStrings(tokens, index, partner)));
                index = partner;
            } else if (isDeleted && holdsActiveElement(string)){
                emit(inert(string));
            } else if (role === TagRole.start){
                emit(isWholeElementInChange ? marked(string, side) : string);
            } else if (role === TagRole.end){
                emit(string);
            } else if (role === TagRole.complete &&
                    ATTRIBUTE_MARKED_VOID_TAG_NAMES.has(leadingStartTagName(string))){
                emit(marked(string, side));
            } else {
                var name = leadingStartTagName(string);
                wrapped += isDeleted && name !== null && /id/i.test(string) ?
                    rewriteStartTag(string, '', true) : string;
                wrappedShows = wrappedShows || !isCollapsibleWhitespace(token);
            }
        }
        endWrapped();
        return output;
    }

    /**
     * Checks whether a token is whitespace that HTML collapses when it shows text: its key is
     * the collapsed ' ' (references decoded) and it is not inside pre or listing. A
     * non-breaking space is not: it keeps its width and stops a line break.
     *
     * @param {Object} token The token.
     *
     * @return {boolean} True for collapsible whitespace.
     */
    function isCollapsibleWhitespace(token){
        return token.key === ' ' && !token.preformatted;
    }

    /**
     * The rendered strings of a run of tokens, joined, with implied end tags written out.
     *
     * @param {Array.<Object>} tokens The tokens.
     * @param {number} start The index of the first token.
     * @param {number} end The index of the last token.
     *
     * @return {string} The text.
     */
    function renderedStrings(tokens, start, end){
        var text = '';
        for (var index = start; index <= end; index++){
            text += tokens[index].implied ? '</' + tokens[index].key.slice(2, -1) + '>' :
                renderedString(tokens[index]);
        }
        return text;
    }

    /**
     * Renders a list of operations into HTML content. The result is the combined version
     * of the before and after tokens with the differences wrapped in tags.
     *
     * @param {Array.<string>} beforeTokens The before list of tokens.
     * @param {Array.<string>} afterTokens The after list of tokens.
     * @param {Array.<Object>} operations The list of operations to transform the before
     *      list of tokens into the after list of tokens, where each operation has the
     *      following keys:
     *      - {string} action One of {'replace', 'insert', 'delete', 'equal'}.
     *      - {number} startInBefore The beginning of the range in the list of before tokens.
     *      - {number} endInBefore The end of the range in the list of before tokens.
     *      - {number} startInAfter The beginning of the range in the list of after tokens.
     *      - {number} endInAfter The end of the range in the list of after tokens.
     * @param {string|null|undefined} dataPrefix (Optional) The prefix to use in data attributes.
     * @param {string|null|undefined} className (Optional) The class name to include in the
     *      wrapper tag.
     * @param {string|null|undefined} atomicTags (Optional) Comma separated list of the atomic
     *      tag names the tokens were made with; null or undefined selects the default list.
     *
     * @return {string} The rendering of the list of operations.
     * @throws {InvalidOptionError} If an option is invalid.
     * @throws {ReservedAttributeError} If a token's start tag carries a reserved attribute (see
     *      rejectReservedAttributes).
     */
    function renderOperations(beforeTokens, afterTokens, operations, dataPrefix, className,
            atomicTags){
        var prefix = validatedDataPrefix(dataPrefix);
        var escapedClass = escapedClassName(className);
        parseAtomicTags(atomicTags);
        [beforeTokens, afterTokens].forEach(function(tokens){
            rejectReservedAttributes(tokens.map(function(token){
                return token.string;
            }).join(''), operationIndexAttributeName(prefix));
        });
        return render(beforeTokens, afterTokens, operations, prefix, escapedClass);
    }

    /**
     * Renders a list of operations with already validated options, so that diff validates the
     * caller's options once, before any work.
     *
     * Equal operations emit the after document's tokens. A change emits its deleted side, then
     * its inserted side (see renderChange). A changed head is shown once: the browser keeps one
     * head, and moved a second one, deleted style sheets included, into the body. So when both
     * documents' heads are in changes, the before head is left out and the after head is
     * emitted with data-diff-node="changed"; a head only deleted is inert, a head only inserted
     * is marked "ins" on its start tag.
     *
     * @param {Array.<Object>} beforeTokens The before list of tokens.
     * @param {Array.<Object>} afterTokens The after list of tokens.
     * @param {Array.<Object>} operations The list of operations, see renderOperations.
     * @param {string} dataPrefix The validated data attribute prefix, or ''.
     * @param {string} className The escaped class name, or ''.
     *
     * @return {string} The rendering of the list of operations.
     */
    function render(beforeTokens, afterTokens, operations, dataPrefix, className){
        var lastBefore = beforeTokens[beforeTokens.length - 1];
        var lastAfter = afterTokens[afterTokens.length - 1];
        var heldBefore = lastBefore && lastBefore.unterminated ? lastBefore : null;
        var heldAfter = lastAfter && lastAfter.unterminated ? lastAfter : null;
        var beforeEnd = beforeTokens.length - (heldBefore ? 1 : 0);
        var afterEnd = afterTokens.length - (heldAfter ? 1 : 0);
        var beforeStructure = readStructure(beforeTokens);
        var afterStructure = readStructure(afterTokens);

        function hasChangedHead(tokens, start, end){
            for (var index = start; index <= end; index++){
                if (isWholeHead(tokens[index])){
                    return true;
                }
            }
            return false;
        }
        var beforeHeadChanged = false;
        var afterHeadChanged = false;
        operations.forEach(function(op){
            if (op.action === 'delete' || op.action === 'replace'){
                beforeHeadChanged = beforeHeadChanged ||
                    hasChangedHead(beforeTokens, op.startInBefore, op.endInBefore);
            }
            if (op.action === 'insert' || op.action === 'replace'){
                afterHeadChanged = afterHeadChanged ||
                    hasChangedHead(afterTokens, op.startInAfter, op.endInAfter);
            }
        });
        var context = {
            operationIndexAttribute: operationIndexAttributeName(dataPrefix),
            className: className,
            headChanged: beforeHeadChanged && afterHeadChanged
        };

        var rendering = operations.map(function(op, index){
            var parts = '';
            if (op.action === 'equal'){
                for (var position = op.startInAfter; position <= op.endInAfter &&
                        position < afterEnd; position++){
                    parts += renderedString(afterTokens[position]);
                }
                return parts;
            }
            if (op.action !== 'insert'){
                parts += renderChange('del', beforeTokens, op.startInBefore,
                    Math.min(op.endInBefore, beforeEnd - 1), beforeStructure, index, context);
            }
            if (op.action !== 'delete'){
                parts += renderChange('ins', afterTokens, op.startInAfter,
                    Math.min(op.endInAfter, afterEnd - 1), afterStructure, index, context);
            }
            return parts;
        }).join('');
        return rendering + unterminatedEnding(heldBefore, heldAfter, beforeTokens.length - 1,
            afterTokens.length - 1, operations, context);
    }

    /**
     * The ending of a rendering whose documents end in an unterminated token (see
     * createUnterminatedToken). In HTML such a token takes the rest of the document: whatever
     * the rendering put after it would be read as part of it - a quote in the next marker's
     * attribute could close its open attribute value and turn the text after it into live
     * markup, and an unclosed comment would hide the rest of the diff. So it is never wrapped,
     * it is emitted last, and at most one is emitted: the after document's, or else the deleted
     * before document's.
     *
     * - A plaintext element shows its text, but no end tag closes it. A deleted one is shown as
     *   its content, escaped, in a <del> (emitted even when the after document has its own
     *   unterminated token, which follows it); an inserted one is emitted inside an <ins> that
     *   the end of the input closes.
     * - A deleted script that ends in the double-escaped state (`</script>` would not close it,
     *   see endOfScriptElement) would still run, so it is emitted inside an inert template,
     *   left open: nothing may follow it.
     * - The others (a tag the input ends inside, an unclosed bogus comment or CDATA section)
     *   show nothing in a browser, so dropping the before document's when the after document
     *   has one hides nothing.
     *
     * @param {Object|null} heldBefore The before document's unterminated last token, or null.
     * @param {Object|null} heldAfter The after document's unterminated last token, or null.
     * @param {number} lastBeforeIndex The index of the before document's last token.
     * @param {number} lastAfterIndex The index of the after document's last token.
     * @param {Array.<Object>} operations The operations.
     * @param {Object} context The call's rendering context, see render.
     *
     * @return {string} The text to end the rendering with.
     */
    function unterminatedEnding(heldBefore, heldAfter, lastBeforeIndex, lastAfterIndex,
            operations, context){
        // The operations holding each document's last token. Equal operations render the after
        // document's tokens: a held before token matched with an after token is the after one.
        var beforeOpIndex = -1;
        var afterOpIndex = -1;
        operations.forEach(function(op, index){
            if (op.action !== 'insert' && op.startInBefore <= lastBeforeIndex &&
                    lastBeforeIndex <= op.endInBefore){
                beforeOpIndex = index;
            }
            if (op.action !== 'delete' && op.startInAfter <= lastAfterIndex &&
                    lastAfterIndex <= op.endInAfter){
                afterOpIndex = index;
            }
        });
        var ending = '';
        if (heldBefore && beforeOpIndex !== -1 && operations[beforeOpIndex].action !== 'equal'){
            if (leadingStartTagName(heldBefore.string) === PLAINTEXT_TAG_NAME){
                var content = heldBefore.string.slice(parseStartTag(heldBefore.string).end);
                if (/[^ \t\n\f\r]/.test(content)){
                    ending += markerStart('del', beforeOpIndex, context) + escapeText(content) +
                        '</del>';
                }
            } else if (!heldAfter){
                ending += holdsActiveElement(heldBefore.string) ? '<template ' +
                    DIFF_NODE_ATTRIBUTE + '="del" ' + context.operationIndexAttribute + '="' +
                    beforeOpIndex + '">' + heldBefore.string : heldBefore.string;
            }
        }
        if (heldAfter){
            var isInsertedPlaintext = afterOpIndex !== -1 &&
                operations[afterOpIndex].action !== 'equal' &&
                leadingStartTagName(heldAfter.string) === PLAINTEXT_TAG_NAME;
            ending += (isInsertedPlaintext ? markerStart('ins', afterOpIndex, context) : '') +
                heldAfter.string;
        }
        return ending;
    }

    /**
     * The start tag of an <ins> or <del> marker.
     *
     * @param {string} side 'ins' or 'del'.
     * @param {number} opIndex The operation's index.
     * @param {Object} context The call's rendering context, see render.
     *
     * @return {string} The start tag.
     */
    function markerStart(side, opIndex, context){
        return '<' + side + ' ' + context.operationIndexAttribute + '="' + opIndex + '"' +
            (context.className ? ' class="' + context.className + '"' : '') + '>';
    }

    /**
     * Compares two pieces of HTML content and returns the combined content with differences
     * wrapped in <ins> and <del> tags.
     *
     * @param {string} before The HTML content before the changes.
     * @param {string} after The HTML content after the changes.
     * @param {string} className (Optional) The class attribute to include in <ins> and <del> tags.
     *      It is HTML-escaped. Null, undefined and '' mean no class.
     * @param {string} dataPrefix (Optional) The data prefix to use for data attributes. The
     *      operation index data attribute will be named `data-${dataPrefix-}operation-index`.
     *      Only letters, digits and hyphens are accepted.
     * @param {string} atomicTags (Optional) Comma separated list of atomic tag names. The
     *     list has to be in the form `tag1,tag2,...` e. g. `head,script,style`; each name is an
     *     ASCII letter followed by the characters of a custom element name (see
     *     ATOMIC_TAG_NAME), compared ignoring ASCII case. If null, undefined or '', the default
     *     list `iframe,object,math,svg,script,video,head,style,a,textarea` is used.
     *     The list applies to this call only.
     *
     * @return {string} The combined HTML content with differences wrapped in <ins> and <del> tags.
     * @throws {InvalidOptionError} If className, dataPrefix or atomicTags is invalid (checked
     *     first, whatever the inputs).
     * @throws {TypeError} If before or after is not a string.
     * @throws {ReservedAttributeError} If a start tag in either document carries an attribute
     *     the diff adds itself: data-diff-node, data-diff-deleted-id or the operation index
     *     attribute of this call.
     */
    function diff(before, after, className, dataPrefix, atomicTags){
        // Validate first, so that an invalid option fails the same way whatever the inputs.
        var escapedClass = escapedClassName(className);
        var prefix = validatedDataPrefix(dataPrefix);
        var atomicTagNames = parseAtomicTags(atomicTags);
        rejectNonString(before, 'before');
        rejectNonString(after, 'after');
        // Before the shortcut, so that such input fails the same way whether or not it changed.
        rejectReservedAttributes(before, operationIndexAttributeName(prefix));
        if (after !== before){
            rejectReservedAttributes(after, operationIndexAttributeName(prefix));
        }

        if (before === after) return before;

        before = tokenize(before, atomicTagNames);
        after = tokenize(after, atomicTagNames);
        var ops = calculateOperations(before, after);
        return render(before, after, ops, prefix, escapedClass);
    }

    diff.InvalidOptionError = InvalidOptionError;
    diff.ReservedAttributeError = ReservedAttributeError;
    diff.htmlToTokens = htmlToTokens;
    diff.findMatchingBlocks = findMatchingBlocks;
    findMatchingBlocks.findBestMatch = findBestMatch;
    findMatchingBlocks.findAnchors = findAnchors;
    findMatchingBlocks.createMap = createMap;
    findMatchingBlocks.createToken = createToken;
    findMatchingBlocks.createSegment = createSegment;
    findMatchingBlocks.getKeyForToken = getKeyForToken;
    diff.calculateOperations = calculateOperations;
    diff.renderOperations = renderOperations;

    return diff;
});
