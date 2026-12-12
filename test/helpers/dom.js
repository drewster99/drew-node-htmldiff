// Checks a diff with a real HTML5 parser (parse5, a test-only dependency): the browser's reading
// of the output, not the library's. Kept outside test/*.js so that mocha does not load it as a
// spec.
//
// Two checks:
//
// (a) Markers are elements. Every marker the diff writes (`<ins>`/`<del>` with the operation
//     index attribute, `data-diff-node`, `data-diff-deleted-id`) must end up as an element or an
//     attribute in the parsed output, never as text inside raw text (script, textarea, title, …),
//     inside an attribute value, inside a comment or inside CDATA, and never dropped by the
//     parser (a second attribute of the same name on one tag is dropped). So: the number of
//     marker names in the output source equals the number the parsed output has as attribute
//     names plus the number in its text, comment and attribute-value data, and the latter is at
//     most the number in the two inputs' data (an input may hold such names as text). Since 9B
//     only elements made from a start tag in the source count: the parser copies formatting
//     elements, attributes and all, where it reopens or restructures them (9B.8), and a copy
//     has no source location.
//
// (b) Projections. The parsed output is projected to each side and compared with the parsed
//     input of that side:
//     - before: marker <ins> elements and elements with data-diff-node="ins" are removed with
//       their content; marker <del> elements and inert `<template data-diff-node="del">` are
//       unwrapped (a template's content; a deleted template element of the input, whose
//       content holds markers, is kept, see isInertTemplate), and so is the svg foreignObject or MathML mtext
//       marked "del" that holds only such a template (the inert container in foreign content,
//       9B.6); elements with data-diff-node="del" are kept.
//     - after: marker <del> elements, elements with data-diff-node="del" and inert templates are
//       removed with their content; marker <ins> elements are unwrapped; elements with
//       data-diff-node="ins" are kept.
//     - An element with data-diff-node="changed" (the one head of a document whose head changed)
//       is the after document's: kept on both sides, and on the before side the content of
//       `head` is left out of both the projection and the parsed input.
//     Inputs with an html, head or body tag or a doctype are parsed as documents (all three
//     strings then are); others as the content of a body element (see parseHtml). On the
//     before side a document's html, head and body elements are transparent (see
//     TRANSPARENT_ELEMENT_NAMES); on the after side they are compared like other elements.
//     A document's output must have the after document's mode (quirks, limited quirks or no
//     quirks: the doctype decides it, 9B.4).
//     The diff's own attributes are removed from kept elements. Comments are left out of every
//     tree: the tokenizer removes most of them (documented). The after side is compared exactly:
//     namespaces, element names, attributes (sorted by name) and text. The before side is
//     compared by element names and text without whitespace, because these are the documented
//     losses of the before document: an unchanged token is shown in the after document's
//     spelling (attributes the keys ignore, whitespace runs), whitespace only the before
//     document has is not shown, and a deleted element made inert in a template is parsed in
//     the template's (HTML) namespace. A `plaintext` element is compared as its text on the
//     before side: a deleted one cannot be closed, so its old content is shown as text in a
//     <del>.
var parse5 = require('parse5');
var diff = require('../../js/htmldiff');

var HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
var DIFF_NODE_ATTRIBUTE = 'data-diff-node';
var DOCTYPE_CHANGE_ATTRIBUTE = 'data-diff-doctype';
// On the before side (compared without exactness, see the header) a document's html, head and
// body elements are left out of the canonical form (their content is kept, in order): unchanged
// content is shown where the after document has it. On the after side they are kept with their
// attributes (Phase 10, A4-3): the output's root, head and body are the after document's, and
// its head holds what the after document's head holds.
var TRANSPARENT_ELEMENT_NAMES = new Set(['html', 'head', 'body']);
// The marker names counted by check (a), case-insensitively.
var MARKER_NAMES = /operation-index|data-diff-node|data-diff-deleted-id/gi;

/** The operation index attribute name for a prefix, as the browser reads it (lower case). */
function operationIndexAttributeName(dataPrefix){
    return ('data-' + (dataPrefix ? dataPrefix + '-' : '') + 'operation-index').toLowerCase();
}

function attributeValue(node, name){
    for (var i = 0; i < (node.attrs || []).length; i++){
        if (node.attrs[i].name === name){
            return node.attrs[i].value;
        }
    }
    return null;
}

/** The child nodes of a node; for a template, the children of its content. */
function childrenOf(node){
    if (node.nodeName === 'template' && node.content){
        return node.content.childNodes;
    }
    return node.childNodes || [];
}

