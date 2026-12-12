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
//     most the number in the two inputs' data (an input may hold such names as text).
//
// (b) Projections. The parsed output is projected to each side and compared with the parsed
//     input of that side:
//     - before: marker <ins> elements and elements with data-diff-node="ins" are removed with
//       their content; marker <del> elements and inert `<template data-diff-node="del">` are
//       unwrapped (a template's content); elements with data-diff-node="del" are kept.
//     - after: marker <del> elements, elements with data-diff-node="del" and inert templates are
//       removed with their content; marker <ins> elements are unwrapped; elements with
//       data-diff-node="ins" are kept.
//     - An element with data-diff-node="changed" (the one head of a document whose head changed)
//       is the after document's: kept on both sides, and on the before side the content of
//       `head` is left out of both the projection and the parsed input.
//     Inputs with an html, head or body tag or a doctype are parsed as documents (all three
//     strings then are); others as the content of a body element (see parseHtml). A
//     document's html, head and body elements are transparent (see TRANSPARENT_ELEMENT_NAMES).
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
var structure = require('./structure');

var HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
var DIFF_NODE_ATTRIBUTE = 'data-diff-node';
// A document's html, head and body elements are left out of the canonical form (their content is
// kept, in order): metadata at the start of a document is parsed into the head, and when the diff
// puts a marker or text first, the same element lands in the body; that is the same content in
// the same order. Duplicate heads are checked by the specs.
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
function markerNameCounts(node, counts){
    counts = counts || {attributes: 0, data: 0};
    if (node.nodeName === '#text'){
        counts.data += countMarkerNames(node.value);
    } else if (node.nodeName === '#comment'){
        counts.data += countMarkerNames(node.data);
    } else if (node.nodeName === '#documentType'){
        counts.data += countMarkerNames(node.name || '');
    }
    (node.attrs || []).forEach(function(attribute){
        counts.attributes += countMarkerNames(attribute.name);
        counts.data += countMarkerNames(attribute.value);
    });
    childrenOf(node).forEach(function(child){
        markerNameCounts(child, counts);
    });
    return counts;
}

function escapeText(text){
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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
            if (name === 'template' && diffNode === 'del'){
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
        if (current.namespaceURI === HTML_NAMESPACE && TRANSPARENT_ELEMENT_NAMES.has(name)){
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
function parseHtml(html, asDocument){
    return asDocument ? parse5.parse(html) : parse5.parseFragment(BODY_CONTEXT, html);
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
    var parsedOutput = parseHtml(output, asDocument);
    var parsedBefore = parseHtml(before, asDocument);
    var parsedAfter = parseHtml(after, asDocument);

    var outputCounts = markerNameCounts(parsedOutput);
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
 * Whether the library's model of HTML element structure (optional end tags, as in
 * test/helpers/structure.js) agrees with the HTML parser for a document: the document parses
 * to the same tree as the document with every implied end tag written out. Not so where the
 * parser restructures misnested markup (the adoption agency algorithm for `<b>a<p>b</b>`,
 * foster parenting in tables), which neither models; the projection check cannot hold there.
 *
 * @param {string} html A document.
 * @return {boolean} True if the models agree.
 */
function modeledAsHtml(html){
    if (structure.nestingErrors(html).length){
        return false;
    }
    var asDocument = isDocument(html);
    var how = {side: null, exact: true};
    return canonical(parseHtml(html, asDocument), how) ===
        canonical(parseHtml(structure.explicitEndTags(html), asDocument), how);
}

module.exports = {
    modeledAsHtml: modeledAsHtml,
    domProblems: domProblems,
    expectDomProjections: expectDomProjections
};
