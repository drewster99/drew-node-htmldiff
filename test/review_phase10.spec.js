// Phase 10 of docs/plans/2026-12-11-review-fixes.md: fixes from the fourth review (Review 4:
// A4 = first reviewer, B4 = second reviewer), and row 10.15 added during the phase.
// Every library case is also checked with a real HTML5 parser (test/helpers/dom.js): markers are
// elements, the parsed output projected to each side is the parsed input of that side (since
// Phase 10 the after side compares a document's html, head and body elements too), and a
// document keeps the after document's mode.
var childProcess = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');
var parse5 = require('parse5');
var diff = require('../js/htmldiff');
var dom = require('./helpers/dom');
var timing = require('./helpers/timing');

var expectDomProjections = dom.expectDomProjections;

var ROOT = path.join(__dirname, '..');
var CLI = path.join(ROOT, 'htmldiff-cli.js');

function hasMarker(output){
    return /<(ins|del) data-operation-index=|data-diff-node=|data-diff-doctype=/.test(output);
}

/** Both directions through the parse5 checks; returns the forward output. */
function expectBothDirections(before, after, options){
    var output = expectDomProjections(before, after, options);
    expectDomProjections(after, before, options);
    return output;
}

/** The elements of a parsed tree (template content included), in document order. */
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

function attribute(element, name){
    var found = (element.attrs || []).filter(function(attr){
        return attr.name === name;
    });
    return found.length ? found[0].value : null;
}

/** Whether an element is inside deleted content: a marker <del>, a data-diff-node="del" element
 * or an inert template. */
function isDeleted(element){
    for (var node = element; node; node = node.parentNode){
        if ((node.nodeName === 'del' && attribute(node, 'data-operation-index') !== null) ||
                attribute(node, 'data-diff-node') === 'del'){
            return true;
        }
    }
    return !!element.inTemplate;
}

function textOf(node){
    if (node.nodeName === '#text'){
        return node.value;
    }
    var children = node.nodeName === 'template' && node.content ? node.content.childNodes :
        node.childNodes || [];
    return children.map(textOf).join('');
}

