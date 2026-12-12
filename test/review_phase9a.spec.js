// Phase 9A of docs/plans/2026-12-11-review-fixes.md: tokenizer and comparison fixes from the
// third review (Review 3: A3 = first reviewer, B3 = second reviewer). Every case is also checked
// with a real HTML5 parser (test/helpers/dom.js): markers are elements, and the parsed output
// projected to each side is the parsed input of that side.
var diff = require('../js/htmldiff');
var dom = require('./helpers/dom');
var structure = require('./helpers/structure');
var timing = require('./helpers/timing');

var expectDomProjections = dom.expectDomProjections;

function tokenStrings(html, atomicTags){
    return diff.htmlToTokens(html, atomicTags).map(function(token){
        return token.string;
    });
}

function hasMarker(output){
    return /<(ins|del) data-operation-index=|data-diff-node=/.test(output);
}

describe('Review phase 9A', function(){
    describe('9A.1 unclosed raw text and plaintext elements at the end of the input', function(){
        it('should mark a changed unclosed textarea, closing it (B3-1, A3-3)', function(){
            var output = expectDomProjections('<p>x</p><textarea>old text',
                '<p>x</p><textarea>new text');
            expect(output).to.equal('<p>x</p>' +
                '<del data-operation-index="1"><textarea disabled>old text</textarea></del>' +
                '<ins data-operation-index="1"><textarea>new text</textarea></ins>');
        });

        it('should mark a changed unclosed textarea alone (A3-3)', function(){
            var output = expectDomProjections('<textarea>old', '<textarea>new');
            expect(output).to.equal('<del data-operation-index="0"><textarea disabled>old</textarea></del>' +
                '<ins data-operation-index="0"><textarea>new</textarea></ins>');
        });

        it('should mark an inserted unclosed xmp (B3-1)', function(){
            var output = expectDomProjections('<p>x</p>', '<p>x</p><xmp>inserted visible');
            expect(output).to.equal('<p>x</p>' +
                '<ins data-operation-index="1"><xmp>inserted visible</xmp></ins>');
        });

        it('should show an unclosed textarea that gains its end tag once (B3-1)', function(){
            var output = expectDomProjections('<textarea>abc',
                '<textarea>abc</textarea><p>new</p>');
            expect(output.match(/abc/g)).to.have.length(1);
            expect(output).to.equal('<textarea>abc</textarea>' +
                '<p data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">new</ins></p>');
        });

        it('should mark a changed unclosed title', function(){
            var output = expectDomProjections('<title>A', '<title>B');
            expect(output).to.equal('<del data-operation-index="0"><title>A</title></del>' +
                '<ins data-operation-index="0"><title>B</title></ins>');
        });

        it('should compare an unclosed element with the closed one of the same content',
            function(){
                expect(diff('<textarea>same', '<textarea>same</textarea>'))
                    .to.equal('<textarea>same</textarea>');
                expect(diff('<textarea>same</textarea>', '<textarea>same'))
                    .to.equal('<textarea>same</textarea>');
            });

        it('should make a deleted unclosed script inert and closed', function(){
            var output = expectDomProjections('<p>x</p><script>alert(1)', '<p>x</p>');
            expect(output).to.equal('<p>x</p><template data-diff-node="del" ' +
                'data-operation-index="1"><script>alert(1)</script></template>');
        });

        it('should keep an incomplete end tag at the end out of the closed element', function(){
            // HTML drops a tag the input ends inside, so the textarea holds only "old"; writing
            // </textarea> after the open quote would put the rest of the diff in the quote.
            var output = expectDomProjections('<textarea>old</textarea title="x',
                '<textarea>new</textarea title="x');
            expect(output).to.equal('<del data-operation-index="0"><textarea disabled>old</textarea></del>' +
                '<ins data-operation-index="0"><textarea>new</textarea></ins>' +
                '</textarea title="x');
        });

        it('should treat an unclosed end tag name as text of the element', function(){
            expectDomProjections('<textarea>old</textarea', '<textarea>new</textarea');
            expectDomProjections('<textarea>a</texta', '<textarea>b</texta');
        });

        it('should show a deleted unclosed plaintext as deleted text (B3-1)', function(){
            var output = expectDomProjections('<p>x</p><plaintext>deleted text', '<p>x</p>');
            expect(output).to.equal('<p>x</p><del data-operation-index="1">deleted text</del>');
        });

        it('should show a changed plaintext as deleted text and an inserted plaintext (A3-3)',
            function(){
                var output = expectDomProjections('<plaintext>old', '<plaintext>new');
                expect(output).to.equal('<del data-operation-index="0">old</del>' +
                    '<ins data-operation-index="0"><plaintext>new');
            });

        it('should escape the deleted plaintext content, which is literal text', function(){
            var output = expectDomProjections('<p>x</p><plaintext><b>&amp;</b>', '<p>x</p>');
            expect(output).to.equal('<p>x</p>' +
                '<del data-operation-index="1">&lt;b&gt;&amp;amp;&lt;/b&gt;</del>');
        });

        it('should mark an inserted plaintext with an <ins> the end of input closes', function(){
            var output = expectDomProjections('<p>x</p>', '<p>x</p><plaintext>new <b>');
            expect(output).to.equal('<p>x</p><ins data-operation-index="1"><plaintext>new <b>');
        });

        it('should leave an unchanged plaintext unmarked', function(){
            expect(diff('<p>a</p><plaintext>same', '<p>b</p><plaintext>same')).to.equal(
                '<p><del data-operation-index="1">a</del><ins data-operation-index="1">b</ins>' +
                '</p><plaintext>same');
        });

        it('should still emit an unclosed tag of the after document last, unwrapped', function(){
            var output = diff('<p>a</p><p title="x', '<p>b</p><p title="y');
            expect(output.endsWith('</p><p title="y')).to.equal(true);
        });
    });

    describe('9A.2 removed comments never turn text into markup', function(){
        it('should keep a comment after a literal "<" (A3-1)', function(){
            var output = expectDomProjections('<<!-- -->b>old', '<<!-- -->b>new');
            expect(output).to.equal('<<!-- -->b><del data-operation-index="1">old</del>' +
                '<ins data-operation-index="1">new</ins>');
        });

        it('should keep the comment in a deleted literal "<"', function(){
            expectDomProjections('<p><<!-- -->b>x</p>', '<p>y</p>');
            expectDomProjections('<p>y</p>', '<p><<!-- -->b>x</p>');
        });

        it('should keep comments after "<" before "/" and "!"', function(){
            expect(tokenStrings('a<<!---->/p> b')).to.eql(['a<<!---->', '/', 'p>', ' ', 'b']);
            expectDomProjections('a<<!---->/p> b', 'a<<!---->/p> c');
            expectDomProjections('a<<!---->!x> b', 'a<<!---->!x> c');
        });

        it('should keep a comment after a literal "&" (8A.3 with "&" as punctuation)',
            function(){
                expect(tokenStrings('&<!--x-->copy;')).to.eql(['&<!--x-->', 'copy;']);
                var output = expectDomProjections('&<!--x-->copy; a', '&<!--x-->copy; b');
                expect(output).to.contain('&<!--x-->copy;');
            });

        it('should keep a comment after a reference without ";"', function(){
            // '&not' then 'in;' must not become '&notin;'.
            expectDomProjections('x&not<!---->in; a', 'x&not<!---->in; b');
            expectDomProjections('x&nbsp<!---->; a', 'x&nbsp<!---->; b');
        });

        it('should still remove a comment after a word or whitespace', function(){
            expect(tokenStrings('a<!--x--> b')).to.eql(['a', ' ', 'b']);
            expect(tokenStrings('a <!--x-->b')).to.eql(['a', ' ', 'b']);
        });

        it('should remove an unterminated comment after "<"', function(){
            expect(tokenStrings('a<<!--b')).to.eql(['a<']);
        });
    });

    describe('9A.3 script content read with the script data states', function(){
        var before = '<script type="text/plain"><!--<script></script>old--></script>';
        var after = '<script type="text/plain"><!--<script></script>new--></script>';

        it('should replace a script whose double-escaped text holds "</script>" (A3-2)',
            function(){
                expect(tokenStrings(before)).to.eql([before]);
                var output = expectDomProjections(before, after);
                expect(output).to.equal('<template data-diff-node="del" ' +
                    'data-operation-index="0">' + before + '</template>' +
                    '<ins data-operation-index="0">' + after + '</ins>');
            });

        it('should end a script at "</script>" in the escaped state', function(){
            expect(tokenStrings('<script><!--a</script>b')).to.eql(['<script><!--a</script>', 'b']);
            expect(tokenStrings('<script><!--<script>a</script>b--></script>c'))
                .to.eql(['<script><!--<script>a</script>b--></script>', 'c']);
            expect(tokenStrings('<script><!--<scripts>a</script>b'))
                .to.eql(['<script><!--<scripts>a</script>', 'b']);
            expect(tokenStrings('<script><!--><script>a</script>b'))
                .to.eql(['<script><!--><script>a</script>', 'b']);
            expect(tokenStrings('<script><!--<script>a--></script>b'))
                .to.eql(['<script><!--<script>a--></script>', 'b']);
        });

        it('should not read script text as a start tag with a reserved attribute', function(){
            var html = '<script><!--<script></script><b data-diff-node="x">--></script>';
            expect(diff(html, html + 'x')).to.equal(html + '<ins data-operation-index="1">x</ins>');
        });

        it('should skip a double-escaped script child in an atomic element', function(){
            var link = '<a href="/x"><script><!--<script></script></a>--></script>y</a>';
            expect(tokenStrings(link + 'z')).to.eql([link, 'z']);
        });

        it('should keep a script that ends double-escaped unterminated', function(){
            // Writing </script> after it would not close it: the rest would be script text.
            var tokens = diff.htmlToTokens('<p>a</p><script><!--<script>x');
            expect(tokens[tokens.length - 1].unterminated).to.equal(true);
            // Deleted, it would still run: an inert template, left open (nothing may follow).
            expect(diff('<p>a</p><script><!--<script>x', '<p>a</p>')).to.equal('<p>a</p>' +
                '<template data-diff-node="del" data-operation-index="1"><script><!--<script>x');
        });
    });

    describe('9A.4 svg and math namespaces and HTML integration points', function(){
        it('should keep a textarea in a foreignObject one token (A3-5)', function(){
            var before = '<svg><foreignObject><textarea>x</textarea></foreignObject></svg>';
            var after = '<svg><foreignObject><textarea>y</textarea></foreignObject></svg>';
            expect(tokenStrings(before, 'z')).to.contain('<textarea>x</textarea>');
            expectDomProjections(before, after, {atomicTags: 'z'});
        });

        it('should read a textarea in a foreignObject of an atomic svg as raw text (A3-5)',
            function(){
                var html = '<svg><foreignObject><textarea><b data-diff-node>x</b></textarea>' +
                    '</foreignObject></svg>';
                expect(function(){
                    diff(html, html + 'y');
                }).not.to.throw();
                var svg = '<svg><foreignObject><textarea></svg></textarea></foreignObject></svg>';
                expect(tokenStrings(svg + 'z')).to.eql([svg, 'z']);
            });

        it('should keep a deleted svg style balanced (A3-5)', function(){
            var output = expectDomProjections('<svg><style>.x{}</style><g></g></svg>',
                '<svg><g></g></svg>', {atomicTags: 'z'});
            expect(structure.nestingErrors(output)).to.eql([]);
            // Since 9B.6 the template is inside a foreignObject: in svg content `<template>` is
            // an svg element, not inert. Since Phase 10 (A4-7, B4-1) a change in svg content
            // shows the whole svg, old and new.
            expect(output).to.equal('<del data-operation-index="0"><svg><foreignObject ' +
                'data-diff-node="del" data-operation-index="0"><template data-diff-node="del" ' +
                'data-operation-index="0"><style>.x{}</style></template></foreignObject>' +
                '<g></g></svg></del><ins data-operation-index="0"><svg><g></g></svg></ins>');
        });

        it('should treat svg desc and title as integration points', function(){
            ['desc', 'title'].forEach(function(name){
                var before = '<svg><' + name + '><textarea>x</textarea></' + name + '></svg>';
                var after = '<svg><' + name + '><textarea>y</textarea></' + name + '></svg>';
                expect(tokenStrings(before, 'z')).to.contain('<textarea>x</textarea>');
                expectDomProjections(before, after, {atomicTags: 'z'});
            });
        });

        it('should treat MathML annotation-xml with an HTML encoding as an integration point',
            function(){
                var html = function(text){
                    return '<math><annotation-xml encoding="text/html"><textarea>' + text +
                        '</textarea></annotation-xml></math>';
                };
                expect(tokenStrings(html('x'), 'z')).to.contain('<textarea>x</textarea>');
                expectDomProjections(html('x'), html('y'), {atomicTags: 'z'});
                // Without the encoding it is MathML content: the textarea holds markup.
                expect(tokenStrings('<math><annotation-xml><textarea>x</textarea>' +
                    '</annotation-xml></math>', 'z')).to.contain('<textarea>');
            });

        it('should treat MathML text integration points as HTML content', function(){
            var html = function(text){
                return '<math><mi><textarea>' + text + '</textarea></mi></math>';
            };
            expect(tokenStrings(html('x'), 'z')).to.contain('<textarea>x</textarea>');
            expectDomProjections(html('x'), html('y'), {atomicTags: 'z'});
        });

        it('should read CDATA only in foreign content, not in a foreignObject', function(){
            var html = '<svg><foreignObject><![CDATA[x]]></foreignObject></svg>';
            // In HTML content '<![CDATA[x]]>' is a bogus comment ending at the first '>'.
            expect(tokenStrings(html, 'z')).to.contain('<![CDATA[x]]>');
            expect(tokenStrings('<svg><foreignObject><![CDATA[a>b]]></foreignObject></svg>', 'z'))
                .to.contain('<![CDATA[a>');
        });

        it('should apply HTML end tag rules and implied ends inside a foreignObject', function(){
            var tokens = diff.htmlToTokens('<svg><foreignObject><p>a<p>b</foreignObject></svg>',
                'z');
            // Since 9B: `</foreignObject>` and `</svg>` arrive while a p (an HTML element) is the
            // current node, so the HTML rules apply and ignore them (p is special); the p, the
            // foreignObject and the svg end at the end of the input (parse5 agrees).
            expect(tokens.filter(function(token){
                return token.implied;
            }).map(function(token){
                return token.key;
            })).to.eql(['</p>', '</p>', '</foreignobject>', '</svg>']);
            expectDomProjections('<svg><foreignObject><p>a<p>b</foreignObject></svg>',
                '<svg><foreignObject><p>b</foreignObject></svg>', {atomicTags: 'z'});
        });

        it('should treat <div/> in a foreignObject as a start tag', function(){
            expectDomProjections('<svg><foreignObject><div/>x</div></foreignObject></svg>',
                '<svg><foreignObject><div/>y</div></foreignObject></svg>', {atomicTags: 'z'});
        });

        it('should scan namespaces and script states in linear time', function(){
            // Growth-ratio based; the time limit only keeps mocha from stopping a slow machine.
            this.timeout(60000);
            var piece = '<svg><foreignObject><textarea>x</textarea><p>y</p></foreignObject>' +
                '<g><style>a</style></g></svg><script><!--<script></script>x--></script>' +
                '<math><mi><b>z</b></mi></math>';
            [null, 'z'].forEach(function(atomicTags){
                timing.expectGrowthBelow(function(size){
                    var html = '<a href="/x">' + piece.repeat(size) + '</a>' + piece.repeat(size);
                    return function(){
                        diff.htmlToTokens(html, atomicTags);
                        diff(html, html + 'x', null, null, atomicTags);
                    };
                }, 500, 4, 8);
            });
        });

        it('should key an atomic element in foreign content with foreign rules', function(){
            // In svg a <style> child holds markup, so </g> inside it ends the atomic g.
            var html = '<svg><g><style>a</g><p>x</p></svg>';
            expect(tokenStrings(html, 'g')).to.contain('<g><style>a</g>');
        });
    });

    describe('9A.5 whitespace in pre and listing, and non-breaking spaces', function(){
        it('should mark a whitespace change in <pre> (A3-8)', function(){
            var output = expectDomProjections('<pre>A  B</pre>', '<pre>A B</pre>');
            expect(output).to.equal('<pre>A<del data-operation-index="1">  </del>' +
                '<ins data-operation-index="1"> </ins>B</pre>');
        });

        it('should mark removed indentation and blank lines in <pre> (B3-4)', function(){
            var output = expectDomProjections('<pre>if x:\n    y()\n</pre>',
                '<pre>if x:\ny()\n</pre>');
            expect(hasMarker(output)).to.equal(true);
            output = expectDomProjections('<pre>a\n\n\nb</pre>', '<pre>a\nb</pre>');
            expect(output).to.equal('<pre>a<del data-operation-index="1">\n\n\n</del>' +
                '<ins data-operation-index="1">\n</ins>b</pre>');
        });

        it('should mark whitespace inserted or deleted alone in <listing>', function(){
            expect(expectDomProjections('<listing>a b</listing>', '<listing>a  b</listing>'))
                .to.equal('<listing>a<del data-operation-index="1"> </del>' +
                    '<ins data-operation-index="1">  </ins>b</listing>');
        });

        it('should compare a link in <pre> with its whitespace (A3-8)', function(){
            var output = expectDomProjections('<pre><a href="x">A  B</a></pre>',
                '<pre><a href="x">A B</a></pre>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should treat a CRLF in <pre> as the LF it is', function(){
            expect(diff('<pre>a\r\nb</pre>', '<pre>a\nb</pre>')).to.equal('<pre>a\nb</pre>');
        });

        it('should keep collapsing whitespace outside <pre>', function(){
            expect(diff('<p>a  b</p>', '<p>a b</p>')).to.equal('<p>a b</p>');
            expect(diff('<pre>x</pre><p>a  b</p>', '<pre>x</pre><p>a\nb</p>'))
                .to.equal('<pre>x</pre><p>a\nb</p>');
        });

        // Reversed by 9B.9 (Andrew, 2026-12-11): a non-breaking space and a space compare
        // equal; a swap alone shows no marker and the after spelling is kept.
        it('should compare a non-breaking space and a space as equal (9B.9)', function(){
            expect(expectDomProjections('<p>A B</p>', '<p>A\u00A0B</p>'))
                .to.equal('<p>A\u00A0B</p>');
            expect(expectDomProjections('<p>A\u00A0B</p>', '<p>A B</p>')).to.equal('<p>A B</p>');
            expect(hasMarker(expectDomProjections('<p>A B</p>', '<p>A&nbsp;B</p>')))
                .to.equal(false);
        });

        it('should compare &nbsp; and a literal non-breaking space as equal', function(){
            expect(diff('<p>A&nbsp;B</p>', '<p>A\u00A0B</p>')).to.equal('<p>A\u00A0B</p>');
        });

        it('should not show the newline HTML drops after <pre> (A3-8)', function(){
            var output = expectDomProjections('<pre></pre>', '<pre>\nx</pre>');
            expect(output).to.equal('<pre>\n<ins data-operation-index="1">x</ins></pre>');
            expectDomProjections('<pre>\nx</pre>', '<pre></pre>');
            expectDomProjections('<listing></listing>', '<listing>\r\nx</listing>');
        });

        it('should compare <pre> with and without the dropped newline as equal', function(){
            expect(diff('<pre>a</pre>', '<pre>\na</pre>')).to.equal('<pre>\na</pre>');
            expect(diff('<pre>\na</pre>', '<pre>a</pre>')).to.equal('<pre>a</pre>');
        });

        it('should keep a second newline after <pre> as content', function(){
            var output = expectDomProjections('<pre>\na</pre>', '<pre>\n\na</pre>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should mark an inserted <pre> with a leading newline without showing it', function(){
            expectDomProjections('<p>a</p>', '<p>a</p><pre>\nx\n</pre>');
            expectDomProjections('<p>a</p><pre>\nx\n</pre>', '<p>a</p>');
        });
    });

    describe('9A.6 word boundaries from decoded text', function(){
        it('should compare a numeric reference inside a word with its character (A3)',
            function(){
                expect(tokenStrings('abc&#65;d')).to.eql(['abc&#65;d']);
                expect(diff('abc&#65;d', 'abcAd')).to.equal('abcAd');
                expect(diff('<p>abc&#x41;d e</p>', '<p>abcAd f</p>')).to.equal(
                    '<p>abcAd <del data-operation-index="1">e</del>' +
                    '<ins data-operation-index="1">f</ins></p>');
            });

        it('should compare a literal "&" with &amp; (B3-11)', function(){
            expect(tokenStrings('AT&T')).to.eql(['AT&', 'T']);
            expect(tokenStrings('AT&amp;T')).to.eql(['AT&amp;', 'T']);
            expect(diff('AT&T', 'AT&amp;T')).to.equal('AT&amp;T');
            expect(diff('AT&amp;T', 'AT&T')).to.equal('AT&T');
        });

        it('should read a non-breaking space reference as whitespace', function(){
            expect(tokenStrings('a&nbsp;b')).to.eql(['a', '&nbsp;', 'b']);
            expect(tokenStrings('a \u00A0&nbsp; b')).to.eql(['a', ' \u00A0&nbsp; ', 'b']);
        });

        it('should take the longest named reference, as HTML does', function(){
            expect(tokenStrings('x&notit;')).to.eql(['x&not', 'it;']);
            expect(tokenStrings('x&notin;y')).to.eql(['x&notin;', 'y']);
            expect(tokenStrings('&ampx')).to.eql(['&amp', 'x']);
            expect(diff('x&notin;y', 'x\u2209y')).to.equal('x\u2209y');
        });

        it('should read "&" not starting a reference as punctuation', function(){
            expect(tokenStrings('a&b')).to.eql(['a&', 'b']);
            expect(tokenStrings('a & b')).to.eql(['a', ' ', '&', ' ', 'b']);
            expect(tokenStrings('a&#;b')).to.eql(['a&', '#;', 'b']);
        });

        it('should keep the source spelling in the output', function(){
            expect(diff('<p>abc&#65;d x</p>', '<p>abc&#65;d y</p>')).to.equal(
                '<p>abc&#65;d <del data-operation-index="1">x</del>' +
                '<ins data-operation-index="1">y</ins></p>');
        });

        it('should tokenize long runs of "&" and letters in linear time', function(){
            timing.expectGrowthBelow(function(size){
                var html = '&' + 'a'.repeat(size) + ' &#' + '1'.repeat(size) + ' ' +
                    '&amp'.repeat(size) + ' ' + '&no'.repeat(size);
                return function(){
                    diff.htmlToTokens(html);
                };
            }, 20000, 4, 8);
        });
    });

    describe('9A.7 tag keys from the tag state machine', function(){
        it('should tell names that differ after U+1680 apart (A3)', function(){
            var output = expectDomProjections('<x-a\u1680b>x</x-a\u1680b>',
                '<x-a\u1680c>x</x-a\u1680c>');
            expect(hasMarker(output)).to.equal(true);
        });

        it('should compare <div/> with <div> (A3)', function(){
            expect(diff('<div/>x</div>', '<div>x</div>')).to.equal('<div>x</div>');
        });

        it('should key end tags by their parsed name', function(){
            var key = diff._internal.findMatchingBlocks.getKeyForToken;
            expect(key('</P >')).to.equal('</p>');
            expect(key('</p/>')).to.equal('</p>');
            expect(key('<DIV/>')).to.equal('<div>');
            expect(key('<p\tclass=x>')).to.equal('<p>');
        });
    });

    describe('9A.8 data prefix case', function(){
        it('should reject a reserved attribute whatever the prefix case (A3-7, B3-7)',
            function(){
                expect(function(){
                    diff('<p data-f-operation-index=8></p>', '', null, 'F');
                }).to.throw(diff.ReservedAttributeError);
                expect(function(){
                    diff('<p data-abc-operation-index="9">x</p>',
                        '<p data-abc-operation-index="9">y</p>', null, 'ABC');
                }).to.throw(diff.ReservedAttributeError);
                expect(function(){
                    diff('<p data-AbC-operation-index="9">x</p>',
                        '<p data-AbC-operation-index="9">x</p>', null, 'aBc');
                }).to.throw(diff.ReservedAttributeError);
            });

        it('should write the operation index attribute in lower case', function(){
            var output = expectDomProjections('a', 'b', {dataPrefix: 'ABC'});
            expect(output).to.equal('<del data-abc-operation-index="0">a</del>' +
                '<ins data-abc-operation-index="0">b</ins>');
        });
    });

    describe('parse5 projections of existing property inputs', function(){
        // Since 9B every pair outside the documented remainder (dom.outsideModel; was:
        // dom.modeledAsHtml, which left out every input not properly nested).
        it('should hold for every matching baseline case inside the model, both directions',
            function(){
                var cases = require('./fixtures/matching_baseline.json');
                cases.forEach(function(testCase){
                    [[testCase.before, testCase.after], [testCase.after, testCase.before]]
                        .filter(function(pair){
                            return !dom.outsideModel(pair[0], testCase.atomicTags) &&
                                !dom.outsideModel(pair[1], testCase.atomicTags);
                        })
                        .forEach(function(pair){
                            var output = diff(pair[0], pair[1], null, null, testCase.atomicTags);
                            expect(dom.domProblems(pair[0], pair[1], output),
                                testCase.name + ': ' + JSON.stringify(pair)).to.eql([]);
                        });
                });
            });

        it('should hold for seeded random documents, both directions', function(){
            for (var seed = 1; seed <= 8; seed++){
                var pair = structure.randomDocumentPair(seed, 150 * seed);
                expectDomProjections(pair.before, pair.after);
                expectDomProjections(pair.after, pair.before);
            }
        });
    });
});
