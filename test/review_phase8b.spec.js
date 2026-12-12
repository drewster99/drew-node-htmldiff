// Regression tests for Phase 8B of docs/plans/2026-12-11-review-fixes.md: keys and rendering
// structure, after the second review. A changed head is one head; deleted active elements are
// inert; void elements whose parents restrict content are marked by attribute; link, iframe and
// object keys see what the browser shows; HTML's optional end tags pair as zero-width end tags;
// the renderer's attribute names are reserved; whitespace-sensitive content compares raw; deleted
// elements give up their id.
describe('Review fixes, Phase 8B: keys and rendering structure', function(){
    var diff = require('../js/htmldiff');
    var structure = require('./helpers/structure');
    var nestingErrors = structure.nestingErrors;
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;
    var key = diff._internal.findMatchingBlocks.getKeyForToken;

    function strings(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.string;
        });
    }

    function del(index, content){
        return '<del data-operation-index="' + index + '">' + content + '</del>';
    }

    function ins(index, content){
        return '<ins data-operation-index="' + index + '">' + content + '</ins>';
    }

    function marked(side, index){
        return ' data-diff-node="' + side + '" data-operation-index="' + index + '"';
    }

    function inert(index, content){
        return '<template' + marked('del', index) + '>' + content + '</template>';
    }

    function count(text, pattern){
        return (text.match(pattern) || []).length;
    }

    describe('8B.1 a changed head and deleted active elements', function(){
        var page = function(title, color){
            return '<html><head><title>' + title + '</title><style>p{color:' + color +
                '}</style></head><body><p>x</p></body></html>';
        };

        it('should emit only the new head, marked changed (A2-4, B2-7)', function(){
            expect(diff(page('A', 'red'), page('B', 'blue'))).to.equal(
                '<html><head' + marked('changed', 1) + '><title>B</title>' +
                '<style>p{color:blue}</style></head><body><p>x</p></body></html>');
        });

        it('should make a deleted head inert', function(){
            expect(diff('<head><style>p{color:red}</style></head><p>x</p>', '<p>x</p>')).to.equal(
                inert(0, '<head><style>p{color:red}</style></head>') + '<p>x</p>');
        });

        it('should mark an inserted head on its start tag, not wrap it', function(){
            expect(diff('<p>x</p>', '<head><title>T</title></head><p>x</p>')).to.equal(
                '<head' + marked('ins', 0) + '><title>T</title></head><p>x</p>');
        });

        it('should make a deleted style, link, meta, base and script inert', function(){
            var active = ['<style>p{color:red}</style>', '<link rel=stylesheet href=x.css>',
                '<meta http-equiv=refresh content=0>', '<base href=/other/>',
                '<script>run()</script>'];

            active.forEach(function(element){
                expect(diff('<p>a</p>' + element, '<p>a</p>'), element).to.equal(
                    '<p>a</p>' + inert(1, element));
            });
        });

        it('should keep deleted text around an inert element marked', function(){
            expect(diff('<p>a <style>x</style> b</p>', '<p>a</p>')).to.equal(
                '<p>a' + inert(1, '<style>x</style>') + del(1, ' b') + '</p>');
        });

        it('should make a deleted element that holds an active element inert', function(){
            var icon = '<svg><style>circle{fill:red}</style><circle r=1></circle></svg>';
            var link = '<a href=x>t<script>s()</script></a>';

            // Since 9B.6 only the active descendant is inert (in svg inside a foreignObject,
            // where a template is an HTML template); the rest still shows.
            expect(diff('<p>a</p>' + icon, '<p>a</p>')).to.equal('<p>a</p>' + del(1,
                '<svg><foreignObject' + marked('del', 1) + '>' +
                inert(1, '<style>circle{fill:red}</style>') + '</foreignObject>' +
                '<circle r=1></circle></svg>'));
            expect(diff('<p>a</p>' + link, '<p>a</p>')).to.equal('<p>a</p>' + del(1,
                '<a href=x>t' + inert(1, '<script>s()</script>') + '</a>'));
        });

        it('should leave inserted active elements active', function(){
            expect(diff('<p>a</p>', '<p>a</p><style>p{}</style>')).to.equal(
                '<p>a</p>' + ins(1, '<style>p{}</style>'));
        });

        it('should make a deleted unterminated script or style inert (8A note)', function(){
            // 9A.1: the end of the input closes a raw text element, so the deleted one is
            // closed and its template ends.
            expect(diff('<p>a</p><script>x', '<p>a</p>')).to.equal(
                '<p>a</p><template' + marked('del', 1) + '><script>x</script></template>');
            expect(diff('<p>a</p><style>p{}', '<p>a</p>')).to.equal(
                '<p>a</p><template' + marked('del', 1) + '><style>p{}</style></template>');
        });

        it('should still emit a deleted unterminated tag that is not active as is', function(){
            expect(diff('<p>a</p><p title="x>old', '<p>a</p>')).to.equal(
                '<p>a</p><p title="x>old');
        });
    });

    describe('8B.2 void elements whose parents restrict content', function(){
        it('should mark an inserted col by attribute, not wrap it (A2-4)', function(){
            expect(diff('<table><colgroup></colgroup></table>',
                '<table><colgroup><col></colgroup></table>')).to.equal(
                '<table><colgroup><col' + marked('ins', 1) + '></colgroup></table>');
        });

        it('should mark a deleted col by attribute', function(){
            expect(diff('<table><colgroup><col span=2></colgroup></table>',
                '<table><colgroup></colgroup></table>')).to.equal(
                '<table><colgroup><col span=2' + marked('del', 1) + '></colgroup></table>');
        });

        it('should put the attributes before the "/" of a self-closing tag', function(){
            expect(diff('<table><colgroup></colgroup></table>',
                '<table><colgroup><col span="2"/></colgroup></table>')).to.equal(
                '<table><colgroup><col span="2"' + marked('ins', 1) + '/></colgroup></table>');
        });

        it('should mark source, track, param and area the same way', function(){
            [['<picture><img src=a.png></picture>',
                '<picture><source srcset=a.webp><img src=a.png></picture>',
                '<picture><source srcset=a.webp' + marked('ins', 1) + '><img src=a.png></picture>'],
            ['<map name=m></map>', '<map name=m><area href=x></map>',
                '<map name=m><area href=x' + marked('ins', 1) + '></map>']]
                .forEach(function(testCase){
                    expect(diff(testCase[0], testCase[1])).to.equal(testCase[2]);
                });
        });

        it('should mark an inserted meta or link by attribute', function(){
            expect(diff('<p>a</p>', '<p>a</p><meta name=x content=y>')).to.equal(
                '<p>a</p><meta name=x content=y' + marked('ins', 1) + '>');
        });

        it('should keep wrapping other void elements', function(){
            expect(diff('<p>a</p>', '<p>a<br></p>')).to.equal('<p>a' + ins(1, '<br>') + '</p>');
        });
    });

    describe('8B.3 link content keys', function(){
        it('should not trim whitespace in a link (A2-5)', function(){
            expect(diff('<p>pre<a> fix</a></p>', '<p>pre<a>fix</a></p>')).to.equal(
                '<p>pre' + del(1, '<a> fix</a>') + ins(1, '<a>fix</a>') + '</p>');
        });

        it('should keep inner tags verbatim', function(){
            expect(key('<a href=x><img alt="one  two"></a>'))
                .not.to.equal(key('<a href=x><img alt="one two"></a>'));
        });

        it('should still collapse runs of whitespace in text', function(){
            expect(key('<a href=x>one  two\n three</a>')).to.equal(key('<a href=x>one two three</a>'));
            expect(key('<a href=x> x</a>')).not.to.equal(key('<a href=x>x</a>'));
            expect(key('<a href=x>x </a>')).not.to.equal(key('<a href=x>x</a>'));
        });
    });

    describe('8B.4 iframe srcdoc and object content', function(){
        it('should compare an iframe\'s srcdoc (A2-6)', function(){
            expect(key('<iframe src=blank srcdoc=one></iframe>'))
                .not.to.equal(key('<iframe src=blank srcdoc=two></iframe>'));
            expect(key('<iframe src=blank></iframe>'))
                .not.to.equal(key('<iframe src=blank srcdoc=""></iframe>'));
            expect(key('<iframe src=blank srcdoc="a&amp;b"></iframe>'))
                .to.equal(key('<iframe src=blank srcdoc="a&#38;b"></iframe>'));
        });

        it('should show a changed srcdoc', function(){
            var before = '<iframe src=blank srcdoc=one></iframe>';
            var after = '<iframe src=blank srcdoc=two></iframe>';

            // Since 9B.6 the deleted iframe is inert.
            expect(diff(before, after)).to.equal(inert(0, before) + ins(0, after));
        });

        it('should compare an object\'s fallback content (A2-6)', function(){
            expect(key('<object data="x">A</object>')).not.to.equal(key('<object data="x">B</object>'));
            expect(key('<object data=x><param name=a value=1></object>'))
                .not.to.equal(key('<object data=x><param name=a value=2></object>'));
            expect(key('<object data="x">A  b</object>')).to.equal(key('<object data=x>A b</object>'));
        });
    });

    describe('8B.5 HTML\'s optional end tags', function(){
        it('should give an omitted end tag a token of no text', function(){
            var tokens = diff.htmlToTokens('<ul><li>A</ul>');

            expect(tokens.map(function(token){
                return token.string;
            })).to.eql(['<ul>', '<li>', 'A', '', '</ul>']);
            expect(tokens[3].key).to.equal('</li>');
            expect(tokens[3].implied).to.equal(true);
        });

        it('should mark a deleted item whose end tag is omitted as a whole (A2-7)', function(){
            expect(diff('<ul><li>A</ul>', '<ul></ul>')).to.equal(
                '<ul><li' + marked('del', 1) + '>' + del(1, 'A') + '</li></ul>');
        });

        it('should mark an inserted item whose end tag is omitted as a whole', function(){
            expect(diff('<ul></ul>', '<ul><li>A</ul>')).to.equal(
                '<ul><li' + marked('ins', 1) + '>' + ins(1, 'A') + '</li></ul>');
        });

        it('should treat an omitted end tag and a written one as equal', function(){
            expect(diff('<ul><li>A</ul>', '<ul><li>A</li></ul>')).to.equal('<ul><li>A</li></ul>');
            expect(diff('<ul><li>A</li></ul>', '<ul><li>A</ul>')).to.equal('<ul><li>A</ul>');
        });

        it('should end an item at the next item', function(){
            expect(diff('<ul><li>A<li>B<li>C</ul>', '<ul><li>A<li>C</ul>')).to.equal(
                // Since 9B.3 the implied </li> before the change is written out.
                '<ul><li>A</li><li' + marked('del', 1) + '>' + del(1, 'B') + '</li><li>C</ul>');
        });

        it('should end a paragraph at a block start tag or its parent\'s end', function(){
            expect(diff('<div><p>a<p>b</div>', '<div><p>a</div>')).to.equal(
                // Since 9B.3 the implied </p> before the change is written out.
                '<div><p>a</p><p' + marked('del', 1) + '>' + del(1, 'b') + '</p></div>');
            expect(strings('<p>a<div>b</div>')).to.eql(['<p>', 'a', '', '<div>', 'b', '</div>']);
            expect(strings('<p>a<hr>')).to.eql(['<p>', 'a', '', '<hr>']);
            expect(strings('<p>a<span>b</span>')).to.eql(['<p>', 'a', '<span>', 'b', '</span>', '']);
        });

        it('should not end a paragraph whose parent keeps it open', function(){
            var tokens = diff.htmlToTokens('<x-y><p>a</x-y>');

            // Since 9B.2: </x-y> stops at the open p (a special element) and is ignored, as
            // the HTML parser does; the p and the x-y end at the end of the input.
            expect(tokens.filter(function(token){
                return token.implied;
            }).map(function(token){
                return token.key;
            })).to.eql(['</p>', '</x-y>']);
            expect(nestingErrors('<x-y><p>a</x-y>')).to.have.length(1);
        });

        it('should end table rows and cells, definitions and options', function(){
            expect(diff.htmlToTokens('<table><tr><td>a<td>b<tr><td>c</table>').filter(function(token){
                return token.implied;
            }).map(function(token){
                return token.key;
            // Phase 10 (A4-9): and the tbody the parser implies around the rows.
            })).to.eql(['</td>', '</td>', '</tr>', '</td>', '</tr>', '</tbody>']);
            expect(strings('<dl><dt>a<dd>b<dt>c</dl>'))
                .to.eql(['<dl>', '<dt>', 'a', '', '<dd>', 'b', '', '<dt>', 'c', '', '</dl>']);
            expect(strings('<select><optgroup><option>a<optgroup><option>b</select>')).to.eql([
                '<select>', '<optgroup>', '<option>', 'a', '', '', '<optgroup>', '<option>', 'b',
                '', '', '</select>']);
            expect(strings('<table><colgroup><col><thead><tr><th>h<tbody><tr><td>d</table>')
                .filter(function(string){
                    return string === '';
                })).to.have.length(7);
        });

        it('should not end an item at a nested list\'s item', function(){
            expect(strings('<ul><li>a<ul><li>b</ul><li>c</ul>')).to.eql(['<ul>', '<li>', 'a',
                '<ul>', '<li>', 'b', '', '</ul>', '', '<li>', 'c', '', '</ul>']);
        });

        it('should end elements still open at the end of the document', function(){
            expect(strings('<p>a')).to.eql(['<p>', 'a', '']);
            expect(strings('<p>a<p title="x')).to.eql(['<p>', 'a', '', '<p title="x']);
        });

        it('should give the same structure as the helper\'s independent model', function(){
            ['<ul><li>A</ul>', '<div><p>a<p>b</div>', '<table><tr><td>a<td>b<tr><td>c</table>',
                '<dl><dt>a<dd>b<dt>c</dl>', '<ruby>a<rt>b<rp>c</ruby>', '<p>a<hr>b']
                .forEach(function(html){
                    expect(nestingErrors(html), html).to.eql([]);
                    // Phase 10 (A4-9): the helper does not model the elements the parser implies
                    // around table parts (a tbody around rows written in a table); their implied
                    // start and end tokens are left out.
                    var impliedOpen = [];
                    var explicit = diff.htmlToTokens(html).map(function(token){
                        if (token.impliedStart){
                            impliedOpen.push(token.key);
                            return '';
                        }
                        if (token.implied && impliedOpen.length &&
                                impliedOpen[impliedOpen.length - 1] === '<' + token.key.slice(2)){
                            impliedOpen.pop();
                            return '';
                        }
                        return token.implied ? token.key : token.string;
                    }).join('');
                    expect(explicit, html).to.equal(structure.explicitEndTags(html));
                });
        });
    });

    describe('8B.5 "/" on an HTML element that is not void (8A note)', function(){
        it('should read <div/> as a start tag that needs its end tag', function(){
            expect(nestingErrors('<section><div/>a</div></section>')).to.eql([]);
            expect(diff('<section><div/>a</div></section>', '<section><span>a</span></section>'))
                .to.equal('<section><div' + marked('del', 1) + '/>' + del(1, 'a') + '</div>' +
                    '<span' + marked('ins', 1) + '>' + ins(1, 'a') + '</span></section>');
        });

        it('should read <a/> in the atomic list as the start of a whole link', function(){
            expect(strings('<p><a href="x"/>old</a> z</p>'))
                .to.eql(['<p>', '<a href="x"/>old</a>', ' ', 'z', '</p>']);
        });

        it('should keep self-closing tags complete in svg and math', function(){
            expect(nestingErrors('<svg><circle r="1"/></svg><math><mi/></math>')).to.eql([]);
            var output = diff('<p><svg><g></g></svg></p>',
                '<p><svg><g><circle r="1"/></g></svg></p>', null, null, 'a');

            expect(nestingErrors(output)).to.eql([]);
            // Phase 10 (A4-7, B4-1): a change in svg content shows the whole svg, old and new.
            expect(output).to.contain('<svg><g><circle r="1"/></g></svg></ins>');
        });
    });

    describe('8B.6 reserved attribute names', function(){
        function thrower(before, after, dataPrefix){
            return function(){
                diff(before, after, null, dataPrefix);
            };
        }

        it('should reject an input start tag carrying data-diff-node (A2-8)', function(){
            expect(thrower('<p data-diff-node="ins">X</p>', '')).to.throw(TypeError,
                /data-diff-node/);
            expect(thrower('', '<p DATA-DIFF-NODE=x>X</p>')).to.throw(TypeError, /data-diff-node/);
        });

        it('should reject the operation-index attribute of the call', function(){
            expect(thrower('<p data-operation-index=1>a</p>', 'b'))
                .to.throw(TypeError, /data-operation-index/);
            expect(thrower('<p data-my-operation-index=1>a</p>', 'b', 'my'))
                .to.throw(TypeError, /data-my-operation-index/);
            expect(thrower('<p data-operation-index=1>a</p>', 'b', 'my')).not.to.throw();
        });

        it('should reject data-diff-deleted-id', function(){
            expect(thrower('<p data-diff-deleted-id=x>a</p>', 'b'))
                .to.throw(TypeError, /data-diff-deleted-id/);
        });

        it('should look inside whole elements and identical inputs', function(){
            expect(thrower('<a href=x><span data-diff-node=x>y</span></a>', 'b'))
                .to.throw(TypeError, /data-diff-node/);
            expect(thrower('<p data-diff-node=x>a</p>', '<p data-diff-node=x>a</p>'))
                .to.throw(TypeError, /data-diff-node/);
        });

        it('should ignore the names in text, comments, raw text and unterminated tags', function(){
            expect(thrower('<script>"<p data-diff-node=x>"</script> data-diff-node="x"' +
                '<!-- <p data-diff-node> -->', 'b')).not.to.throw();
            expect(thrower('a', '<p data-diff-node="x')).not.to.throw();
        });
    });

    describe('8B.7 whitespace-sensitive content compares raw', function(){
        it('should show a whitespace change in a textarea (A2-9, B2-10)', function(){
            expect(diff('<textarea>A B</textarea>', '<textarea>A  B</textarea>')).to.equal(
                // Phase 10 (A4-10): a deleted textarea is disabled.
                del(0, '<textarea disabled>A B</textarea>') + ins(0, '<textarea>A  B</textarea>'));
            expect(key('<textarea>a\n\nb</textarea>')).not.to.equal(key('<textarea>a b</textarea>'));
        });

        it('should ignore the newline HTML drops after <textarea> and <pre>', function(){
            expect(key('<textarea>\nA</textarea>')).to.equal(key('<textarea>A</textarea>'));
            expect(key('<x-card><pre>\na</pre></x-card>'))
                .to.equal(key('<x-card><pre>a</pre></x-card>'));
        });

        it('should compare script, style and xmp raw, whatever the atomic list', function(){
            ['script', 'style', 'xmp'].forEach(function(name){
                var spaced = '<' + name + '>a = "x  y"</' + name + '>';
                var single = '<' + name + '>a = "x y"</' + name + '>';

                expect(key(spaced), name).not.to.equal(key(single));
                // A deleted script or style is inert (8B.1).
                var deleted = name === 'xmp' ? del(1, spaced) : inert(1, spaced);
                // Since 9B.3: an xmp ends an open p (HTML), and the implied </p> before the
                // change is written out; the final </p> then makes an empty p, as in the
                // documents.
                expect(diff('<p>' + spaced + '</p>', '<p>' + single + '</p>', null, null, 'a'), name)
                    .to.equal('<p>' + (name === 'xmp' ? '</p>' : '') + deleted + ins(1, single) +
                        '</p>');
            });
        });

        it('should collapse whitespace in a title, as the browser displays it', function(){
            expect(key('<title>A  B</title>')).to.equal(key('<title>A B</title>'));
        });

        it('should compare whitespace-sensitive children of atomic elements raw', function(){
            expect(key('<x-card><pre>a  b</pre></x-card>'))
                .not.to.equal(key('<x-card><pre>a b</pre></x-card>'));
            expect(key('<a href=x><script>a  b</script></a>'))
                .not.to.equal(key('<a href=x><script>a b</script></a>'));
            expect(key('<head><style>p {}</style></head>'))
                .not.to.equal(key('<head><style>p  {}</style></head>'));
            expect(key('<x-card>a  b</x-card>')).to.equal(key('<x-card>a b</x-card>'));
        });
    });

    describe('8B.8 deleted elements give up their id', function(){
        it('should rename id in an element marked deleted (B2-13)', function(){
            var output = diff('<p id=intro>x</p>', '<div id=intro>x</div>');

            expect(output).to.equal('<p data-diff-deleted-id=intro' + marked('del', 0) + '>' +
                del(0, 'x') + '</p><div id=intro' + marked('ins', 0) + '>' + ins(0, 'x') + '</div>');
        });

        it('should rename id on deleted void and whole elements', function(){
            expect(diff('<p>a<img id=i src=x.png></p>', '<p>a</p>')).to.equal(
                '<p>a' + del(1, '<img data-diff-deleted-id=i src=x.png>') + '</p>');
            expect(diff('<p>a <a ID="l" href=x>t</a></p>', '<p>a</p>')).to.equal(
                '<p>a' + del(1, ' <a data-diff-deleted-id="l" href=x>t</a>') + '</p>');
            expect(diff('<table><colgroup><col id=c></colgroup></table>',
                '<table><colgroup></colgroup></table>')).to.equal(
                '<table><colgroup><col data-diff-deleted-id=c' + marked('del', 1) +
                '></colgroup></table>');
        });

        it('should leave ids of unchanged and inserted elements alone', function(){
            expect(diff('<p id=a>x</p>', '<p id=a>x</p><p id=b>y</p>')).to.equal(
                '<p id=a>x</p><p id=b' + marked('ins', 1) + '>' + ins(1, 'y') + '</p>');
        });

        it('should leave no duplicate ids', function(){
            var output = diff('<ul><li id=a>1<li id=b>2</ul>', '<ol><li id=a>1<li id=b>2</ol>');

            expect(count(output, / id=a/g)).to.equal(1);
            expect(count(output, / id=b/g)).to.equal(1);
        });
    });

    describe('properly nested adversarial pairs keep their structure', function(){
        var pairs = [
            ['<ul><li>A</ul>', '<ul></ul>'],
            ['<ul><li>A<li>B<li>C</ul>', '<ul><li>A<li>X<li>C</ul>'],
            ['<ul><li>A<li>B</ul>', '<ul><li>A B</ul>'],
            ['<ul><li>a<ul><li>b</ul><li>c</ul>', '<ul><li>a<li>c</ul>'],
            ['<div><p>a<p>b</div>', '<div><p>a c</div>'],
            ['<div><p>b</div>', '<div>c</div>'],
            ['<p>a<div>b</div>', '<p>a</p><div>b</div>'],
            ['<p>one<p>two<p>three', '<p>one<h2>two</h2><p>three'],
            ['<table><tr><td>a<td>b<tr><td>c<td>d</table>', '<table><tr><td>a<td>b</table>'],
            ['<table><tr><td>a<td>b</table>', '<table><tr><td>a</td><td>c</td></tr></table>'],
            ['<table><thead><tr><th>h<tbody><tr><td>d</table>',
                '<table><thead><tr><th>h<tbody><tr><td>d<tr><td>e</table>'],
            ['<table><colgroup><col><col><tr><td>a</table>', '<table><colgroup><col><tr><td>a</table>'],
            ['<dl><dt>a<dd>b<dt>c<dd>d</dl>', '<dl><dt>a<dd>b</dl>'],
            ['<select><option>a<option>b</select>', '<select><option>a<option>c<option>b</select>'],
            ['<select><optgroup label=x><option>a<optgroup label=y><option>b</select>',
                '<select><optgroup label=x><option>a</select>'],
            ['<ruby>a<rt>b<rp>(</ruby>', '<ruby>a<rt>c</ruby>'],
            ['<section><div/>a</div></section>', '<section><span>a</span></section>'],
            ['<p id=intro>x</p>', '<div id=intro>x</div>'],
            ['<p>a <style>x</style> b</p>', '<p>a</p>'],
            ['<p>a</p><link rel=stylesheet href=x.css>', '<p>a</p>'],
            ['<table><colgroup></colgroup></table>', '<table><colgroup><col id=c></colgroup></table>'],
            ['<p>pre<a> fix</a></p>', '<p>pre<a>fix</a></p>'],
            ['<textarea>A B</textarea>', '<textarea>A  B</textarea>']
        ];

        pairs.forEach(function(pair, index){
            it('should hold for pair ' + index + ' in both directions', function(){
                expect(nestingErrors(pair[0])).to.eql([]);
                expect(nestingErrors(pair[1])).to.eql([]);
                expectBothSidesRebuilt(pair[0], pair[1], null);
                expectBothSidesRebuilt(pair[1], pair[0], null);
            });
        });
    });
});
