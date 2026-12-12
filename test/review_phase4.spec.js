// Regression tests for Phase 4 of docs/plans/2026-12-11-review-fixes.md: matching memory and time.
var childProcess = require('child_process');
var path = require('path');

describe('Review fixes, Phase 4: matching memory and time', function(){
    var diff;
    var timing = require('./helpers/timing');
    var libraryPath = path.join(__dirname, '..', 'js', 'htmldiff.js');

    /**
     * The reviewers' input: k words, each followed by a word that changes from X to Y. Every
     * change is small and the unchanged words between them are unique, so matching finds about
     * k matches in one chain.
     */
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
    });

    describe('4.1 segments are index ranges; a Match keeps no segment', function(){
        it('should diff a 62 KB repeated-word change in bounded time and memory', function(){
            this.timeout(60000);
            var input = repeatedWordChange(8000);

            var result = diff(input.before, input.after);

            // Time is checked by its growth (see helpers/timing.js): an absolute limit failed on a
            // heavily loaded machine. Quadrupling the input: linear work about ×4, quadratic ×16.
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

        describe('matching results are unchanged', function(){
            // Inputs and the matches the library found for them before Phase 4: the diff calls
            // made by the test suite, the sample, seeded random documents with random edits and
            // small versions of the performance inputs. Row 4.3 changed cases 103 and 138 (a
            // match now extends backwards over a run of whitespace tokens, not just one); both
            // were reviewed and regenerated with fixtures/regenerate_matching_baseline.js.
            var baseline = require('./fixtures/matching_baseline.json');

            baseline.forEach(function(testCase, index){
                it('should find the same matches for case ' + index + ' (' + testCase.name + ')',
                        function(){
                    var beforeTokens = diff.htmlToTokens(testCase.before, testCase.atomicTags);
                    var afterTokens = diff.htmlToTokens(testCase.after, testCase.atomicTags);
                    var segment = diff._internal.findMatchingBlocks.createSegment(
                        beforeTokens, afterTokens, 0, 0);

                    var matches = diff._internal.findMatchingBlocks(segment).map(function(match){
                        return [match.startInBefore, match.startInAfter, match.length];
                    });

                    expect(matches).to.eql(testCase.matches);
                });
            });
        });
    });

    describe('4.2 the match tree is traversed without recursion', function(){
        it('should collect a long chain of matches on a small stack', function(){
            this.timeout(30000);
            // A 64 KB stack overflows a recursive traversal of a 500-match chain; the reviewers'
            // inputs reach that depth on the default stack.
            var script = 'var diff = require(' + JSON.stringify(libraryPath) + ');' +
                'var before = [], after = [];' +
                'for (var i = 0; i < 500; i++){ before.push("w" + i + " X"); ' +
                'after.push("w" + i + " Y"); }' +
                'var result = diff(before.join(" "), after.join(" "));' +
                'process.stdout.write(String((result.match(/<del/g) || []).length));';

            var run = childProcess.spawnSync(process.execPath, ['--stack-size=64', '-e', script],
                {encoding: 'utf8', timeout: 20000});

            expect(run.stderr).to.equal('');
            expect(run.status).to.equal(0);
            expect(run.stdout).to.equal('500');
        });
    });
});
