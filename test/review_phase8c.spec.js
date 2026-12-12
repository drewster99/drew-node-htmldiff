// Regression tests for Phase 8C of docs/plans/2026-12-11-review-fixes.md: matching after the
// second review. Every range is first trimmed of its equal prefix and suffix; a range of 200 or
// more after tokens in which no match starts under the popular-token rule is searched again with
// popular tokens allowed to start; large ranges are first split at anchors, tokens unique in both
// sides of the range (patience diff), so that typical documents are matched in near-linear time.
// Large ranges without anchors are searched within a work budget; past it they become one
// balanced change each.
describe('Review fixes, Phase 8C: matching', function(){
    var diff = require('../js/htmldiff');
    var structure = require('./helpers/structure');
    var timing = require('./helpers/timing');
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;
    var createToken = diff._internal.findMatchingBlocks.createToken;
    var createSegment = diff._internal.findMatchingBlocks.createSegment;

    function del(index, content){
        return '<del data-operation-index="' + index + '">' + content + '</del>';
    }

    function ins(index, content){
        return '<ins data-operation-index="' + index + '">' + content + '</ins>';
    }

    function count(text, pattern){
        return (text.match(pattern) || []).length;
    }

    function tokenize(strings){
        return strings.map(function(string){
            return createToken(string);
        });
    }

    function repeated(string, times){
        var strings = [];
        for (var i = 0; i < times; i++){
            strings.push(string);
        }
        return strings;
    }

    function matches(before, after){
        var segment = createSegment(before, after, 0, 0);
        return diff._internal.findMatchingBlocks(segment).map(function(match){
            return [match.startInBefore, match.startInAfter, match.length];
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
     * The reviewer's table (B2-3): five columns of Yes/No/N/A cells, two cells edited.
     */
    function yesNoTable(rows){
        var random = randomGenerator(7);
        var values = ['Yes', 'No', 'N/A'];
        var cells = [];
        for (var i = 0; i < rows * 5; i++){
            cells.push(values[random(3)]);
        }
        var edited = cells.slice();
        [Math.floor(cells.length * 0.3), Math.floor(cells.length * 0.7)].forEach(function(at){
            edited[at] = edited[at] === 'Yes' ? 'No' : 'Yes';
        });
        function html(list){
            var parts = ['<table>\n'];
            for (var row = 0; row < rows; row++){
                parts.push('<tr><td>' + list.slice(row * 5, row * 5 + 5).join('</td><td>') +
                    '</td></tr>\n');
            }
            parts.push('</table>');
            return parts.join('');
        }
        return {before: html(cells), after: html(edited)};
    }

    /** Plain text made only of common words (B2-3), two words edited. */
    function commonWords(wordCount){
        var random = randomGenerator(11);
        var vocabulary = ['the', 'of', 'and', 'to', 'a', 'in', 'is', 'it', 'you', 'that', 'he',
            'was', 'for', 'on', 'are', 'with', 'as', 'his', 'they', 'be'];
        var words = [];
        for (var i = 0; i < wordCount; i++){
            words.push(vocabulary[random(vocabulary.length)]);
        }
        var edited = words.slice();
        edited[Math.floor(wordCount * 0.3)] = 'EDITED';
        edited[Math.floor(wordCount * 0.7)] = 'CHANGED';
        return {before: '<p>' + words.join(' ') + '</p>', after: '<p>' + edited.join(' ') + '</p>'};
    }

    /**
     * Paragraphs of words drawn from a vocabulary of the given size with the given skew (1:
     * uniform, like filler text; 2: a few words common, most rare, like prose), every 10th
     * paragraph replaced (B2-4).
     */
    function everyTenthParagraphReplaced(paragraphCount, vocabularySize, skew){
        var random = randomGenerator(3);
        function paragraph(){
            var words = [];
            var length = 30 + random(40);
            for (var i = 0; i < length; i++){
                var index = Math.floor(Math.pow(random(1000000) / 1000000, skew) *
                    vocabularySize);
                words.push('w' + index.toString(36));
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

    function repeatedWordChange(wordCount){
        var before = [];
        var after = [];
        for (var i = 0; i < wordCount; i++){
            before.push('w' + i + ' X');
            after.push('w' + i + ' Y');
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    function draftToFinal(paragraphCount){
        function paragraphs(word){
            var html = [];
            for (var i = 0; i < paragraphCount; i++){
                html.push('<p>Paragraph ' + i + ' is a ' + word + '.</p>');
            }
            return html.join('');
        }
        return {before: paragraphs('draft'), after: paragraphs('final')};
    }

    /** Every paragraph twice (boilerplate); every 10th paragraph replaced in its second copy. */
    function repeatedParagraphs(paragraphCount){
        var input = everyTenthParagraphReplaced(paragraphCount, 600, 2);
        var before = input.before.split('\n');
        var after = input.after.split('\n');
        var doubledBefore = [];
        var doubledAfter = [];
        before.forEach(function(paragraph, index){
            doubledBefore.push(paragraph, paragraph);
            doubledAfter.push(paragraph, after[index]);
        });
        return {before: doubledBefore.join('\n'), after: doubledAfter.join('\n')};
    }

    /** One word repeated; every 50th changed. */
    function oneWordWithEdits(wordCount){
        var before = [];
        var after = [];
        for (var i = 0; i < wordCount; i++){
            before.push('x');
            after.push(i % 50 === 25 ? 'y' : 'x');
        }
        return {before: before.join(' '), after: after.join(' ')};
    }

    /**
     * Blocks of one word repeated 480 times, each block starting with a unique word and holding
     * edits: every block is a range below the anchoring size in which only a repeated search
     * with popular tokens allowed finds matches.
     */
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

    /** Words of two kinds at random; 1% of them changed. */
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

    /** Cells holding deleted content. */
    function cellsMarkedDeleted(output){
        return (output.match(/<td>[\s\S]*?<\/td>/g) || []).filter(function(cell){
            return /<del\b/.test(cell);
        }).length;
    }

    /** Words inside <del> elements. */
    function deletedWords(output){
        return (output.match(/<del[^>]*>[\s\S]*?<\/del>/g) || []).map(function(deleted){
            return deleted.replace(/<[^>]*>/g, '');
        }).join(' ').split(/\s+/).filter(Boolean).length;
    }

    describe('8C.1 equal prefixes and suffixes; ranges of popular tokens', function(){
        it('should mark only the changed word after 120 repeated words (A2-12)', function(){
            var prefix = repeated('x ', 120).join('');

            expect(diff(prefix + 'A', prefix + 'B')).to.equal(prefix + del(1, 'A') + ins(1, 'B'));
        });

        it('should mark only the changed word before 120 repeated words', function(){
            var suffix = repeated(' x', 120).join('');

            expect(diff('A' + suffix, 'B' + suffix)).to.equal(del(0, 'A') + ins(0, 'B') + suffix);
        });

        it('should match an equal prefix of popular tokens as one block', function(){
            expect(matches(tokenize(repeated('p', 300).concat(['A'])),
                tokenize(repeated('p', 300).concat(['B'])))).to.eql([[0, 0, 300]]);
        });

        it('should match an equal suffix of popular tokens as one block', function(){
            expect(matches(tokenize(['A'].concat(repeated('p', 300))),
                tokenize(['B'].concat(repeated('p', 300))))).to.eql([[1, 1, 300]]);
        });

        it('should let popular tokens start a match in a range of 200+ tokens with no other',
                function(){
            // Different ends, so nothing is peeled; 'p' and 'q' are popular and no token is
            // unique in both sides.
            var middle = [];
            for (var i = 0; i < 150; i++){
                middle.push('p', 'q');
            }
            expect(matches(tokenize(['A', 'A'].concat(middle, ['B', 'B'])),
                tokenize(['C', 'C'].concat(middle, ['D', 'D'])))).to.eql([[2, 2, 300]]);
        });

        [[30, 2], [100, 2], [300, 2]].forEach(function(row){
            it('should mark only the 2 edited cells of a ' + row[0] + '-row Yes/No table (B2-3)',
                    function(){
                var table = yesNoTable(row[0]);

                var output = expectBothSidesRebuilt(table.before, table.after, null);

                expect(cellsMarkedDeleted(output)).to.equal(row[1]);
                expect(count(output, /<del\b/g)).to.equal(2);
                expect(count(output, /<ins\b/g)).to.equal(2);
            });
        });

        it('should mark only the 2 edited words of 3,000 common words (B2-3)', function(){
            var text = commonWords(3000);

            var output = expectBothSidesRebuilt(text.before, text.after, null);

            expect(deletedWords(output)).to.equal(2);
            expect(count(output, /<ins\b/g)).to.equal(2);
        });
    });

    describe('8C.2 anchors', function(){
        var findAnchors = diff._internal.findMatchingBlocks.findAnchors;

        function anchors(before, after){
            return findAnchors(createSegment(tokenize(before), tokenize(after), 0, 0));
        }

        it('should anchor on tokens unique in both sides, in order in both', function(){
            expect(anchors(['a', 'x', 'b', 'x', 'c'], ['c', 'a', 'b', 'y'])).to.eql([[0, 1], [2, 2]]);
        });

        it('should not anchor on a token repeated on either side', function(){
            expect(anchors(['a', 'b', 'a'], ['a', 'b'])).to.eql([[1, 1]]);
            expect(anchors(['a', 'b'], ['b', 'a', 'b'])).to.eql([[0, 1]]);
        });

        it('should never anchor on whitespace', function(){
            expect(anchors(['a', ' ', 'b'], ['a', ' ', 'b'])).to.eql([[0, 0], [2, 2]]);
        });

        it('should never anchor on an implied end tag', function(){
            var before = diff.htmlToTokens('<ul><li>a</ul>');
            var after = diff.htmlToTokens('<ul><li>a</ul>');
            var impliedIndex = before.findIndex(function(token){
                return token.implied;
            });
            expect(impliedIndex).to.be.above(-1);

            var found = findAnchors(createSegment(before, after, 0, 0)).map(function(anchor){
                return anchor[0];
            });

            expect(found).to.not.include(impliedIndex);
            expect(found).to.have.length(before.length - 1);
        });

        it('should anchor on a written end tag that is unique in both sides', function(){
            expect(anchors(['<p>', 'a', '</p>'], ['<p>', 'b', '</p>'])).to.eql([[0, 0], [2, 2]]);
        });

        it('should anchor only within the segment', function(){
            var before = tokenize(['a', 'b', 'c', 'a']);
            var after = tokenize(['a', 'b', 'c', 'a']);
            var segment = diff._internal.findMatchingBlocks.createSegment(before, after, 1, 1);

            // 'a' occurs twice in the documents but once in the range [1, 4).
            expect(findAnchors(segment)).to.eql([[1, 1], [2, 2], [3, 3]]);
        });

        it('should anchor on runs of tokens when no single token is unique in both sides',
                function(){
            // Every token occurs twice in each side; only the runs of 4 starting at 'a' and 'c'
            // in the first half, and at 'b' and 'd' in the second, are unique.
            var before = ['a', 'b', 'c', 'd', 'b', 'a', 'd', 'c'];
            var after = ['a', 'b', 'c', 'd', 'b', 'a', 'd', 'c'];

            expect(anchors(before, after)).to.eql([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
        });

        it('should pair runs that occur equally often in both sides, in order', function(){
            // A paragraph three times: no token or run is unique (a run across two copies
            // occurs twice), but every run occurs as often in one side as in the other.
            var paragraph = [];
            for (var i = 0; i < 20; i++){
                paragraph.push('p' + i);
            }
            var before = paragraph.concat(paragraph, paragraph);
            var after = ['x'].concat(paragraph, paragraph, paragraph);

            var found = anchors(before, after);

            expect(found[0]).to.eql([0, 1]);
            expect(found).to.deep.include([20, 21]);
            expect(found).to.deep.include([40, 41]);
            found.forEach(function(anchor){
                expect(anchor[1] - anchor[0]).to.equal(1);
            });
        });

        it('should not split an edited paragraph at a word unique by chance', function(){
            // The paragraph's words recur elsewhere, except "Creator", which the edit moves
            // from the first sentence to a new one. Anchoring it (its match is 4 tokens long)
            // would show the unchanged sentence deleted and inserted; real anchors sit in long
            // unchanged runs. Changes at both ends keep the range large.
            var common = ['you', 'should', 'share', 'the', 'rating', 'of', 'content', 'and', 'use',
                'a', 'to', 'users', 'which', 'requires', 'apps', 'tell', 'purchases.',
                'content,'];
            function filler(i){
                var words = [];
                for (var k = 0; k < 12; k++){
                    words.push('u' + i + 'x' + k);
                }
                words.push(common[i % common.length], common[(i * 7) % common.length],
                    common[(i * 3 + 1) % common.length]);
                return '<p>' + words.join(' ') + '.</p>';
            }
            var first = [];
            var last = [];
            for (var i = 0; i < 40; i++){
                first.push(filler(i));
                last.push(filler(i + 40));
            }
            var sentence = ' should share the rating of the content, and use a rating to tell ' +
                'users which content requires purchases.';
            var before = first.join('\n') + '\n<p>Creator apps' + sentence + '</p>\n' +
                last.join('\n');
            var after = '<p>new first</p>\n' + first.join('\n') + '\n<p>You' + sentence +
                ' (a) Creator apps must verify age.</p>\n' + last.join('\n') +
                '\n<p>new last</p>';

            var output = expectBothSidesRebuilt(before, after, null);

            expect(output.replace(/ data-operation-index="\d+"/g, '')).to.contain(
                '<p><del>Creator apps</del><ins>You</ins>' + sentence +
                '<ins> (a) Creator apps must verify age.</ins></p>');
        });

        it('should report each unchanged run as one match', function(){
            var input = draftToFinal(600);
            var found = matches(diff.htmlToTokens(input.before), diff.htmlToTokens(input.after));

            expect(found).to.have.length(601);
            for (var i = 1; i < found.length; i++){
                var previous = found[i - 1];
                expect(previous[0] + previous[2] < found[i][0] ||
                    previous[1] + previous[2] < found[i][1]).to.equal(true);
            }
        });
    });

    describe('8C.2 matching time grows near-linearly (B2-4, A2)', function(){
        this.timeout(120000);

        // Quadrupling the input: linear work takes about 4 times as long, quadratic work 16
        // times. A bound of 8 leaves room for noise on a loaded machine and for n log n parts.
        var FACTOR = 4;
        var BOUND = 8;

        function diffWork(makeInput, check){
            return function(size){
                var input = makeInput(size);
                return function(){
                    check(diff(input.before, input.after), size);
                };
            };
        }

        it('should diff prose with every 10th paragraph replaced in near-linear time', function(){
            timing.expectGrowthBelow(diffWork(function(size){
                return everyTenthParagraphReplaced(size, 600, 2);
            }, function(output){
                expect(output).to.contain('<del');
            }), 400, FACTOR, BOUND);
        });

        it('should diff filler text with every 10th paragraph replaced in near-linear time',
                function(){
            timing.expectGrowthBelow(diffWork(function(size){
                return everyTenthParagraphReplaced(size, 70, 1);
            }, function(output){
                expect(output).to.contain('<del');
            }), 400, FACTOR, BOUND);
        });

        it('should diff the repeated-word change in near-linear time', function(){
            timing.expectGrowthBelow(diffWork(repeatedWordChange, function(output, size){
                expect(count(output, /<del\b/g)).to.equal(size);
                expect(count(output, /<ins\b/g)).to.equal(size);
            }), 4000, FACTOR, BOUND);
        });

        it('should diff changed paragraphs in near-linear time', function(){
            timing.expectGrowthBelow(diffWork(draftToFinal, function(output, size){
                expect(count(output, /<del\b/g)).to.equal(size);
            }), 1024, FACTOR, BOUND);
        });

        it('should diff 3,000 common words with 2 edits in near-linear time', function(){
            timing.expectGrowthBelow(diffWork(commonWords, function(output){
                expect(deletedWords(output)).to.equal(2);
            }), 12000, FACTOR, BOUND);
        });

        it('should diff repeated paragraphs (boilerplate) in near-linear time', function(){
            timing.expectGrowthBelow(diffWork(repeatedParagraphs, function(output){
                expect(output).to.contain('<del');
            }), 200, FACTOR, BOUND);
        });

        it('should diff one word repeated with scattered edits in near-linear time', function(){
            // No anchors at all: the work budget bounds the search.
            timing.expectGrowthBelow(diffWork(oneWordWithEdits, function(output){
                expect(output).to.contain('<ins');
            }), 2000, FACTOR, BOUND);
        });

        it('should diff blocks of one repeated word with edits in near-linear time', function(){
            // Each block is cheap alone; the work budget bounds the blocks together.
            timing.expectGrowthBelow(diffWork(repeatedWordBlocks, function(output){
                expect(output).to.contain('<ins');
            }), 25, FACTOR, BOUND);
        });

        it('should diff text of two words with 1% of words changed in near-linear time',
                function(){
            timing.expectGrowthBelow(diffWork(twoWordText, function(output){
                expect(output).to.contain('<ins');
            }), 4000, FACTOR, BOUND);
        });
    });

    describe('8C.2 the work budget', function(){
        this.timeout(60000);

        it('should replace ranges past the budget as balanced changes', function(){
            // 16,000 words of two kinds: no anchors, and the longest-match search would grow
            // with the square of the range.
            var input = twoWordText(16000);

            var output = expectBothSidesRebuilt(input.before, input.after, null);

            expect(count(output, /<del\b/g)).to.be.above(0);
        });

        it('should keep matching a typical document within the budget', function(){
            var input = everyTenthParagraphReplaced(800, 600, 2);
            var beforeTokens = diff.htmlToTokens(input.before);
            var afterTokens = diff.htmlToTokens(input.after);
            var segment = createSegment(beforeTokens, afterTokens, 0, 0);

            diff._internal.findMatchingBlocks(segment);

            expect(segment.work.exhausted).to.equal(false);
        });
    });

    describe('both documents can be rebuilt from the diff', function(){
        // Not a timing test: the limit only keeps mocha from stopping these on a loaded machine
        // (load averages near 200 were seen while the parse5 checks were added in 9B).
        this.timeout(60000);
        it('should rebuild both sides of prose with every 10th paragraph replaced', function(){
            var input = everyTenthParagraphReplaced(200, 600, 2);
            expectBothSidesRebuilt(input.before, input.after, null);
        });

        it('should rebuild both sides of filler text with every 10th paragraph replaced',
                function(){
            var input = everyTenthParagraphReplaced(200, 70, 1);
            expectBothSidesRebuilt(input.before, input.after, null);
        });

        it('should rebuild both sides of repeated paragraphs', function(){
            var input = repeatedParagraphs(200);
            expectBothSidesRebuilt(input.before, input.after, null);
        });

        it('should rebuild both sides of one word repeated with scattered edits', function(){
            var input = oneWordWithEdits(4000);
            expectBothSidesRebuilt(input.before, input.after, null);
        });

        it('should rebuild both sides of blocks of one repeated word with edits', function(){
            var input = repeatedWordBlocks(50);
            expectBothSidesRebuilt(input.before, input.after, null);
        });

        it('should rebuild both sides of the repeated-word change', function(){
            var input = repeatedWordChange(2000);
            expectBothSidesRebuilt(input.before, input.after, null);
        });
    });
});
