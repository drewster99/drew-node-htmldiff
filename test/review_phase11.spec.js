// Phase 11 of docs/plans/2026-12-11-review-fixes.md: fixes from the fifth review (Review 5).
// Every library case is also checked with a real HTML5 parser (test/helpers/dom.js), both
// directions: markers are elements, the parsed output projected to each side is the parsed input
// of that side, and a document keeps the after document's head and body.
var parse5 = require('parse5');
var diff = require('../js/htmldiff');
var dom = require('./helpers/dom');
var timing = require('./helpers/timing');

var expectDomProjections = dom.expectDomProjections;

/** Both directions through the parse5 checks; returns the forward output. */
function expectBothDirections(before, after, options){
    var output = expectDomProjections(before, after, options);
    expectDomProjections(after, before, options);
    return output;
}

/** The child elements of a parsed document's head and body, by name. */
function headAndBody(html){
    var root = parse5.parse(html).childNodes.filter(function(node){
        return node.nodeName === 'html';
    })[0];
    function names(name){
        var element = root.childNodes.filter(function(node){
            return node.nodeName === name;
        })[0];
        return element.childNodes.filter(function(node){
            return node.tagName;
        }).map(function(node){
            return node.tagName;
        });
    }
    return {head: names('head'), body: names('body')};
}

/** The text of a parsed document's body, template content excluded. */
function bodyText(html){
    var root = parse5.parse(html).childNodes.filter(function(node){
        return node.nodeName === 'html';
    })[0];
    var body = root.childNodes.filter(function(node){
        return node.nodeName === 'body';
    })[0];
    function text(node){
        if (node.nodeName === '#text'){
            return node.value;
        }
        return (node.childNodes || []).map(text).join('');
    }
    return text(body);
}

// Without the head element's tags, as HTML5 documents often are; a custom atomic list leaves an
// explicit head as tags too.
var NO_HEAD_ATOMIC_TAGS = 'iframe,object,math,svg,script,video,select,textarea';

