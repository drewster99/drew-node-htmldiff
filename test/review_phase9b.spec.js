// Phase 9B of docs/plans/2026-12-11-review-fixes.md: rendering and key fixes from the third review
// (Review 3: A3 = first reviewer, B3 = second reviewer), and the rows added during the phase
// (9B.8 misnested formatting elements, 9B.9 a non-breaking space compares equal to a space).
// Every case is also checked with a real HTML5 parser (test/helpers/dom.js): markers are
// elements, the parsed output projected to each side is the parsed input of that side, and a
// document keeps the after document's mode.
var parse5 = require('parse5');
var diff = require('../js/htmldiff');
var dom = require('./helpers/dom');
var structure = require('./helpers/structure');
var timing = require('./helpers/timing');

var expectDomProjections = dom.expectDomProjections;

function hasMarker(output){
    return /<(ins|del) data-operation-index=|data-diff-node=|data-diff-doctype=/.test(output);
}

/** Both directions through the parse5 checks; returns the forward output. */
function expectBothDirections(before, after, options){
    var output = expectDomProjections(before, after, options);
    expectDomProjections(after, before, options);
    return output;
}

/** The elements of a parsed tree (template content included), in document order; each gets
 * `inTemplate`: whether it is inside a template's content (inert, not rendered). */
function elements(node, list, inTemplate){
    list = list || [];
    var isTemplate = node.nodeName === 'template' && node.content;
    (isTemplate ? node.content.childNodes : node.childNodes || []).forEach(function(child){
        if (child.tagName){
            child.inTemplate = !!(inTemplate || isTemplate);
            list.push(child);
        }
        elements(child, list, inTemplate || isTemplate);
    });
    return list;
}

function insideTemplate(element){
    return element.inTemplate;
}

function textOf(node){
    if (node.nodeName === '#text'){
        return node.value;
    }
    return (node.childNodes || []).map(textOf).join('');
}

