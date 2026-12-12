// Regression tests for Phase 8A of docs/plans/2026-12-11-review-fixes.md: the tokenizer, after the
// second review. Tags are read by one state machine that follows the HTML tokenizer's tag states,
// raw-text elements are always single tokens, unterminated constructs run to the end of input as
// in HTML, names are case-folded in ASCII only, and character references are decoded with the
// `entities` package.
describe('Review fixes, Phase 8A: tokenizer', function(){
    var diff = require('../js/htmldiff');
    var structure = require('./helpers/structure');
    var timing = require('./helpers/timing');
    var nestingErrors = structure.nestingErrors;
    var expectBothSidesRebuilt = structure.expectBothSidesRebuilt;
    var key = diff._internal.findMatchingBlocks.getKeyForToken;

    function strings(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.string;
        });
    }

    function tokenKeys(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.key;
        });
    }

    function del(index, content){
        return '<del data-operation-index="' + index + '">' + content + '</del>';
    }

    function ins(index, content){
        return '<ins data-operation-index="' + index + '">' + content + '</ins>';
    }

    describe('8A.1 an unclosed attribute quote runs to the end of input', function(){
        var live = '<img src=x onerror=alert(1)>';

        it('should make the rest of the input one tag token', function(){
            expect(strings('<p title="x>old ' + live)).to.eql(['<p title="x>old ' + live]);
            expect(strings('a <p title=\'x>b</p> c')).to.eql(['a', ' ', '<p title=\'x>b</p> c']);
        });

        it('should mark the token as unterminated, and no complete token', function(){
            var tokens = diff.htmlToTokens('a <p title="x>b');

            expect(tokens[0].unterminated).to.equal(undefined);
            expect(tokens[2].unterminated).to.equal(true);
        });

        it('should not move diff markup into the attribute (B2-1)', function(){
            var before = '<p title="x>old ' + live;
            var after = '<p title="x>new ' + live;

            expect(diff(before, after)).to.equal(after);
        });

        it('should emit an unterminated token only at the end of the output', function(){
            var before = '<p>a</p><p title=\'x>old';
            var after = '<p>b</p> hi \' onmouseover=alert(1) \'';

            expect(diff(before, after)).to.equal('<p>' + del(1, 'a') + ins(1, 'b') + '</p>' +
                ins(3, ' hi \' onmouseover=alert(1) \'') + '<p title=\'x>old');
        });

        it('should keep an unchanged unterminated token after the other changes', function(){
            expect(diff('<p>a</p><p title="x>z', '<p>b</p><p title="x>z')).to.equal(
                '<p>' + del(1, 'a') + ins(1, 'b') + '</p><p title="x>z');
        });

        it('should emit only the after document\'s unterminated token when both differ', function(){
            expect(diff('<p>a</p><i title="1>old', '<p>a</p><b title=\'1>new'))
                .to.equal('<p>a</p><b title=\'1>new');
        });

        it('should treat a tag with no ">" at all the same way', function(){
            expect(strings('a <p class=x')).to.eql(['a', ' ', '<p class=x']);
            expect(strings('a </p class=x')).to.eql(['a', ' ', '</p class=x']);
        });
    });

    describe('8A.2 one tag state machine', function(){
        it('should read "=" at the start of an attribute name as part of the name (B2-2)', function(){
            expect(strings('<p ="x>old text</p><p>y">z</p>'))
                .to.eql(['<p ="x>', 'old', ' ', 'text', '</p>', '<p>', 'y"', '>', 'z', '</p>']);
            expect(strings('<p a="1" ="x>t</p>')).to.eql(['<p a="1" ="x>', 't', '</p>']);
            expect(strings('<p / ="x>t</p>')).to.eql(['<p / ="x>', 't', '</p>']);
        });

        it('should show a text change after such an attribute (B2-2)', function(){
            var output = diff('<p ="x>old text</p><p>y">z</p>', '<p ="x>new text</p><p>y">z</p>');

            expect(output).to.equal('<p ="x>' + del(1, 'old') + ins(1, 'new') +
                ' text</p><p>y">z</p>');
        });

        it('should read attributes the same way for keys', function(){
            expect(key('<a ="x" href="y">t</a>')).to.equal(key('<a href="y">t</a>'));
            expect(key('<a href=/x/>t</a>')).to.not.equal(key('<a href=/x/>u</a>'));
            expect(key('<img src=a/>')).to.equal(key('<img src="a/">'));
            expect(key('<img src=a/>')).to.not.equal(key('<img src="a">'));
        });

        it('should not treat a "/" ending an unquoted value as self-closing (A2-1)', function(){
            var output = diff('<div data-url=/a/>A</div>', '<p>A</p>');

            expect(output).to.equal(
                '<div data-url=/a/ data-diff-node="del" data-operation-index="0">' + del(0, 'A') +
                '</div><p data-diff-node="ins" data-operation-index="0">' + ins(0, 'A') + '</p>');
            expect(nestingErrors(output)).to.eql([]);
        });

        it('should not end a self-closing check at a "/" in an atomic start tag', function(){
            expect(strings('<x-y data=/a/>t</x-y> z', 'x-y')).to.eql(['<x-y data=/a/>t</x-y>', ' ', 'z']);
            expect(strings('<x-y><x-y data=/a/>t</x-y></x-y> z', 'x-y'))
                .to.eql(['<x-y><x-y data=/a/>t</x-y></x-y>', ' ', 'z']);
        });

        it('should still treat "/>" after a name, quoted value or whitespace as self-closing', function(){
            expect(strings('<svg/> a')).to.eql(['<svg/>', ' ', 'a']);
            expect(strings('<svg a="1"/> a')).to.eql(['<svg a="1"/>', ' ', 'a']);
            expect(strings('<svg a /> a')).to.eql(['<svg a />', ' ', 'a']);
            expect(strings('<svg a=1 /> a')).to.eql(['<svg a=1 />', ' ', 'a']);
        });

        it('should pair a start tag whose unquoted value ends in "/"', function(){
            expect(diff('<p>x</p>', '<p>x</p><div data-url=/a/>y</div>')).to.equal('<p>x</p>' +
                '<div data-url=/a/ data-diff-node="ins" data-operation-index="1">' + ins(1, 'y') +
                '</div>');
        });

        it('should end an end tag the same way', function(){
            expect(strings('<a href="x">t</a title=">"> z')).to.eql(['<a href="x">t</a title=">">', ' ', 'z']);
            expect(strings('<script>x</script foo="</script>"> z'))
                .to.eql(['<script>x</script foo="</script>">', ' ', 'z']);
        });
    });

    describe('8A.3 text joined across a removed comment keeps its bytes', function(){
        it('should keep the comment in the token string and join only the key', function(){
            var tokens = diff.htmlToTokens('a<!-- -->b c');

            expect(tokens.map(function(token){
                return token.string;
            })).to.eql(['a<!-- -->b', ' ', 'c']);
            expect(tokens[0].key).to.equal('ab');
        });

        it('should not form a character reference across a comment (A2-2)', function(){
            expect(diff('<p>&<!--x-->copy;</p>', '<p>&<!--x-->copy;!</p>'))
                .to.equal('<p>&<!--x-->copy;' + ins(1, '!') + '</p>');
            expect(key('&<!--x-->copy;')).to.not.equal(key('&copy;'));
            expect(key('&<!--x-->copy;')).to.equal(key('&amp;copy;'));
        });

        it('should key a word holding many comments in linear time', function(){
            this.timeout(60000);
            var html = new Array(50001).join('a<!---->');

            // Best of three, so that a busy machine does not fail the test; linear work takes
            // about 20 ms here.
            expect(timing.bestOfThree(function(){
                expect(diff.htmlToTokens(html)[0].key).to.equal(new Array(50001).join('a'));
            })).to.be.below(1000);
        });

        it('should drop a comment that ends a word', function(){
            expect(strings('a<!--x--> b')).to.eql(['a', ' ', 'b']);
            expect(strings('a<!--x-->')).to.eql(['a']);
        });
    });

    describe('8A.4 raw-text elements are always single tokens', function(){
        ['title', 'xmp', 'noscript', 'noembed', 'noframes', 'textarea', 'style', 'script',
            'iframe'].forEach(function(name){
            it('should not put markers inside <' + name + '> whatever the atomic list', function(){
                var before = '<' + name + '>Old name</' + name + '>';
                var after = '<' + name + '>New name</' + name + '>';

                expect(strings(before, 'svg')).to.eql([before]);
                // Since 8B.1 a deleted script or style is inert, since 9B.6 an iframe too.
                var deleted = name === 'style' || name === 'script' || name === 'iframe' ?
                    '<template data-diff-node="del" data-operation-index="0">' + before +
                    '</template>' : name === 'textarea' ?
                    // Phase 10 (A4-10): a deleted textarea is disabled.
                    del(0, before.replace('<textarea>', '<textarea disabled>')) : del(0, before);
                expect(diff(before, after, null, null, 'svg'))
                    .to.equal(deleted + ins(0, after));
            });
        });

        it('should run <plaintext> to the end of input', function(){
            expect(strings('a <plaintext>b </p> c')).to.eql(['a', ' ', '<plaintext>b </p> c']);
        });

        it('should run an unclosed raw-text element to the end of input', function(){
            expect(strings('a <script>one two')).to.eql(['a', ' ', '<script>one two']);
            expect(strings('a <title>one </p> two')).to.eql(['a', ' ', '<title>one </p> two']);
        });

        it('should end a raw-text element at an end tag followed by "/" or attributes', function(){
            expect(strings('<title>a</title/> b')).to.eql(['<title>a</title/>', ' ', 'b']);
            expect(strings('<title>a</titlex></title> b')).to.eql(['<title>a</titlex></title>', ' ', 'b']);
        });

        it('should skip a raw-text child when scanning an atomic element (B2-6)', function(){
            var before = '<a href=x><script>s="</a>"; old()</script></a> z';
            var after = '<a href=x><script>s="</a>"; new()</script></a> z';

            expect(strings(before)).to.eql(['<a href=x><script>s="</a>"; old()</script></a>', ' ', 'z']);
            // Since 8B.1 a deleted link holding a script is inert; since 9B.6 only the script
            // is, and the link still shows.
            expect(diff(before, after)).to.equal(
                del(0, '<a href=x><template data-diff-node="del" data-operation-index="0">' +
                '<script>s="</a>"; old()</script></template></a>') +
                ins(0, '<a href=x><script>s="</a>"; new()</script></a>') + ' z');
            expect(strings('<a href=x><textarea></a> old</textarea></a> z'))
                .to.eql(['<a href=x><textarea></a> old</textarea></a>', ' ', 'z']);
        });

        it('should skip a title inside an atomic head (A2-3)', function(){
            var before = '<head><title>x</head> A</title></head><p>p</p>';
            var after = '<head><title>x</head> B</title></head><p>p</p>';

            expect(strings(before)).to.eql(['<head><title>x</head> A</title></head>', '<p>', 'p', '</p>']);
            // Since 8B.1 a changed head is the new head, marked changed.
            expect(diff(before, after)).to.equal(
                '<head data-diff-node="changed" data-operation-index="0">' +
                '<title>x</head> B</title></head><p>p</p>');
        });

        it('should not treat svg children as raw text', function(){
            expect(strings('<svg><title>a <tspan>c</tspan></title></svg>', 'a')).to.eql(['<svg>',
                '<title>', 'a', ' ', '<tspan>', 'c', '</tspan>', '</title>', '</svg>']);
        });
    });

    describe('8A.5 unterminated comments and CDATA', function(){
        it('should run an unterminated comment to the end of input and remove it', function(){
            expect(strings('x <!-- a b')).to.eql(['x', ' ']);
            expect(strings('x<!-- a b')).to.eql(['x']);
        });

        it('should not hide a deletion behind an unterminated comment (B2-5)', function(){
            var output = diff('<p>keep</p><p>removed para</p>', '<p>keep <!-- x</p>');

            expect(output).to.not.contain('<!--');
            expect(output).to.match(/<p data-diff-node="del" data-operation-index="\d+">/);
            expect(output).to.match(/<del data-operation-index="\d+">removed para<\/del><\/p>/);
        });

        it('should read <![CDATA[ outside foreign content as a bogus comment', function(){
            expect(strings('<![CDATA[ a > b ]]> c'))
                .to.eql(['<![CDATA[ a >', ' ', 'b', ' ', ']]', '>', ' ', 'c']);
            expect(strings('a <![CDATA[ b')).to.eql(['a', ' ', '<![CDATA[ b']);
            expect(diff.htmlToTokens('a <![CDATA[ b')[2].unterminated).to.equal(true);
        });

        it('should read a CDATA section in svg content (B2-5)', function(){
            expect(strings('<svg><![CDATA[ a > b ]]></svg>', 'a'))
                .to.eql(['<svg>', '<![CDATA[ a > b ]]>', '</svg>']);
            // 9B.2: the svg ends before the unterminated last token (an implied end, '').
            expect(strings('<svg><![CDATA[ a > b', 'a')).to.eql(['<svg>', '',
                '<![CDATA[ a > b']);
            expect(strings('<svg><![CDATA[ </svg> ]]></svg> x'))
                .to.eql(['<svg><![CDATA[ </svg> ]]></svg>', ' ', 'x']);
        });

        it('should end a bogus comment in an atomic element at its first ">"', function(){
            expect(strings('<a href=x><!x </a> y</a> z')).to.eql(['<a href=x><!x </a> y</a>', ' ', 'z']);
        });

        it('should read "</" at the end of input as text', function(){
            expect(strings('a </')).to.eql(['a', ' ', '</']);
            expect(diff.htmlToTokens('a </')[2].unterminated).to.equal(undefined);
        });
    });

    describe('8A.6 ASCII-only case folding', function(){
        it('should not fold non-ASCII letters in tag names (A2-10)', function(){
            expect(diff('<x-Å>a</x-Å>', '<x-å>a</x-å>')).to.equal(
                '<x-Å data-diff-node="del" data-operation-index="0">' + del(0, 'a') + '</x-Å>' +
                '<x-å data-diff-node="ins" data-operation-index="0">' + ins(0, 'a') + '</x-å>');
            expect(key('<x-Å>')).to.not.equal(key('<x-å>'));
        });

        it('should still fold ASCII letters in names, keys and pairing', function(){
            expect(key('<P>')).to.equal(key('<p>'));
            expect(key('<IMG SRC="a">')).to.equal(key('<img src="a">'));
            expect(diff('<p>x</p>', '<p>x</p><DIV>y</div>')).to.equal('<p>x</p>' +
                '<DIV data-diff-node="ins" data-operation-index="1">' + ins(1, 'y') + '</div>');
            expect(strings('<SCRIPT>a</Script> b')).to.eql(['<SCRIPT>a</Script>', ' ', 'b']);
        });

        it('should fold only ASCII letters in attribute names and keys', function(){
            expect(key('<a hreF="x">t</a>')).to.equal(key('<a href="x">t</a>'));
            // U+212A KELVIN SIGN lower-cases to "k" in Unicode, but is not an ASCII letter.
            expect(key('<a\u212A>')).to.not.equal(key('<ak>'));
            // 9B.2: the unclosed a\u212A element ends at the end of the input ('').
            expect(strings('<a\u212A>x</ak> y', 'ak')).to.eql(['<a\u212A>', 'x', '</ak>', ' ', 'y',
                '']);
        });
    });

    describe('8A.7 character references are decoded as HTML does', function(){
        it('should treat a named reference and its character as equal text (A2-11)', function(){
            expect(key('&copy;')).to.equal(key('©'));
            expect(diff('<p>a &copy; b</p>', '<p>a © b</p>')).to.equal('<p>a © b</p>');
            expect(key('<a>&copy;</a>')).to.equal(key('<a>©</a>'));
            expect(key('&mdash;')).to.equal(key('—'));
        });

        it('should decode legacy references without ";" in text', function(){
            expect(key('&copy')).to.equal(key('©'));
            expect(key('&ampx')).to.equal(key('&amp;x'));
        });

        it('should remap numeric references 0x80-0x9F as HTML does (A2-11)', function(){
            expect(key('<a href="&#128;">t</a>')).to.equal(key('<a href="€">t</a>'));
            expect(key('<a href="&#128;">t</a>')).to.not.equal(key('<a href="\u0080">t</a>'));
            expect(key('&#x80;')).to.equal(key('€'));
        });

        it('should use the attribute rules in attribute values', function(){
            expect(key('<a href="&ampx">t</a>')).to.not.equal(key('<a href="&x">t</a>'));
            expect(key('<a href="&amp;x">t</a>')).to.equal(key('<a href="&x">t</a>'));
            expect(key('<img src="a&copy=1">')).to.not.equal(key('<img src="a©=1">'));
        });

        it('should keep markup-like text distinct from markup', function(){
            expect(key('&lt;')).to.not.equal(key('<p>'));
            expect(key('&lt;')).to.equal(key('<'));
            expect(tokenKeys('&lt;p&gt;')).to.not.eql(tokenKeys('<p>'));
        });

        it('should keep the after document\'s spelling of equal text', function(){
            expect(diff('a &amp; b c', 'a & b d')).to.equal('a & b ' + del(1, 'c') + ins(1, 'd'));
        });
    });

    describe('loading', function(){
        var fs = require('fs');
        var path = require('path');
        var vm = require('vm');
        var source = fs.readFileSync(path.join(__dirname, '../js/htmldiff.js'), 'utf8');
        var entities = require('entities');

        it('should load in a plain script when the global "entities" is present', function(){
            var context = vm.createContext({entities: entities});

            vm.runInContext(source, context);
            expect(context.htmldiff('a &copy;', 'a ©')).to.equal('a ©');
        });

        it('should throw a clear error in a plain script without "entities"', function(){
            // The error comes from the context's own Error, so match its message, not its class.
            expect(function(){
                vm.runInContext(source, vm.createContext({}));
            }).to.throw(/needs the "entities" package/);
        });

        it('should ask an AMD loader for "entities"', function(){
            var defined = null;
            function define(dependencies, factory){
                defined = {dependencies: dependencies, module: factory(entities)};
            }
            define.amd = {};
            vm.runInContext(source, vm.createContext({define: define}));

            expect(defined.dependencies).to.eql(['entities']);
            expect(defined.module('a', 'b')).to.equal(del(0, 'a') + ins(0, 'b'));
        });

        it('should not take a global "define" without "define.amd" for an AMD loader', function(){
            var context = vm.createContext({define: function(){
                throw new Error('not an AMD loader');
            }, entities: entities});

            vm.runInContext(source, context);
            expect(typeof context.htmldiff).to.equal('function');
        });
    });

    describe('properly nested adversarial pairs keep their structure', function(){
        var pairs = [
            ['<div data-url=/a/>A</div>', '<p>A</p>'],
            ['<p>&<!--x-->copy;</p>', '<p>&<!--x-->copy;!</p>'],
            ['<p><a href=x><script>s="</a>"; old()</script></a> z</p>',
                '<p><a href=x><script>s="</a>"; new()</script></a> z</p>'],
            ['<p><title>Old name</title> x</p>', '<p><title>New name</title> y</p>'],
            ['<x-Å>a</x-Å>', '<x-å>a</x-å>'],
            ['<P>x</p>', '<div>x</DIV>'],
            ['<p>&copy; a</p>', '<p>© b</p>'],
            ['<p><svg><![CDATA[ a > </svg> ]]></svg> x</p>', '<p><svg><![CDATA[ b ]]></svg> x</p>'],
            ['<p a="1" ="x>t u</p>', '<p a="1" ="x>t v</p>'],
            ['<ul><li data-x=/y/>a</li></ul>', '<ul><li data-x=/y/>b</li><li>c</li></ul>']
        ];

        pairs.forEach(function(pair, index){
            it('should hold for adversarial pair ' + index + ' in both directions', function(){
                expect(nestingErrors(pair[0])).to.eql([]);
                expect(nestingErrors(pair[1])).to.eql([]);
                expectBothSidesRebuilt(pair[0], pair[1], null);
                expectBothSidesRebuilt(pair[1], pair[0], null);
            });
        });
    });
});
