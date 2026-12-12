// Regression tests for row 4.3 of docs/plans/2026-12-11-review-fixes.md: matching time, with
// Python difflib's "autojunk" rule. In an after list of at least 200 tokens, a key occurring more
// than floor(n / 100) + 1 times is popular: it does not start a match, but a match extends over it
// forwards and backwards.
describe('Review fixes, Phase 4.3: popular tokens do not start matches', function(){
    var diff, createToken, createSegment, findBestMatch;
    // Since Phase 7 every change is a balanced fragment, so both sides are rebuilt with their
    // structure; see the helper for the documented losses.
    var structure = require('./helpers/structure');
    var timing = require('./helpers/timing');
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;
    var randomDocumentPair = structure.randomDocumentPair;

    function tokenize(strings){
        return strings.map(function(string){
            return createToken(string);
        });
    }

    function repeated(string, count){
        var strings = [];
        for (var i = 0; i < count; i++){
            strings.push(string);
        }
        return strings;
    }

    function paragraphs(count, word){
        var html = [];
        for (var i = 0; i < count; i++){
            html.push('<p>Paragraph ' + i + ' is a ' + word + '.</p>');
        }
        return html.join('');
    }

    function repeatedWordChange(count){
        var before = [];
        var after = [];
        for (var i = 0; i < count; i++){
            before.push('w' + i + ' X');
            after.push('w' + i + ' Y');
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    function count(pattern, text){
        return (text.match(pattern) || []).length;
    }

    beforeEach(function(){
        diff = require('../js/htmldiff');
        createToken = diff._internal.findMatchingBlocks.createToken;
        createSegment = diff._internal.findMatchingBlocks.createSegment;
        findBestMatch = diff._internal.findMatchingBlocks.findBestMatch;
    });

    describe('findBestMatch', function(){
        function bestMatch(before, after, beforeStart, afterStart){
            return findBestMatch(createSegment(tokenize(before), tokenize(after),
                beforeStart || 0, afterStart || 0));
        }

        it('should not start a match at a popular token', function(){
            // 200 after tokens; 'p' occurs 198 times, more than 200 / 100 + 1.
            var match = bestMatch(repeated('p', 5), ['x', 'y'].concat(repeated('p', 198)));

            expect(match).to.not.exist;
        });

        it('should extend a match forwards over popular tokens', function(){
            var match = bestMatch(['q', 'p', 'p', 'r'],
                repeated('p', 196).concat(['q', 'p', 'p', 'r']));

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([0, 196, 4]);
        });

        it('should extend a match backwards over popular tokens and whitespace', function(){
            var match = bestMatch(['z', 'p', ' ', 'p', 'q'],
                repeated('p', 194).concat(['y', 'p', ' ', 'p', 'q', 'r']));

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([1, 195, 4]);
        });

        it('should not extend a match backwards past the start of the segment', function(){
            // The segment's after range has 251 tokens, so 'p' is popular in it.
            var match = bestMatch(['p', 'q'], ['p', 'q'].concat(repeated('p', 250)), 1, 1);

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([1, 1, 1]);
        });

        it('should let popular tokens start a match in a range of fewer than 200 after tokens',
                function(){
            // 'p' is popular in the 200-token after list, but the segment's after range holds
            // 50 tokens: like difflib for a list that short, nothing is popular there.
            var match = bestMatch(['p', 'p'], repeated('p', 200), 0, 150);

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([0, 150, 2]);
        });

        it('should treat a key occurring floor(n / 100) + 1 times as not popular', function(){
            // n = 200: the limit is 3 occurrences.
            var after = ['p', 'q', 'p', 'q', 'p', 'q'].concat(repeated('x', 194));

            var match = bestMatch(['p', 'q'], after);

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([0, 0, 2]);
        });

        it('should treat a key occurring floor(n / 100) + 2 times as popular', function(){
            var after = ['p', 'p', 'p', 'p'].concat(repeated('x', 196));

            expect(bestMatch(['p', 'p'], after)).to.not.exist;
        });

        it('should not apply the rule to an after list of fewer than 200 tokens', function(){
            var match = bestMatch(repeated('p', 5), ['x'].concat(repeated('p', 198)));

            expect([match.startInBefore, match.startInAfter, match.length]).to.eql([0, 1, 5]);
        });
    });

    describe('time and markers', function(){
        it('should diff 512 changed paragraphs quickly and mark every change', function(){
            this.timeout(60000);
            var before = paragraphs(512, 'draft');
            var after = paragraphs(512, 'final');

            var result = diff(before, after);

            // Time is checked by its growth (see helpers/timing.js): an absolute limit failed on a
            // heavily loaded machine. Quadrupling the input: linear work about ×4, quadratic ×16.
            timing.expectGrowthBelow(function(size){
                var sizedBefore = paragraphs(size, 'draft');
                var sizedAfter = paragraphs(size, 'final');
                return function(){
                    diff(sizedBefore, sizedAfter);
                };
            }, 512, 4, 8);
            expect(count(/<del data-operation-index="\d+">draft\.<\/del>/g, result)).to.equal(512);
            expect(count(/<ins data-operation-index="\d+">final\.<\/ins>/g, result)).to.equal(512);
            expect(count(/<(ins|del)\b/g, result)).to.equal(1024);
            expectBothSidesRebuilt(before, after, null);
        });

        it('should keep the end tag after the last change unchanged', function(){
            // The trailing '</p>' is popular and follows the last change: only a popular token
            // can match it.
            var expected = [];
            for (var i = 0; i < 512; i++){
                var index = 2 * i + 1;
                expected.push('<p>Paragraph ' + i + ' is a <del data-operation-index="' + index +
                    '">draft.</del><ins data-operation-index="' + index + '">final.</ins></p>');
            }

            expect(diff(paragraphs(512, 'draft'), paragraphs(512, 'final')))
                .to.equal(expected.join(''));
        });

        it('should diff the 62 KB repeated-word change within its bound and mark every change',
                function(){
            this.timeout(60000);
            var input = repeatedWordChange(8000);

            var result = diff(input.before, input.after);

            // Time is checked by its growth, as above.
            timing.expectGrowthBelow(function(size){
                var sized = repeatedWordChange(size);
                return function(){
                    diff(sized.before, sized.after);
                };
            }, 2000, 4, 8);
            expect(count(/<del data-operation-index="\d+">X<\/del>/g, result)).to.equal(8000);
            expect(count(/<ins data-operation-index="\d+">Y<\/ins>/g, result)).to.equal(8000);
            expect(count(/<(ins|del)\b/g, result)).to.equal(16000);
        });
    });

    describe('both documents can be rebuilt from the diff', function(){
        var baseline = require('./fixtures/matching_baseline.json');

        baseline.forEach(function(testCase, index){
            it('should rebuild both sides of baseline case ' + index + ' (' + testCase.name + ')',
                    function(){
                expectBothSidesRebuilt(testCase.before, testCase.after, testCase.atomicTags);
            });
        });

        [1, 2, 3, 4, 5, 6, 7, 8].forEach(function(seed){
            it('should rebuild both sides of seeded random document ' + seed, function(){
                var pair = randomDocumentPair(seed, 150 * seed);

                expectBothSidesRebuilt(pair.before, pair.after, null);
            });
        });
    });
});