describe('Review phase 9B', function(){
    describe('9B.1 elements that only fit a specific parent are marked on their start tag',
        function(){
            it('should mark changed atomic table rows on their tags (A3-6)', function(){
                var output = expectBothDirections(
                    '<table><tbody><tr><td>x</td></tr></tbody></table>',
                    '<table><tbody><tr><td>y</td></tr></tbody></table>', {atomicTags: 'tr'});
                expect(output).to.equal('<table><tbody>' +
                    '<tr data-diff-node="del" data-operation-index="1"><td>x</td></tr>' +
                    '<tr data-diff-node="ins" data-operation-index="1"><td>y</td></tr>' +
                    '</tbody></table>');
            });

            it('should mark a deleted atomic cell and list item on their tags (B3-5)', function(){
                var output = expectBothDirections(
                    '<table><tr><td>a</td><td>b</td></tr></table>',
                    '<table><tr><td>b</td></tr></table>', {atomicTags: 'b,span,td'});
                expect(output).to.contain('<td data-diff-node="del" data-operation-index="');
                expect(output).not.to.match(/<del[^>]*><td/);
                output = expectBothDirections('<ul><li>a</li><li>b</li></ul>',
                    '<ul><li>b</li></ul>', {atomicTags: 'li,p,x-y'});
                expect(output).to.contain('<li data-diff-node="del" data-operation-index="');
                expect(output).not.to.match(/<del[^>]*><li/);
            });

            it('should mark atomic th, thead, tbody, tfoot, caption, colgroup, dt, dd, option ' +
                'and optgroup elements on their tags', function(){
                [
                    ['<table><thead><tr><th>a</th></tr></thead></table>', 'th,thead'],
                    ['<table><tfoot><tr><td>a</td></tr></tfoot></table>', 'tfoot'],
                    ['<table><caption>a</caption><tr><td>x</td></tr></table>', 'caption'],
                    ['<table><colgroup><col></colgroup><tr><td>x</td></tr></table>',
                        'colgroup'],
                    ['<dl><dt>a</dt><dd>b</dd></dl>', 'dt,dd'],
                    ['<select><optgroup label="g"><option>a</option></optgroup></select>',
                        'optgroup,option']
                ].forEach(function(testCase){
                    var before = testCase[0];
                    var after = before.replace(/a(?=<)/, 'c');
                    if (before === after){
                        after = before.replace('<col>', '<col span="2"><col>');
                    }
                    var output = expectBothDirections(before, after, {atomicTags: testCase[1]});
                    expect(hasMarker(output), testCase[1]).to.equal(true);
                    expect(output, testCase[1]).not.to.match(/<(ins|del) [^>]*><(t|c|d|o)/);
                });
            });

            it('should show a changed option as the old and the new option, each marked (B3-6)',
                function(){
                    var output = expectBothDirections('<select><option>Red</option></select>',
                        '<select><option>Blue</option></select>');
                    expect(output).to.equal('<select>' +
                        '<option data-diff-node="del" data-operation-index="1">Red</option>' +
                        '<option data-diff-node="ins" data-operation-index="1">Blue</option>' +
                        '</select>');
                });

            it('should mark changed options with omitted end tags and in groups', function(){
                expectBothDirections('<select><option>A<option>B<option>C</select>',
                    '<select><option>A<option>X<option>C</select>');
                expectBothDirections(
                    '<select><optgroup label="g"><option>A</option><option>B</option>' +
                    '</optgroup></select>',
                    '<select><optgroup label="g"><option>A</option><option>B C</option>' +
                    '</optgroup></select>');
                expectBothDirections('<select><option>A</option></select>',
                    '<select><option>A</option><option>B</option></select>');
            });

            it('should mark a changed option whose text has markup the parser ignores', function(){
                expectBothDirections('<p>x</p><select><option><b>A</b></option></select>',
                    '<p>x</p><select><option><b>B</b></option></select>');
            });

            it('should keep options in a datalist marked as text changes', function(){
                expectBothDirections('<datalist><option>Red</option></datalist>',
                    '<datalist><option>Blue</option></datalist>');
            });
        });

    describe('9B.2 elements left open end where HTML ends them', function(){
        it('should mark a removed unclosed bold element (B3-2)', function(){
            var output = expectBothDirections('<div><b>x</div><p>y</p>',
                '<div>x</div><p>y</p>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should not put new text in an unclosed deleted element (B3-2)', function(){
            var output = expectBothDirections('<p>keep <i>old', '<p>keep new');
            expect(output).to.equal('<p>keep ' +
                '<i data-diff-node="del" data-operation-index="1">' +
                '<del data-operation-index="1">old</del></i>' +
                '<ins data-operation-index="1">new</ins>');
        });

        it('should end an unclosed span at its parent and pair it there', function(){
            var output = expectBothDirections('<div><span>x</div>', '<div>x</div>');
            expect(hasMarker(output)).to.equal(true);
            expectBothDirections('<div><span class="a">x</div>y', '<div>x</div>y');
        });

        it('should never emit a deleted end tag that closes nothing', function(){
            var output = expectBothDirections('<p>a</b>b</p>', '<p>ab</p>');
            expect(output).not.to.contain('</b>');
            output = expectBothDirections('<div>a</span></div><p>b</p>', '<div>a</div><p>c</p>');
            expect(output).not.to.contain('</span>');
        });

        it('should show a deleted lone </p> and </br> as the elements HTML makes of them',
            function(){
                expectBothDirections('<div>a</p>b</div>', '<div>ab</div>');
                expectBothDirections('<div>a</br>b</div>', '<div>ab</div>');
            });

        it('should not let a deleted unclosed svg or math take in inserted content (B3-2)',
            function(){
                expectBothDirections('<div><svg><g></div><p title="x">y</p>',
                    '<div></div><p title="x">z</p>', {atomicTags: 'z'});
                expectBothDirections('<div><math><mi></div><p>y</p>', '<div></div><p>z</p>',
                    {atomicTags: 'z'});
            });

        it('should end every element open at the end of the input', function(){
            expectBothDirections('<div><section><span>a', '<div><section><span>b');
            expectBothDirections('<div><section><span>a', '<div>a');
        });
    });

    describe('9B.3 implied end tags written out before a change', function(){
        it('should keep deleted text out of the element whose end tag is implied (B3-8)',
            function(){
                var output = expectBothDirections('<p>a</p>x<div>y</div>', '<p>a<div>y</div>');
                expect(output).to.equal('<p>a</p><del data-operation-index="1">x</del>' +
                    '<div>y</div>');
            });

        it('should write out several implied ends before a change', function(){
            var output = expectBothDirections('<li><p>a</p></li>x<li>b</li>',
                '<li><p>a<li>b</li>');
            expect(output).to.equal('<li><p>a</p></li><del data-operation-index="1">x</del>' +
                '<li>b</li>');
        });

        it('should keep implied ends silent inside unchanged text', function(){
            expect(diff('<ul><li>a<li>b</ul><p>x</p>', '<ul><li>a<li>b</ul><p>y</p>'))
                .to.equal('<ul><li>a<li>b</ul><p><del data-operation-index="1">x</del>' +
                    '<ins data-operation-index="1">y</ins></p>');
        });
    });

    describe('9B.4 implied head and doctype', function(){
        it('should show one new title in an implied head (A3-10)', function(){
            var before = '<!doctype html><title>A</title><p>x</p>';
            var after = '<!doctype html><title>B</title><p>x</p>';
            var output = expectBothDirections(before, after);
            expect(output).to.equal('<!doctype html>' +
                '<template data-diff-node="del" data-operation-index="1"><title>A</title>' +
                '</template><title data-diff-node="ins" data-operation-index="1">B</title>' +
                '<p>x</p>');
            var titles = elements(parse5.parse(output)).filter(function(element){
                return element.tagName === 'title' && !insideTemplate(element);
            });
            expect(titles).to.have.length(1);
            expect(titles[0].parentNode.tagName).to.equal('head');
            expect(textOf(titles[0])).to.equal('B');
        });

        it('should mark changes in a head whose tags are written but not atomic', function(){
            expectBothDirections('<html><head><title>A</title><meta charset="utf-8"></head>' +
                '<body><p>x</p></body></html>',
            '<html><head><title>B</title><link rel="icon" href="i"></head>' +
                '<body><p>x</p></body></html>', {atomicTags: 'z'});
        });

        it('should keep inserted and deleted head content in the head', function(){
            expectBothDirections('<!doctype html><title>A</title><p>x</p>',
                '<!doctype html><title>A</title><style>p{}</style><p>x</p>');
            expectBothDirections('<!doctype html><meta charset="utf-8"><p>x</p>',
                '<!doctype html><p>x</p>');
        });

        it('should emit an inserted doctype first, unwrapped, and record it (A3-11)',
            function(){
                var output = expectDomProjections('<p>x</p>', '<!doctype html><p>x</p>');
                expect(output).to.equal('<!doctype html>' +
                    '<html data-diff-doctype="ins" data-operation-index="0"><p>x</p>');
                expect(parse5.parse(output).mode).to.equal('no-quirks');
            });

        it('should record a deleted and a changed doctype', function(){
            var output = expectDomProjections('<!doctype html><p>x</p>', '<p>x</p>');
            expect(output).to.equal(
                '<html data-diff-doctype="del" data-operation-index="0"><p>x</p>');
            expect(parse5.parse(output).mode).to.equal('quirks');
            var html4 = '<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">';
            output = expectBothDirections(html4 + '<p>x</p>', '<!DOCTYPE html><p>x</p>');
            expect(output).to.equal('<!DOCTYPE html>' +
                '<html data-diff-doctype="changed" data-operation-index="0"><p>x</p>');
        });

        it('should keep an unchanged doctype as it is', function(){
            expect(diff('<!doctype html><p>x</p>', '<!doctype html><p>y</p>'))
                .to.equal('<!doctype html><p><del data-operation-index="1">x</del>' +
                    '<ins data-operation-index="1">y</ins></p>');
        });

        it('should reserve data-diff-doctype', function(){
            expect(function(){
                diff('<p data-diff-doctype="x">a</p>', '<p>b</p>');
            }).to.throw(diff.ReservedAttributeError);
        });

        it('should check the document mode of documents (helper)', function(){
            expect(dom.domProblems('<p>x</p>', '<!doctype html><p>x</p>',
                '<ins data-operation-index="0"><!doctype html></ins><p>x</p>').join(' '))
                .to.contain('mode');
        });
    });

    describe('9B.5 ids renamed in every deleted start tag', function(){
        it('should rename ids inside a deleted atomic element (A3-12)', function(){
            var output = expectBothDirections('<a href="/x"><b id="n">x</b></a>',
                '<a href="/x"><b id="n">y</b></a>');
            expect(output.match(/ id="n"/g)).to.have.length(1);
            expect(output).to.contain('<b data-diff-deleted-id="n">x</b>');
        });

        it('should leave id text in attribute values and raw text alone', function(){
            var output = expectDomProjections(
                '<a href="/x" title=\'id="n"\'><b id="n">x</b><script>var id=1;</script></a>',
                '<p>y</p>');
            expect(output).to.contain('title=\'id="n"\'');
            expect(output).to.contain('var id=1;');
            expect(output).to.contain('<b data-diff-deleted-id="n">');
        });

        it('should rename ids inside a deleted svg', function(){
            var output = expectDomProjections('<svg><g id="a"><circle id="b"/></g></svg>',
                '<p>x</p>');
            expect(output).not.to.match(/ id=/);
        });
    });

    describe('9B.6 deleted content does not act', function(){
        it('should make deleted iframes, embeds and objects inert (A3-13)', function(){
            var output = expectDomProjections('<iframe srcdoc="old"></iframe><p>x</p>',
                '<p>x</p>');
            expect(output).to.equal('<template data-diff-node="del" data-operation-index="0">' +
                '<iframe srcdoc="old"></iframe></template><p>x</p>');
            output = expectDomProjections('<p>x</p><embed src="a.swf">', '<p>x</p>');
            expect(output).to.match(/<template data-diff-node="del"[^>]*><embed src="a.swf">/);
            output = expectDomProjections('<object data="a.pdf">fallback</object><p>x</p>',
                '<p>x</p>');
            expect(output).to.match(/^<template data-diff-node="del"[^>]*><object/);
        });

        it('should rename event handlers and autoplay in deleted content (B3-10)', function(){
            var output = expectDomProjections('<p><img src="a" onerror="x()">a</p>',
                '<p>a</p>');
            expect(output).to.contain('data-diff-deleted-onerror="x()"');
            expect(output).not.to.match(/ onerror=/);
            output = expectDomProjections('<video autoplay src="v.mp4"></video><p>x</p>',
                '<p>x</p>');
            expect(output).to.contain('data-diff-deleted-autoplay');
            output = expectDomProjections('<div onclick="go()">a</div>', '<div>b</div>');
            expect(output).not.to.match(/ onclick=/);
            output = expectDomProjections('<input autofocus value="a">', '<p>b</p>');
            expect(output).not.to.match(/ autofocus/);
        });

        it('should keep handlers in inserted content', function(){
            var output = expectDomProjections('<p>a</p>', '<p>a</p><img src="a" onload="x()">');
            expect(output).to.contain(' onload="x()"');
        });

        it('should keep the visible text of a deleted element holding a style or script ' +
            '(B3-10)', function(){
            var output = expectDomProjections('<p>a</p><div>Hello<script>x()</script></div>',
                '<p>a</p>', {atomicTags: 'div'});
            var parsed = elements(parse5.parseFragment(output));
            var scripts = parsed.filter(function(element){
                return element.tagName === 'script';
            });
            expect(scripts).to.have.length(1);
            expect(insideTemplate(scripts[0])).to.equal(true);
            expect(output).to.match(/>Hello</);
            expect(output.indexOf('Hello')).to.be.below(output.indexOf('<template'));
        });

        it('should make a deleted svg style inert in a real HTML template (9A note)',
            function(){
                var output = expectDomProjections(
                    '<p>a</p><svg><style>.x{fill:red}</style><text>Hi</text></svg>', '<p>a</p>');
                var parsed = elements(parse5.parseFragment(output));
                var style = parsed.filter(function(element){
                    return element.tagName === 'style';
                })[0];
                expect(insideTemplate(style)).to.equal(true);
                var template = parsed.filter(function(element){
                    return element.tagName === 'template';
                })[0];
                expect(template.namespaceURI).to.equal('http://www.w3.org/1999/xhtml');
                var text = parsed.filter(function(element){
                    return element.tagName === 'text';
                })[0];
                expect(insideTemplate(text)).to.equal(false);
                // Not atomic: the svg is read tag by tag.
                output = expectDomProjections(
                    '<p>a</p><svg><g><style>.x{}</style><script>x()</script></g></svg>',
                    '<p>a</p><svg><g></g></svg>', {atomicTags: 'z'});
                parsed = elements(parse5.parseFragment(output));
                parsed.filter(function(element){
                    return element.tagName === 'style' || element.tagName === 'script';
                }).forEach(function(element){
                    expect(insideTemplate(element), element.tagName).to.equal(true);
                });
            });
    });

    describe('9B.7 structured keys for objects and resource attributes', function(){
        it('should not let an object data key collide with written markup (A3-9)', function(){
            var output = expectBothDirections('<object src="x">T</object>',
                '<object data="x">T</object>');
            expect(hasMarker(output)).to.equal(true);
            expect(diff('<object data="x">T</object>', '<object data="x" width="2">T</object>'))
                .to.equal('<object data="x" width="2">T</object>');
            expect(hasMarker(diff('<object data="x">T</object>', '<object data="y">T</object>')))
                .to.equal(true);
            expect(hasMarker(diff('<object data="x">T</object>', '<object data="x">U</object>')))
                .to.equal(true);
        });

        it('should mark changed resource and value attributes (B3-9)', function(){
            [
                ['<p><img src="a" srcset="a 1x">x</p>', '<p><img src="a" srcset="b 1x">x</p>'],
                ['<p><img srcset="a 1x">x</p>', '<p><img srcset="b 1x">x</p>'],
                ['<p><embed src="a">x</p>', '<p><embed src="b">x</p>'],
                ['<audio src="a"></audio>', '<audio src="b"></audio>'],
                ['<video src="a"></video>', '<video src="b"></video>'],
                ['<video poster="a"></video>', '<video poster="b"></video>'],
                ['<video><source src="a"></video>', '<video><source src="b"></video>'],
                ['<picture><source srcset="a"><img src="i"></picture>',
                    '<picture><source srcset="b"><img src="i"></picture>'],
                ['<p><input value="a">x</p>', '<p><input value="b">x</p>']
            ].forEach(function(pair){
                var output = expectBothDirections(pair[0], pair[1], {atomicTags: 'z'});
                expect(hasMarker(output), pair[0]).to.equal(true);
            });
        });

        it('should still ignore other attributes of these elements', function(){
            expect(diff('<p><img src="a" alt="x">x</p>', '<p><img src="a" alt="y">x</p>'))
                .to.equal('<p><img src="a" alt="y">x</p>');
            expect(diff('<p><input value="a" class="c">x</p>', '<p><input value="a">x</p>'))
                .to.equal('<p><input value="a">x</p>');
        });
    });

    describe('9B.8 misnested formatting elements (adoption agency)', function(){
        var pairs = [
            ['<b>a<p>b</b>c</p>', '<b>a<p>B</b>c</p>'],
            ['<b>a<p>b</b>c</p>', '<b>a</b><p>b c</p>'],
            ['<b>a<p>b</b>c</p>', '<p>b c</p>'],
            ['<p><b>x</p><p>y</p>', '<p>x</p><p>y</p>'],
            ['<p><b>x</p><p>y</p>', '<p><b>x</p><p>z</p>'],
            ['<p><b>x</p><p>y</p>', '<p><b>x</b></p><p>y</p>'],
            ['<b>1<i>2</b>3</i>4', '<b>1<i>2</b>3</i>5'],
            ['<b>1<i>2</b>3</i>4', '<b>1</b>3'],
            ['<p><b>x<div>y</div>z', '<p><b>x<div>w</div>z'],
            ['<p><b>x<div>y</div>z', '<p>x</p><div>y</div>z'],
            ['<div><b>x</div><p>y</p>', '<div>x</div><p>y</p>'],
            ['<b><span>a<p>b</b>c</p>', '<b><span>a<p>c</b>c</p>'],
            ['<em>a<div>b</em>c</div><p>d</p>', '<em>a<div>b</em>c</div><p>e</p>'],
            ['<table><tr><td><b>x</td><td>y</td></tr></table>',
                '<table><tr><td><b>x</td><td>z</td></tr></table>'],
            ['<p>1<b>2<i>3<p>4</b>5</i>6', '<p>1<b>2<i>3<p>4</b>5</i>7'],
            ['<a href="x">1<div>2</a>3</div>', '<a href="x">1<div>2</a>4</div>']
        ];
        pairs.forEach(function(pair){
            it('should project ' + JSON.stringify(pair[0]) + ' → ' + JSON.stringify(pair[1]),
                function(){
                    var atomicTags = /<a /.test(pair[0]) ? 'z' : null;
                    expectBothDirections(pair[0], pair[1], {atomicTags: atomicTags});
                });
        });

        it('should hold for every matching baseline case, both directions', function(){
            var cases = require('./fixtures/matching_baseline.json');
            var checked = 0;
            cases.forEach(function(testCase){
                [[testCase.before, testCase.after], [testCase.after, testCase.before]]
                    .filter(function(pair){
                        return !dom.outsideModel(pair[0]) && !dom.outsideModel(pair[1]);
                    })
                    .forEach(function(pair){
                        checked++;
                        var output = diff(pair[0], pair[1], null, null, testCase.atomicTags);
                        expect(dom.domProblems(pair[0], pair[1], output),
                            testCase.name + ': ' + JSON.stringify(pair)).to.eql([]);
                    });
            });
            expect(checked).to.equal(cases.length * 2);
        });

        it('should document what stays outside the model (helper)', function(){
            // Formatting elements misnested inside an atomic element, and breakout start tags
            // in svg/math content: see dom.outsideModel.
            expect(dom.outsideModel('<b>a<p>b</b>c</p>')).to.equal(false);
            expect(dom.outsideModel('<a href="x"><b>1</a>2')).to.equal(true);
            expect(dom.outsideModel('<svg><p>x</p></svg>')).to.equal(true);
        });
    });

    describe('9B.9 a non-breaking space compares equal to a space', function(){
        it('should show no marker for a space ↔ nbsp swap in text', function(){
            expect(diff('<p>A B</p>', '<p>A B</p>')).to.equal('<p>A B</p>');
            expect(diff('<p>A B</p>', '<p>A B</p>')).to.equal('<p>A B</p>');
            expect(diff('<p>A B</p>', '<p>A&nbsp;B</p>')).to.equal('<p>A&nbsp;B</p>');
            expect(diff('<p>Kids Category</p>', '<p>Kids&nbsp;Category</p>'))
                .to.equal('<p>Kids&nbsp;Category</p>');
        });

        it('should show no marker for a swap in pre and listing', function(){
            expect(diff('<pre>A B</pre>', '<pre>A&nbsp;B</pre>')).to.equal('<pre>A&nbsp;B</pre>');
            expect(diff('<listing>a  b</listing>', '<listing>a  b</listing>'))
                .to.equal('<listing>a  b</listing>');
        });

        it('should show no marker for a swap in link text and atomic content', function(){
            expect(diff('<a href="x">A B</a>', '<a href="x">A&nbsp;B</a>'))
                .to.equal('<a href="x">A&nbsp;B</a>');
            expect(diff('<div>A B</div>', '<div>A B</div>', null, null, 'div'))
                .to.equal('<div>A B</div>');
            expect(diff('<pre><a href="x">A  B</a></pre>', '<pre><a href="x">A&nbsp; B</a></pre>'))
                .to.equal('<pre><a href="x">A&nbsp; B</a></pre>');
        });

        it('should still mark other whitespace changes in pre', function(){
            expect(hasMarker(diff('<pre>A  B</pre>', '<pre>A B</pre>'))).to.equal(true);
            expect(hasMarker(diff('<pre>A&nbsp;&nbsp;B</pre>', '<pre>A B</pre>'))).to.equal(true);
        });

        it('should still mark real text changes next to a swap', function(){
            var output = expectBothDirections('<p>A B C</p>', '<p>A B D</p>');
            expect(output).to.contain('<del data-operation-index=');
        });
    });

    describe('character reference newline after <pre>', function(){
        // The tree builder ignores an LF character token right after a pre or listing start
        // tag, and a character reference for LF makes such a token: `<pre>&#10;x` shows no
        // leading newline either (parse5 agrees). A CR reference makes a CR token: kept.
        it('should drop an LF reference right after <pre> as HTML does', function(){
            expect(diff('<pre>&#10;x</pre>', '<pre>x</pre>')).to.equal('<pre>x</pre>');
            expect(diff('<pre>\nx</pre>', '<pre>&#10;x</pre>')).to.equal('<pre>&#10;x</pre>');
            expect(diff('<pre>&#x0A;x</pre>', '<pre>&NewLine;x</pre>'))
                .to.equal('<pre>&NewLine;x</pre>');
            expect(diff('<listing>&#10;x</listing>', '<listing>x</listing>'))
                .to.equal('<listing>x</listing>');
            expect(diff('<pre>&#10;x</pre>', '<pre>&#10;y</pre>')).to.equal(
                '<pre>&#10;<del data-operation-index="1">x</del>' +
                '<ins data-operation-index="1">y</ins></pre>');
        });

        it('should keep a second newline, and one after other content, as content', function(){
            expect(hasMarker(expectBothDirections('<pre>&#10;&#10;x</pre>', '<pre>x</pre>')))
                .to.equal(true);
            expect(hasMarker(expectBothDirections('<pre>\n&#10;x</pre>', '<pre>x</pre>')))
                .to.equal(true);
            expectBothDirections('<pre>&#10;x</pre>', '<pre>\n\nx</pre>');
            expectBothDirections('<pre></pre>', '<pre>&#10;x</pre>');
        });
    });

    describe('structure reading time', function(){
        this.timeout(120000);

        // Growth of the tree-builder model (9B.2, 9B.8) on shapes that stress it; linear work
        // grows about ×4 for ×4 input, quadratic about ×16. Adversarial misnesting nested n
        // deep (n formatting elements each misnested with a block) makes the HTML parser itself
        // do quadratic work and build a quadratic tree (parse5 runs out of memory at 20,000), so
        // it is not among these.
        var shapes = {
            'paragraphs whose bold spreads': function(n){
                return '<p><b>x</p>'.repeat(n);
            },
            'misnested bold, one at a time': function(n){
                var parts = [];
                for (var i = 0; i < n; i++){
                    parts.push('<b class="c' + i + '">a<p>b</b>c</p>');
                }
                return parts.join('');
            },
            'distinct open formatting elements': function(n){
                var parts = [];
                for (var i = 0; i < n; i++){
                    parts.push('<b class="c' + i + '">');
                }
                return parts.join('') + '<p>x</p>'.repeat(10);
            },
            'nested tables': function(n){
                return '<table><tr><td>'.repeat(n) + 'x';
            },
            'headings ended by other headings': function(n){
                return '<h1>a<h2>b</h1>'.repeat(n);
            },
            'unclosed elements ended at the end': function(n){
                return '<div><span>'.repeat(n) + 'x';
            }
        };
        Object.keys(shapes).forEach(function(name){
            it('should read ' + name + ' in near-linear time', function(){
                timing.expectGrowthBelow(function(size){
                    var html = shapes[name](size);
                    return function(){
                        diff(html, html + 'y');
                    };
                }, 2000, 4, 8);
            });
        });
    });

    describe('properties', function(){
        it('should hold for structural pairs, select and table cases included', function(){
            [
                ['<select><option>a</option><option>b</option></select>',
                    '<select><option>b</option><option>c</option></select>'],
                ['<table><tr><td>1</td></tr><tr><td>2</td></tr></table>',
                    '<table><tr><td>1</td></tr><tr><td>3</td></tr><tr><td>4</td></tr></table>'],
                ['<ul><li>a<li>b</ul>', '<ul><li>a<li>c<li>d</ul>']
            ].forEach(function(pair){
                structure.expectBothSidesRebuilt(pair[0], pair[1]);
                structure.expectBothSidesRebuilt(pair[1], pair[0]);
            });
        });

        it('should hold for seeded random documents, both directions', function(){
            for (var seed = 1; seed <= 8; seed++){
                var pair = structure.randomDocumentPair(seed, 150 * seed);
                expectBothDirections(pair.before, pair.after);
            }
        });
    });
});