describe('Review phase 10', function(){
    describe('A4-1, A4-5, A4-6 the newline HTML drops after a start tag', function(){
        it('should keep the end tag of a pre whose start tag drops an LF reference (A4-1)',
            function(){
                var output = expectBothDirections('<pre>&#10;old</pre>', '<p>new</p>');
                expect(output).to.contain('</pre>');
                expectBothDirections('<pre>&#x0A;old</pre><p>same</p>', '<p>new</p><p>same</p>');
                expectBothDirections('<listing>&NewLine;old</listing>', '<p>new</p>');
            });

        it('should pair a pre start tag with a dropped LF reference like a literal newline',
            function(){
                var output = expectBothDirections('<div><pre>&#10;old</pre></div>',
                    '<div><pre>&#10;new</pre></div>');
                expect(output).to.equal('<div><pre>&#10;<del data-operation-index="1">old</del>' +
                    '<ins data-operation-index="1">new</ins></pre></div>');
            });

        it('should keep a newline that a comment after the pre start tag protects (A4-5)',
            function(){
                var output = expectBothDirections('<pre><!--c-->\nA</pre>X', '<pre><!--c-->\nA</pre>Y');
                var pre = elements(parse5.parseFragment(output)).filter(function(element){
                    return element.nodeName === 'pre';
                })[0];
                expect(textOf(pre)).to.equal('\nA');
            });

        it('should mark the newline a removed comment no longer protects (A4-5)', function(){
            var output = expectBothDirections('<pre><!--c-->\nA</pre>', '<pre>\nA</pre>');
            expect(hasMarker(output)).to.equal(true);
            output = expectBothDirections('<pre><!--c-->&#10;A</pre>', '<pre>A</pre>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should pair a pre start tag that holds the comments before a newline (A4-5)',
            function(){
                // Found by fuzzing during the phase: the start tag's token `<pre><!--c-->` was
                // not read as a tag, so the deleted pre lost its end tag.
                var output = expectBothDirections('<pre><!--c-->&#10;a</pre>', '<p>a</p>');
                expect(output).to.contain('</pre>');
                expectBothDirections('<pre><!--c--><!--d-->\na</pre>', '<p>a</p>');
            });

        it('should compare the protected newline in atomic content keys (A4-5)', function(){
            var output = expectBothDirections('<a href="x"><pre><!--c-->\nA</pre></a>',
                '<a href="x"><pre>\nA</pre></a>');
            expect(hasMarker(output)).to.equal(true);
            expect(diff('<a href="x"><pre><!--c-->\nA</pre></a>',
                '<a href="x"><pre><!--d-->\nA</pre></a>')).not.to.satisfy(hasMarker);
        });

        it('should mark a textarea whose CR reference shows (A4-6)', function(){
            var output = expectBothDirections('<textarea>&#13;A</textarea>',
                '<textarea>A</textarea>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should still drop a literal leading newline in any spelling in a textarea', function(){
            ['\n', '\r\n', '\r', '&#10;'].forEach(function(newline){
                expect(diff('<textarea>' + newline + 'A</textarea>', '<textarea>A</textarea>'))
                    .not.to.satisfy(hasMarker);
            });
        });
    });

    describe('A4-2 the CLI resolves a symbolic link output as the operating system does',
        function(){
            var dir;

            function file(name){
                return path.join(dir, name);
            }

            function removeTree(target){
                if (fs.lstatSync(target).isDirectory()){
                    fs.readdirSync(target).forEach(function(inner){
                        removeTree(path.join(target, inner));
                    });
                    fs.rmdirSync(target);
                } else {
                    fs.unlinkSync(target);
                }
            }

            function runCLI(args){
                var result = childProcess.spawnSync(process.execPath, [CLI].concat(args),
                    {cwd: dir, encoding: 'utf-8'});
                if (result.error){
                    throw result.error;
                }
                return result;
            }

            var EXPECTED = '<p>a<ins data-operation-index="1"> b</ins></p>';

            beforeEach(function(){
                dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'htmldiff-cli-10-')));
                fs.writeFileSync(file('before.html'), '<p>a</p>');
                fs.writeFileSync(file('after.html'), '<p>a b</p>');
                fs.mkdirSync(file('real'));
                fs.mkdirSync(file('real/sub'));
                fs.symlinkSync('real/sub', file('alias'));
            });

            afterEach(function(){
                removeTree(dir);
            });

            it('should replace the file the link reaches through a linked directory and ..',
                function(){
                    fs.writeFileSync(file('real/report'), 'real report');
                    fs.writeFileSync(file('report'), 'unrelated report');
                    fs.symlinkSync('alias/../report', file('out'));

                    var result = runCLI(['before.html', 'after.html', 'out']);

                    expect(result.status, result.stderr).to.equal(0);
                    expect(fs.readFileSync(file('real/report'), 'utf-8')).to.equal(EXPECTED);
                    expect(fs.readFileSync(file('report'), 'utf-8')).to.equal('unrelated report');
                    expect(fs.readFileSync(file('out'), 'utf-8')).to.equal(EXPECTED);
                    expect(fs.lstatSync(file('out')).isSymbolicLink()).to.equal(true);
                });

            it('should create the file a dangling link reaches through a linked directory and ..',
                function(){
                    fs.writeFileSync(file('report'), 'unrelated report');
                    fs.symlinkSync('alias/../report', file('out'));

                    var result = runCLI(['before.html', 'after.html', 'out']);

                    expect(result.status, result.stderr).to.equal(0);
                    expect(fs.readFileSync(file('real/report'), 'utf-8')).to.equal(EXPECTED);
                    expect(fs.readFileSync(file('report'), 'utf-8')).to.equal('unrelated report');
                });

            it('should follow a chain of dangling links, each relative to its own directory',
                function(){
                    fs.symlinkSync('../hop', file('real/sub/link'));
                    fs.symlinkSync('alias/link', file('out'));
                    // out → alias/link = real/sub/link → ../hop = real/hop (dangling).
                    fs.symlinkSync('sub/final', file('real/hop'));

                    var result = runCLI(['before.html', 'after.html', 'out']);

                    expect(result.status, result.stderr).to.equal(0);
                    expect(fs.readFileSync(file('real/sub/final'), 'utf-8')).to.equal(EXPECTED);
                });

            it('should write a plain output name given through a linked directory and ..',
                function(){
                    fs.writeFileSync(file('report'), 'unrelated report');

                    var result = runCLI(['before.html', 'after.html', 'alias/../new.html']);

                    expect(result.status, result.stderr).to.equal(0);
                    expect(fs.readFileSync(file('real/new.html'), 'utf-8')).to.equal(EXPECTED);
                    expect(fs.existsSync(file('new.html'))).to.equal(false);
                });

            it('should keep the byte order mark and the doctype of UTF-8 files (A4-4)', function(){
                fs.writeFileSync(file('before.html'), '﻿<!doctype html><title>T</title><p>A');
                fs.writeFileSync(file('after.html'), '﻿<!doctype html><title>T</title><p>B');

                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status, result.stderr).to.equal(0);
                expect(result.stdout.slice(0, 16)).to.equal('﻿<!doctype html>');
                // Byte decoding strips the mark; the parser then sees the doctype first.
                expect(parse5.parse(result.stdout.slice(1)).mode).to.equal('no-quirks');
            });
        });

    describe('A4-3 a document\'s html, head and body come from the after document', function(){
        it('should drop a deleted root attribute and keep the title in the head', function(){
            var output = expectBothDirections(
                '<!doctype html><html lang=fr><title>T</title><p>A',
                '<!doctype html><title>T</title><p>A');
            // The implied end of the p is written out before the deleted implied end of the
            // html element (which shows nothing).
            expect(output).to.equal('<!doctype html><title>T</title><p>A</p>');
        });

        it('should take the root, head and body attributes from the after document', function(){
            var output = expectBothDirections(
                '<!doctype html><html lang=fr><head id=h1><title>T</title></head>' +
                    '<body class=a><p>A</p></body></html>',
                '<!doctype html><html dir=rtl><head><title>T</title></head>' +
                    '<body class=b><p>B</p></body></html>');
            var tree = parse5.parse(output);
            var html = tree.childNodes[1];
            expect(html.attrs.map(function(attr){
                return attr.name;
            })).to.deep.equal(['dir']);
            expect(attribute(html.childNodes[1], 'class')).to.equal('b');
        });

        it('should keep inserted head content in the head when body content was deleted before it',
            function(){
                // The deleted p is shown after the head, where the after document's head ends;
                // the before document had it before the title (a documented loss: unchanged
                // content is where the after document has it), so only the after side is exact.
                var before = '<!doctype html><p>X</p><title>T</title>';
                var after = '<!doctype html><title>T</title>';
                var output = diff(before, after);
                expect(dom.domProblems(before, after, output).filter(function(problem){
                    return !/^before side differs/.test(problem);
                }), output).to.eql([]);
                expectDomProjections(after, before);
                expectBothDirections('<!doctype html><p>X</p>', '<!doctype html><title>T</title>');
                expectBothDirections('<!doctype html><p>X</p>',
                    '<!doctype html><title>T</title><meta name=a content=b><p>Y</p>');
                expectBothDirections('<!doctype html><html><body><p>X</p></body></html>',
                    '<!doctype html><html><head><title>T</title></head><body><p>X</p></body></html>');
            });

        it('should not replace the whole document when only an optional tag was added',
            function(){
                var output = expectBothDirections('<!doctype html><title>T</title><p>A',
                    '<!doctype html><html><body><title>T</title><p>A</body></html>');
                expect(output).to.contain('<p>A');
                expect(output).not.to.match(/<del[^>]*>A<\/del>/);
            });
    });

    describe('A4-4, B4-2 a byte order mark or bogus comments before the doctype', function(){
        it('should emit the after document\'s byte order mark and doctype first (A4-4)', function(){
            var output = diff('﻿<!doctype html><title>T</title><p>A',
                '﻿<!doctype html><title>T</title><p>B');
            expect(output.slice(0, 16)).to.equal('﻿<!doctype html>');
            expect(parse5.parse(output.slice(1)).mode).to.equal('no-quirks');
            expect(output).not.to.contain('data-diff-doctype');
        });

        it('should not mark a byte order mark that only one side has (B4-2)', function(){
            expect(diff('﻿<!DOCTYPE html><p>a', '<!DOCTYPE html><p>a'))
                .to.equal('<!DOCTYPE html><p>a');
            expect(diff('<!DOCTYPE html><p>a', '﻿<!DOCTYPE html><p>a'))
                .to.equal('﻿<!DOCTYPE html><p>a');
            expect(diff('﻿<p>a</p>', '<p>a</p>')).to.equal('<p>a</p>');
        });

        it('should keep the doctype after an XML prolog (B4-2)', function(){
            var prolog = '<?xml version="1.0" encoding="UTF-8"?>\n';
            var doctype = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" ' +
                '"http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">';
            var output = expectBothDirections(
                prolog + doctype + '<html><head><title>T</title></head><body><p>alpha</p></body></html>',
                prolog + doctype + '<html><head><title>T</title></head><body><p>beta</p></body></html>');
            expect(output.indexOf(doctype)).to.be.below(output.indexOf('<html'));
            expect(output).not.to.contain('data-diff-doctype');
        });

        it('should find the doctype after bogus comments and whitespace (B4-2)', function(){
            var output = expectBothDirections('<?php x ?> <!-- c --> <!doctype html><p>a',
                '<?php x ?> <!-- c --> <!doctype html><p>b');
            expect(output).not.to.contain('data-diff-doctype');
            expect(parse5.parse(output).mode).to.equal('no-quirks');
        });
    });

    describe('A4-7, B4-1 changes inside svg and MathML content', function(){
        it('should show a changed svg text as the old and new svg in HTML markers (A4-7)',
            function(){
                var output = expectBothDirections('<svg><text>10</text></svg>',
                    '<svg><text>30</text></svg>', {atomicTags: 'a'});
                expect(output).to.equal('<del data-operation-index="0"><svg><text>10</text>' +
                    '</svg></del><ins data-operation-index="0"><svg><text>30</text></svg></ins>');
            });

        it('should show a changed svg label inside a paragraph (B4-1)', function(){
            var output = expectBothDirections('<p>Chart: <svg><text>Revenue 2025</text></svg></p>',
                '<p>Chart: <svg><text>Revenue 2026</text></svg></p>', {atomicTags: 'a'});
            elements(parse5.parseFragment(output)).forEach(function(element){
                if (element.nodeName === 'ins' || element.nodeName === 'del'){
                    expect(element.namespaceURI).to.equal('http://www.w3.org/1999/xhtml');
                }
            });
        });

        it('should show an inserted svg shape and a deleted one (B4-1)', function(){
            expectBothDirections('<svg></svg>', '<svg><circle r="1"/></svg>', {atomicTags: 'a'});
            expectBothDirections('<div><svg><g><rect/></g><circle r="1"/></svg></div>',
                '<div><svg><g><rect/></g></svg></div>', {atomicTags: 'a'});
        });

        it('should show changed MathML text outside the text integration points', function(){
            expectBothDirections('<math><mrow>a</mrow></math>', '<math><mrow>b</mrow></math>',
                {atomicTags: 'a'});
        });

        it('should make a deleted svg inert and keep its text shown', function(){
            var output = expectDomProjections(
                '<svg><style>p{}</style><text id="t" onclick="x()">old</text></svg>',
                '<svg><text id="t">new</text></svg>', {atomicTags: 'a'});
            expect(output).to.contain('data-diff-deleted-onclick');
            expect(output).to.contain('data-diff-deleted-id');
            var styles = elements(parse5.parseFragment(output)).filter(function(element){
                return element.nodeName === 'style';
            });
            styles.forEach(function(style){
                expect(style.inTemplate).to.equal(true);
            });
        });

        it('should keep HTML markers inside an HTML integration point', function(){
            var output = expectBothDirections(
                '<svg><foreignObject><p>old words here</p></foreignObject></svg>',
                '<svg><foreignObject><p>new words here</p></foreignObject></svg>',
                {atomicTags: 'a'});
            expect(output).to.contain('<del data-operation-index="1">old</del>');
            output = expectBothDirections('<math><mi>x</mi><mi>y</mi></math>',
                '<math><mi>x</mi><mi>z</mi></math>', {atomicTags: 'a'});
            expect(output).to.contain('<mi><del');
        });

        it('should show a change in an svg that the input leaves open', function(){
            expectBothDirections('<p>a <svg><text>old', '<p>a <svg><text>new');
        });
    });

    describe('A4-8 table parts in a template', function(){
        it('should keep the row and cell of a deleted template row', function(){
            var output = expectBothDirections('<template><tr><td>A</td></tr></template>',
                '<template></template>');
            expect(output).to.contain('<tr data-diff-node="del"');
        });

        it('should keep cells written directly in a template', function(){
            expectBothDirections('<template><td>A</td><td>B</td></template>',
                '<template><td>A</td></template>');
            expectBothDirections('<table><template><tr><td>a</td></tr></template></table>',
                '<table><template><tr><td>b</td></tr></template></table>');
        });
    });

    describe('A4-9 the row group HTML implies around rows written directly in a table',
        function(){
            it('should mark a deleted implied row group with its last row', function(){
                var output = expectBothDirections('<table><tr><td>A</td></tr></table>',
                    '<table></table>');
                expect(output).to.contain('<tbody data-diff-node="del"');
            });

            it('should leave an implied row group unmarked when only some rows change',
                function(){
                    var output = expectBothDirections(
                        '<table><tr><td>A</td></tr><tr><td>B</td></tr></table>',
                        '<table><tr><td>A</td></tr></table>');
                    expect(output).not.to.contain('<tbody');
                });

            it('should compare an implied row group equal to a written one', function(){
                expect(diff('<table><tr><td>A</td></tr></table>',
                    '<table><tbody><tr><td>A</td></tr></tbody></table>')).not.to.satisfy(hasMarker);
            });

            it('should mark an implied row and column group', function(){
                expectBothDirections('<table><td>A</td></table>', '<table></table>');
                expectBothDirections('<table><col></table>', '<table></table>');
                expectBothDirections('<table><tbody><td>A</td></tbody></table>',
                    '<table><tbody></tbody></table>');
            });

            it('should no longer list the implied row group under Known behaviour', function(){
                var readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf-8');
                var known = /## Known behaviour\n([\s\S]*?)\n## /.exec(readme)[1];
                expect(known).not.to.contain('tbody');
                expect(known).to.contain('different levels');
            });

            it('should handle a deleted row followed by an inserted caption', function(){
                expectBothDirections('<table><tr><td>A</td></tr></table>',
                    '<table><caption>C</caption></table>');
            });
        });

    describe('A4-10 deleted form controls do not submit', function(){
        it('should disable a deleted input', function(){
            var output = expectBothDirections('<form><input name="fee" value="10"></form>',
                '<form><input name="fee" value="30"></form>');
            var inputs = elements(parse5.parseFragment(output)).filter(function(element){
                return element.nodeName === 'input';
            });
            expect(inputs.length).to.equal(2);
            inputs.forEach(function(input){
                expect(attribute(input, 'disabled') !== null).to.equal(isDeleted(input));
            });
        });

        it('should record that a deleted control was disabled already', function(){
            var output = diff('<form><input name="a" disabled value="1"></form>',
                '<form><input name="a" value="2"></form>');
            expect(output).to.contain('data-diff-deleted-disabled');
            var deleted = elements(parse5.parseFragment(output)).filter(function(element){
                return element.nodeName === 'input' && isDeleted(element);
            })[0];
            expect(attribute(deleted, 'disabled')).to.equal('');
        });

        it('should disable deleted select, textarea, button and fieldset elements', function(){
            var output = expectBothDirections(
                '<form><select name=s><option>a</option></select><textarea name=t>x</textarea>' +
                    '<button name=b>B</button><fieldset><input name=f></fieldset></form>',
                '<form></form>');
            elements(parse5.parseFragment(output)).forEach(function(element){
                if (['select', 'textarea', 'button', 'fieldset', 'input']
                    .indexOf(element.nodeName) !== -1){
                    expect(attribute(element, 'disabled'), element.nodeName).to.equal('');
                }
            });
        });

        it('should disable controls inside a deleted atomic element', function(){
            var output = expectBothDirections('<form><a href="x"><input name=q value=1></a></form>',
                '<form><a href="x"><input name=q value=2></a></form>');
            var deleted = elements(parse5.parseFragment(output)).filter(function(element){
                return element.nodeName === 'input' && isDeleted(element);
            });
            expect(deleted.length).to.equal(1);
            expect(attribute(deleted[0], 'disabled')).to.equal('');
        });

        it('should leave inserted and unchanged controls enabled', function(){
            var output = diff('<form><input name=a><p>x</p></form>',
                '<form><input name=a><p>y</p><input name=b></form>');
            expect(output).not.to.contain('disabled');
        });
    });

    describe('A4-11 deleted sources are not selected', function(){
        it('should rename the selection attributes of a deleted picture source', function(){
            var output = expectBothDirections(
                '<picture><source srcset="old.png" media="(min-width: 1px)" type="image/png">' +
                    '<img src="x.png" alt=""></picture>',
                '<picture><source srcset="new.png"><img src="x.png" alt=""></picture>');
            var sources = elements(parse5.parseFragment(output)).filter(function(element){
                return element.nodeName === 'source';
            });
            var deleted = sources.filter(function(source){
                return attribute(source, 'data-diff-node') === 'del';
            })[0];
            ['srcset', 'media', 'type'].forEach(function(name){
                expect(attribute(deleted, name)).to.equal(null);
                expect(attribute(deleted, 'data-diff-deleted-' + name)).not.to.equal(null);
            });
        });

        it('should rename the src of a deleted video and audio source', function(){
            var output = expectBothDirections(
                '<video controls><source src="old.mp4" type="video/mp4"></video>',
                '<video controls><source src="new.mp4" type="video/mp4"></video>',
                {atomicTags: 'a'});
            expect(output).to.contain('data-diff-deleted-src="old.mp4"');
            expect(output).not.to.match(/ src="old\.mp4"/);
            output = diff('<audio><source src="old.ogg"></audio>',
                '<audio><source src="new.ogg"></audio>', null, null, 'a');
            expect(output).to.contain('data-diff-deleted-src="old.ogg"');
        });

        it('should rename the source attributes inside a deleted atomic video', function(){
            var output = diff('<video><source src="old.mp4"></video>',
                '<video><source src="new.mp4"></video>');
            expect(output).to.contain('data-diff-deleted-src="old.mp4"');
            expect(output).not.to.match(/ src="old\.mp4"/);
        });
    });

    describe('A4-12 consecutive retained comments', function(){
        it('should tokenize a run of joining comments in linear time', function(){
            this.timeout(20000);
            timing.expectGrowthBelow(function(n){
                var html = '<p>&' + '<!--x-->'.repeat(n) + '</p>';
                return function(){
                    diff.htmlToTokens(html);
                };
            }, 4000, 4, 9);
        });

        it('should keep the comments and the key of the joining token', function(){
            var tokens = diff.htmlToTokens('<p>&<!--x--><!--y-->copy;</p>');
            expect(tokens.map(function(token){
                return token.string;
            }).join('')).to.equal('<p>&<!--x--><!--y-->copy;</p>');
            expect(tokens[1].key).to.equal('&amp;');
        });
    });

    describe('B4-3 line endings and whitespace in keys', function(){
        function crlf(text){
            return text.replace(/\n/g, '\r\n');
        }

        it('should compare CR LF and LF equal everywhere the parser does', function(){
            [
                '<textarea>a\nb</textarea>',
                '<p><svg>\n<circle r=1></circle>\n</svg></p>',
                '<style>\np{}\n</style>',
                '<a href="#s2"><img\nsrc="i.png"> two</a>',
                '<img srcset="a.png 1x,\nb.png 2x">',
                '<iframe srcdoc="<p>a\nb</p>"></iframe>',
                '<math>\n<mi>x</mi>\n</math>',
                '<pre>a\n  b</pre>',
                '<script>\nvar a;\n</script>',
                '<p>a\nb</p>'
            ].forEach(function(html){
                expect(diff(crlf(html), html), html).not.to.satisfy(hasMarker);
                expect(diff(html.replace(/\n/g, '\r'), html), html).not.to.satisfy(hasMarker);
            });
        });

        it('should keep a CR reference distinct from a newline', function(){
            expect(diff('<pre>a&#13;b</pre>', '<pre>a\nb</pre>')).to.satisfy(hasMarker);
            expect(diff('<textarea>a&#13;b</textarea>', '<textarea>a\nb</textarea>'))
                .to.satisfy(hasMarker);
        });

        it('should collapse whitespace between tags in svg, math and video like other atomic ' +
            'content', function(){
            expect(diff('<svg>\n<circle/>\n</svg>', '<svg> <circle/> </svg>'))
                .not.to.satisfy(hasMarker);
            expect(diff('<math>\n  <mi>x</mi>\n</math>', '<math> <mi>x</mi> </math>'))
                .not.to.satisfy(hasMarker);
            expect(diff('<video>\n  <source src="a.mp4">\n</video>',
                '<video> <source src="a.mp4"> </video>')).not.to.satisfy(hasMarker);
        });

        it('should still mark a changed svg, math and video', function(){
            expectBothDirections('<svg><circle r="1"/></svg>', '<svg><circle r="2"/></svg>');
            expectBothDirections('<svg><text>a b</text></svg>', '<svg><text>a c</text></svg>');
            expectBothDirections('<math><mi>x</mi></math>', '<math><mi>y</mi></math>');
            expect(diff('<video><source src="a.mp4"></video>',
                '<video><source src="b.mp4"></video>')).to.satisfy(hasMarker);
            // The data-uuid of the outer element still does not count.
            expect(diff('<svg data-uuid="1"><circle/></svg>', '<svg data-uuid="2"><circle/></svg>'))
                .not.to.satisfy(hasMarker);
        });
    });

    describe('10.15 a non-breaking space equals a space in svg, math and video keys', function(){
        it('should not mark an nbsp swap in svg text', function(){
            expect(diff('<p>x <svg><text>Bots wana</text></svg> y</p>',
                '<p>x <svg><text>Bots&nbsp;wana</text></svg> y</p>')).not.to.satisfy(hasMarker);
            expect(diff('<p>x <svg><text>Bots wana</text></svg> y</p>',
                '<p>x <svg><text>Bots wana</text></svg> y</p>')).not.to.satisfy(hasMarker);
        });

        it('should not mark an nbsp swap in MathML or in HTML inside a foreignObject', function(){
            expect(diff('<math><mi>a b</mi></math>', '<math><mi>a&nbsp;b</mi></math>'))
                .not.to.satisfy(hasMarker);
            expect(diff('<svg><foreignObject><p>a b</p></foreignObject></svg>',
                '<svg><foreignObject><p>a&nbsp;b</p></foreignObject></svg>'))
                .not.to.satisfy(hasMarker);
            expect(diff('<video>Your browser cannot play it</video>',
                '<video>Your&nbsp;browser cannot play it</video>')).not.to.satisfy(hasMarker);
        });

        it('should keep the after spelling in the output', function(){
            var output = diff('<p>x <svg><text>Bots wana</text></svg> y</p>',
                '<p>x <svg><text>Bots&nbsp;wana</text></svg> y</p>');
            expect(output).to.equal('<p>x <svg><text>Bots&nbsp;wana</text></svg> y</p>');
        });
    });

    describe('B4 deleted markup cannot leave its inert template', function(){
        it('should keep a stray </template> in a deleted object from closing the template',
            function(){
                var before = '<object data="x"><p>a</template><script>alert(1)</script></object>';
                var output = expectBothDirections(before, '<p>b</p>');
                elements(parse5.parseFragment(output)).forEach(function(element){
                    if (element.nodeName === 'script'){
                        expect(isDeleted(element), output).to.equal(true);
                        expect(element.inTemplate, output).to.equal(true);
                    }
                });
            });

        it('should keep a stray </template> in deleted svg and atomic content inside', function(){
            ['<svg><style>a</template><script>x()</script></style></svg>',
                '<a href="y"><b>a</template><script>x()</script></b></a>',
                '<object><svg></template><script>x()</script></svg></object>'
            ].forEach(function(before){
                var output = diff(before, '<p>b</p>');
                elements(parse5.parseFragment(output)).forEach(function(element){
                    if (element.nodeName === 'script'){
                        expect(element.inTemplate, before + ' → ' + output).to.equal(true);
                    }
                });
            });
        });

        it('should keep a template written inside deleted content', function(){
            expectBothDirections('<object><template><p>t</p></template><p>a</p></object>',
                '<p>b</p>');
        });
    });
});
