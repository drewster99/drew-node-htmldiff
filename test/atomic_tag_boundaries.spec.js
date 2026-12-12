// Atomic tags must be recognized by their exact tag name. Before this was fixed, the pattern
// `^<(…|a)` also matched <article>, <aside>, <abbr> and <address>: everything up to the next
// "</a" became one token, compared by its tag name alone, so every change inside it was dropped.
describe('Atomic tag boundaries', function(){
    var diff;

    beforeEach(function(){
        diff = require('../js/htmldiff');
    });

    describe('elements whose names start with "a"', function(){
        ['article', 'aside', 'abbr', 'address'].forEach(function(tag){
            it('should diff the words inside <' + tag + '>', function(){
                var before = '<' + tag + '><p>an Authorized Wi-Fi Target Accessory.</p></' + tag + '>';
                var after = '<' + tag + '><p>an Authorized Target Accessory.</p></' + tag + '>';

                expect(diff(before, after)).to.equal('<' + tag + '><p>an Authorized ' +
                    '<del data-operation-index="1">Wi-Fi </del>Target Accessory.</p></' + tag + '>');
            });

            it('should not make <' + tag + '> one token', function(){
                var tokens = diff.htmlToTokens('<' + tag + '><p>one two</p></' + tag + '>');

                expect(tokens[0].string).to.equal('<' + tag + '>');
                expect(tokens.length).to.equal(7);
            });
        });

        it('should not treat a custom element named a-… as a link', function(){
            var tokens = diff.htmlToTokens('<a-card>one two</a-card>');

            expect(tokens[0].string).to.equal('<a-card>');
            expect(tokens.length).to.equal(5);
        });

        it('should apply the boundary to a caller-supplied atomic tag list', function(){
            var before = '<article><p>one two <a href="x">link</a></p></article>';
            var after = '<article><p>one three <a href="x">link</a></p></article>';

            expect(diff(before, after, null, null, 'a,script')).to.equal('<article><p>one ' +
                '<del data-operation-index="1">two</del><ins data-operation-index="1">three</ins> ' +
                '<a href="x">link</a></p></article>');
        });
    });

    describe('the end of an atomic tag', function(){
        it('should end a link at </a>, not at </abbr>', function(){
            var tokens = diff.htmlToTokens('<a href="x"><abbr title="t">API</abbr> docs</a> after');

            expect(tokens[0].string).to.equal('<a href="x"><abbr title="t">API</abbr> docs</a>');
            expect(tokens.length).to.equal(3);
        });

        it('should still treat a link as one token', function(){
            var tokens = diff.htmlToTokens('<p><a href="x">two words</a></p>');

            expect(tokens.map(function(token){ return token.string; }))
                .to.eql(['<p>', '<a href="x">two words</a>', '</p>']);
        });

        it('should recognize upper-case atomic tags', function(){
            var tokens = diff.htmlToTokens('<A HREF="x">two words</A> after');

            expect(tokens[0].string).to.equal('<A HREF="x">two words</A>');
        });
    });

    describe('link comparison', function(){
        it('should show a change to the text of a link whose address is unchanged', function(){
            var before = '<p>See <a href="x">Section 3.3.5</a>.</p>';
            var after = '<p>See <a href="x">Section 3.3.6</a>.</p>';

            expect(diff(before, after)).to.equal('<p>See ' +
                '<del data-operation-index="1"><a href="x">Section 3.3.5</a></del>' +
                '<ins data-operation-index="1"><a href="x">Section 3.3.6</a></ins>.</p>');
        });

        it('should treat a link with the same address and text as unchanged', function(){
            var html = '<p>See <a href="x">Section 3.3.5</a> now.</p>';

            expect(diff(html, html.replace('now', 'today'))).to.equal('<p>See ' +
                '<a href="x">Section 3.3.5</a> <del data-operation-index="1">now.</del>' +
                '<ins data-operation-index="1">today.</ins></p>');
        });

        it('should show a change to the text of a bookmark anchor without an href', function(){
            var before = '<p><a name="OLE_LINK1">Bookmarked text</a> x</p>';
            var after = '<p><a name="OLE_LINK1">Changed text</a> x</p>';

            expect(diff(before, after)).to.equal('<p>' +
                '<del data-operation-index="1"><a name="OLE_LINK1">Bookmarked text</a></del>' +
                '<ins data-operation-index="1"><a name="OLE_LINK1">Changed text</a></ins> x</p>');
        });

        it('should ignore whitespace differences in link text', function(){
            var before = '<p><a href="x">two  words</a> one</p>';
            var after = '<p><a href="x">two\nwords</a> two</p>';

            expect(diff(before, after)).to.equal('<p><a href="x">two\nwords</a> ' +
                '<del data-operation-index="1">one</del><ins data-operation-index="1">two</ins></p>');
        });
    });

    describe('links that are not atomic', function(){
        it('should still compare a link start tag by its address', function(){
            var key = diff._internal.findMatchingBlocks.getKeyForToken;

            expect(key('<a href="x" class="one">')).to.equal('<a href="x"></a>');
            expect(key('<a href="x" class="one">')).to.not.equal(key('<a href="y">'));
        });
    });

    describe('tokenizing before any diff', function(){
        it('should use the default atomic tags', function(){
            delete require.cache[require.resolve('../js/htmldiff')];
            var fresh = require('../js/htmldiff');

            expect(fresh.htmlToTokens('<p><a href="x">two words</a></p>').length).to.equal(3);
        });
    });
});
