// Regression tests for Phase 3 of docs/plans/2026-12-11-review-fixes.md: comparison keys.
describe('Review fixes, Phase 3: comparison keys', function(){
    var diff;
    var timing = require('./helpers/timing');
    var key;

    function keysOf(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.key;
        });
    }

    function repeated(text, count){
        return new Array(count + 1).join(text);
    }

    beforeEach(function(){
        diff = require('../js/htmldiff');
        key = diff._internal.findMatchingBlocks.getKeyForToken;
    });

    describe('3.1 one attribute parser for every key', function(){
        it('should not read data-src as an image src', function(){
            expect(key('<img src="a.png" data-src="1.png">'))
                .to.equal(key('<img src="a.png" data-src="2.png">'));
            expect(key('<img data-src="1.png">')).to.equal(key('<img data-src="2.png">'));
        });

        it('should still compare images by src', function(){
            expect(key('<img src="a.png" alt="x">')).to.equal(key('<img alt="y" src="a.png">'));
            expect(key('<img src="a.png">')).to.not.equal(key('<img src="b.png">'));
        });

        it('should read unquoted, single-quoted and valueless attributes', function(){
            expect(key('<img src=a.png>')).to.equal(key('<img src="a.png">'));
            expect(key('<img src=\'a.png\'>')).to.equal(key('<img src="a.png">'));
            expect(key('<img src=a.png>')).to.not.equal(key('<img src=b.png>'));
            expect(key('<img src>')).to.equal(key('<img src="">'));
            expect(key('<img src="">')).to.not.equal(key('<img>'));
        });

        it('should key uppercase tags and attribute names like lowercase ones', function(){
            expect(key('<IMG SRC="a.png">')).to.equal(key('<img src="a.png">'));
            expect(key('<IMG SRC="a.png">')).to.not.equal(key('<IMG SRC="b.png">'));
            expect(key('<IFRAME SRC="a"></IFRAME>')).to.equal(key('<iframe src="a"></iframe>'));
            expect(key('<IFRAME SRC="a"></IFRAME>')).to.not.equal(key('<IFRAME SRC="b"></IFRAME>'));
            expect(key('<OBJECT DATA="a"></OBJECT>')).to.not.equal(key('<OBJECT DATA="b"></OBJECT>'));
            expect(key('<SVG><circle r="1"/></SVG>')).to.not.equal(key('<SVG><circle r="2"/></SVG>'));
        });

        it('should not read an iframe src or object data from another attribute', function(){
            expect(key('<iframe src="a" data-src="1"></iframe>'))
                .to.equal(key('<iframe src="a" data-src="2"></iframe>'));
            expect(key('<object data="a" title=\' data="1"\'></object>'))
                .to.equal(key('<object data="a" title=\' data="2"\'></object>'));
        });

        it('should not read an href from inside another attribute value', function(){
            expect(key('<a title=" href=x" href="y">t</a>')).to.equal(key('<a href="y">t</a>'));
            expect(key('<a title=\' href="x"\' href="y">')).to.equal(key('<a href="y">'));
        });

        it('should use the first of two same-named attributes, as HTML does', function(){
            expect(key('<img src="a" SRC="b">')).to.equal(key('<img src="a">'));
        });

        it('should show an unquoted href change when "a" is not atomic', function(){
            var before = diff.htmlToTokens('<a href=x>t</a>', 'svg');
            var after = diff.htmlToTokens('<a href=y>t</a>', 'svg');

            expect(before[0].key).to.not.equal(after[0].key);
            var ops = diff._internal.calculateOperations(before, after);
            expect(ops[0].action).to.equal('replace');
        });

        it('should key a parsed value even when a quote is never closed', function(){
            expect(key('<img src="a.png>')).to.not.equal(key('<img src="b.png>'));
        });
    });

    describe('3.2 atomic elements without a specific rule compare by their text', function(){
        it('should show a script content change', function(){
            expect(key('<script>a()</script>')).to.not.equal(key('<script>b()</script>'));
            // Since 8B.1 a deleted script is inert.
            expect(diff('<script>a()</script>', '<script>b()</script>')).to.equal(
                '<template data-diff-node="del" data-operation-index="0"><script>a()</script>' +
                '</template>' +
                '<ins data-operation-index="0"><script>b()</script></ins>');
        });

        it('should show style and head content changes', function(){
            expect(key('<style>p{color:red}</style>')).to.not.equal(key('<style>p{color:blue}</style>'));
            expect(key('<head><title>A</title></head>')).to.not.equal(key('<head><title>B</title></head>'));
        });

        it('should show a content change in a custom atomic tag', function(){
            expect(keysOf('<x-note>one</x-note>', 'x-note'))
                .to.not.eql(keysOf('<x-note>two</x-note>', 'x-note'));
        });

        it('should show an iframe and object without a src or data by their content', function(){
            expect(key('<iframe srcdoc="a"></iframe>')).to.not.equal(key('<iframe srcdoc="b"></iframe>'));
            expect(key('<object><param name="a"></object>'))
                .to.not.equal(key('<object><param name="b"></object>'));
        });

        // Since 8B.7 whitespace counts in script, style, textarea and xmp, and in pre.
        it('should treat whitespace-only differences as equal where whitespace does not count',
                function(){
            expect(key('<x-note>a( 1,\n  2)</x-note>')).to.equal(key('<x-note>a( 1, 2)</x-note>'));
            expect(key('<![CDATA[ a\n  b ]]>')).to.equal(key('<![CDATA[ a b ]]>'));
        });

        it('should not treat a start tag that merely ends in "</name>" as a whole element', function(){
            expect(key('<x-note title=</x-note>')).to.equal(key('<x-note>'));
        });
    });

    describe('3.3 link keys', function(){
        it('should distinguish a link without href from one with an empty href', function(){
            expect(key('<a>x</a>')).to.not.equal(key('<a href="">x</a>'));
            expect(key('<a href>x</a>')).to.equal(key('<a href="">x</a>'));
        });

        it('should compare character reference spellings as equal', function(){
            var amp = key('<a href="u">A &amp; B</a>');

            expect(key('<a href="u">A &#38; B</a>')).to.equal(amp);
            expect(key('<a href="u">A &#x26; B</a>')).to.equal(amp);
            expect(key('<a href="u">A &lt;b&gt;</a>')).to.equal(key('<a href="u">A &#60;b&#x3E;</a>'));
            expect(key('<a href="u">&quot;q&apos;</a>')).to.equal(key('<a href="u">"q\'</a>'));
            expect(key('<a href="u">a&nbsp;b</a>')).to.equal(key('<a href="u">a\u00A0b</a>'));
            expect(key('<a href="u">a&#xA0;b</a>')).to.equal(key('<a href="u">a\u00A0b</a>'));
            // 9B.9 (reverses 9A.5): a non-breaking space compares equal to a space.
            expect(key('<a href="u">a&nbsp;b</a>')).to.equal(key('<a href="u">a b</a>'));
        });

        it('should not confuse escaped text with markup or with other text', function(){
            expect(key('<a href="u">&lt;b&gt;x</a>')).to.not.equal(key('<a href="u"><b>x</a>'));
            expect(key('<a href="u">&amp;lt;</a>')).to.not.equal(key('<a href="u">&lt;</a>'));
            expect(key('<a href="u">A &amp; B</a>')).to.not.equal(key('<a href="u">A &amp;&amp; B</a>'));
        });

        it('should keep an address and text apart, whatever they contain', function(){
            expect(key('<a href=\'x">y\'>z</a>')).to.not.equal(key('<a href="x">y"&gt;z</a>'));
        });

        it('should take the inner text from the original string (İ lowercases to two characters)', function(){
            expect(key('<a title="İ" href="x">text</a>')).to.equal(key('<a href="x">text</a>'));
        });

        it('should still show a change to markup inside a link', function(){
            expect(key('<a href="x"><img src="1.png"></a>')).to.not.equal(key('<a href="x"><img src="2.png"></a>'));
        });

        it('should ignore a comment inside a link', function(){
            expect(key('<a href="x">a<!-- c -->b</a>')).to.equal(key('<a href="x">ab</a>'));
        });

        it('should key an uppercase link like a lowercase one', function(){
            expect(key('<A HREF="x">t</A>')).to.equal(key('<a href="x">t</a>'));
        });
    });

    describe('3.4 data-uuid removal', function(){
        var uuidA = '123e4567-e89b-12d3-a456-426614174000';
        var uuidB = '123e4567-e89b-12d3-a456-426614174999';

        it('should ignore a 36-character data-uuid', function(){
            expect(uuidA.length).to.equal(36);
            expect(key('<svg data-uuid="' + uuidA + '"><circle r="1"/></svg>'))
                .to.equal(key('<svg data-uuid="' + uuidB + '"><circle r="1"/></svg>'));
        });

        it('should show a content change next to a 36-character data-uuid', function(){
            expect(key('<svg data-uuid="' + uuidA + '"><circle r="1"/></svg>'))
                .to.not.equal(key('<svg data-uuid="' + uuidA + '"><circle r="2"/></svg>'));
        });

        it('should show a content change next to a short data-uuid', function(){
            expect(key('<svg data-uuid="a"><circle r="1"/></svg>'))
                .to.not.equal(key('<svg data-uuid="a"><circle r="2"/></svg>'));
        });

        it('should key an element with and without a data-uuid alike', function(){
            expect(key('<math data-uuid=\'q\' display="block"><mi>x</mi></math>'))
                .to.equal(key('<math display="block"><mi>x</mi></math>'));
            expect(key('<video DATA-UUID=q src="v"></video>')).to.equal(key('<video src="v"></video>'));
        });

        it('should not remove a data-uuid that is only text inside another value', function(){
            expect(key('<svg aria-label=\'data-uuid="a"\'></svg>'))
                .to.not.equal(key('<svg aria-label=\'data-uuid="b"\'></svg>'));
        });
    });

    describe('3.5 a non-atomic link start tag', function(){
        it('should not read data-href as href', function(){
            expect(key('<a data-href="1">')).to.equal(key('<a data-href="2">'));
            expect(key('<a data-href="1" href="x">')).to.equal(key('<a href="x">'));
        });

        it('should read unquoted and uppercase href', function(){
            expect(key('<a href=x>')).to.equal(key('<a href="x">'));
            expect(key('<A HREF=x>')).to.equal(key('<a href="x">'));
            expect(key('<a href=x>')).to.not.equal(key('<a href=y>'));
        });

        it('should distinguish no href from an empty href', function(){
            expect(key('<a>')).to.not.equal(key('<a href="">'));
        });
    });

    describe('key computation time is linear', function(){
        this.timeout(60000);

        // Best of three, so that a busy machine does not fail the test; linear work takes about
        // a millisecond on these tokens.
        function keysQuickly(token){
            expect(timing.bestOfThree(function(){
                key(token);
            })).to.be.below(100);
        }

        var long = repeated('x', 200000);

        it('should key tokens with a 200,000-character attribute value quickly', function(){
            keysQuickly('<img alt="' + long + '" src="a">');
            keysQuickly('<img src=' + long + '>');
            keysQuickly('<a title="' + long + '" href="x">t</a>');
            keysQuickly('<a href="' + long + '">');
            keysQuickly('<iframe title="' + long + '" src="x"></iframe>');
            keysQuickly('<object data="' + long + '"></object>');
            keysQuickly('<svg data-uuid="' + long + '"></svg>');
            keysQuickly('<script title="' + long + '"></script>');
            keysQuickly('<img src="' + repeated(' href=', 40000) + '">');
            keysQuickly('<img ' + repeated('a ', 100000) + '>');
            keysQuickly('<img ' + repeated('a=', 100000) + '>');
            keysQuickly('<img src="' + repeated('"', 100000) + '>');
        });

        it('should key a link with 200,000 characters of text quickly', function(){
            keysQuickly('<a href="x">' + long + '</a>');
            keysQuickly('<a href="x">' + repeated('a &amp; ', 25000) + '</a>');
            keysQuickly('<a href="x">' + repeated('<b', 100000) + '</a>');
            keysQuickly('<a href="x">' + repeated('<b x="', 40000) + '</a>');
            keysQuickly('<a href="x">' + repeated('<!--', 50000) + '</a>');
            keysQuickly('<a href="x">' + repeated('&#', 100000) + '</a>');
            keysQuickly('<a href="x">' + repeated('</a', 50000) + '</a>');
        });
    });
});
