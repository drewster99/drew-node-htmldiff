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
(function(){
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
     * Finds the end of a tag that starts at `start`, the way an HTML parser does: a '>' inside a
     * quoted attribute value does not end the tag, so diff markup never lands inside a value.
     * A quote only opens a value right after '=' (as in HTML), so an apostrophe in an attribute
     * name or a quote inside an unquoted value does not swallow the rest of the document.
     *
     * @param {string} html The document.
     * @param {number} start The index of the '<' that starts the tag.
     * @param {Object} finder The memoized searches of the document, see createFinder.
     *
     * @return {number} The index just after the tag's closing '>'. A tag whose quote is never
     *    closed ends at its first '>', and a tag with no '>' at all runs to the end of the
     *    document, so that malformed markup costs one tag rather than the rest of the document.
     */
    function endOfTag(html, start, finder){
        var expectingValue = false;
        var inUnquotedValue = false;
        for (var i = start + 1; i < html.length; i++){
            var char = html[i];
            if (char === '>'){
                return i + 1;
            }
            if (inUnquotedValue){
                inUnquotedValue = !isHTMLWhitespace(char);
            } else if (expectingValue){
                if (isHTMLWhitespace(char)){
                    continue;
                }
                expectingValue = false;
                if (char === '"' || char === '\''){
                    var close = finder.find(char, i + 1);
                    if (close === -1){
                        break;
                    }
                    i = close;
                } else {
                    inUnquotedValue = true;
                }
            } else if (char === '='){
                expectingValue = true;
            }
        }
        var firstClose = finder.find('>', start + 1);
        return firstClose === -1 ? html.length : firstClose + 1;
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
     * Determines if the given token is a tag.
     *
     * @param {string} token The token in question.
     *
     * @return {boolean|string} False if the token is not a tag, or the tag name otherwise.
     */
    function isTag(token){
        var trimmed = token.trim();
        if (!/^<[^!>]/.test(trimmed) || trimmed[trimmed.length - 1] !== '>' ||
                endOfTag(trimmed, 0, createFinder(trimmed)) !== trimmed.length){
            return false;
        }
        return trimmed.slice(1, -1).trim().split(' ')[0];
    }

    function isntTag(token){
        return !isTag(token);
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
     * Elements whose content is text, not markup: their content ends at the first matching
     * end tag, whatever it contains.
     */
    var RAW_TEXT_TAG_NAMES = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe',
        'noembed', 'noframes']);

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
     * A tag name, read from the character after '<' with lastIndex.
     */
    var TAG_NAME = /[A-Za-z][^\s\/>]*/y;

    /**
     * Parses a caller-supplied list of atomic tag names into a set of lower-case names.
     *
     * The names are compared against parsed tag names and never reach a RegExp, so a caller
     * cannot make every tag atomic with '.', match 'x-note' with 'x.note', or hang the
     * tokenizer with a backtracking pattern. Anything that is not a plain tag name is rejected
     * rather than ignored, so a typo cannot silently change what is compared.
     *
     * @param {string|null|undefined} atomicTags Comma separated list of tag names, e.g.
     *    'head,script,style'; null or undefined selects the default list.
     *
     * @return {Set.<string>} The lower-case tag names.
     */
    function parseAtomicTags(atomicTags){
        if (atomicTags === null || atomicTags === undefined){
            return defaultAtomicTagNames;
        }
        if (typeof atomicTags !== 'string'){
            throw new TypeError('atomicTags must be a comma separated string of tag names, ' +
                'null or undefined; got ' + typeof atomicTags);
        }
        var names = new Set();
        atomicTags.split(',').forEach(function(name){
            var trimmed = name.trim();
            if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(trimmed)){
                throw new TypeError('atomicTags must be a comma separated list of tag names ' +
                    '(a letter followed by letters, digits or hyphens); invalid name ' +
                    JSON.stringify(trimmed) + ' in ' + JSON.stringify(atomicTags));
            }
            names.add(trimmed.toLowerCase());
        });
        return names;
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
            throw new TypeError('className must be a string, null or undefined; got ' +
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
            throw new TypeError('dataPrefix must be a string of letters, digits and hyphens, ' +
                'null or undefined; got ' + (typeof dataPrefix === 'string' ?
                    JSON.stringify(dataPrefix) : typeof dataPrefix));
        }
        return dataPrefix;
    }

    /**
     * Reads the lower-case name of the element a start tag opens.
     *
     * @param {string} token The token to inspect.
     *
     * @return {string|null} The tag name, or null if the token does not begin with a start tag.
     */
    function startTagName(token){
        var match = /^<([A-Za-z][^\s\/>]*)/.exec(token);
        return match && match[1].toLowerCase();
    }

    /**
     * Checks if the token begins with the start tag of an atomic element. An atomic tag is one
     * whose child nodes should not be compared - the entire tag should be treated as one token.
     * This is useful for tags where it does not make sense to insert <ins> and <del> tags.
     *
     * @param {string} token The token to inspect.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {string|null} The name of the atomic tag, or null if it is not one.
     */
    function isStartOfAtomicTag(token, atomicTagNames){
        var name = startTagName(token);
        return name && atomicTagNames.has(name) ? name : null;
    }

    /**
     * The HTML elements that never have content or an end tag (the serialization list of the
     * HTML standard). Their start tags need no slash, so they are recognized by name.
     */
    var VOID_ELEMENT_NAMES = new Set(['area', 'base', 'basefont', 'bgsound', 'br', 'col',
        'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source',
        'track', 'wbr']);

    /**
     * Checks if a tag is a void tag: a self-closing tag, or the start tag of an HTML void
     * element with or without the slash. A void tag has no end tag to pair with, so it must
     * stay out of tag pairing, and it is wrapped like text.
     *
     * @param {string} token The token to check.
     *
     * @return {boolean} True if the token is a void tag, false otherwise.
     */
    function isVoidTag(token){
        if (!isTag(token)){
            return false;
        }
        var trimmed = token.trim();
        return /\/>$/.test(trimmed) || VOID_ELEMENT_NAMES.has(startTagName(trimmed));
    }

    /**
     * Reads a tag for pairing start tags with end tags. The name is parsed once,
     * case-insensitively and up to any whitespace, so that `<P>` pairs with `</p>` and
     * `<p\nclass=x>` with `</p>`.
     *
     * @param {string} token The token to read.
     *
     * @return {{name: string, isEndTag: boolean}|null} The lowercase tag name and whether the
     *    token is an end tag, or null if the token takes no part in pairing (text, a void tag,
     *    or markup that is not an element tag).
     */
    function pairingTag(token){
        if (!isTag(token) || isVoidTag(token)){
            return null;
        }
        var match = /^\s*<(\/?)([A-Za-z][^\s\/>]*)/.exec(token);
        return match ? {name: match[2].toLowerCase(), isEndTag: match[1] === '/'} : null;
    }

    /**
     * Pairs every element start tag with its end tag. This is the one definition of tag pairing,
     * used both to keep changes balanced (balanceOperations) and to mark whole changed elements
     * (TokenWrapper), so that the two can never disagree about which tags belong together.
     *
     * An end tag closes the innermost open element of its name, as an HTML parser does; the
     * elements opened inside that one and left open are unpaired (their end was implied). An end
     * tag with no open element of its name is unpaired. Void tags, atomic elements, text and
     * other markup take no part. Each tag is pushed and popped at most once, so the time is
     * linear in the number of tokens.
     *
     * @param {Array.<string>} strings The token strings.
     *
     * @return {Array.<number>} For each token, the index of its partner tag, or -1 if it has none.
     */
    function tagPartners(strings){
        var partners = [];
        var openElements = [];
        var openCountByName = new Map();
        for (var index = 0; index < strings.length; index++){
            partners.push(-1);
            var tag = pairingTag(strings[index]);
            if (!tag){
                continue;
            }
            if (!tag.isEndTag){
                openElements.push({name: tag.name, position: index});
                openCountByName.set(tag.name, (openCountByName.get(tag.name) || 0) + 1);
                continue;
            }
            if (!openCountByName.get(tag.name)){
                continue;
            }
            for (;;){
                var element = openElements.pop();
                openCountByName.set(element.name, openCountByName.get(element.name) - 1);
                if (element.name === tag.name){
                    partners[element.position] = index;
                    partners[index] = element.position;
                    break;
                }
            }
        }
        return partners;
    }

    /**
     * Checks if a token can be wrapped inside a tag.
     *
     * @param {string} token The token to check.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {boolean} True if the token can be wrapped inside a tag, false otherwise.
     */
    function isWrappable(token, atomicTagNames){
        var is_img = /^<img[\s>]/.test(token);
        return is_img|| isntTag(token) || !!isStartOfAtomicTag(token, atomicTagNames) ||
            isVoidTag(token);
    }

    /**
     * Creates a token that holds a string and key representation. The key is used for diffing
     * comparisons and the string is used to recompose the document after the diff is complete.
     *
     * @param {string} currentWord The section of the document to create a token for.
     *
     * @return {Object} A token object with a string and key property.
     */
    function createToken(currentWord){
        return {
            string: currentWord,
            key: getKeyForToken(currentWord)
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
     *    names; null or undefined selects the default list. The list applies to this call only.
     *
     * @return {Array.<Object>} The list of tokens.
     */
    function htmlToTokens(html, atomicTags){
        return tokenize(html, parseAtomicTags(atomicTags));
    }

    /**
     * Tokenizes a string of HTML with an already parsed atomic tag list, so that diff parses
     * the caller's list once for both documents.
     *
     * @param {string} html The string to tokenize.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {Array.<Object>} The list of tokens.
     */
    function tokenize(html, atomicTagNames){
        var tokens = [];
        var finder = createFinder(html);
        var atomicElementEnds = Object.create(null);
        var rawTextUnclosedFrom = Object.create(null);

        // The text token being read: 'word', 'whitespace' or null, where it starts, and the
        // text kept from before a removed comment (a comment inside a word does not split it).
        var textKind = null;
        var textStart = 0;
        var textPrefix = '';

        /**
         * Adds a token. Tokens are built from slices of the document rather than by appending
         * one character at a time, which was quadratic for long tags and comments.
         *
         * @param {string} string The token's text.
         */
        function pushToken(string){
            tokens.push(createToken(string));
        }

        /**
         * Ends the text token being read, if any, at `end`.
         *
         * @param {number} end The index just after the token's last character.
         */
        function endText(end){
            if (textKind !== null){
                pushToken(textPrefix + html.slice(textStart, end));
            }
            textKind = null;
            textPrefix = '';
        }

        /**
         * Starts reading a text token.
         *
         * @param {string} kind 'word' or 'whitespace'.
         * @param {number} start The index of its first character.
         */
        function startText(kind, start){
            textKind = kind;
            textStart = start;
        }

        var index = 0;
        while (index < html.length){
            var markupEnd = html[index] === '<' ? readMarkup(index) : -1;
            if (markupEnd !== -1){
                index = markupEnd;
                continue;
            }

            var codePoint = html.codePointAt(index);
            var width = codePoint > 0xFFFF ? 2 : 1;
            var char = html.substr(index, width);
            if (WHITESPACE.test(char)){
                if (textKind !== 'whitespace'){
                    endText(index);
                    startText('whitespace', index);
                }
            } else if (textKind === 'whitespace'){
                // Whatever follows whitespace starts a word, as it always has.
                endText(index);
                startText('word', index);
            } else if (WORD_CHARACTER.test(char)){
                if (textKind === null){
                    startText('word', index);
                }
            } else if (char === '&'){
                endText(index);
                startText('word', index);
            } else {
                if (textKind === null){
                    startText('word', index);
                }
                endText(index + width);
            }
            index += width;
        }
        endText(html.length);
        return tokens;

        /**
         * Reads the markup that starts at a '<', pushing its token. A '<' that cannot start a
         * tag (followed by a space, digit, '=' or the end of input), an unterminated comment
         * and an unterminated CDATA section are left to be read as text.
         *
         * @param {number} start The index of the '<'.
         *
         * @return {number} The index after the markup, or -1 if it is text.
         */
        function readMarkup(start){
            var next = html.charAt(start + 1);
            if (!/[A-Za-z\/!?]/.test(next)){
                return -1;
            }
            if (html.startsWith('<!--', start)){
                var commentEnd = endOfComment(html, start, finder);
                if (commentEnd === -1){
                    return -1;
                }
                // Comments are removed from the output. Text on both sides of one is the same
                // word it would be without the comment; whitespace before it stays separate.
                if (textKind === 'word'){
                    textPrefix += html.slice(textStart, start);
                    textStart = commentEnd;
                } else {
                    endText(start);
                }
                return commentEnd;
            }
            if (html.startsWith('<![CDATA[', start)){
                var cdataClose = finder.find(']]>', start + 9);
                if (cdataClose === -1){
                    return -1;
                }
                endText(start);
                pushToken(html.slice(start, cdataClose + 3));
                return cdataClose + 3;
            }
            endText(start);
            var tagEnd;
            if (/[A-Za-z]/.test(next) || /^\/[A-Za-z]/.test(html.substr(start + 1, 2))){
                tagEnd = endOfTag(html, start, finder);
            } else {
                // Doctype, processing instruction or bogus comment: ends at the first '>'.
                var close = finder.find('>', start + 1);
                tagEnd = close === -1 ? html.length : close + 1;
            }
            var name = /[A-Za-z]/.test(next) ? tagNameAt(start) : null;
            if (name && atomicTagNames.has(name) && html[tagEnd - 2] !== '/'){
                var elementEnd = endOfAtomicElement(name, start, tagEnd);
                if (elementEnd !== -1){
                    pushToken(html.slice(start, elementEnd));
                    return elementEnd;
                }
            }
            pushToken(html.slice(start, tagEnd));
            return tagEnd;
        }

        /**
         * Reads the lower-case tag name of the start tag at an index.
         *
         * @param {number} start The index of the '<'.
         *
         * @return {string} The tag name.
         */
        function tagNameAt(start){
            TAG_NAME.lastIndex = start + 1;
            return TAG_NAME.exec(html)[0].toLowerCase();
        }

        /**
         * Checks for an end tag of the given element, '</name' then optional whitespace then
         * '>', in any case.
         *
         * @param {string} name The lower-case tag name.
         * @param {number} start The index of the '</'.
         *
         * @return {number} The index after the end tag, or -1 if it is not one.
         */
        function endOfEndTag(name, start){
            var nameEnd = start + 2 + name.length;
            if (html.slice(start + 2, nameEnd).toLowerCase() !== name){
                return -1;
            }
            var i = nameEnd;
            while (i < html.length && isHTMLWhitespace(html[i])){
                i++;
            }
            return html[i] === '>' ? i + 1 : -1;
        }

        /**
         * Finds the end of the atomic element whose start tag is at `start`.
         *
         * Raw text elements (script, style, textarea, …) end at their first end tag, as in
         * HTML. Other elements count nested elements of the same name and skip comments, CDATA
         * and the insides of tags, so '<svg>' in '<svg>', '<!-- </a> -->' and
         * '<span title="</a>">' do not end the element early.
         *
         * An element without an end tag is not atomic: its start tag becomes an ordinary token
         * and its content is tokenized as usual, instead of swallowing the rest of the document.
         * Every scan that reaches the end of the document records the result for each start tag
         * it saw, so a document of many unclosed elements is scanned once, not once per element.
         *
         * @param {string} name The lower-case tag name.
         * @param {number} start The index of the start tag.
         * @param {number} startTagEnd The index after the start tag.
         *
         * @return {number} The index after the element's end tag, or -1 if it has none.
         */
        function endOfAtomicElement(name, start, startTagEnd){
            if (start in atomicElementEnds){
                return atomicElementEnds[start];
            }
            if (RAW_TEXT_TAG_NAMES.has(name)){
                return endOfRawTextElement(name, start, startTagEnd);
            }
            var openStarts = [start];
            var position = startTagEnd;
            while (true){
                var lessThan = html.indexOf('<', position);
                if (lessThan === -1){
                    break;
                }
                var next = html.charAt(lessThan + 1);
                if (html.startsWith('<!--', lessThan)){
                    var commentEnd = endOfComment(html, lessThan, finder);
                    if (commentEnd === -1){
                        break;
                    }
                    position = commentEnd;
                } else if (html.startsWith('<![CDATA[', lessThan) &&
                        finder.find(']]>', lessThan + 9) !== -1){
                    position = finder.find(']]>', lessThan + 9) + 3;
                } else if (next === '/' && endOfEndTag(name, lessThan) !== -1){
                    position = endOfEndTag(name, lessThan);
                    atomicElementEnds[openStarts.pop()] = position;
                    if (!openStarts.length){
                        return position;
                    }
                } else if (/[A-Za-z]/.test(next) || /^\/[A-Za-z]/.test(html.substr(lessThan + 1, 2))){
                    position = endOfTag(html, lessThan, finder);
                    if (next !== '/' && tagNameAt(lessThan) === name && html[position - 2] !== '/'){
                        openStarts.push(lessThan);
                    }
                } else {
                    position = lessThan + 1;
                }
            }
            openStarts.forEach(function(openStart){
                atomicElementEnds[openStart] = -1;
            });
            return -1;
        }

        /**
         * Finds the first end tag of a raw text element, see endOfAtomicElement.
         *
         * @param {string} name The lower-case tag name.
         * @param {number} start The index of the start tag.
         * @param {number} startTagEnd The index after the start tag.
         *
         * @return {number} The index after the end tag, or -1 if there is none.
         */
        function endOfRawTextElement(name, start, startTagEnd){
            if (rawTextUnclosedFrom[name] !== undefined && start >= rawTextUnclosedFrom[name]){
                return -1;
            }
            var position = startTagEnd;
            while (true){
                var endTagStart = html.indexOf('</', position);
                if (endTagStart === -1){
                    rawTextUnclosedFrom[name] = start;
                    return -1;
                }
                var end = endOfEndTag(name, endTagStart);
                if (end !== -1){
                    return end;
                }
                position = endTagStart + 2;
            }
        }
    }

    /**
     * Parses the start tag at the beginning of a token into its name and attributes, the way an
     * HTML parser reads them, so that every key reads an attribute from the attribute itself:
     * never from inside another attribute's value (title=" href=x"), never from a longer name
     * (data-src, data-href), and whatever the case of the names or the quoting of the value.
     *
     * The tag ends where endOfTag says it does, so the keys and the tokenizer agree on it.
     *
     * @param {string} token The token to inspect.
     *
     * @return {Object|null} null if the token does not begin with a start tag; otherwise
     *    {name, end, attributes}: the lower-case tag name, the index just after the start tag,
     *    and the attributes in document order, each {name, value, removalStart, end} where name
     *    is lower-case, value is the raw value text ('' for a valueless attribute), and
     *    [removalStart, end) spans the attribute with the whitespace before it.
     */
    function parseStartTag(token){
        if (token[0] !== '<' || !/[A-Za-z]/.test(token.charAt(1))){
            return null;
        }
        TAG_NAME.lastIndex = 1;
        var nameEnd = 1 + TAG_NAME.exec(token)[0].length;
        var end = endOfTag(token, 0, createFinder(token));
        var limit = token[end - 1] === '>' ? end - 1 : end;
        var attributes = [];
        var i = nameEnd;
        while (i < limit){
            var removalStart = i;
            while (i < limit && (isHTMLWhitespace(token[i]) || token[i] === '/')){
                i++;
            }
            if (i >= limit){
                break;
            }
            // As in HTML, an '=' that starts a name is part of the name.
            var attributeNameStart = i;
            i++;
            while (i < limit && !isHTMLWhitespace(token[i]) && token[i] !== '/' && token[i] !== '='){
                i++;
            }
            var attributeName = token.slice(attributeNameStart, i).toLowerCase();
            var afterName = i;
            while (i < limit && isHTMLWhitespace(token[i])){
                i++;
            }
            var value = '';
            if (token[i] === '=' && i < limit){
                i++;
                while (i < limit && isHTMLWhitespace(token[i])){
                    i++;
                }
                var quote = token[i];
                if (quote === '"' || quote === '\''){
                    var close = token.indexOf(quote, i + 1);
                    // An unclosed quote ends with the tag, as endOfTag ends the tag at '>'.
                    var valueEnd = close === -1 || close >= limit ? limit : close;
                    value = token.slice(i + 1, valueEnd);
                    i = valueEnd === limit ? limit : valueEnd + 1;
                } else {
                    var valueStart = i;
                    while (i < limit && !isHTMLWhitespace(token[i])){
                        i++;
                    }
                    value = token.slice(valueStart, i);
                }
            } else {
                // A valueless attribute: the whitespace after it belongs to the next one.
                i = afterName;
            }
            attributes.push({name: attributeName, value: value, removalStart: removalStart, end: i});
        }
        return {name: token.slice(1, nameEnd).toLowerCase(), end: end, attributes: attributes};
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
     * character references decoded, so that src="a&amp;b" and src="a&#38;b" are one address.
     *
     * @param {Object} startTag A start tag from parseStartTag.
     * @param {string} name The lower-case attribute name.
     *
     * @return {string|null} The decoded value ('' for a valueless attribute), or null if the
     *    tag does not have the attribute.
     */
    function attributeValue(startTag, name){
        var attribute = findAttribute(startTag, name);
        return attribute ? decodeCharacterReferences(attribute.value) : null;
    }

    /**
     * Finds the end tag that closes a whole-element token, the kind only atomic elements
     * produce: the token begins with the element's start tag and ends with '</name' and
     * optional whitespace and '>', in any case, after the start tag. A lone start tag is not a
     * whole element, even one whose unquoted value ends in '</name>'.
     *
     * Compares from the end of the token rather than with a regex, so it is linear however
     * many '</' the token contains.
     *
     * @param {string} token The token to inspect.
     * @param {Object} startTag The token's start tag from parseStartTag.
     *
     * @return {number} The index of the end tag's '<', or -1 if the token is not a whole element.
     */
    function endTagStartOfWholeElement(token, startTag){
        if (token[token.length - 1] !== '>'){
            return -1;
        }
        var i = token.length - 2;
        while (i >= 0 && isHTMLWhitespace(token[i])){
            i--;
        }
        var endTagStart = i + 1 - (2 + startTag.name.length);
        if (endTagStart < startTag.end || token.slice(endTagStart, endTagStart + 2) !== '</' ||
                token.slice(endTagStart + 2, i + 1).toLowerCase() !== startTag.name){
            return -1;
        }
        return endTagStart;
    }

    /**
     * Character references decoded in keys: decimal and hexadecimal numeric references, and the
     * named references HTML authors commonly use for text. A named reference needs its ';' -
     * in an attribute value, HTML leaves '&ampx' undecoded - so decoding never makes two
     * different texts equal. Numeric references may omit it, as in HTML.
     */
    var CHARACTER_REFERENCE = /&(?:#[xX]([0-9A-Fa-f]+);?|#([0-9]+);?|(amp|AMP|lt|LT|gt|GT|quot|QUOT|apos|nbsp);)/g;

    /**
     * The characters of the named references in CHARACTER_REFERENCE.
     */
    var NAMED_CHARACTER_REFERENCES = {amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>',
        quot: '"', QUOT: '"', apos: '\'', nbsp: ' '};

    /**
     * Decodes character references, so that keys compare what the reader sees rather than how
     * it was spelled ('&amp;', '&#38;' and '&#x26;' are one character).
     *
     * @param {string} text Text or an attribute value.
     *
     * @return {string} The text with its references replaced by their characters. A numeric
     *    reference to no character (zero, a surrogate, beyond U+10FFFF) becomes U+FFFD, as in
     *    HTML.
     */
    function decodeCharacterReferences(text){
        if (text.indexOf('&') === -1){
            return text;
        }
        return text.replace(CHARACTER_REFERENCE, function(match, hex, decimal, name){
            if (name){
                return NAMED_CHARACTER_REFERENCES[name];
            }
            var codePoint = hex ? parseInt(hex, 16) : parseInt(decimal, 10);
            if (!(codePoint > 0 && codePoint <= 0x10FFFF) ||
                    (codePoint >= 0xD800 && codePoint <= 0xDFFF)){
                return '�';
            }
            return String.fromCodePoint(codePoint);
        });
    }

    /**
     * Writes text in one canonical spelling: references decoded, then only '&', '<' and '>'
     * escaped. Decoded text could otherwise look like markup ('&lt;b&gt;' would read as '<b>').
     *
     * @param {string} text Text between tags.
     *
     * @return {string} The canonical text.
     */
    function canonicalText(text){
        return decodeCharacterReferences(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    /**
     * Collapses each run of whitespace to one space, so that keys ignore how content is wrapped.
     *
     * @param {string} text The text to collapse.
     *
     * @return {string} The collapsed text.
     */
    function collapseWhitespace(text){
        return text.replace(/\s+/g, ' ');
    }

    /**
     * Creates a key that should be used to match tokens. This is useful, for example, if we want
     * to consider two open tag tokens as equal, even if they don't have the same attributes. We
     * use a key instead of overwriting the token because we may want to render the original string
     * without losing the attributes.
     *
     * @param {string} token The token to create the key for.
     *
     * @return {string} The identifying key that should be used to match before and after tokens.
     */
    function getKeyForToken(token){
        // A CDATA section is one token, compared like an atomic element.
        if (token.startsWith('<![CDATA[')){
            return collapseWhitespace(token);
        }

        var startTag = parseStartTag(token);
        if (startTag){
            var elementKey = keyForElement(token, startTag);
            if (elementKey !== null){
                return elementKey;
            }
        }

        // If the token is any other element, just grab the tag name.
        var tagName = /^<([^\s>]+)[\s>]/.exec(token);
        if (tagName){
            return '<' + (tagName[1].toLowerCase()) + '>';
        }

        // Otherwise, the token is text, collapse the whitespace.
        if (token) {
            return token.replace(/(\s+|&nbsp;|&#160;)/g, ' ');
        }
        return token;
    }

    /**
     * The key of a token that begins with a start tag, by the rules for its element. Values go
     * into keys through JSON.stringify, so a quote in a value cannot make two keys collide.
     *
     * @param {string} token The token to create the key for.
     * @param {Object} startTag The token's start tag from parseStartTag.
     *
     * @return {string|null} The key, or null if the token is a start tag compared by its tag
     *    name alone.
     */
    function keyForElement(token, startTag){
        var endTagStart = endTagStartOfWholeElement(token, startTag);
        var address;
        switch (startTag.name){
        case 'img':
            // An image is its address.
            address = attributeValue(startTag, 'src');
            return address === null ? null : '<img src=' + JSON.stringify(address) + '>';
        case 'a':
            if (endTagStart !== -1){
                return linkKey(token, startTag, endTagStart);
            }
            // A link start tag on its own (when 'a' is not an atomic tag): its address.
            address = attributeValue(startTag, 'href');
            return address === null ? null : '<a href=' + JSON.stringify(address) + '></a>';
        case 'object':
            address = attributeValue(startTag, 'data');
            if (address !== null){
                return '<object src=' + JSON.stringify(address) + '></object>';
            }
            break;
        case 'iframe':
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
        // Any other whole (atomic) element is compared by its text, so a change inside a
        // script, style, head or caller-listed element shows.
        return endTagStart === -1 ? null : collapseWhitespace(token);
    }

    /**
     * The key of a whole link: whether it has an href and what it is, and its content. A link
     * whose text changed is a changed link even when its address didn't; other attributes (name,
     * class, target) don't count. In the content, text is compared in its canonical spelling,
     * comments are ignored, inner tags (an image inside the link) count, and whitespace is
     * collapsed and trimmed. The content is sliced from the original token: offsets from a
     * lower-cased copy are wrong when lower-casing changes a length ('İ' becomes two characters).
     *
     * @param {string} token The whole <a> element.
     * @param {Object} startTag The token's start tag from parseStartTag.
     * @param {number} endTagStart The index of the token's '</a'.
     *
     * @return {string} The key.
     */
    function linkKey(token, startTag, endTagStart){
        var address = attributeValue(startTag, 'href');
        var opening = address === null ? '<a>' : '<a href=' + JSON.stringify(address) + '>';
        return opening + linkContentKey(token.slice(startTag.end, endTagStart)) + '</a>';
    }

    /**
     * The canonical form of a link's content, see linkKey. Tags and comments are found the way
     * the tokenizer finds them, so a '<' that cannot start a tag is text.
     *
     * @param {string} content The markup between the link's start and end tags.
     *
     * @return {string} The canonical content.
     */
    function linkContentKey(content){
        var finder = createFinder(content);
        var parts = [];
        var textStart = 0;
        var lessThan = content.indexOf('<');
        while (lessThan !== -1){
            var markupEnd = -1;
            var next = content.charAt(lessThan + 1);
            if (content.startsWith('<!--', lessThan)){
                markupEnd = endOfComment(content, lessThan, finder);
                if (markupEnd !== -1){
                    parts.push(canonicalText(content.slice(textStart, lessThan)));
                }
            } else if (/[A-Za-z]/.test(next) || (next === '/' && /[A-Za-z]/.test(content.charAt(lessThan + 2)))){
                markupEnd = endOfTag(content, lessThan, finder);
                parts.push(canonicalText(content.slice(textStart, lessThan)),
                    content.slice(lessThan, markupEnd));
            }
            if (markupEnd === -1){
                lessThan = content.indexOf('<', lessThan + 1);
            } else {
                textStart = markupEnd;
                lessThan = content.indexOf('<', markupEnd);
            }
        }
        parts.push(canonicalText(content.slice(textStart)));
        return collapseWhitespace(parts.join('')).trim();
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
     * Puts the matches found by findMatchingBlocks in document order. Each match is found in its
     * own segment, and the segments left and right of a match are disjoint from it in both
     * documents, so matches never cross and sorting by position in the before document orders
     * them in both documents. Sorting once replaces inserting each match into an unbalanced
     * search tree, which walked a chain as long as the matches found so far (quadratic time).
     *
     * @param {Array.<Match>} matches The matches, in the order they were found.
     *
     * @return {Array.<Match>} The same matches, ordered by position.
     * @throws {Error} If two matches overlap or cross, which only a defect in the matching can
     *    cause.
     */
    function sortedMatches(matches){
        var sorted = matches.slice().sort(function(m1, m2){
            return m1.startInBefore - m2.startInBefore;
        });
        for (var index = 1; index < sorted.length; index++){
            var previous = sorted[index - 1];
            var current = sorted[index];
            if (current.startInBefore <= previous.endInBefore ||
                    current.startInAfter <= previous.endInAfter){
                throw new Error('Matches overlap or cross: [' + previous.startInBefore + ', ' +
                    previous.startInAfter + ', ' + previous.length + '] and [' +
                    current.startInBefore + ', ' + current.startInAfter + ', ' +
                    current.length + ']');
            }
        }
        return sorted;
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
            if (key !== ' ' && !excludedKeys.has(key)){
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
     *
     * @return {Match} The best match.
     */
    function findBestMatch(segment){
        var beforeTokens = segment.beforeTokens;
        var startMap = startMapInEffect(segment);
        var bestMatch = null;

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
            beforeStart: beforeStart,
            beforeEnd: beforeEnd,
            afterStart: afterStart,
            afterEnd: afterEnd
        };
    }

    /**
     * Finds all the matching blocks within the given segment in the before and after lists of
     * tokens.
     *
     * @param {Segment} The segment that should be searched for matching blocks.
     *
     * @return {Array.<Match>} The list of matching blocks in this range.
     */
    function findMatchingBlocks(segment){
        var matches = [];
        var match;
        var segments = [segment];

        // Each time the best match is found in a segment, zero, one or two new segments may be
        // created from the parts of the original segment not included in the match. We will
        // continue to iterate until all segments have been processed.
        while(segments.length){
            segment = segments.pop();
            match = findBestMatch(segment);

            if (match && match.length){
                // If there's an unmatched area at the start of the segment, create a new segment
                // from that area and throw it into the segments array to get processed.
                if (match.startInBefore > segment.beforeStart &&
                        match.startInAfter > segment.afterStart){
                    segments.push(subsegment(segment, segment.beforeStart, match.startInBefore,
                            segment.afterStart, match.startInAfter));
                }

                // If there's an unmatched area at the end of the segment, create a new segment from
                // that area and throw it into the segments array to get processed.
                var rightBeforeStart = match.endInBefore + 1;
                var rightAfterStart = match.endInAfter + 1;
                if (rightBeforeStart < segment.beforeEnd && rightAfterStart < segment.afterEnd){
                    segments.push(subsegment(segment, rightBeforeStart, segment.beforeEnd,
                            rightAfterStart, segment.afterEnd));
                }

                matches.push(match);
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
        function strings(tokens){
            return tokens.map(function(token){
                return token.string;
            });
        }
        var beforePartners = tagPartners(strings(beforeTokens));
        var afterPartners = tagPartners(strings(afterTokens));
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
     * A TokenWrapper provides a utility for grouping segments of tokens based on whether they're
     * wrappable or not. A tag is considered wrappable if it is closed within the given set of
     * tokens. For example, given the following tokens:
     *
     *      ['</b>', 'this', ' ', 'is', ' ', 'a', ' ', '<b>', 'test', '</b>', '!']
     *
     * The first '</b>' is not considered wrappable since the tag is not fully contained within the
     * array of tokens. The '<b>', 'test', and '</b>' would be a part of the same wrappable segment
     * since the entire bold tag is within the set of tokens.
     *
     * TokenWrapper has a method 'combine' which allows walking over the segments to wrap them in
     * tags.
     *
     * Tags are paired by tagPartners, the same pairing that balanceOperations uses, so that an
     * element balanceOperations kept whole in a change is always marked as a whole here, even
     * when it contains a stray end tag of another name.
     */
    function TokenWrapper(tokens, atomicTagNames){
        this.tokens = tokens;
        var partners = tagPartners(tokens);
        this.notes = tokens.map(function(token, index){
            return {
                isWrappable: isWrappable(token, atomicTagNames),
                insertedTag: partners[index] > index
            };
        });
    }

    /**
     * Wraps the contained tokens in tags based on output given by a map function. Each segment of
     * tokens will be visited. A segment is a continuous run of either all wrappable
     * tokens or unwrappable tokens. The given map function will be called with each segment of
     * tokens and the resulting strings will be combined to form the wrapped HTML.
     *
     * @param {function(boolean, Array.<string>)} mapFn A function called with an array of tokens
     *      and whether those tokens are wrappable or not. The result should be a string.
     */
    TokenWrapper.prototype.combine = function(mapFn, tagFn){
        var notes = this.notes;
        var tokens = this.tokens.slice();
        var segments = tokens.reduce(function(data, token, index){
            if (notes[index].insertedTag){
                tokens[index] = tagFn(tokens[index]);
            }
            if (data.status === null){
                data.status = notes[index].isWrappable;
            }
            var status = notes[index].isWrappable;
            if (status !== data.status){
                data.list.push({
                    isWrappable: data.status,
                    tokens: tokens.slice(data.lastIndex, index)
                });
                data.lastIndex = index;
                data.status = status;
            }
            if (index === tokens.length - 1){
                data.list.push({
                    isWrappable: data.status,
                    tokens: tokens.slice(data.lastIndex, index + 1)
                });
            }
            return data;
        }, {list: [], status: null, lastIndex: 0}).list;

        return segments.map(mapFn).join('');
    };

    /**
     * Wraps and concatenates a list of tokens with a tag. Does not wrap tag tokens,
     * unless they are wrappable (i.e. void and atomic tags).
     *
     * @param {sting} tag The tag name of the wrapper tags.
     * @param {Array.<string>} content The list of tokens to wrap.
     * @param {string} dataPrefix The validated prefix to use in data attributes, or ''.
     * @param {string} className The escaped class name to include in the wrapper tag, or ''.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     */
    function wrap(tag, content, opIndex, dataPrefix, className, atomicTagNames){
        var wrapper = new TokenWrapper(content, atomicTagNames);
        dataPrefix = dataPrefix ? dataPrefix + '-' : '';
        var attrs = ' data-' + dataPrefix + 'operation-index="' + opIndex + '"';
        if (className){
            attrs += ' class="' + className + '"';
        }

        return wrapper.combine(function(segment){
            var val = segment.tokens.join('');
            if (!segment.isWrappable){
                return val;
            }
            if (val.trim()){
                return '<' + tag + attrs + '>' + val + '</' + tag + '>';
            }
            // Whitespace alone gets no marker, but the after document's whitespace is still its
            // text (it matters in <pre> and between elements); the before document's is gone.
            return tag === 'ins' ? val : '';
        }, function(openingTag){
            var dataAttrs = ' data-diff-node="' + tag + '"';
            dataAttrs += ' data-' + dataPrefix + 'operation-index="' + opIndex + '"';

            // A function, so that '$' in the inserted text is never a replacement pattern.
            return openingTag.replace(/>\s*$/, function(end){
                return dataAttrs + end;
            });
        });
    }

    /**
     * OPS.equal/insert/delete/replace are functions that render an operation into
     * HTML content.
     *
     * @param {Object} op The operation that applies to a prticular list of tokens. Has the
     *      following keys:
     *      - {string} action One of ['replace', 'insert', 'delete', 'equal'].
     *      - {number} startInBefore The beginning of the range in the list of before tokens.
     *      - {number} endInBefore The end of the range in the list of before tokens.
     *      - {number} startInAfter The beginning of the range in the list of after tokens.
     *      - {number} endInAfter The end of the range in the list of after tokens.
     * @param {Array.<string>} beforeTokens The before list of tokens.
     * @param {Array.<string>} afterTokens The after list of tokens.
     * @param {number} opIndex The index into the list of operations that identifies the change to
     *      be rendered. This is used to mark wrapped HTML as part of the same operation.
     * @param {string} dataPrefix The validated prefix to use in data attributes, or ''.
     * @param {string} className The escaped class name to include in the wrapper tag, or ''.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {string} The rendering of that operation.
     */
    var OPS = {
        'equal': function(op, beforeTokens, afterTokens, opIndex, dataPrefix, className){
            var tokens = afterTokens.slice(op.startInAfter, op.endInAfter + 1);
            return tokens.reduce(function(prev, curr){
                return prev + curr.string;
            }, '');
        },
        'insert': function(op, beforeTokens, afterTokens, opIndex, dataPrefix, className,
                atomicTagNames){
            var tokens = afterTokens.slice(op.startInAfter, op.endInAfter + 1);
            var val = tokens.map(function(token){
                return token.string;
            });
            return wrap('ins', val, opIndex, dataPrefix, className, atomicTagNames);
        },
        'delete': function(op, beforeTokens, afterTokens, opIndex, dataPrefix, className,
                atomicTagNames){
            var tokens = beforeTokens.slice(op.startInBefore, op.endInBefore + 1);
            var val = tokens.map(function(token){
                return token.string;
            });
            return wrap('del', val, opIndex, dataPrefix, className, atomicTagNames);
        },
        'replace': function(){
            return OPS['delete'].apply(null, arguments) + OPS['insert'].apply(null, arguments);
        }
    };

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
     */
    function renderOperations(beforeTokens, afterTokens, operations, dataPrefix, className,
            atomicTags){
        return render(beforeTokens, afterTokens, operations, validatedDataPrefix(dataPrefix),
            escapedClassName(className), parseAtomicTags(atomicTags));
    }

    /**
     * Renders a list of operations with already validated options, so that diff validates the
     * caller's options once, before any work.
     *
     * @param {Array.<Object>} beforeTokens The before list of tokens.
     * @param {Array.<Object>} afterTokens The after list of tokens.
     * @param {Array.<Object>} operations The list of operations, see renderOperations.
     * @param {string} dataPrefix The validated data attribute prefix, or ''.
     * @param {string} className The escaped class name, or ''.
     * @param {Set.<string>} atomicTagNames The atomic tag names of the current call.
     *
     * @return {string} The rendering of the list of operations.
     */
    function render(beforeTokens, afterTokens, operations, dataPrefix, className, atomicTagNames){
        return operations.reduce(function(rendering, op, index){
            return rendering + OPS[op.action](op, beforeTokens, afterTokens, index, dataPrefix,
                    className, atomicTagNames);
        }, '');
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
     *     list has to be in the form `tag1,tag2,...` e. g. `head,script,style`; each name is a
     *     letter followed by letters, digits or hyphens, compared case-insensitively. If null or
     *     undefined, the default list `iframe,object,math,svg,script,video,head,style,a,textarea`
     *     is used.
     *     The list applies to this call only.
     *
     * @return {string} The combined HTML content with differences wrapped in <ins> and <del> tags.
     * @throws {TypeError} If className, dataPrefix or atomicTags is invalid.
     */
    function diff(before, after, className, dataPrefix, atomicTags){
        // Validate first, so that an invalid option fails the same way whatever the inputs.
        var escapedClass = escapedClassName(className);
        var prefix = validatedDataPrefix(dataPrefix);
        var atomicTagNames = parseAtomicTags(atomicTags);

        if (before === after) return before;

        before = tokenize(before, atomicTagNames);
        after = tokenize(after, atomicTagNames);
        var ops = calculateOperations(before, after);
        return render(before, after, ops, prefix, escapedClass, atomicTagNames);
    }

    diff.htmlToTokens = htmlToTokens;
    diff.findMatchingBlocks = findMatchingBlocks;
    findMatchingBlocks.findBestMatch = findBestMatch;
    findMatchingBlocks.createMap = createMap;
    findMatchingBlocks.createToken = createToken;
    findMatchingBlocks.createSegment = createSegment;
    findMatchingBlocks.getKeyForToken = getKeyForToken;
    diff.calculateOperations = calculateOperations;
    diff.renderOperations = renderOperations;

    if (typeof define === 'function'){
        define([], function(){
          return diff;
        });
    } else if (typeof module !== 'undefined' && module !== null){
        module.exports = diff;
    } else {
        this.htmldiff = diff;
    }
}).call(this);
