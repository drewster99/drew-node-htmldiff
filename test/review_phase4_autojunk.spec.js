// Regression tests for row 4.3 of docs/plans/2026-12-11-review-fixes.md: matching time, with
// Python difflib's "autojunk" rule. In an after list of at least 200 tokens, a key occurring more
// than floor(n / 100) + 1 times is popular: it does not start a match, but a match extends over it
// forwards and backwards.
describe('Review fixes, Phase 4.3: popular tokens do not start matches', function(){
    var diff, createToken, createSegment, findBestMatch;

    var DEFAULT_ATOMIC_TAGS = 'iframe,object,math,svg,script,video,head,style,a,textarea';
    var VOID_ELEMENT_NAMES = ['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame',
        'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr'];
    var INSERTED_OR_DELETED_TEXT = /^<(ins|del) data-operation-index="\d+">$/;
    var END_OF_INSERTED_OR_DELETED_TEXT = /^<\/(ins|del)>$/;
    var CHANGED_ELEMENT = / data-diff-node="(ins|del)" data-operation-index="\d+"/;
    var ELEMENT_TAG = /^<(\/?)([A-Za-z][^\s\/>]*)/;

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

    function atomicTagNames(atomicTags){
        return (atomicTags === null || atomicTags === undefined ? DEFAULT_ATOMIC_TAGS : atomicTags)
            .split(',').map(function(name){
                return name.trim().toLowerCase();
            });
    }

    /**
     * The document as the library reads it: its tokens joined. Comments are removed by the
     * tokenizer (documented behavior), so they cannot be in the diff either.
     */
    function readable(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.string;
        }).join('');
    }

    /**
     * Rebuilds one side from a diff: drops the other side's <ins>/<del> elements and the
     * elements marked with its data-diff-node (start tag to paired end tag, with content),
     * unwraps this side's markers and removes the data-diff-node attributes.
     */
    function reconstruct(output, side, atomicTags){
        var dropped = side === 'before' ? 'ins' : 'del';
        var strings = diff.htmlToTokens(output, atomicTags).map(function(token){
            return token.string;
        });
        var kept = [];
        for (var i = 0; i < strings.length; i++){
            var string = strings[i];
            var marker = INSERTED_OR_DELETED_TEXT.exec(string);
            if (marker){
                if (marker[1] === dropped){
                    do {
                        i++;
                    } while (!END_OF_INSERTED_OR_DELETED_TEXT.test(strings[i]));
                }
                continue;
            }
            if (END_OF_INSERTED_OR_DELETED_TEXT.test(string)){
                continue;
            }
            var changed = CHANGED_ELEMENT.exec(string);
            if (changed && changed[1] === dropped){
                var name = ELEMENT_TAG.exec(string)[2].toLowerCase();
                var depth = 1;
                while (depth){
                    i++;
                    var tag = ELEMENT_TAG.exec(strings[i]);
                    if (tag && tag[2].toLowerCase() === name && !/\/>\s*$/.test(strings[i])){
                        depth += tag[1] === '/' ? -1 : 1;
                    }
                }
                continue;
            }
            kept.push(changed ? string.replace(CHANGED_ELEMENT, '') : string);
        }
        return kept.join('');
    }

    /**
     * Whether a run of tokens is a balanced fragment: every element start tag has its end tag
     * in the run, in nesting order. Atomic and void elements are complete in one token.
     * Processing instructions (`<?…>`) are emitted unwrapped, like unpaired tags.
     */
    function isBalanced(tokens, atomicNames){
        var open = [];
        for (var i = 0; i < tokens.length; i++){
            var string = tokens[i].string.trim();
            if (/^<\?/.test(string)){
                return false;
            }
            var tag = ELEMENT_TAG.exec(string);
            if (!tag || string[string.length - 1] !== '>'){
                continue;
            }
            var name = tag[2].toLowerCase();
            if (tag[1] === '/'){
                if (open.pop() !== name){
                    return false;
                }
            } else if (atomicNames.indexOf(name) === -1 &&
                    VOID_ELEMENT_NAMES.indexOf(name) === -1 && !/\/>$/.test(string)){
                open.push(name);
            }
        }
        return open.length === 0;
    }

    /**
     * Whether every deleted and inserted run is balanced. When one is not, the renderer emits
     * its unpaired tags without a marker (structural changes, Phase 7), so neither side can be
     * rebuilt exactly from the output.
     */
    function changesAreBalanced(before, after, atomicTags){
        var atomicNames = atomicTagNames(atomicTags);
        var beforeTokens = diff.htmlToTokens(before, atomicTags);
        var afterTokens = diff.htmlToTokens(after, atomicTags);
        return diff.calculateOperations(beforeTokens, afterTokens).every(function(op){
            if (op.action === 'equal'){
                return true;
            }
            var deleted = op.action === 'insert' ? [] :
                beforeTokens.slice(op.startInBefore, op.endInBefore + 1);
            var inserted = op.action === 'delete' ? [] :
                afterTokens.slice(op.startInAfter, op.endInAfter + 1);
            return isBalanced(deleted, atomicNames) && isBalanced(inserted, atomicNames);
        });
    }

    /**
     * The keys of a document joined, without whitespace tokens and optionally without element
     * tags. Keys, because an unchanged token is shown in the after document's spelling (the
     * keys are equal); without whitespace, because whitespace that only the before document has
     * gets no marker and is not shown (5.1), which also joins the words around it.
     */
    function joinedKeys(html, atomicTags, withoutElementTags){
        var atomicNames = atomicTagNames(atomicTags);
        return diff.htmlToTokens(html, atomicTags).filter(function(token){
            if (token.key === ' '){
                return false;
            }
            var tag = ELEMENT_TAG.exec(token.string.trim());
            return !withoutElementTags || !tag || atomicNames.indexOf(tag[2].toLowerCase()) !== -1;
        }).map(function(token){
            return token.key;
        }).join('');
    }

    /**
     * Checks that both documents can be rebuilt from their diff. With balanced changes: the after
     * document exactly, and the before document's keys. Otherwise: the text and atomic tokens
     * of both (Phase 7 will make tags exact).
     */
    function expectBothSidesRebuilt(before, after, atomicTags){
        var output = diff(before, after, null, null, atomicTags);
        var rebuiltBefore = reconstruct(output, 'before', atomicTags);
        var rebuiltAfter = reconstruct(output, 'after', atomicTags);
        if (changesAreBalanced(before, after, atomicTags)){
            expect(rebuiltAfter).to.equal(readable(after, atomicTags));
            expect(joinedKeys(rebuiltBefore, atomicTags, false))
                .to.equal(joinedKeys(before, atomicTags, false));
        } else {
            expect(joinedKeys(rebuiltAfter, atomicTags, true))
                .to.equal(joinedKeys(after, atomicTags, true));
            expect(joinedKeys(rebuiltBefore, atomicTags, true))
                .to.equal(joinedKeys(before, atomicTags, true));
        }
    }

    /**
     * A seeded random document of the given number of words from a small vocabulary, so that
     * many keys are popular, and a copy with seeded random edits.
     */
    function randomDocumentPair(seed, wordCount){
        var state = seed;
        function random(limit){
            state = (state * 1103515245 + 12345) % 2147483648;
            return state % limit;
        }
        var vocabulary = ['the', 'a', 'dog', 'cat', 'bites', 'man', '.', ',', 'and', 'of',
            '<b>x</b>', '<br>', '<a href="/x">link</a>', 'über', '1,000'];
        var words = [];
        for (var i = 0; i < wordCount; i++){
            words.push(vocabulary[random(vocabulary.length)] + (random(5) ? '' : ' word' + i));
        }
        var edited = words.slice();
        for (var edit = 0; edit < wordCount / 20; edit++){
            var position = random(edited.length);
            var kind = random(3);
            if (kind === 0){
                edited.splice(position, 1);
            } else if (kind === 1){
                edited.splice(position, 0, vocabulary[random(vocabulary.length)]);
            } else {
                edited[position] = vocabulary[random(vocabulary.length)];
            }
        }
        function html(list){
            var parts = [];
            for (var i = 0; i < list.length; i += 12){
                parts.push('<p>' + list.slice(i, i + 12).join(' ') + '</p>');
            }
            return parts.join('\n');
        }
        return {before: html(words), after: html(edited)};
    }

    beforeEach(function(){
        diff = require('../js/htmldiff');
        createToken = diff.findMatchingBlocks.createToken;
        createSegment = diff.findMatchingBlocks.createSegment;
        findBestMatch = diff.findMatchingBlocks.findBestMatch;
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
            this.timeout(30000);
            var before = paragraphs(512, 'draft');
            var after = paragraphs(512, 'final');
            var start = Date.now();

            var result = diff(before, after);

            expect(Date.now() - start).to.be.below(1000);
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
            this.timeout(30000);
            var input = repeatedWordChange(8000);
            var start = Date.now();

            var result = diff(input.before, input.after);

            expect(Date.now() - start).to.be.below(5000);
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
