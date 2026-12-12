// Regression tests for Phase 1 of docs/plans/2026-12-11-review-fixes.md: caller options.
describe('Review fixes, Phase 1: caller options', function(){
    var diff;
    var timing = require('./helpers/timing');

    beforeEach(function(){
        diff = require('../js/htmldiff');
    });

    describe('1.1 className is escaped', function(){
        it('should not let className close the attribute and inject markup', function(){
            var result = diff('a', 'a b', '"><script>alert(1)</script>');

            expect(result).to.equal('a<ins data-operation-index="1" ' +
                'class="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"> b</ins>');
            expect(result).to.not.contain('<script>');
        });

        it('should escape an ampersand once', function(){
            expect(diff('a', 'a b', 'x&y')).to.equal(
                'a<ins data-operation-index="1" class="x&amp;y"> b</ins>');
        });

        it('should keep an ordinary class list unchanged', function(){
            expect(diff('a', 'a b', 'one two-three')).to.equal(
                'a<ins data-operation-index="1" class="one two-three"> b</ins>');
        });

        it('should treat null, undefined and the empty string as no class', function(){
            [null, undefined, ''].forEach(function(className){
                expect(diff('a', 'a b', className)).to.equal(
                    'a<ins data-operation-index="1"> b</ins>');
            });
        });

        it('should reject a className that is not a string', function(){
            [42, {}, ['x'], true].forEach(function(className){
                expect(function(){ diff('a', 'a b', className); })
                    .to.throw(TypeError, /className/);
            });
        });

        it('should reject an invalid className even when the inputs are equal', function(){
            expect(function(){ diff('a', 'a', 42); }).to.throw(TypeError, /className/);
        });
    });

    describe('1.2 dataPrefix is validated', function(){
        it('should accept letters, digits and hyphens', function(){
            // 9A.8: written in ASCII lower case, as HTML reads attribute names.
            expect(diff('a', 'a b', null, 'my-Prefix2')).to.equal(
                'a<ins data-my-prefix2-operation-index="1"> b</ins>');
        });

        it('should treat null, undefined and the empty string as no prefix', function(){
            [null, undefined, ''].forEach(function(dataPrefix){
                expect(diff('a', 'a b', null, dataPrefix)).to.equal(
                    'a<ins data-operation-index="1"> b</ins>');
            });
        });

        it('should reject a dataPrefix that would break out of the attribute name', function(){
            ['x="y"><script>', 'a b', 'a>', 'a=1', 'ä', 'a_b', 'a.b'].forEach(function(dataPrefix){
                expect(function(){ diff('a', 'a b', null, dataPrefix); })
                    .to.throw(TypeError, /dataPrefix/);
            });
        });

        it('should reject String.replace patterns such as $& and $\'', function(){
            ['$&', '$\'', '$`', '$1'].forEach(function(dataPrefix){
                expect(function(){ diff('a', 'a b', null, dataPrefix); })
                    .to.throw(TypeError, /dataPrefix/);
            });
        });

        it('should reject a dataPrefix that is not a string', function(){
            [42, {}, true].forEach(function(dataPrefix){
                expect(function(){ diff('a', 'a b', null, dataPrefix); })
                    .to.throw(TypeError, /dataPrefix/);
            });
        });

        it('should put the prefix on a wrapped tag without replacement patterns', function(){
            var result = diff('<p>a</p>', '<p>a</p><p>b</p>', null, 'x');

            expect(result).to.equal('<p>a</p><p data-diff-node="ins" ' +
                'data-x-operation-index="1"><ins data-x-operation-index="1">b</ins></p>');
        });
    });

    describe('1.3 atomicTags is a list of tag names, not regular expression source', function(){
        it('should reject a tag list that is not valid regular expression source', function(){
            expect(function(){ diff('a', 'b', null, null, 'a('); })
                .to.throw(TypeError, /atomicTags/);
        });

        it('should reject "." instead of making every one-letter tag atomic', function(){
            expect(function(){ diff('<b>x</b>', '<b>y</b>', null, null, '.'); })
                .to.throw(TypeError, /atomicTags/);
        });

        it('should reject a backtracking pattern quickly', function(){
            // Best of three, so that a busy machine does not fail the test; matching this
            // input against /(a|aa)+/ backtracks for about 45 ms, rejecting it takes far less
            // than a millisecond.
            var best = timing.bestOfThree(function(){
                expect(function(){
                    diff('<aaaaaaaaaaaaaaaaaaaaaaaaaaaaab>', '<b>', null, null, '(a|aa)+');
                }).to.throw(TypeError, /atomicTags/);
            });
            expect(best).to.be.below(20);
        });

        it('should read "x.note" as a name (Phase 8D.2), not as a pattern matching x-note',
            function(){
                expect(diff.htmlToTokens('<x-note>a b</x-note>', 'x.note').length).to.equal(5);
                expect(diff.htmlToTokens('<x.note>a b</x.note>', 'x.note').length).to.equal(1);
            });

        it('should reject empty names, including a trailing comma and a blank list', function(){
            // '' is the default list since Phase 8D.2, as in 0.9.4.
            ['a,', ',a', 'a,,b', ' ', '1a', '-a', 'a b'].forEach(function(atomicTags){
                expect(function(){ diff('a', 'b', null, null, atomicTags); })
                    .to.throw(TypeError, /atomicTags/);
            });
        });

        it('should reject a value that is not a string', function(){
            [42, ['a'], {}, true].forEach(function(atomicTags){
                expect(function(){ diff('a', 'b', null, null, atomicTags); })
                    .to.throw(TypeError, /atomicTags/);
            });
        });

        it('should accept names with surrounding whitespace in any case', function(){
            var tokens = diff.htmlToTokens('<x-note>one two</x-note><B>three four</B>', ' X-Note , b ');

            expect(tokens.map(function(token){ return token.string; }))
                .to.eql(['<x-note>one two</x-note>', '<B>three four</B>']);
        });

        it('should match a custom element name exactly', function(){
            var tokens = diff.htmlToTokens('<x-notes>one</x-notes>', 'x-note');

            expect(tokens.length).to.equal(3);
        });

        it('should use the default list for null and undefined', function(){
            [null, undefined].forEach(function(atomicTags){
                expect(diff.htmlToTokens('<p><a href="x">two words</a></p>', atomicTags).length)
                    .to.equal(3);
            });
        });
    });

    describe('1.4 the atomic tag list applies to one call only', function(){
        it('should not change later htmlToTokens calls', function(){
            diff('<p>x</p>', '<p>y</p>', null, null, 'svg');

            expect(diff.htmlToTokens('<p><a href="x">two words</a></p>').length).to.equal(3);
        });

        it('should not change later diff calls', function(){
            diff('<p>x</p>', '<p>y</p>', null, null, 'svg');

            expect(diff('<p><a href="x">one two</a></p>', '<p><a href="x">one three</a></p>'))
                .to.equal('<p><del data-operation-index="1"><a href="x">one two</a></del>' +
                    '<ins data-operation-index="1"><a href="x">one three</a></ins></p>');
        });

        it('should use the caller list for the call it was given to', function(){
            expect(diff('<p><a href="x">one two</a></p>', '<p><a href="x">one three</a></p>',
                null, null, 'svg')).to.equal('<p><a href="x">one ' +
                '<del data-operation-index="1">two</del><ins data-operation-index="1">three</ins>' +
                '</a></p>');
        });

        it('should treat an atomic element as wrappable using the list of that call', function(){
            var before = diff.htmlToTokens('<p>x</p>', 'x-note');
            var after = diff.htmlToTokens('<p>x</p><x-note>n</x-note>', 'x-note');
            var ops = diff._internal.calculateOperations(before, after);

            expect(diff._internal.renderOperations(before, after, ops, null, null, 'x-note')).to.equal(
                '<p>x</p><ins data-operation-index="1"><x-note>n</x-note></ins>');
        });
    });
});
