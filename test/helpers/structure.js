// Structural checks shared by the specs: whether HTML is properly nested, and rebuilding either
// document from a diff. Kept outside test/*.js so that mocha does not load it as a spec.
var diff = require('../../js/htmldiff');

var VOID_ELEMENT_NAMES = ['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame',
    'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr'];
var RAW_TEXT_ELEMENT_NAMES = ['script', 'style', 'textarea', 'title', 'xmp', 'iframe',
    'noembed', 'noframes', 'noscript', 'plaintext'];
var FOREIGN_ELEMENT_NAMES = ['svg', 'math'];
var TAG_START = /<(\/?)([A-Za-z][^\s\/>]*)/y;
var INSERTED_OR_DELETED_TEXT = /^<(ins|del) data-operation-index="\d+">$/;
var END_OF_INSERTED_OR_DELETED_TEXT = /^<\/(ins|del)>$/;
var CHANGED_ELEMENT = / data-diff-node="(ins|del|changed)" data-operation-index="\d+"/;
var ELEMENT_TAG = /^<(\/?)([A-Za-z][^\s\/>]*)/;

// HTML's optional end tags ("Optional tags" in the HTML standard): for each element whose end tag
// may be omitted, the start tags that end it when they follow it. Every one of these may also end
// with its parent (a p only when its parent is not one of P_PARENTS_KEEPING_IT_OPEN).
var CLOSED_BY_START_TAGS = {
    li: ['li'],
    dt: ['dt', 'dd'],
    dd: ['dd', 'dt'],
    p: ['address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl',
        'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'header', 'hgroup', 'hr', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'search', 'section',
        'table', 'ul'],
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
var P_PARENTS_KEEPING_IT_OPEN = ['a', 'audio', 'del', 'ins', 'map', 'noscript', 'video'];
// The formatting elements: their end tag never implies the end of an element inside them; the
// parser's adoption agency algorithm restructures such input (`<b><p>x</b>`), which is not
// properly nested (since 9B, which models it in the library).
var FORMATTING_ELEMENT_NAMES = ['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small',
    'strike', 'strong', 'tt', 'u'];

/** Lower-cases ASCII letters only, as HTML folds tag names. */
function asciiLowerCase(text){
    return text.replace(/[A-Z]/g, function(letter){
        return letter.toLowerCase();
    });
}

function isWhitespace(character){
    return character === ' ' || character === '\t' || character === '\n' || character === '\f' ||
        character === '\r';
}

/**
 * Reads the attributes of a tag from just after its name, as HTML does: a quote opens a value
 * only right after "=" (with optional whitespace), an "=" that starts a name belongs to the
 * name, and a "/" is self-closing only when it comes right before ">" outside a value.
 *
 * @return {{end: number, selfClosing: boolean}|null} The index after the ">", or null if the
 *    tag runs to the end of the input.
 */
function readTagAttributes(html, position){
    var selfClosing = false;
    while (position < html.length){
        var character = html[position];
        if (character === '>'){
            return {end: position + 1, selfClosing: selfClosing};
        }
        selfClosing = character === '/';
        if (character === '/' || isWhitespace(character)){
            position++;
            continue;
        }
        // An attribute name: its first character may be "=".
        position++;
        while (position < html.length && !isWhitespace(html[position]) &&
                '/>='.indexOf(html[position]) === -1){
            position++;
        }
        while (position < html.length && isWhitespace(html[position])){
            position++;
        }
        if (html[position] !== '='){
            continue;
        }
        position++;
        while (position < html.length && isWhitespace(html[position])){
            position++;
        }
        var quote = html[position];
        if (quote === '"' || quote === '\''){
            var close = html.indexOf(quote, position + 1);
            if (close === -1){
                return null;
            }
            position = close + 1;
        } else {
            while (position < html.length && !isWhitespace(html[position]) &&
                    html[position] !== '>'){
                position++;
            }
        }
    }
    return null;
}

/**
 * Whether a whole token is a start tag that ends in the self-closing "/>". Since 8B the slash
 * makes only foreign (svg, math) elements complete; see isCompleteStartTag.
 */
function isSelfClosingTag(string){
    var tag = ELEMENT_TAG.exec(string);
    var read = tag && tag[1] !== '/' && readTagAttributes(string, tag[0].length);
    return !!read && read.end === string.length && read.selfClosing;
}

/**
 * Whether a start tag needs no end tag: a void element, or a self-closing tag in foreign content
 * (or of svg or math themselves). HTML ignores the "/" of `<div/>`: it is a start tag.
 */
function isCompleteStartTag(name, selfClosing, inForeignContent){
    return VOID_ELEMENT_NAMES.indexOf(name) !== -1 ||
        (selfClosing && (inForeignContent || FOREIGN_ELEMENT_NAMES.indexOf(name) !== -1));
}

/**
 * Reads the element structure of an HTML string the way HTML's optional end tag rules do,
 * written independently of the library's tokenizer and pairing, so that the library cannot vouch
 * for its own output. Comments, `<!…>` and `<?…>` markup are skipped; void elements and
 * self-closing foreign tags are complete; the content of raw text elements (script, style, …)
 * is skipped to their end tag; a `>` inside a quoted attribute value does not end a tag. An end
 * that HTML implies (an `li` before the next `li` or before `</ul>`, a `p` before a `div`, …) is
 * recorded where it falls.
 *
 * @return {{errors: Array.<string>, impliedEnds: Array.<{at: number, name: string}>}} One message
 *    per nesting problem (an end tag that does not close the innermost open element, once implied
 *    ends are applied; an element never closed), and every implied end, in document order.
 */
function readElements(html){
    var errors = [];
    var impliedEnds = [];
    var open = [];

    function inForeignContent(){
        return open.length > 0 && open[open.length - 1].foreign;
    }
    // Whether the open element at `index` may end because its parent ends.
    function mayEndWithParent(index){
        var element = open[index];
        if (element.foreign || !CLOSED_BY_START_TAGS.hasOwnProperty(element.name) &&
                element.name !== 'colgroup'){
            return false;
        }
        if (element.name === 'p' && index > 0){
            var parent = open[index - 1].name;
            return P_PARENTS_KEEPING_IT_OPEN.indexOf(parent) === -1 && parent.indexOf('-') === -1;
        }
        return true;
    }
    function isClosedByStartTag(element, name){
        if (element.foreign){
            return false;
        }
        if (element.name === 'colgroup'){
            return name !== 'col' && name !== 'template';
        }
        var closers = CLOSED_BY_START_TAGS[element.name];
        return !!closers && closers.indexOf(name) !== -1;
    }
    function closeDownTo(depth, at){
        while (open.length > depth){
            impliedEnds.push({at: at, name: open.pop().name});
        }
    }
    function startTag(name, at){
        if (inForeignContent()){
            return;
        }
        // The deepest element this start tag ends, reached only through elements that may end
        // with their parent.
        var target = -1;
        for (var index = open.length - 1; index >= 0; index--){
            if (isClosedByStartTag(open[index], name)){
                target = index;
            }
            if (!mayEndWithParent(index)){
                break;
            }
        }
        if (target !== -1){
            closeDownTo(target, at);
        }
    }
    function endTag(name, at){
        var index = open.length - 1;
        while (index >= 0 && open[index].name !== name){
            index--;
        }
        if (index === -1){
            errors.push('</' + name + '> at ' + at + ' closes nothing');
            return;
        }
        // Elements left open inside it end here: implied where HTML allows it, otherwise a
        // nesting error. A formatting element's end tag ends nothing inside it.
        var isFormatting = FORMATTING_ELEMENT_NAMES.indexOf(name) !== -1;
        while (open.length > index + 1){
            if (!isFormatting && mayEndWithParent(open.length - 1)){
                impliedEnds.push({at: at, name: open.pop().name});
            } else {
                var unclosed = open.pop();
                errors.push('</' + name + '> at ' + at + ' closes <' + unclosed.name +
                    '> from ' + unclosed.at);
            }
        }
        open.pop();
    }

    var index = 0;
    var end = html.length;
    while (index < html.length){
        var lt = html.indexOf('<', index);
        if (lt === -1){
            break;
        }
        if (html.startsWith('<!--', lt)){
            var commentEnd = html.indexOf('-->', lt + 4);
            index = commentEnd === -1 ? html.length : commentEnd + 3;
            continue;
        }
        if (inForeignContent() && html.startsWith('<![CDATA[', lt)){
            var cdataEnd = html.indexOf(']]>', lt + 9);
            index = cdataEnd === -1 ? html.length : cdataEnd + 3;
            continue;
        }
        if (html[lt + 1] === '!' || html[lt + 1] === '?'){
            var markupEnd = html.indexOf('>', lt);
            index = markupEnd === -1 ? html.length : markupEnd + 1;
            continue;
        }
        TAG_START.lastIndex = lt;
        var tag = TAG_START.exec(html);
        if (!tag){
            index = lt + 1;
            continue;
        }
        var read = readTagAttributes(html, TAG_START.lastIndex);
        if (!read){
            errors.push('unterminated tag at ' + lt);
            end = lt;
            break;
        }
        index = read.end;
        var name = asciiLowerCase(tag[2]);
        if (tag[1] === '/'){
            endTag(name, lt);
            continue;
        }
        startTag(name, lt);
        var foreign = inForeignContent();
        if (isCompleteStartTag(name, read.selfClosing, foreign)){
            continue;
        }
        if (!foreign && RAW_TEXT_ELEMENT_NAMES.indexOf(name) !== -1){
            var close = asciiLowerCase(html).indexOf('</' + name, index);
            if (close === -1){
                errors.push('<' + name + '> at ' + lt + ' never closed');
                end = lt;
                break;
            }
            index = html.indexOf('>', close) + 1;
            continue;
        }
        open.push({name: name, at: lt,
            foreign: foreign || FOREIGN_ELEMENT_NAMES.indexOf(name) !== -1});
    }
    while (open.length){
        if (mayEndWithParent(open.length - 1)){
            impliedEnds.push({at: end, name: open.pop().name});
        } else {
            var element = open.pop();
            errors.push('<' + element.name + '> at ' + element.at + ' never closed');
        }
    }
    return {errors: errors, impliedEnds: impliedEnds};
}

/**
 * Lists where the element tags of an HTML string are not properly nested: an end tag that does
 * not close the innermost open element (after the ends HTML implies), or an element never
 * closed. See readElements.
 *
 * @param {string} html The HTML to check.
 *
 * @return {Array.<string>} One message per problem; empty if properly nested.
 */
function nestingErrors(html){
    return readElements(html).errors;
}

/**
 * The HTML with every end tag HTML implies written out, so that two spellings of one element
 * structure (`<ul><li>a</ul>` and `<ul><li>a</li></ul>`) compare equal.
 */
function explicitEndTags(html){
    var parts = [];
    var position = 0;
    readElements(html).impliedEnds.forEach(function(implied){
        parts.push(html.slice(position, implied.at), '</' + implied.name + '>');
        position = implied.at;
    });
    parts.push(html.slice(position));
    return parts.join('');
}

/**
 * The document as the library reads it: its tokens joined. Comments are removed by the
 * tokenizer (documented behavior), so they cannot be in the diff either.
 */
function readable(html, atomicTags){
    return diff.htmlToTokens(html, atomicTags).map(function(token){
        return token.string;
    }).join('');
}

// The controls a deleted copy of which the diff disables (Phase 10, A4-10).
var SUBMITTING_CONTROL_NAMES = ['input', 'select', 'textarea', 'button', 'fieldset'];
var INERT_HOLDER_START = /^<(foreignObject|mtext) data-diff-node="del" data-operation-index="\d+">/;
var INERT_TEMPLATE_START = /^<template data-diff-node="del" data-operation-index="\d+">/;

/**
 * Undoes, inside one token of the diff (a deleted whole element), what the diff does to deleted
 * markup since 9B: inert containers around active or embedded descendants (a marked template,
 * in svg or MathML inside a marked foreignObject or mtext) are unwrapped, and attributes renamed
 * with the data-diff-deleted- prefix (id, event handlers, autoplay, autofocus) get their names
 * back, in every start tag of the token. Read with the library's tokenizer, so that raw text
 * (a script holding "</template>") is not taken for tags.
 */
function restoredDeletedMarkup(string){
    var strings = diff.htmlToTokens(string, 'z').map(function(token){
        return token.string;
    });
    var parts = [];
    // The depths (counting template start tags) at which an unwrapped template ends, and
    // whether a holder end tag follows it.
    var unwrapped = [];
    var depth = 0;
    for (var i = 0; i < strings.length; i++){
        var part = strings[i];
        if (INERT_HOLDER_START.test(part) && i + 1 < strings.length &&
                INERT_TEMPLATE_START.test(strings[i + 1])){
            depth++;
            unwrapped.push({depth: depth, holder: true});
            i++;
            continue;
        }
        if (INERT_TEMPLATE_START.test(part)){
            depth++;
            unwrapped.push({depth: depth, holder: false});
            continue;
        }
        if (/^<template[\s>]/i.test(part)){
            depth++;
        } else if (/^<\/template\s*>$/i.test(part)){
            var top = unwrapped[unwrapped.length - 1];
            if (top && top.depth === depth){
                unwrapped.pop();
                depth--;
                if (top.holder){
                    i++;
                }
                continue;
            }
            depth--;
        }
        if (/^<[A-Za-z]/.test(part)){
            var tag = ELEMENT_TAG.exec(part);
            var read = readTagAttributes(part, tag[0].length);
            var end = read ? read.end : part.length;
            var startTag = part.slice(0, end);
            if (SUBMITTING_CONTROL_NAMES.indexOf(asciiLowerCase(tag[2])) !== -1){
                // Phase 10 (A4-10): the `disabled` the diff adds last to a deleted control.
                startTag = startTag.replace(/ disabled(\/?>)$/, '$1');
            }
            part = startTag.replace(/(\s)data-diff-deleted-(?=[^\s=\/>])/g, '$1') +
                part.slice(end);
        }
        parts.push(part);
    }
    return parts.join('');
}

/**
 * Rebuilds one side from a diff: drops the other side's <ins>/<del> elements and the
 * elements marked with its data-diff-node (start tag to paired end tag, with content; a void
 * element alone), unwraps this side's markers and removes the data-diff-node attributes. Since
 * 8B: a deleted active element is inside `<template data-diff-node="del">`, unwrapped for the
 * old side; a deleted element's `id` is `data-diff-deleted-id`, renamed back for the old side;
 * a changed head (`data-diff-node="changed"`) is the new head, kept on both sides (the old head
 * is not in the diff).
 *
 * @param {string} output The diff.
 * @param {string} side 'before' or 'after'.
 * @param {string|null} atomicTags The atomic tags the diff was made with.
 *
 * @return {string} The rebuilt document.
 */
function reconstruct(output, side, atomicTags){
    var dropped = side === 'before' ? 'ins' : 'del';
    var strings = diff.htmlToTokens(output, atomicTags).map(function(token){
        return token.string;
    });
    var kept = [];
    // Depths at which an unwrapped template's end tag is to be dropped.
    var unwrappedTemplates = [];
    var templateDepth = 0;
    // Whether the strings read are inside a kept <del> marker (deleted content, before side).
    var inDeletedRun = false;
    for (var i = 0; i < strings.length; i++){
        var string = strings[i];
        var marker = INSERTED_OR_DELETED_TEXT.exec(string);
        if (marker){
            if (marker[1] === dropped){
                do {
                    i++;
                } while (i < strings.length && !END_OF_INSERTED_OR_DELETED_TEXT.test(strings[i]));
            } else {
                inDeletedRun = marker[1] === 'del';
            }
            continue;
        }
        if (END_OF_INSERTED_OR_DELETED_TEXT.test(string)){
            inDeletedRun = false;
            continue;
        }
        var tag = ELEMENT_TAG.exec(string);
        var tagName = tag && asciiLowerCase(tag[2]);
        if (tagName === 'template'){
            if (tag[1] === '/'){
                if (unwrappedTemplates.length &&
                        unwrappedTemplates[unwrappedTemplates.length - 1] === templateDepth){
                    unwrappedTemplates.pop();
                    templateDepth--;
                    continue;
                }
                templateDepth--;
            } else {
                templateDepth++;
            }
        }
        // Only the token's own (leading) start tag: since 9B a deleted whole element can hold
        // marked inert templates.
        var leadingTagEnd = string.length;
        if (tag && tag[1] !== '/'){
            var leadingRead = readTagAttributes(string, tag[0].length);
            leadingTagEnd = leadingRead ? leadingRead.end : string.length;
        }
        var changed = CHANGED_ELEMENT.exec(string.slice(0, leadingTagEnd));
        if (changed && changed[1] === dropped){
            var name = tagName;
            var read = readTagAttributes(string, tag[0].length);
            if (!isCompleteStartTag(name, !!read && read.selfClosing, false)){
                var depth = 1;
                while (depth && i + 1 < strings.length){
                    i++;
                    var inner = ELEMENT_TAG.exec(strings[i]);
                    if (inner && asciiLowerCase(inner[2]) === name &&
                            !(isSelfClosingTag(strings[i].trim()) &&
                                FOREIGN_ELEMENT_NAMES.indexOf(name) !== -1)){
                        depth += inner[1] === '/' ? -1 : 1;
                    }
                }
            }
            if (name === 'template'){
                templateDepth--;
            }
            continue;
        }
        if (changed && tagName === 'template' && changed[1] === 'del'){
            // The old side's active element, made inert by the template: unwrap it.
            unwrappedTemplates.push(templateDepth);
            continue;
        }
        if (changed){
            string = string.slice(0, leadingTagEnd).replace(CHANGED_ELEMENT, '') +
                string.slice(leadingTagEnd);
        }
        if (side === 'before' && tag && tag[1] !== '/' && (string.indexOf('data-diff-') !== -1 ||
                inDeletedRun || (changed && changed[1] === 'del'))){
            string = restoredDeletedMarkup(string);
        }
        kept.push(string);
    }
    return kept.join('');
}

/**
 * The key of a token for the before-side comparison: a whitespace token's key without its
 * collapsible (HTML) whitespace, so that only non-breaking and other Unicode spaces remain;
 * any other key as it is. Since 9A a non-breaking space is not a space, and a run such as
 * `&nbsp; ` is one token, so the collapsible part is removed from the key rather than the
 * token dropped.
 */
function comparableKey(token){
    return /^\s+$/.test(token.key) ? token.key.replace(/[ \t\n\f\r]+/g, '') : token.key;
}

/**
 * The keys of a document joined, without collapsible whitespace (see comparableKey). Keys,
 * because an unchanged token is shown in the after document's spelling (the keys are equal);
 * without collapsible whitespace, because whitespace that only the before document has gets no
 * marker and is not shown (5.1), which also joins the words around it, and whitespace only
 * the after document has is shown unmarked.
 */
function joinedKeys(html, atomicTags){
    return diff.htmlToTokens(html, atomicTags).map(comparableKey).join('');
}

var DEFAULT_ATOMIC_TAGS = 'iframe,object,math,svg,script,video,head,style,a,textarea';

function atomicTagNames(atomicTags){
    return (atomicTags === null || atomicTags === undefined ? DEFAULT_ATOMIC_TAGS : atomicTags)
        .split(',').map(function(name){
            return asciiLowerCase(name.trim());
        }).concat(RAW_TEXT_ELEMENT_NAMES);
}

/**
 * The keys of a document joined, without whitespace and without the element tags that have no
 * partner in the document. A start tag's partner is the next end tag of the same name that
 * closes it; an end tag closes the innermost open element of its name, leaving the elements
 * opened inside it unpaired, and an end tag with no open element of its name is unpaired.
 * Written independently of the library's pairing.
 */
function keysWithoutUnpairedTags(html, atomicTags){
    var atomicNames = atomicTagNames(atomicTags);
    var tokens = diff.htmlToTokens(html, atomicTags);
    var paired = tokens.map(function(){
        return false;
    });
    var open = [];
    tokens.forEach(function(token, index){
        // Since 8B an end tag that HTML implies is a token of its own, with no text.
        var string = token.implied ? token.key : token.string.trim();
        var tag = ELEMENT_TAG.exec(string);
        if (!tag || string[string.length - 1] !== '>'){
            return;
        }
        var name = asciiLowerCase(tag[2]);
        if (tag[1] !== '/'){
            if (atomicNames.indexOf(name) === -1 &&
                    !isCompleteStartTag(name, isSelfClosingTag(string), false)){
                open.push({name: name, index: index});
            } else {
                paired[index] = true;
            }
            return;
        }
        for (var depth = open.length - 1; depth >= 0; depth--){
            if (open[depth].name === name){
                paired[open[depth].index] = true;
                paired[index] = true;
                open.length = depth;
                return;
            }
        }
    });
    return tokens.filter(function(token, index){
        return paired[index] || (!token.implied && !ELEMENT_TAG.test(token.string.trim()));
    }).map(comparableKey).join('');
}

/**
 * Checks that both documents can be rebuilt from their diff, structure included, and that the
 * diff is properly nested. When both documents are properly nested: the after document exactly
 * (up to the end tags HTML implies, see explicitEndTags), and the before document's keys without
 * whitespace. These are the documented losses: comments
 * (removed by the tokenizer), the before document's spelling of unchanged tokens, and
 * whitespace only the before document has. Since 9A the parse5 checks of test/helpers/dom.js
 * must pass too; since 9B for every input outside the documented remainder (see
 * dom.outsideModel), not only properly nested ones.
 *
 * A document that is not properly nested has tags without a partner; no balanced change can
 * hold them, and they are emitted unmarked, as before Phase 7. For such inputs, both sides are
 * compared without those tags (every paired tag, text and atomic token is still compared).
 *
 * @return {string} The diff, for further checks.
 */
function expectBothSidesRebuilt(before, after, atomicTags){
    var output = diff(before, after, null, null, atomicTags);
    var rebuiltBefore = reconstruct(output, 'before', atomicTags);
    var rebuiltAfter = reconstruct(output, 'after', atomicTags);
    if (nestingErrors(before).length === 0 && nestingErrors(after).length === 0){
        expect(nestingErrors(output)).to.eql([]);
        // Since 8B an element in a change has its end tag written out even where the new
        // document leaves it to HTML to imply; that is the same element structure.
        expect(explicitEndTags(rebuiltAfter)).to.equal(explicitEndTags(readable(after, atomicTags)));
        expect(joinedKeys(rebuiltBefore, atomicTags)).to.equal(joinedKeys(before, atomicTags));
    } else {
        expect(keysWithoutUnpairedTags(rebuiltAfter, atomicTags))
            .to.equal(keysWithoutUnpairedTags(after, atomicTags));
        expect(keysWithoutUnpairedTags(rebuiltBefore, atomicTags))
            .to.equal(keysWithoutUnpairedTags(before, atomicTags));
    }
    // Since 9A, also as a real HTML parser reads the output (required here, not at the top:
    // dom.js requires this file). Since 9B for every input, properly nested or not, select
    // content included, outside the documented remainder (see dom.outsideModel).
    var dom = require('./dom');
    if (!dom.outsideModel(before, atomicTags) && !dom.outsideModel(after, atomicTags)){
        expect(dom.domProblems(before, after, output), output).to.eql([]);
    }
    return output;
}

/**
 * A seeded random document of the given number of words from a small vocabulary, so that
 * many keys are popular, and a copy with seeded random edits.
 */
function randomDocumentPair(seed, wordCount){
    var state = seed;
    function random(limit){
        state = (state * 1103515245 + 12345) % 2147483648;
        return state % limit;
    }
    var vocabulary = ['the', 'a', 'dog', 'cat', 'bites', 'man', '.', ',', 'and', 'of',
        '<b>x</b>', '<br>', '<a href="/x">link</a>', 'über', '1,000'];
    var words = [];
    for (var i = 0; i < wordCount; i++){
        words.push(vocabulary[random(vocabulary.length)] + (random(5) ? '' : ' word' + i));
    }
    var edited = words.slice();
    for (var edit = 0; edit < wordCount / 20; edit++){
        var position = random(edited.length);
        var kind = random(3);
        if (kind === 0){
            edited.splice(position, 1);
        } else if (kind === 1){
            edited.splice(position, 0, vocabulary[random(vocabulary.length)]);
        } else {
            edited[position] = vocabulary[random(vocabulary.length)];
        }
    }
    function html(list){
        var parts = [];
        for (var i = 0; i < list.length; i += 12){
            parts.push('<p>' + list.slice(i, i + 12).join(' ') + '</p>');
        }
        return parts.join('\n');
    }
    return {before: html(words), after: html(edited)};
}

module.exports = {
    asciiLowerCase: asciiLowerCase,
    isSelfClosingTag: isSelfClosingTag,
    isCompleteStartTag: isCompleteStartTag,
    nestingErrors: nestingErrors,
    explicitEndTags: explicitEndTags,
    readable: readable,
    reconstruct: reconstruct,
    joinedKeys: joinedKeys,
    keysWithoutUnpairedTags: keysWithoutUnpairedTags,
    expectBothSidesRebuilt: expectBothSidesRebuilt,
    randomDocumentPair: randomDocumentPair
};
