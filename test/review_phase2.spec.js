// Regression tests for Phase 2 of docs/plans/2026-12-11-review-fixes.md: the tokenizer.
describe('Review fixes, Phase 2: tokenizer', function(){
    var diff;
    var timing = require('./helpers/timing');

    function strings(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.string;
        });
    }

    beforeEach(function(){
        diff = require('../js/htmldiff');
    });

    describe('2.1 a ">" inside a quoted attribute value does not end the tag', function(){
        it('should keep a double-quoted value with ">" in one tag token', function(){
            expect(strings('<p title="a>b">x</p>')).to.eql(['<p title="a>b">', 'x', '</p>']);
        });

        it('should keep a single-quoted value with ">" in one tag token', function(){
            expect(strings('<p title=\'a>b\'>x</p>')).to.eql(['<p title=\'a>b\'>', 'x', '</p>']);
        });

        it('should allow whitespace around "="', function(){
            expect(strings('<p title = "a>b">x</p>')).to.eql(['<p title = "a>b">', 'x', '</p>']);
        });

        it('should not put diff markup inside an attribute value', function(){
            var before = '<p>x <img alt="1>2" src="a.png"> y</p>';
            var after = '<p>x <img alt="1>2" src="b.png"> y</p>';

            expect(diff(before, after)).to.equal('<p>x ' +
                '<del data-operation-index="1"><img alt="1>2" src="a.png"></del>' +
                '<ins data-operation-index="1"><img alt="1>2" src="b.png"></ins> y</p>');
        });

        it('should not turn attribute text into live markup', function(){
            var before = '<img alt="<img src=x onerror=alert(1)>" src="a.png">';
            var after = '<img alt="<img src=x onerror=alert(1)>" src="b.png">';

            expect(diff('<p>x ' + before + '</p>', '<p>x ' + after + '</p>')).to.equal('<p>x ' +
                '<del data-operation-index="1">' + before + '</del>' +
                '<ins data-operation-index="1">' + after + '</ins></p>');
        });

        it('should treat a quote inside an unquoted value as part of the value', function(){
            expect(strings('<p class=a"b>x</p>')).to.eql(['<p class=a"b>', 'x', '</p>']);
        });

        it('should treat a quote inside an attribute name as part of the name', function(){
            expect(strings('<p don\'t>x</p>')).to.eql(['<p don\'t>', 'x', '</p>']);
        });

        // 8A.1: as in HTML, an unclosed quote takes the rest of the input into the tag (ending
        // it at its first '>' let diff markup land inside the attribute value).
        it('should run a tag with an unclosed quote to the end of input', function(){
            expect(strings('<p title="x>y</p>')).to.eql(['<p title="x>y</p>']);
        });

        it('should pair an inserted tag whose quoted value has ">"', function(){
            expect(diff('<p>x</p>', '<p>x</p><p title="a>b">y</p>')).to.equal('<p>x</p>' +
                '<p title="a>b" data-diff-node="ins" data-operation-index="1">' +
                '<ins data-operation-index="1">y</ins></p>');
        });

        it('should keep a quoted ">" in an atomic start tag', function(){
            expect(strings('<a title="x>y" href="u">t</a> z'))
                .to.eql(['<a title="x>y" href="u">t</a>', ' ', 'z']);
        });
    });

    describe('2.2 a "<" that cannot start a tag is text', function(){
        it('should show a change after a literal "<"', function(){
            expect(diff('1 < 2 and 3', '1 < 2 and 4')).to.equal('1 < 2 and ' +
                '<del data-operation-index="1">3</del><ins data-operation-index="1">4</ins>');
        });

        it('should tokenize "<" before a space, digit, "=" and the end of input as text', function(){
            expect(strings('a < b')).to.eql(['a', ' ', '<', ' ', 'b']);
            expect(strings('x<3')).to.eql(['x<', '3']);
            // As before, whatever follows whitespace starts a word, so '<=' stays together.
            expect(strings('a <= b')).to.eql(['a', ' ', '<=', ' ', 'b']);
            expect(strings('a <')).to.eql(['a', ' ', '<']);
        });

        it('should still start a tag before a letter, "/", "!" and "?"', function(){
            expect(strings('<<p>x</p>')).to.eql(['<', '<p>', 'x', '</p>']);
            expect(strings('<?xml version="1.0"?>x')).to.eql(['<?xml version="1.0"?>', 'x']);
            expect(strings('<!DOCTYPE html>x')).to.eql(['<!DOCTYPE html>', 'x']);
        });

        it('should not emit text from both sides around a literal "<"', function(){
            expect(diff('<p>a < b c</p>', '<p>a < b d</p>')).to.equal('<p>a < b ' +
                '<del data-operation-index="1">c</del><ins data-operation-index="1">d</ins></p>');
        });
    });

    describe('2.3 the end of an atomic element', function(){
        it('should close on an end tag with whitespace before ">"', function(){
            expect(strings('<a href="x">t</a > after')).to.eql(['<a href="x">t</a >', ' ', 'after']);
            expect(strings('<a href="x">t</A\n> after')).to.eql(['<a href="x">t</A\n>', ' ', 'after']);
            expect(strings('<script>x</script > after'))
                .to.eql(['<script>x</script >', ' ', 'after']);
        });

        it('should count nested elements of the same name', function(){
            expect(strings('<svg><svg><rect/></svg><circle/></svg> x'))
                .to.eql(['<svg><svg><rect/></svg><circle/></svg>', ' ', 'x']);
        });

        it('should not end a link at an end tag inside a comment', function(){
            expect(strings('<a href="x">a <!-- </a> --> b</a> c'))
                .to.eql(['<a href="x">a <!-- </a> --> b</a>', ' ', 'c']);
        });

        it('should not end a link at an end tag inside a quoted attribute value', function(){
            expect(strings('<a href="x"><span title="</a>">t</span></a> c'))
                .to.eql(['<a href="x"><span title="</a>">t</span></a>', ' ', 'c']);
        });

        it('should end a script at its first end tag, whatever comes before it', function(){
            expect(strings('<script>if (a<b) { x("<!--"); }</script> c'))
                .to.eql(['<script>if (a<b) { x("<!--"); }</script>', ' ', 'c']);
        });

        it('should treat a self-closing atomic start tag as complete', function(){
            expect(strings('<svg /> a b')).to.eql(['<svg />', ' ', 'a', ' ', 'b']);
        });

        // 8A.4: an unclosed raw text element (script) runs to the end of input, as in HTML,
        // where its content is never markup; other atomic elements stay ordinary markup.
        // 9B.2: the end of the input ends the element, written as an implied end token ('').
        it('should tokenize an unclosed atomic element as ordinary markup', function(){
            expect(strings('<a href="x">one two')).to.eql(['<a href="x">', 'one', ' ', 'two',
                '']);
            expect(strings('<svg>one two')).to.eql(['<svg>', 'one', ' ', 'two', '']);
            expect(strings('<script>one two')).to.eql(['<script>one two']);
        });

        it('should still find a closed element inside an unclosed one of the same name', function(){
            // 9B.2: the outer a ends at the end of the input (an implied end token, '').
            expect(strings('<a><a>x</a> y')).to.eql(['<a>', '<a>x</a>', ' ', 'y', '']);
        });

        it('should show changes after an unclosed atomic element', function(){
            expect(diff('<p><a href="x">one two</p>', '<p><a href="x">one three</p>'))
                .to.equal('<p><a href="x">one <del data-operation-index="1">two</del>' +
                    '<ins data-operation-index="1">three</ins></p>');
        });

        it('should tokenize many unclosed atomic start tags in linear time', function(){
            this.timeout(60000);
            var html = new Array(20001).join('<a>x');

            // Best of three, so that a busy machine does not fail the test; linear work takes
            // about 30 ms here, the quadratic tokenizer took seconds at this size.
            // 9B.8: each <a> ends the open one (the parser's adoption agency for a), so every
            // <a> but the last is followed by an implied end token, and the last ends at the
            // end of the input.
            expect(timing.bestOfThree(function(){
                expect(diff.htmlToTokens(html).length).to.equal(60000);
            })).to.be.below(1000);
        });
    });

    describe('2.4 comments', function(){
        it('should end "<!-->" and "<!--->" immediately', function(){
            expect(strings('a <!--> b c')).to.eql(['a', ' ', ' ', 'b', ' ', 'c']);
            expect(strings('a <!---> b c')).to.eql(['a', ' ', ' ', 'b', ' ', 'c']);
        });

        it('should end a comment at "--!>"', function(){
            expect(strings('a <!-- x --!> b')).to.eql(['a', ' ', ' ', 'b']);
        });

        // 8A.5: as in HTML, an unterminated comment runs to the end of input and is removed
        // like any comment (emitted as text, the browser hid the rest of the diff behind it).
        it('should run an unterminated comment to the end of input and remove it', function(){
            expect(strings('x <!-- a b')).to.eql(['x', ' ']);
            expect(diff('x <!-- a b', 'x <!-- a c')).to.equal('x ');
        });

        // 8A.3: the word keeps the comment in its string (the output reproduces the input's
        // bytes); only its key joins the text.
        it('should join the text on both sides of a removed comment', function(){
            expect(strings('a<!-- -->b')).to.eql(['a<!-- -->b']);
            expect(diff.htmlToTokens('a<!-- -->b')[0].key).to.equal('ab');
            expect(diff('a<!-- -->b', 'ab')).to.equal('ab');
            expect(diff('ab', 'a<!-- -->b')).to.equal('a<!-- -->b');
        });

        it('should join a word split by several comments', function(){
            expect(strings('a<!--1-->b<!--2-->c d')).to.eql(['a<!--1-->b<!--2-->c', ' ', 'd']);
            expect(diff.htmlToTokens('a<!--1-->b<!--2-->c d')[0].key).to.equal('abc');
        });

        it('should still remove comments from the output', function(){
            expect(diff('<p>a <!-- x --> b</p>', '<p>a <!-- y --> c</p>')).to.equal('<p>a  ' +
                '<del data-operation-index="1">b</del><ins data-operation-index="1">c</ins></p>');
        });
    });

    // 8A.5: CDATA sections exist only in svg and math content; elsewhere HTML reads
    // '<![CDATA[' as a bogus comment that ends at the first '>' (see review_phase8a.spec.js).
    describe('2.5 CDATA sections', function(){
        it('should make a CDATA section one token', function(){
            expect(strings('<svg><![CDATA[ a > b ]]></svg> c', 'a'))
                .to.eql(['<svg>', '<![CDATA[ a > b ]]>', '</svg>', ' ', 'c']);
        });

        it('should not insert diff markup inside a CDATA section', function(){
            expect(diff('<svg><![CDATA[ a > b ]]></svg>', '<svg><![CDATA[ a > c ]]></svg>', null,
                // Phase 10 (A4-7, B4-1): a change in svg content shows the whole svg, old and new.
                null, 'a')).to.equal('<del data-operation-index="0"><svg><![CDATA[ a > b ]]></svg>' +
                '</del><ins data-operation-index="0"><svg><![CDATA[ a > c ]]></svg></ins>');
        });

        it('should run an unterminated CDATA section or bogus comment to the end of input', function(){
            expect(strings('<![CDATA[ a b')).to.eql(['<![CDATA[ a b']);
            // 9B.2: the svg ends before the unterminated last token (an implied end, '').
            expect(strings('<svg><![CDATA[ a > b', 'a')).to.eql(['<svg>', '',
                '<![CDATA[ a > b']);
        });
    });

    describe('2.6 textarea', function(){
        it('should be atomic by default', function(){
            expect(strings('<textarea>one two</textarea> x'))
                .to.eql(['<textarea>one two</textarea>', ' ', 'x']);
        });

        it('should show a content change as a whole-element change', function(){
            expect(diff('<textarea>one two</textarea>', '<textarea>one three</textarea>'))
                .to.equal('<del data-operation-index="0"><textarea disabled>one two</textarea></del>' +
                    '<ins data-operation-index="0"><textarea>one three</textarea></ins>');
        });

        // Since 8B.7 whitespace in a textarea counts (it is the control's value).
        it('should treat a textarea whose content is unchanged as equal', function(){
            expect(diff('<textarea rows="2">a  b</textarea> x', '<textarea rows="2">a  b</textarea> y'))
                .to.equal('<textarea rows="2">a  b</textarea> <del data-operation-index="1">x</del>' +
                    '<ins data-operation-index="1">y</ins>');
        });

        // 8A.4: a textarea's content is text whatever the atomic list, so it is always one
        // token (markers inside it were shown as literal text).
        it('should be one token even when a caller list omits it', function(){
            expect(strings('<textarea>one</textarea>', 'svg')).to.eql(['<textarea>one</textarea>']);
        });
    });

    describe('2.7 code points and word characters', function(){
        var loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

        it('should never split a character outside the Basic Multilingual Plane', function(){
            strings('hi 😀 there 𝒳y a😀b').forEach(function(token){
                expect(token).to.not.match(loneSurrogate);
            });
        });

        it('should replace a whole emoji', function(){
            expect(diff('a 😀 b', 'a 😃 b')).to.equal('a <del data-operation-index="1">😀</del>' +
                '<ins data-operation-index="1">😃</ins> b');
        });

        it('should keep accented letters in their word', function(){
            expect(strings('café naïve Ångström')).to.eql(['café', ' ', 'naïve', ' ', 'Ångström']);
        });

        it('should keep combining marks in their word', function(){
            expect(strings('naïve x')).to.eql(['naïve', ' ', 'x']);
        });

        it('should treat letters and digits of any script as word characters', function(){
            expect(strings('Привет ٣٤ 日本語')).to.eql(['Привет', ' ', '٣٤', ' ', '日本語']);
        });

        it('should keep "_", "#" and "@" in words and end a word at punctuation', function(){
            expect(strings('a_b #tag @me end.')).to.eql(['a_b', ' ', '#tag', ' ', '@me', ' ', 'end.']);
        });

        it('should replace a changed accented word as one word', function(){
            expect(diff('a naïve b', 'a naive b')).to.equal('a <del data-operation-index="1">' +
                'naïve</del><ins data-operation-index="1">naive</ins> b');
        });
    });

    describe('2.8 tokenizer time is linear', function(){
        this.timeout(60000);

        // Best of three, so that a busy machine does not fail the test; linear work takes at
        // most about 35 ms on these inputs, the quadratic tokenizer took 4.6 to 8.8 s.
        function tokenizesQuickly(html, tokenCount){
            var tokens;
            var best = timing.bestOfThree(function(){
                tokens = diff.htmlToTokens(html);
            });

            expect(tokens.length).to.equal(tokenCount);
            expect(best).to.be.below(1000);
            return tokens;
        }

        it('should tokenize a 400,000-character data: image quickly', function(){
            var html = '<img src="data:image/png;base64,' + new Array(400000 - 33).join('A') + '">';

            expect(tokenizesQuickly(html, 1)[0].string).to.equal(html);
        });

        it('should tokenize a 400,000-character comment quickly', function(){
            tokenizesQuickly('<!--' + new Array(400000 - 6).join('x') + '-->', 0);
        });

        it('should tokenize 80,000 "<" characters quickly', function(){
            tokenizesQuickly(new Array(80001).join('<'), 80000);
        });

        it('should tokenize and key a long run of incomplete end tags quickly', function(){
            // 9B.2: the a ends before the unterminated rest (an implied end token).
            tokenizesQuickly('<a>' + new Array(50001).join('</a'), 3);
        });
    });
});
