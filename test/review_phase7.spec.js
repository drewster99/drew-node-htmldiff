// Regression tests for Phase 7 of docs/plans/2026-12-11-review-fixes.md: structural changes.
// The matcher aligns text and tags independently, so a change could hold a start tag without
// its end tag (or the reverse). Such a change is widened until its old side and its new side are
// balanced fragments, so that old and new tags are never interleaved and a change of tags alone
// is marked.
describe('Review fixes, Phase 7: balanced change regions', function(){
    var diff = require('../js/htmldiff');
    var structure = require('./helpers/structure');
    var timing = require('./helpers/timing');
    var nestingErrors = structure.nestingErrors;
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;

    var DEFAULT_ATOMIC_TAGS = 'iframe,object,math,svg,script,video,head,style,a,textarea';
    var VOID_ELEMENT_NAMES = ['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame',
        'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr'];
    var ELEMENT_TAG = /^<(\/?)([A-Za-z][^\s\/>]*)/;

    function del(index, content){
        return '<del data-operation-index="' + index + '">' + content + '</del>';
    }

    function ins(index, content){
        return '<ins data-operation-index="' + index + '">' + content + '</ins>';
    }

    /** The start tag of an element shown as deleted or inserted as a whole. */
    function changedStartTag(tag, side, index){
        return tag.replace(/>$/, ' data-diff-node="' + side + '" data-operation-index="' +
            index + '">');
    }

    /**
     * Whether a run of tokens is a balanced fragment: every element start tag has its end tag
     * in the run, in nesting order. Atomic and void elements are complete in one token.
     */
    function isBalanced(tokens, atomicNames){
        var open = [];
        for (var i = 0; i < tokens.length; i++){
            // Since 8B an end tag HTML implies is a token with no text and the end tag's key.
            var string = tokens[i].implied ? tokens[i].key : tokens[i].string.trim();
            var tag = ELEMENT_TAG.exec(string);
            if (!tag || string[string.length - 1] !== '>'){
                continue;
            }
            // Since 8A: names fold in ASCII only, and a "/" that ends an unquoted value is not
            // self-closing.
            var name = structure.asciiLowerCase(tag[2]);
            if (tag[1] === '/'){
                if (open.pop() !== name){
                    return false;
                }
            } else if (atomicNames.indexOf(name) === -1 &&
                    !structure.isCompleteStartTag(name, structure.isSelfClosingTag(string), false)){
                open.push(name);
            }
        }
        return open.length === 0;
    }

    /**
     * Checks that calculateOperations covers both token lists in order and that every change
     * is a balanced fragment on both sides (for properly nested documents).
     */
    function expectBalancedOperations(before, after, atomicTags){
        // Since 8A, raw text elements are single tokens whatever the atomic list.
        var atomicNames = (atomicTags || DEFAULT_ATOMIC_TAGS).split(',').concat(['script', 'style',
            'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
        var beforeTokens = diff.htmlToTokens(before, atomicTags);
        var afterTokens = diff.htmlToTokens(after, atomicTags);
        var positionInBefore = 0;
        var positionInAfter = 0;
        diff._internal.calculateOperations(beforeTokens, afterTokens).forEach(function(op){
            expect(op.startInBefore).to.equal(positionInBefore);
            expect(op.startInAfter).to.equal(positionInAfter);
            var deleted = op.action === 'insert' ? [] :
                beforeTokens.slice(op.startInBefore, op.endInBefore + 1);
            var inserted = op.action === 'delete' ? [] :
                afterTokens.slice(op.startInAfter, op.endInAfter + 1);
            if (op.action !== 'equal'){
                expect(isBalanced(deleted, atomicNames), JSON.stringify(op)).to.equal(true);
                expect(isBalanced(inserted, atomicNames), JSON.stringify(op)).to.equal(true);
            }
            positionInBefore += deleted.length;
            positionInAfter += inserted.length;
        });
        expect(positionInBefore).to.equal(beforeTokens.length);
        expect(positionInAfter).to.equal(afterTokens.length);
    }

    describe('7.1 a tag replaced around unchanged text', function(){
        it('should show the old element deleted and the new one inserted, not interleaved',
                function(){
            expect(diff('<p>x</p>', '<div>x</div>')).to.equal(
                changedStartTag('<p>', 'del', 0) + del(0, 'x') + '</p>' +
                changedStartTag('<div>', 'ins', 0) + ins(0, 'x') + '</div>');
        });

        it('should show a changed href of a non-atomic link as a whole element change', function(){
            expect(diff('<a href=x>t</a>', '<a href=y>t</a>', null, null, 'svg')).to.equal(
                changedStartTag('<a href=x>', 'del', 0) + del(0, 't') + '</a>' +
                changedStartTag('<a href=y>', 'ins', 0) + ins(0, 't') + '</a>');
        });

        it('should give each renamed paragraph its own change', function(){
            var before = '<p>one</p><p>two</p><p>three</p>';
            var after = '<div>one</div><div>two</div><div>three</div>';

            expect(diff(before, after)).to.equal(['one', 'two', 'three'].map(function(word, i){
                return changedStartTag('<p>', 'del', i) + del(i, word) + '</p>' +
                    changedStartTag('<div>', 'ins', i) + ins(i, word) + '</div>';
            }).join(''));
        });
    });

    describe('7.2 a formatting-only change', function(){
        it('should mark removed bold around unchanged text', function(){
            expect(diff('<p><b>x</b></p>', '<p>x</p>')).to.equal('<p>' +
                changedStartTag('<b>', 'del', 1) + del(1, 'x') + '</b>' + ins(1, 'x') + '</p>');
        });

        it('should mark added bold around unchanged text', function(){
            expect(diff('<p>x</p>', '<p><b>x</b></p>')).to.equal('<p>' + del(1, 'x') +
                changedStartTag('<b>', 'ins', 1) + ins(1, 'x') + '</b></p>');
        });

        it('should keep unchanged text outside the formatting change unmarked', function(){
            expect(diff('<p>one two <b>three</b> four</p>', '<p>one two three four</p>'))
                .to.equal('<p>one two ' + changedStartTag('<b>', 'del', 1) + del(1, 'three') +
                    '</b>' + ins(1, 'three') + ' four</p>');
        });
    });

    describe('7.3 an insertion or deletion placed one element boundary off', function(){
        // The matcher may place an inserted paragraph as 'b z.</p> <p>' between '<p>' and
        // 'c y.</p>'. The same tokens at the nearest balanced position, '<p>b z.</p> ', are the
        // same change; widening instead would show an unchanged neighbour deleted and inserted.
        it('should move an inserted paragraph to the nearest balanced position', function(){
            expect(diff('<p>a x.</p> <p>c y.</p>', '<p>a x.</p> <p>b z.</p> <p>c y.</p>'))
                .to.equal('<p>a x.</p> ' + changedStartTag('<p>', 'ins', 1) + ins(1, 'b z.') +
                    '</p> <p>c y.</p>');
        });

        it('should move an inserted paragraph with markup to the nearest balanced position',
                function(){
            expect(diff('<p>“<b>A</b>” one.</p> <p>“<b>C</b>” three.</p>',
                '<p>“<b>A</b>” one.</p> <p>“<b>B</b>” two.</p> <p>“<b>C</b>” three.</p>'))
                .to.equal('<p>“<b>A</b>” one.</p> ' + changedStartTag('<p>', 'ins', 1) +
                    ins(1, '“') + changedStartTag('<b>', 'ins', 1) + ins(1, 'B') + '</b>' +
                    ins(1, '” two.') + '</p> <p>“<b>C</b>” three.</p>');
        });

        it('should move an inserted paragraph later to its balanced position', function(){
            // The matcher keeps '<p>a' and '</p><p>c d e</p>' and inserts '</p><p>b'.
            expect(diff('<p>a</p><p>c d e</p>', '<p>a</p><p>b</p><p>c d e</p>')).to.equal(
                '<p>a</p>' + changedStartTag('<p>', 'ins', 1) + ins(1, 'b') + '</p><p>c d e</p>');
        });

        it('should move a deleted paragraph later to its balanced position', function(){
            // Without the move, the deleted paragraph's tags were not marked, and the after
            // document gained an empty paragraph.
            expect(diff('<p>a</p><p>b</p><p>c d e</p>', '<p>a</p><p>c d e</p>')).to.equal(
                '<p>a</p>' + changedStartTag('<p>', 'del', 1) + del(1, 'b') + '</p><p>c d e</p>');
        });

        it('should move a deleted paragraph to the nearest balanced position', function(){
            expect(diff(
                '<p>“<b>FPS SDK</b>” x.</p> <p>“<b>FOSS</b>” y.</p> <p>“<b>FPS D</b>” z.</p>',
                '<p>“<b>FPS SDK</b>” x.</p> <p>“<b>FPS D</b>” z.</p>'))
                .to.equal('<p>“<b>FPS SDK</b>” x.</p> ' + changedStartTag('<p>', 'del', 1) +
                    del(1, '“') + changedStartTag('<b>', 'del', 1) + del(1, 'FOSS') + '</b>' +
                    del(1, '” y.') + '</p><p>“<b>FPS D</b>” z.</p>');
        });
    });

    describe('edge cases', function(){
        it('should widen into an unchanged run only as far as the partner tag', function(){
            // The matcher keeps '<p>a b <b>c' and ' d e f' unchanged and deletes '</b>': its
            // start tag is inside the first unchanged run, which is split there.
            expect(diff('<p>a b <b>c</b> d e f</p>', '<p>a b <b>c d e f</b></p>')).to.equal(
                '<p>a b ' + changedStartTag('<b>', 'del', 1) + del(1, 'c') + '</b>' +
                del(1, ' d e f') + changedStartTag('<b>', 'ins', 1) + ins(1, 'c d e f') +
                '</b></p>');
        });

        it('should keep separate formatting changes in one parent separate', function(){
            expect(diff('<p><b>x</b> and <i>y</i></p>', '<p>x and y</p>')).to.equal('<p>' +
                changedStartTag('<b>', 'del', 1) + del(1, 'x') + '</b>' + ins(1, 'x') +
                ' and ' +
                changedStartTag('<i>', 'del', 3) + del(3, 'y') + '</i>' + ins(3, 'y') + '</p>');
        });

        it('should widen a nested change only to the changed element', function(){
            expect(diff('<div><p>a <b>b</b> c</p></div>', '<div><p>a <i>b</i> c</p></div>'))
                .to.equal('<div><p>a ' + changedStartTag('<b>', 'del', 1) + del(1, 'b') + '</b>' +
                    changedStartTag('<i>', 'ins', 1) + ins(1, 'b') + '</i> c</p></div>');
        });

        it('should show nested renamed elements as one change', function(){
            expect(diff('<div><p>a <b>b</b></p></div>', '<section><p>a <i>b</i></p></section>'))
                .to.equal(changedStartTag('<div>', 'del', 0) + changedStartTag('<p>', 'del', 0) +
                    del(0, 'a ') + changedStartTag('<b>', 'del', 0) + del(0, 'b') +
                    '</b></p></div>' +
                    changedStartTag('<section>', 'ins', 0) + changedStartTag('<p>', 'ins', 0) +
                    ins(0, 'a ') + changedStartTag('<i>', 'ins', 0) + ins(0, 'b') +
                    '</i></p></section>');
        });

        it('should take in an earlier change that the widened region reaches', function(){
            // The deleted '</b>' needs the unchanged '<b>' before the replacement of 'A' by 'B':
            // the region takes that replacement in.
            expect(diff('<p><b>x A y</b> d e f</p>', '<p><b>x B y d e f</b></p>')).to.equal('<p>' +
                changedStartTag('<b>', 'del', 1) + del(1, 'x A y') + '</b>' + del(1, ' d e f') +
                changedStartTag('<b>', 'ins', 1) + ins(1, 'x B y d e f') + '</b></p>');
        });

        it('should keep void and atomic elements in a change without widening', function(){
            expect(diff('<p>a</p>', '<p>a<br>b</p>')).to.equal('<p>a' + ins(1, '<br>b') + '</p>');
            expect(diff('<p>a</p>', '<p>a <a href="/y">y</a></p>')).to.equal(
                '<p>a' + ins(1, ' <a href="/y">y</a>') + '</p>');
            expect(diff('<p>a <img src="x.png"> b</p>', '<p>a <img src="y.png"> b</p>'))
                .to.equal('<p>a ' + del(1, '<img src="x.png">') + ins(1, '<img src="y.png">') +
                    ' b</p>');
        });

        it('should keep the after document\'s whitespace at the edges of a region', function(){
            // Whitespace only the before document has is not shown (5.1).
            expect(diff('<ul>\n  <li>a</li>\n</ul>', '<ol>\n  <li>a</li>\n</ol>')).to.equal(
                changedStartTag('<ul>', 'del', 0) + changedStartTag('<li>', 'del', 0) +
                del(0, 'a') + '</li></ul>' +
                changedStartTag('<ol>', 'ins', 0) + '\n  ' + changedStartTag('<li>', 'ins', 0) +
                ins(0, 'a') + '</li>\n</ol>');
        });

        it('should show a wrapper renamed around the whole document as one change', function(){
            var content = '<p>one</p>\n<p>two <b>2</b></p>';
            var output = diff('<section>' + content + '</section>',
                '<article>' + content + '</article>');

            expect(output.match(/data-operation-index="\d+"/g).every(function(attribute){
                return attribute === 'data-operation-index="0"';
            })).to.equal(true);
            expect(output.indexOf(changedStartTag('<section>', 'del', 0))).to.equal(0);
            expect(output).to.contain('</section>' + changedStartTag('<article>', 'ins', 0));
            expectBothSidesRebuilt('<section>' + content + '</section>',
                '<article>' + content + '</article>', null);
        });

        it('should show an attribute-only change of a start tag as unchanged', function(){
            // Tag keys ignore attributes other than those of images, links and atomic elements:
            // the after document's tag is shown, without a marker.
            expect(diff('<p class="a">x</p>', '<p class="b">x</p>'))
                .to.equal('<p class="b">x</p>');
        });

        it('should mark an inserted element whose content holds a stray end tag', function(){
            // '</b>' has no start tag in its document; it cannot be balanced, and it must not
            // stop the '<i>' element from being paired.
            expect(diff('<p>a</p>', '<p>a</p><i></b>x</i>')).to.equal('<p>a</p>' +
                changedStartTag('<i>', 'ins', 1) + '</b>' + ins(1, 'x') + '</i>');
        });

        it('should leave tags without a partner in their own document as before', function(){
            expect(diff('<p>a<p>b', '<p>a<p>c')).to.equal('<p>a<p>' + del(1, 'b') + ins(1, 'c'));
        });

        it('should return operations whose changes are balanced on both sides', function(){
            expectBalancedOperations('<p>x</p>', '<div>x</div>');
            expectBalancedOperations('<p><b>x</b></p>', '<p>x</p>');
            expectBalancedOperations('<p>a b <b>c</b> d e f</p>', '<p>a b <b>c d e f</b></p>');
            expectBalancedOperations('<p><b>x A y</b> d e f</p>', '<p><b>x B y d e f</b></p>');
        });

        it('should widen in time linear in the number of tokens', function(){
            this.timeout(60000);
            function paragraphs(count, tag){
                var html = [];
                for (var i = 0; i < count; i++){
                    html.push('<' + tag + '>Paragraph ' + i + ' <b>bold ' + i + '</b></' + tag +
                        '>');
                }
                return html.join('');
            }
            function renamedTokens(count){
                return {
                    before: diff.htmlToTokens('<section>' + paragraphs(count, 'p') + '</section>'),
                    after: diff.htmlToTokens('<article>' + paragraphs(count, 'div') + '</article>')
                };
            }
            var tokens = renamedTokens(4000);
            var beforeTokens = tokens.before;
            var afterTokens = tokens.after;

            var ops = diff._internal.calculateOperations(beforeTokens, afterTokens);

            // Time is checked by its growth (see helpers/timing.js): the absolute limit of
            // 2,000 ms failed at load averages of 65-80. Quadrupling the input: linear work about
            // ×4, quadratic ×16.
            timing.expectGrowthBelow(function(size){
                var sized = renamedTokens(size);
                return function(){
                    diff._internal.calculateOperations(sized.before, sized.after);
                };
            }, 1000, 4, 8);
            expect(ops).to.eql([{action: 'replace', startInBefore: 0,
                endInBefore: beforeTokens.length - 1, startInAfter: 0,
                endInAfter: afterTokens.length - 1}]);
        });
    });

    describe('the diff is properly nested and both documents can be rebuilt', function(){
        var baseline = require('./fixtures/matching_baseline.json');
        var structuralCases = [
            ['<p>x</p>', '<div>x</div>'],
            ['<p><b>x</b></p>', '<p>x</p>'],
            ['<p>x</p>', '<p><b>x</b></p>'],
            ['<p>a b <b>c</b> d</p>', '<p>a b <b>c d</b></p>'],
            ['<p>a b <b>c</b> d e f</p>', '<p>a b <b>c d e f</b></p>'],
            ['<p><b>x A y</b> d e f</p>', '<p><b>x B y d e f</b></p>'],
            ['<p><b>x</b> and <i>y</i></p>', '<p>x and y</p>'],
            ['<div><p>a <b>b</b></p></div>', '<section><p>a <i>b</i></p></section>'],
            ['A<b>c</b> d', 'B<b>c d</b>'],
            ['<ul>\n  <li>a</li>\n  <li>b</li>\n</ul>', '<ul>\n  <li>a</li>\n</ul><p>b</p>'],
            ['<table><tr><td>a</td><td>b</td></tr></table>',
                '<table><tr><td>a b</td></tr></table>'],
            ['<p>one <em>two <b>three</b></em> four</p>',
                '<p>one <b>two <em>three</em></b> four</p>'],
            ['<div><p>a</p><p>b</p></div><p>c</p>', '<div><p>a</p></div><p>b</p><p>c</p>'],
            ['<p>1</p><p>2</p><p>3</p>', '<h1>1</h1><p>2</p><h2>3</h2>'],
            // Phase 8A tokenizer cases.
            ['<div data-url=/a/>A</div>', '<p>A</p>'],
            ['<ul><li data-x=/y/>a</li></ul>', '<ul><li data-x=/y/>b</li><li>c</li></ul>'],
            ['<p ="x>old text</p><p>y">z</p>', '<p ="x>new text</p><p>y">z</p>'],
            ['<p>&<!--x-->copy;</p>', '<p>&<!--x-->copy;!</p>'],
            ['<p><a href=x><script>s="</a>"; old()</script></a> z</p>',
                '<p><a href=x><script>s="</a>"; new()</script></a> z</p>'],
            ['<p><title>Old name</title> x</p>', '<div><title>New name</title> y</div>'],
            ['<x-Å>a</x-Å>', '<x-å>a</x-å>'],
            ['<P>x <B>y</b></p>', '<div>x <b>y</B></DIV>'],
            ['<p>&copy; a</p>', '<p>© b</p>'],
            // Phase 8B cases: optional end tags, "/" on HTML elements, marked voids.
            ['<ul><li>A</ul>', '<ul></ul>'],
            ['<ul><li>A<li>B<li>C</ul>', '<ol><li>A<li>C</ol>'],
            ['<ul><li>a<ul><li>b</ul><li>c</ul>', '<ul><li>a<li>c<li>d</ul>'],
            ['<div><p>a<p>b<div>c</div></div>', '<div><p>a b<div>c</div></div>'],
            ['<table><tr><td>a<td>b<tr><td>c<td>d</table>', '<table><tr><td>a<td>d</table>'],
            ['<table><thead><tr><th>h<tbody><tr><td>d</table>', '<table><tbody><tr><td>d</table>'],
            ['<dl><dt>a<dd>b<dt>c<dd>d</dl>', '<dl><dt>a<dd>b c<dd>d</dl>'],
            ['<section><div/>a</div><p>b</p></section>', '<section><p>a</p><div/>b</div></section>'],
            ['<table><colgroup><col><col></colgroup><tr><td>a</table>',
                '<table><colgroup><col></colgroup><tr><td>a<td>b</table>']
        ];

        baseline.forEach(function(testCase, index){
            it('should hold for baseline case ' + index + ' (' + testCase.name + ')', function(){
                expectBothSidesRebuilt(testCase.before, testCase.after, testCase.atomicTags);
            });
        });

        [1, 2, 3, 4, 5, 6, 7, 8].forEach(function(seed){
            it('should hold for seeded random document ' + seed, function(){
                var pair = structure.randomDocumentPair(seed, 150 * seed);

                expectBothSidesRebuilt(pair.before, pair.after, null);
                expectBalancedOperations(pair.before, pair.after, null);
            });
        });

        structuralCases.forEach(function(pair, index){
            it('should hold for structural case ' + index + ' in both directions', function(){
                expect(nestingErrors(pair[0])).to.eql([]);
                expect(nestingErrors(pair[1])).to.eql([]);
                expectBothSidesRebuilt(pair[0], pair[1], null);
                expectBothSidesRebuilt(pair[1], pair[0], null);
                expectBalancedOperations(pair[0], pair[1], null);
                expectBalancedOperations(pair[1], pair[0], null);
            });
        });
    });

    describe('the nesting check', function(){
        it('should find interleaved and unclosed tags, and accept proper nesting', function(){
            // Since 8B the check applies HTML's optional end tags: a div ends an open p, and a p
            // ends with the document, so neither input below is an error with p.
            expect(nestingErrors('<b><i>x</b></i>')).to.have.length(2);
            expect(nestingErrors('<div>x')).to.eql(['<div> at 0 never closed']);
            expect(nestingErrors('<p a=">">x<br><img/><!-- </p> --><script>"</p>"</script></p>'))
                .to.eql([]);
        });
    });
});
