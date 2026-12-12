// Regression tests for Phase 9C of docs/plans/2026-12-11-review-fixes.md: matching after the
// third review.
// 9C.1: every unit of matching work (each start candidate, each token comparison while a match
// is extended either way, each token a search visits, anchor searches, peeling) is charged to
// the work budget, so matching work is linear in the input. The tests count that work
// (segment.work) instead of timing it: the machine running them is shared and its load average
// has reached 500, which no wall-clock bound survives.
// 9C.2: once the budget is spent, the ranges left are matched by Myers' O(ND) difference
// algorithm within a separate allowance; only a range whose edit distance is above the cap that
// allowance sets becomes one balanced replacement.
describe('Review fixes, Phase 9C: matching', function(){
    var diff = require('../js/htmldiff');
    var structure = require('./helpers/structure');
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;
    var createToken = diff._internal.findMatchingBlocks.createToken;
    var createSegment = diff._internal.findMatchingBlocks.createSegment;

    // Mocha's limit only; these are not timing tests (see the note at the top).
    this.timeout(300000);

    var DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    function count(text, pattern){
        return (text.match(pattern) || []).length;
    }

    function tokenize(strings){
        return strings.map(function(string){
            return createToken(string);
        });
    }

    /** A seeded random number generator (mulberry32): the same inputs on every run. */
    function randomGenerator(seed){
        var state = seed >>> 0;
        return function(limit){
            state = (state + 0x6D2B79F5) >>> 0;
            var value = state;
            value = Math.imul(value ^ (value >>> 15), value | 1);
            value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
            return Math.floor(((value ^ (value >>> 14)) >>> 0) / 4294967296 * limit);
        };
    }

    /**
     * Matches the two documents and returns the segment, whose work record holds the counted
     * work of the whole matching.
     */
    function matchedSegment(input){
        var segment = createSegment(diff.htmlToTokens(input.before),
            diff.htmlToTokens(input.after), 0, 0);
        diff._internal.findMatchingBlocks(segment);
        return segment;
    }

    /** All work counted while matching: the budgeted searches and the Myers fallback. */
    function countedWork(segment){
        return segment.work.used + segment.work.myersUsed;
    }

    /**
     * The reviewer's opening-hours table (B3-3): a weekday and "Open" in every row; the given
     * number of rows, spread evenly, changed to "Closed".
     */
    function openingHours(rows, changed){
        var step = Math.floor(rows / changed);
        function html(withChanges){
            var parts = ['<table>\n'];
            for (var row = 0; row < rows; row++){
                var closed = withChanges && row % step === 0 && row / step < changed;
                parts.push('<tr><td>' + DAYS[row % 7] + '</td><td>' +
                    (closed ? 'Closed' : 'Open') + '</td></tr>\n');
            }
            parts.push('</table>');
            return parts.join('');
        }
        return {before: html(false), after: html(true)};
    }

    /** The reviewer's list (B3-3): every item the same; every second one changed. */
    function halfChangedList(items){
        function html(withChanges){
            var parts = ['<ul>\n'];
            for (var item = 0; item < items; item++){
                parts.push('<li>Status: ' + (withChanges && item % 2 ? 'Closed' : 'Open') +
                    '</li>\n');
            }
            parts.push('</ul>');
            return parts.join('');
        }
        return {before: html(false), after: html(true)};
    }

    /**
     * The reviewer's passages (A3-4): two paragraphs, each one word repeated, with the other
     * paragraph's word written at the start, middle and end of each. No token is unique, so
     * nothing anchors; 5,012 characters for 1,250 words per paragraph.
     */
    function repeatedWordPassages(wordsPerPassage){
        function passage(word, otherWord, withEdits){
            var words = [];
            for (var i = 0; i < wordsPerPassage; i++){
                var edited = i === 0 || i === wordsPerPassage >> 1 || i === wordsPerPassage - 1;
                words.push(withEdits && edited ? otherWord : word);
            }
            return '<p>' + words.join(' ') + '</p>';
        }
        return {
            before: passage('x', 'y', false) + passage('y', 'x', false),
            after: passage('x', 'y', true) + passage('y', 'x', true)
        };
    }

    /** One word repeated, the word at the start, middle and end changed. */
    function oneWordThreeEdits(wordCount){
        var before = [];
        var after = [];
        for (var i = 0; i < wordCount; i++){
            before.push('x');
            after.push(i === 0 || i === wordCount >> 1 || i === wordCount - 1 ? 'y' : 'x');
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    /** One word repeated; every 50th changed (8C). */
    function oneWordWithEdits(wordCount){
        var before = [];
        var after = [];
        for (var i = 0; i < wordCount; i++){
            before.push('x');
            after.push(i % 50 === 25 ? 'y' : 'x');
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    /** Words of two kinds at random; 1% of them changed (8C). */
    function twoWordText(wordCount){
        var random = randomGenerator(5);
        var before = [];
        var after = [];
        for (var i = 0; i < wordCount; i++){
            var word = random(2) ? 'a' : 'b';
            before.push(word);
            after.push(random(100) ? word : (word === 'a' ? 'b' : 'a'));
        }
        return {before: '<p>' + before.join(' ') + '</p>', after: '<p>' + after.join(' ') + '</p>'};
    }

    /** Blocks of one word repeated 480 times after a unique word, with edits (8C). */
    function repeatedWordBlocks(blockCount){
        var before = [];
        var after = [];
        for (var block = 0; block < blockCount; block++){
            before.push('anchor' + block);
            after.push('anchor' + block);
            for (var i = 0; i < 480; i++){
                before.push('x');
                after.push(i % 50 === 25 ? 'y' : 'x');
            }
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    /** Paragraphs of prose-like words, every 10th replaced (8C). */
    function everyTenthParagraphReplaced(paragraphCount){
        var random = randomGenerator(3);
        function paragraph(){
            var words = [];
            var length = 30 + random(40);
            for (var i = 0; i < length; i++){
                words.push('w' + Math.floor(Math.pow(random(1000000) / 1000000, 2) * 600)
                    .toString(36));
            }
            return '<p>' + words.join(' ') + '.</p>';
        }
        var before = [];
        var after = [];
        for (var i = 0; i < paragraphCount; i++){
            var text = paragraph();
            before.push(text);
            after.push(i % 10 === 5 ? paragraph() : text);
        }
        return {before: before.join('\n'), after: after.join('\n')};
    }

    /** The same paragraphs in reverse order (8C). */
    function reversedParagraphs(paragraphCount){
        var input = everyTenthParagraphReplaced(paragraphCount);
        return {before: input.before, after: input.before.split('\n').reverse().join('\n')};
    }

    /**
     * The opening-hours table with seeded random edits: rows deleted and inserted, cells
     * changed between "Open" and "Closed", cells made bold. Every key recurs, so matching
     * spends the budget and the ranges left go to the Myers fallback.
     */
    function randomlyEditedOpeningHours(seed, rows, edits){
        var random = randomGenerator(seed);
        function row(day, value){
            return '<tr><td>' + DAYS[day % 7] + '</td><td>' + value + '</td></tr>';
        }
        function openOrClosed(){
            return random(2) ? 'Open' : 'Closed';
        }
        var before = [];
        for (var i = 0; i < rows; i++){
            before.push(row(i, 'Open'));
        }
        var after = before.slice();
        for (var edit = 0; edit < edits; edit++){
            var at = random(after.length);
            var kind = random(4);
            if (kind === 0){
                after.splice(at, 1);
            } else if (kind === 1){
                after.splice(at, 0, row(random(7), openOrClosed()));
            } else if (kind === 2){
                after[at] = after[at].replace(/<td>(Open|Closed)<\/td>/,
                    '<td>' + openOrClosed() + '</td>');
            } else {
                after[at] = after[at].replace(/<td>(\w+)<\/td>/, '<td><b>$1</b></td>');
            }
        }
        return {
            before: '<table>\n' + before.join('\n') + '\n</table>',
            after: '<table>\n' + after.join('\n') + '\n</table>'
        };
    }

    /** The longest common subsequence of two key lists, by dynamic programming. */
    function longestCommonSubsequenceLength(before, after){
        var previous = new Array(after.length + 1).fill(0);
        for (var i = 1; i <= before.length; i++){
            var current = [0];
            for (var j = 1; j <= after.length; j++){
                current[j] = before[i - 1] === after[j - 1] ? previous[j - 1] + 1 :
                    Math.max(previous[j], current[j - 1]);
            }
            previous = current;
        }
        return previous[after.length];
    }

    /**
     * Matches two token lists with the budget already spent, so that the Myers fallback matches
     * the whole range.
     */
    function myersMatches(beforeTokens, afterTokens){
        var segment = createSegment(beforeTokens, afterTokens, 0, 0);
        segment.work.used = segment.work.limit + 1;
        segment.work.exhausted = true;
        var matches = diff._internal.findMatchingBlocks(segment);
        return {matches: matches, segment: segment};
    }

    describe('9C.1 every comparison is charged: counted work grows linearly (A3-4)', function(){
        // Quadrupling the input: linear work grows about 4 times, quadratic work 16 times. The
        // bound leaves room for the n log n parts (anchors are searched again in each gap).
        var FACTOR = 4;
        var BOUND = 6;

        function expectLinearWork(makeInput, size){
            var small = countedWork(matchedSegment(makeInput(size)));
            var large = countedWork(matchedSegment(makeInput(size * FACTOR)));
            var ratio = large / small;
            expect(ratio, 'work ×' + ratio.toFixed(2) + ' (' + small + ' → ' + large +
                ') for input ×' + FACTOR).to.be.below(BOUND);
        }

        [
            ['the two repeated-word passages (A3-4)', repeatedWordPassages, 1250],
            ['one word repeated with 3 edits', oneWordThreeEdits, 2500],
            ['one word repeated with every 50th changed', oneWordWithEdits, 2000],
            ['two-word text with 1% changed', twoWordText, 4000],
            ['blocks of one repeated word', repeatedWordBlocks, 25],
            ['the opening-hours table (B3-3)', function(rows){
                return openingHours(rows, rows / 50);
            }, 250],
            ['the half-changed list (B3-3)', halfChangedList, 100],
            ['prose with every 10th paragraph replaced', everyTenthParagraphReplaced, 200],
            ['reversed paragraphs', reversedParagraphs, 200]
        ].forEach(function(shape){
            it('should do linear work on ' + shape[0], function(){
                expectLinearWork(shape[1], shape[2]);
            });
        });

        it('should keep the counted work within the budget and the Myers allowance', function(){
            [repeatedWordPassages(5000), oneWordThreeEdits(10000), twoWordText(16000),
                openingHours(1000, 20), randomlyEditedOpeningHours(1, 400, 400)]
                .forEach(function(input){
                    var segment = matchedSegment(input);
                    var tokens = segment.beforeTokens.length + segment.afterTokens.length;

                    // A search stops at the first check past the limit, at most one extension
                    // (shorter than either document) later.
                    expect(segment.work.used).to.be.at.most(segment.work.limit + tokens);
                    expect(segment.work.myersUsed).to.be.at.most(segment.work.myersLimit);
                });
        });

        it('should mark only the edited words of the repeated-word passages', function(){
            var input = repeatedWordPassages(1250);

            var output = expectBothSidesRebuilt(input.before, input.after, null);

            expect(count(output, /<del\b/g)).to.equal(6);
            expect(count(output, /<ins\b/g)).to.equal(6);
        });
    });

    describe('9C.2 past the budget, Myers\' difference algorithm (B3-3)', function(){
        [[30, 15], [100, 10], [1000, 20]].forEach(function(row){
            it('should mark exactly the ' + row[1] + ' changed cells of a ' + row[0] +
                    '-row opening-hours table', function(){
                var input = openingHours(row[0], row[1]);

                var output = expectBothSidesRebuilt(input.before, input.after, null);

                var inserted = output.match(/<ins[^>]*>[\s\S]*?<\/ins>/g) || [];
                var deleted = output.match(/<del[^>]*>[\s\S]*?<\/del>/g) || [];
                expect(inserted).to.have.length(row[1]);
                expect(deleted).to.have.length(row[1]);
                inserted.forEach(function(marker){
                    expect(marker.replace(/<[^>]*>/g, '')).to.equal('Closed');
                });
                deleted.forEach(function(marker){
                    expect(marker.replace(/<[^>]*>/g, '')).to.equal('Open');
                });
            });
        });

        it('should reach the Myers fallback on the 100- and 1,000-row tables', function(){
            [openingHours(100, 10), openingHours(1000, 20)].forEach(function(input){
                var segment = matchedSegment(input);

                expect(segment.work.exhausted).to.equal(true);
                expect(segment.work.myersUsed).to.be.above(0);
            });
        });

        it('should mark exactly the 50 changed items of a 100-item list', function(){
            var input = halfChangedList(100);

            var output = expectBothSidesRebuilt(input.before, input.after, null);

            expect(count(output, /<ins\b/g)).to.equal(50);
            expect(count(output, /<del\b/g)).to.equal(50);
        });

        it('should find a longest common subsequence (random key lists)', function(){
            var random = randomGenerator(42);
            for (var trial = 0; trial < 300; trial++){
                var alphabet = 1 + random(4);
                var before = [];
                var after = [];
                var beforeLength = random(40);
                var afterLength = random(40);
                for (var i = 0; i < beforeLength; i++){
                    before.push('k' + random(alphabet));
                }
                for (var j = 0; j < afterLength; j++){
                    after.push('k' + random(alphabet));
                }

                var result = myersMatches(tokenize(before), tokenize(after));

                var matched = 0;
                var lastBefore = -1;
                var lastAfter = -1;
                result.matches.forEach(function(match){
                    expect(match.startInBefore).to.be.above(lastBefore);
                    expect(match.startInAfter).to.be.above(lastAfter);
                    for (var offset = 0; offset < match.length; offset++){
                        expect(before[match.startInBefore + offset])
                            .to.equal(after[match.startInAfter + offset]);
                    }
                    matched += match.length;
                    lastBefore = match.endInBefore;
                    lastAfter = match.endInAfter;
                });
                expect(matched, before.join(' ') + ' | ' + after.join(' '))
                    .to.equal(longestCommonSubsequenceLength(before, after));
                expect(result.segment.work.myersUsed)
                    .to.be.at.most(result.segment.work.myersLimit);
            }
        });

        /** n pairs "a x" against n pairs "a y": edit distance 2n, longest common run n. */
        function alternating(pairs){
            var before = [];
            var after = [];
            for (var i = 0; i < pairs; i++){
                before.push('a', 'x');
                after.push('a', 'y');
            }
            return myersMatches(tokenize(before), tokenize(after));
        }

        function matchedLength(matches){
            return matches.reduce(function(total, match){
                return total + match.length;
            }, 0);
        }

        it('should match a range whose edit distance is at the cap (222)', function(){
            var result = alternating(111);

            expect(matchedLength(result.matches)).to.equal(111);
        });

        it('should leave a range above the cap unmatched but for its equal ends', function(){
            // Edit distance 224: only the equal first token is matched; the rest is one change.
            var result = alternating(112);

            expect(result.matches.map(function(match){
                return [match.startInBefore, match.startInAfter, match.length];
            })).to.eql([[0, 0, 1]]);
            expect(result.segment.work.myersUsed).to.be.at.most(result.segment.work.myersLimit);
        });

        it('should show a densely edited range past the cap as one balanced replacement',
                function(){
            // 4,000 words of one kind with a third of them changed at random: an edit distance
            // far above the cap.
            var random = randomGenerator(9);
            var before = [];
            var after = [];
            for (var i = 0; i < 4000; i++){
                before.push('x');
                after.push(random(3) ? 'x' : 'y');
            }
            var input = {before: '<p>' + before.join(' ') + '</p>',
                after: '<p>' + after.join(' ') + '</p>'};

            var output = expectBothSidesRebuilt(input.before, input.after, null);
            var segment = matchedSegment(input);

            expect(segment.work.exhausted).to.equal(true);
            expect(segment.work.myersUsed).to.be.at.most(segment.work.myersLimit);
            expect(count(output, /<ins\b/g)).to.be.below(10);
        });

        [1, 2, 3, 4, 5, 6].forEach(function(seed){
            it('should rebuild both sides of a randomly edited opening-hours table (seed ' + seed +
                    ')', function(){
                var input = randomlyEditedOpeningHours(seed, 150, 15 + seed * 5);

                expect(matchedSegment(input).work.exhausted).to.equal(true);
                expectBothSidesRebuilt(input.before, input.after, null);
            });
        });

        it('should rebuild both sides of one word repeated with scattered edits', function(){
            var input = oneWordWithEdits(4000);

            var output = expectBothSidesRebuilt(input.before, input.after, null);

            expect(count(output, /<ins\b/g)).to.equal(80);
        });
    });
});