describe('Phase 11 (Review 5)', function(){
    describe('11.1 a template in the head is head content through its end tag', function(){
        var deletedTemplateBefore = '<!doctype html><title>A</title><template><b>x</b></template>' +
            '<link rel=stylesheet href=s.css><script src=app.js></script><p>y</p>';
        var deletedTemplateAfter = '<!doctype html><title>A</title>' +
            '<link rel=stylesheet href=s.css><script src=app.js></script><p>y</p>';

        it('should keep the link and script live in the head when a head template is deleted',
            function(){
                var output = expectBothDirections(deletedTemplateBefore, deletedTemplateAfter);
                var parsed = headAndBody(output);
                expect(parsed.head).to.include('link');
                expect(parsed.head).to.include('script');
                expect(output).to.match(/<\/template><link rel=stylesheet href=s\.css>/);
            });

        it('should keep them live with an explicit head that is not atomic', function(){
            var before = '<!doctype html><html><head><title>A</title><template><b>x</b>' +
                '</template><link rel=stylesheet href=s.css></head><body><p>y</p></body></html>';
            var after = '<!doctype html><html><head><title>A</title>' +
                '<link rel=stylesheet href=s.css></head><body><p>y</p></body></html>';
            var options = {atomicTags: NO_HEAD_ATOMIC_TAGS};
            var output = expectBothDirections(before, after, options);
            expect(headAndBody(output).head).to.include('link');
        });

        it('should show a deleted body paragraph when a template is inserted last in the head',
            function(){
                var before = '<!doctype html><title>A</title><p>Old clause.</p><p>y</p>';
                var after = '<!doctype html><title>A</title><template><b>t</b></template>' +
                    '<p>y</p>';
                var output = expectBothDirections(before, after);
                expect(bodyText(output)).to.contain('Old clause.');
                expect(output).to.match(/<\/template><p[^>]*><del[^>]*>Old clause\.<\/del>/);
            });

        it('should keep head content after a template whose content has implied end tags',
            function(){
                var before = '<!doctype html><title>A</title><template><p>a<p>b</template>' +
                    '<meta charset=utf-8><p>y</p>';
                var after = '<!doctype html><title>A</title><meta charset=utf-8><p>z</p>';
                var output = expectBothDirections(before, after);
                expect(headAndBody(output).head).to.include('meta');
            });

        it('should not split a head template the input leaves open', function(){
            var before = '<!doctype html><title>A</title><template><b>x</b>';
            var after = '<!doctype html><title>A</title><p>y</p>';
            var output = expectBothDirections(before, after);
            expect(bodyText(output)).to.contain('y');
        });

        it('should keep the head phase after a head template ends (pins inserted head content)',
            function(){
                var before = '<!doctype html><title>A</title><template><b>x</b></template>' +
                    '<p>y</p>';
                var after = '<!doctype html><title>A</title><template><b>x</b></template>' +
                    '<link rel=stylesheet href=n.css><p>y</p>';
                var output = expectBothDirections(before, after);
                expect(headAndBody(output).head).to.include('link');
            });

        it('should ignore html, head and body start tags inside a head template', function(){
            var before = '<!doctype html><title>A</title><template><body class=x><b>x</b>' +
                '<head></template><link rel=stylesheet href=s.css><p>y</p>';
            var after = '<!doctype html><title>A</title><link rel=stylesheet href=s.css><p>y</p>';
            var output = expectBothDirections(before, after);
            expect(headAndBody(output).head).to.include('link');
        });

        it('should read a table in a head template as template content', function(){
            var before = '<!doctype html><title>A</title><template><table><tr><td>1</td></tr>' +
                '</table></template><style>p{}</style><p>y</p>';
            var after = '<!doctype html><title>A</title><style>p{}</style><p>z</p>';
            var output = expectBothDirections(before, after);
            expect(headAndBody(output).head).to.include('style');
        });

        it('should mark the head template\'s tokens, end tag included, as head content', function(){
            // A diff of the template's content alone stays inside the template.
            var before = '<!doctype html><title>A</title><template><b>x</b></template><p>y</p>';
            var after = '<!doctype html><title>A</title><template><b>z</b></template><p>y</p>';
            var output = expectBothDirections(before, after);
            expect(output).to.match(/<template><b>.*<\/b><\/template><p>y<\/p>$/);
        });
    });

    describe('11.2 renaming the attributes of a deleted start tag is linear', function(){
        // Quadrupling n (two doublings): linear work grows about 4 times, the quadratic
        // renaming about 16 times.
        [['id', 'id=1 '], ['an event handler', 'onx=1 '], ['disabled on an input', 'disabled ']]
            .forEach(function(shape){
                it('should rename many ' + shape[0] + ' attributes in linear time', function(){
                    this.timeout(120000);
                    var tag = shape[0] === 'disabled on an input' ? 'input' : 'img';
                    timing.expectGrowthBelow(function(n){
                        var before = '<p>k</p><' + tag + ' ' + shape[1].repeat(n) + '>';
                        return function(){
                            diff(before, '<p>k</p>');
                        };
                    }, 5000, 4, 8);
                });
            });

        it('should rename every renamed attribute and keep the others', function(){
            var output = diff('<p>k</p><input id=a onclick=f() name=n disabled value=v>',
                '<p>k</p>');
            expect(output).to.contain('<input data-diff-deleted-id=a ' +
                'data-diff-deleted-onclick=f() name=n data-diff-deleted-disabled value=v disabled>');
        });

        it('should rename the selection attributes of a deleted source', function(){
            var output = diff('<p>k</p><video><source src=a.mp4 type=video/mp4 media=x></video>',
                '<p>k</p>', null, null, 'iframe,object,math,svg,script,select,textarea');
            expect(output).to.contain('<source data-diff-deleted-src=a.mp4 ' +
                'data-diff-deleted-type=video/mp4 data-diff-deleted-media=x ');
        });

        it('should add disabled before the slash of a self-closing control', function(){
            var output = diff('<p>k</p><input id=a />', '<p>k</p>');
            expect(output).to.contain('<input data-diff-deleted-id=a  disabled/>');
        });
    });
});