function countMarkerNames(text){
    var found = text.match(MARKER_NAMES);
    return found ? found.length : 0;
}

/**
 * Counts the marker names in a parsed tree: as attribute names of elements, and inside text,
 * comment and attribute-value data.
 */
function markerNameCounts(node, counts, seenStartTags){
    counts = counts || {attributes: 0, data: 0};
    // A copy the parser made of a formatting element has no source location, or the location
    // of the start tag it copies (see the header); inputs are parsed without locations and
    // every element counts.
    var isCopy = false;
    if (seenStartTags && node.tagName){
        var location = node.sourceCodeLocation;
        var startOffset = location && location.startTag ? location.startTag.startOffset : null;
        isCopy = startOffset === null || seenStartTags.has(startOffset);
        if (startOffset !== null){
            seenStartTags.add(startOffset);
        }
    }
    if (node.nodeName === '#text'){
        counts.data += countMarkerNames(node.value);
    } else if (node.nodeName === '#comment'){
        counts.data += countMarkerNames(node.data);
    } else if (node.nodeName === '#documentType'){
        counts.data += countMarkerNames(node.name || '');
    }
    (isCopy ? [] : node.attrs || []).forEach(function(attribute){
        counts.attributes += countMarkerNames(attribute.name);
        counts.data += countMarkerNames(attribute.value);
    });
    childrenOf(node).forEach(function(child){
        markerNameCounts(child, counts, seenStartTags);
    });
    return counts;
}

