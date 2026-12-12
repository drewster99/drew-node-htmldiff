// Regression tests for Phase 5 of docs/plans/2026-12-11-review-fixes.md: rendering.
describe('Review fixes, Phase 5: rendering', function(){
    var diff;

    beforeEach(function(){
        diff = require('../js/htmldiff');
    });

    // 5.1: whitespace that only one side has gets no marker, but the after side's whitespace is
    // still text of the new document and is emitted; the before side's is not.
    describe('5.1 whitespace that only the after text has', function(){
        // 9A.5: inside pre whitespace shows, so whitespace inserted alone is marked.
        it('should keep whitespace inserted inside <pre>', function(){
            expect(diff('<pre>x</pre>', '<pre>x </pre>')).to.equal(
                '<pre>x<ins data-operation-index="1"> </ins></pre>');
        });

        it('should keep whitespace inserted between elements', function(){
            expect(diff('<p>x</p>', '<p>x</p>\n<p>y</p>')).to.equal('<p>x</p>\n' +
                '<p data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">y</ins></p>');
        });
    });

    describe('5.1 whitespace that only the before text has', function(){
        it('should not emit whitespace that only the before text has', function(){
            // 9A.5: except inside pre, where whitespace shows and its deletion is marked.
            expect(diff('<pre>x </pre>', '<pre>x</pre>')).to.equal(
                '<pre>x<del data-operation-index="1"> </del></pre>');
            expect(diff('<p>x </p>', '<p>x</p>')).to.equal('<p>x</p>');
            expect(diff('<p>x</p>\n<p>y</p>', '<p>x</p>')).to.equal('<p>x</p>' +
                '<p data-diff-node="del" data-operation-index="1">' +
                '<del data-operation-index="1">y</del></p>');
        });
    });

    describe('5.2 void elements without a slash stay off the pairing stack', function(){
        it('should mark an inserted <br> like an inserted <br/>', function(){
            expect(diff('<p>a</p>', '<p>a<br>b</p>'))
                .to.equal('<p>a<ins data-operation-index="1"><br>b</ins></p>');
            expect(diff('<p>a</p>', '<p>a<BR>b</p>'))
                .to.equal('<p>a<ins data-operation-index="1"><BR>b</ins></p>');
        });

        it('should mark the parent of an inserted <br>', function(){
            expect(diff('<div>a</div>', '<div>a<p>b<br>c</p></div>')).to.equal('<div>a' +
                '<p data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">b<br>c</ins></p></div>');
        });

        it('should mark the parent of an inserted <img> and <input>', function(){
            expect(diff('<div>a</div>', '<div>a<p><img src="i.png">b</p></div>'))
                .to.contain('<p data-diff-node="ins" data-operation-index="1">');
            expect(diff('<div>a</div>', '<div>a<p><input type="text">b</p></div>'))
                .to.contain('<p data-diff-node="ins" data-operation-index="1">');
        });
    });

    describe('5.3 tag pairing parses the tag name', function(){
        it('should pair start and end tags whatever their case', function(){
            expect(diff('<div>a</div>', '<div>a<P>b</p></div>')).to.equal('<div>a' +
                '<P data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">b</ins></p></div>');
        });

        it('should read the tag name up to any whitespace', function(){
            expect(diff('<div>a</div>', '<div>a<p\nclass=x>b</p></div>')).to.equal('<div>a' +
                '<p\nclass=x data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">b</ins></p></div>');
            expect(diff('<div>a</div>', '<div>a<p\tclass=x>b</p\n></div>')).to.equal('<div>a' +
                '<p\tclass=x data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">b</ins></p\n></div>');
        });
    });

    describe('5.4 a single whitespace token between replacements is merged', function(){
        // The matcher never starts a match at a whitespace key, so the library's own tokens
        // never produce a whitespace-only match; a caller of calculateOperations can.
        function tokens(list){
            return list.map(function(pair){
                return {string: pair[0], key: pair[1]};
            });
        }

        it('should join the replacements around a single whitespace match', function(){
            var before = tokens([['a', 'a'], [' ', 'space'], ['b', 'b']]);
            var after = tokens([['x', 'x'], [' ', 'space'], ['y', 'y']]);

            expect(diff._internal.calculateOperations(before, after)).to.eql([{
                action: 'replace',
                startInBefore: 0,
                endInBefore: 2,
                startInAfter: 0,
                endInAfter: 2
            }]);
        });

        it('should not join the replacements around a longer match', function(){
            var before = tokens([['a', 'a'], [' ', 'space'], ['k', 'k'], ['b', 'b']]);
            var after = tokens([['x', 'x'], [' ', 'space'], ['k', 'k'], ['y', 'y']]);

            expect(diff._internal.calculateOperations(before, after).map(function(op){
                return op.action;
            })).to.eql(['replace', 'equal', 'replace']);
        });
    });
});