function escapeText(text){
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Whether a template marked deleted is the inert container of deleted markup (see inertMarkup in
 * js/htmldiff.js) rather than a deleted template element of the input. The container holds the
 * deleted markup as written, so no marker is inside it; a deleted template element's content
 * is rendered as a deletion, its text in marker <del> elements and its elements marked "del"
 * (Phase 11). An empty one is a template element: the container always holds markup.
 */
function isInertTemplate(node, operationIndexAttribute){
    function holdsMarker(parent){
        return childrenOf(parent).some(function(child){
            return child.tagName && (attributeValue(child, DIFF_NODE_ATTRIBUTE) !== null ||
                ((child.nodeName === 'del' || child.nodeName === 'ins') &&
                    attributeValue(child, operationIndexAttribute) !== null) ||
                holdsMarker(child));
        });
    }
    return childrenOf(node).length > 0 && !holdsMarker(node);
}

/**
 * Whether an element is the inert container the diff uses in svg or MathML content: a
 * foreignObject or mtext marked deleted whose only child is a template marked deleted.
 */
function isInertHolder(node){
    if (node.nodeName !== 'foreignObject' && node.nodeName !== 'mtext'){
        return false;
    }
    var children = node.childNodes || [];
    return children.length === 1 && children[0].nodeName === 'template' &&
        attributeValue(children[0], DIFF_NODE_ATTRIBUTE) === 'del';
}

/**
 * Serializes a parsed tree, projected to one side, in a canonical form (see the header).
 *
 * @param {Object} node A parse5 node.
 * @param {Object} how {side: 'before'|'after'|null (an input: no markers), exact: boolean,
 *    operationIndexAttribute, omitHeadContent: boolean}.
 * @return {string} The canonical form.
 */
function canonical(node, how){
    var parts = [];
    function visit(current, insideHead){
        var name = current.nodeName;
        if (name === '#text'){
            if (!insideHead){
                parts.push(escapeText(how.exact ? current.value :
                    current.value.replace(/\s/g, '')));
            }
            return;
        }
        if (name === '#comment' || name === '#documentType'){
            return;
        }
        if (name === '#document' || name === '#document-fragment'){
            childrenOf(current).forEach(function(child){
                visit(child, insideHead);
            });
            return;
        }
        var isMarker = how.side && (name === 'ins' || name === 'del') &&
            current.namespaceURI === HTML_NAMESPACE &&
            attributeValue(current, how.operationIndexAttribute) !== null &&
            attributeValue(current, DIFF_NODE_ATTRIBUTE) === null;
        var diffNode = how.side ? attributeValue(current, DIFF_NODE_ATTRIBUTE) : null;
        var unwrap = false;
        if (isMarker){
            if ((name === 'ins') === (how.side === 'before')){
                return;
            }
            unwrap = true;
        } else if (diffNode !== null){
            if (diffNode === 'del' && isInertHolder(current)){
                if (how.side === 'after'){
                    return;
                }
                unwrap = true;
            } else if (name === 'template' && diffNode === 'del' &&
                    isInertTemplate(current, how.operationIndexAttribute)){
                if (how.side === 'after'){
                    return;
                }
                unwrap = true;
            } else if ((diffNode === 'ins' && how.side === 'before') ||
                    (diffNode === 'del' && how.side === 'after')){
                return;
            }
        }
        if (!how.exact && name === 'plaintext'){
            unwrap = true;
        }
        var children = childrenOf(current);
        var childInsideHead = insideHead || (how.omitHeadContent && name === 'head');
        if (unwrap){
            children.forEach(function(child){
                visit(child, childInsideHead);
            });
            return;
        }
        if (insideHead){
            return;
        }
        if (!how.exact && current.namespaceURI === HTML_NAMESPACE &&
                TRANSPARENT_ELEMENT_NAMES.has(name)){
            children.forEach(function(child){
                visit(child, childInsideHead);
            });
            return;
        }
        var opening = how.exact ? (current.namespaceURI === HTML_NAMESPACE ? '' :
            current.namespaceURI + ':') + name : name;
        if (how.exact){
            var attributes = (current.attrs || []).filter(function(attribute){
                return !how.side || (attribute.name !== DIFF_NODE_ATTRIBUTE &&
                    attribute.name !== DOCTYPE_CHANGE_ATTRIBUTE &&
                    attribute.name !== how.operationIndexAttribute);
            }).map(function(attribute){
                var attributeName = (attribute.namespace ? attribute.namespace + ':' : '') +
                    attribute.name;
                return attributeName + '=' + JSON.stringify(attribute.value);
            }).sort();
            opening += attributes.length ? ' ' + attributes.join(' ') : '';
        }
        parts.push('<' + opening + '>');
        children.forEach(function(child){
            visit(child, childInsideHead);
        });
        parts.push('</' + name + '>');
    }
    visit(node, false);
    return parts.join('');
}

// A document, as opposed to a fragment: it has an html, head or body tag or a doctype.
var DOCUMENT_MARKUP = /<(?:html|head|body)[\s\/>]|<!doctype/i;

function isDocument(html){
    return DOCUMENT_MARKUP.test(html);
}

// The body element that fragments are parsed in, as a page that shows the diff would.
var BODY_CONTEXT = (function(){
    var html = parse5.parse('').childNodes[0];
    return html.childNodes[1];
})();

/**
 * Parses HTML as the browser would show it: a document as a document; a fragment as the
 * content of a body element, so that whitespace at its start and metadata (a script, a style)
 * stay where they are rather than moving into an implied head.
 */
function parseHtml(html, asDocument, withLocations){
    var options = {sourceCodeLocationInfo: !!withLocations};
    return asDocument ? parse5.parse(html, options) :
        parse5.parseFragment(BODY_CONTEXT, html, options);
}

function hasChangedElement(node){
    if (attributeValue(node, DIFF_NODE_ATTRIBUTE) === 'changed'){
        return true;
    }
    return childrenOf(node).some(hasChangedElement);
}

/**
 * Lists the problems the parse5 checks find in a diff (see the header).
 *
 * @param {string} before The before document.
 * @param {string} after The after document.
 * @param {string} output The diff of the two.
 * @param {Object} [options] {dataPrefix} as passed to diff.
 * @return {Array.<string>} One message per problem; empty if both checks pass.
 */
function domProblems(before, after, output, options){
    var operationIndexAttribute = operationIndexAttributeName(options && options.dataPrefix);
    var problems = [];
    var asDocument = isDocument(before) || isDocument(after);
    var parsedOutput = parseHtml(output, asDocument, true);
    var parsedBefore = parseHtml(before, asDocument);
    var parsedAfter = parseHtml(after, asDocument);

    var outputCounts = markerNameCounts(parsedOutput, null, new Set());
    var inputData = markerNameCounts(parsedBefore).data + markerNameCounts(parsedAfter).data;
    var sourceCount = countMarkerNames(output);
    if (sourceCount !== outputCounts.attributes + outputCounts.data){
        problems.push('marker names in the source: ' + sourceCount + ', in the parsed output: ' +
            (outputCounts.attributes + outputCounts.data) + ' (the parser dropped some)');
    }
    if (outputCounts.data > inputData){
        problems.push('marker names in text, comments or attribute values: ' + outputCounts.data +
            ' in the output, ' + inputData + ' in the inputs');
    }

    if (asDocument && parsedOutput.mode !== parsedAfter.mode){
        problems.push('document mode: output ' + parsedOutput.mode + ', after document ' +
            parsedAfter.mode);
    }

    var omitHeadContent = hasChangedElement(parsedOutput);
    var projectedBefore = canonical(parsedOutput, {side: 'before', exact: false,
        operationIndexAttribute: operationIndexAttribute, omitHeadContent: omitHeadContent});
    var expectedBefore = canonical(parsedBefore, {side: null, exact: false,
        omitHeadContent: omitHeadContent});
    if (projectedBefore !== expectedBefore){
        problems.push('before side differs:\n  projected ' + projectedBefore + '\n  parsed    ' +
            expectedBefore);
    }
    var projectedAfter = canonical(parsedOutput, {side: 'after', exact: true,
        operationIndexAttribute: operationIndexAttribute});
    var expectedAfter = canonical(parsedAfter, {side: null, exact: true});
    if (projectedAfter !== expectedAfter){
        problems.push('after side differs:\n  projected ' + projectedAfter + '\n  parsed    ' +
            expectedAfter);
    }
    return problems;
}

/**
 * Diffs two documents and expects both parse5 checks to pass (see the header).
 *
 * @param {string} before The before document.
 * @param {string} after The after document.
 * @param {Object} [options] {className, dataPrefix, atomicTags} for diff.
 * @return {string} The diff, for further checks.
 */
function expectDomProjections(before, after, options){
    options = options || {};
    var output = diff(before, after, options.className, options.dataPrefix, options.atomicTags);
    expect(domProblems(before, after, output, options), output).to.eql([]);
    return output;
}

/**
 * Whether a document has structure the library does not model (the documented remainder of
 * 9B.8; see readStructure in js/htmldiff.js), where the projection checks cannot hold:
 * - misnesting inside an atomic element: the element is one token, so a formatting element
 *   opened inside it and reopened by the parser after it (`<a href="x"><b>1</a>2`), or an
 *   element the parser moves out of it, is invisible to the pairing;
 * - breakout start tags in svg or MathML content (`<svg><p>`), which end the foreign content;
 * - foster parenting: content written directly in a table, outside its cells, which the
 *   parser moves before the table.
 * Each shows as an element whose start tag lies inside the source of such an element (an
 * atomic token, an outermost svg or math element, a table) but which the parser did not put
 * inside it. Before 9B the filter was dom.modeledAsHtml, which rejected every input that is not
 * properly nested (the adoption agency case `<b>a<p>b</b>c</p>`); the library models those
 * now.
 *
 * @param {string} html A document.
 * @param {string|null} [atomicTags] The atomic tags of the diff.
 * @return {boolean} True if the document is outside the model.
 */
function outsideModel(html, atomicTags){
    var tree = parseHtml(html, isDocument(html), true);
    // Every element with a start tag in the source: {offset, ancestors (a Set of offsets)}.
    var located = [];
    var elementAt = new Map();
    (function visit(node, ancestors){
        var offset = null;
        if (node.tagName && node.sourceCodeLocation && node.sourceCodeLocation.startTag){
            offset = node.sourceCodeLocation.startTag.startOffset;
            located.push({offset: offset, ancestors: ancestors, node: node});
            if (!elementAt.has(offset)){
                elementAt.set(offset, node);
            }
        }
        var inner = offset === null ? ancestors : new Set(ancestors).add(offset);
        childrenOf(node).forEach(function(child){
            visit(child, inner);
        });
    })(tree, new Set());

    var ranges = [];
    located.forEach(function(element){
        var node = element.node;
        var parent = node.parentNode;
        var isForeign = node.namespaceURI !== HTML_NAMESPACE;
        var parentForeign = parent && parent.namespaceURI && parent.namespaceURI !== HTML_NAMESPACE;
        if ((isForeign && !parentForeign) || (!isForeign && node.nodeName === 'table')){
            var end = node.sourceCodeLocation.endTag ? node.sourceCodeLocation.endTag.endOffset :
                html.length;
            ranges.push({start: element.offset, end: end});
        }
    });
    var position = 0;
    diff.htmlToTokens(html, atomicTags).forEach(function(token){
        // Removed comments are not in the tokens: find each token's text from the last end.
        var start = token.string ? html.indexOf(token.string, position) : position;
        position = start + token.string.length;
        if (/^<[A-Za-z]/.test(token.string) && !token.unterminated &&
                (token.closedByEndOfInput || /<\/[A-Za-z][^>]*>\s*$/.test(token.string)) &&
                !/^<[^>]*>$/.test(token.string)){
            ranges.push({start: start, end: position});
        }
    });
    return ranges.some(function(range){
        return located.some(function(element){
            return element.offset > range.start && element.offset < range.end &&
                !element.ancestors.has(range.start) && elementAt.has(range.start);
        });
    });
}

module.exports = {
    outsideModel: outsideModel,
    domProblems: domProblems,
    expectDomProjections: expectDomProjections
};
