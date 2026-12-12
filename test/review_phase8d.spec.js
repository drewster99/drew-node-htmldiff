// Regression tests for Phase 8D of docs/plans/2026-12-11-review-fixes.md: API, command line
// interface and documentation, after the second review. Inputs must be strings; atomicTags
// accepts HTML custom element names and '' (the default list, as 0.9.4); invalid options throw
// the exported InvalidOptionError and reserved attributes the exported ReservedAttributeError;
// the CLI writes exact bytes, checks every write, writes through the descriptor whose identity it
// checked, and sends diagnostics to stderr; the README's examples are the library's output.
var childProcess = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var CLI = path.join(ROOT, 'htmldiff-cli.js');
var CLI_SOURCE = path.join(ROOT, 'htmldiff-cli.ts');
var LIBRARY = path.join(ROOT, 'js', 'htmldiff.js');
var README = path.join(ROOT, 'README.md');

/** A stack trace line, as Node prints for an uncaught exception. */
var STACK_LINE = /^\s+at /m;

describe('Review fixes, Phase 8D: API, command line interface, packaging, docs', function(){
    var diff = require('../js/htmldiff');

    function strings(html, atomicTags){
        return diff.htmlToTokens(html, atomicTags).map(function(token){
            return token.string;
        });
    }

    /**
     * The exception a function throws, or null.
     */
    function thrownBy(fn){
        try {
            fn();
        } catch (error){
            return error;
        }
        return null;
    }

    describe('8D.1 before and after must be strings (B2-8)', function(){
        var nonStrings = [123, null, undefined, {}, ['a'], true, new String('a')];

        it('should throw a TypeError naming the argument for a non-string before', function(){
            nonStrings.forEach(function(value){
                var error = thrownBy(function(){ diff(value, 'a'); });

                expect(error, String(value)).to.be.an.instanceof(TypeError);
                expect(error.message).to.match(/before must be a string/);
            });
        });

        it('should throw a TypeError naming the argument for a non-string after', function(){
            nonStrings.forEach(function(value){
                var error = thrownBy(function(){ diff('a', value); });

                expect(error, String(value)).to.be.an.instanceof(TypeError);
                expect(error.message).to.match(/after must be a string/);
            });
        });

        it('should reject equal non-strings, which the identical-input shortcut returned', function(){
            expect(function(){ diff(null, null); }).to.throw(TypeError, /before must be a string/);
            expect(function(){ diff(7, 7); }).to.throw(TypeError, /before must be a string/);
        });

        it('should not report a non-string input as an invalid option or reserved attribute',
            function(){
                var error = thrownBy(function(){ diff(42, '<p data-diff-node=x>a</p>'); });

                expect(error).to.be.an.instanceof(TypeError);
                expect(error.message).to.match(/before must be a string/);
                expect(error).not.to.be.an.instanceof(diff.InvalidOptionError);
                expect(error).not.to.be.an.instanceof(diff.ReservedAttributeError);
            });

        it('should still validate the options first, whatever the inputs', function(){
            expect(function(){ diff(42, 'a', 42); }).to.throw(diff.InvalidOptionError, /className/);
        });

        it('should throw a TypeError from htmlToTokens for a non-string document', function(){
            [42, null, undefined, {}].forEach(function(value){
                expect(function(){ diff.htmlToTokens(value); })
                    .to.throw(TypeError, /html must be a string/);
            });
        });
    });

    describe('8D.2 atomicTags accepts HTML custom element names (B2-11)', function(){
        it('should accept underscores, dots and digits after the first letter', function(){
            expect(strings('<my_widget>one two</my_widget>', 'my_widget'))
                .to.eql(['<my_widget>one two</my_widget>']);
            expect(strings('<x.y>one two</x.y>', 'x.y')).to.eql(['<x.y>one two</x.y>']);
            expect(strings('<h1>one two</h1>', 'h1')).to.eql(['<h1>one two</h1>']);
        });

        it('should accept the non-ASCII characters of PCENChar', function(){
            ['x-\u00e9', 'math-\u03b1', 'a\u00b7b', 'x-\u{1F600}', 'x\u200cy', 'x-\u3042']
                .forEach(function(name){
                    var html = '<' + name + '>one two</' + name + '>';

                    expect(strings(html, name), name).to.eql([html]);
                });
        });

        it('should still match exactly: x.note does not match x-note', function(){
            expect(strings('<x-note>one two</x-note>', 'x.note').length).to.equal(5);
        });

        it('should fold ASCII case only', function(){
            expect(strings('<x-note>one two</x-note>', 'X-NOTE')).to.eql(['<x-note>one two</x-note>']);
            expect(strings('<x-\u00e9>one two</x-\u00e9>', 'x-\u00c9').length).to.equal(5);
        });

        it('should treat the empty string as the default list, as 0.9.4 did', function(){
            var html = '<p><a href="x">two words</a><textarea>a b</textarea></p>';

            expect(diff.htmlToTokens(html, '')).to.eql(diff.htmlToTokens(html));
            expect(diff('<p><a href="x">one two</a></p>', '<p><a href="x">one three</a></p>',
                null, null, '')).to.equal(diff('<p><a href="x">one two</a></p>',
                '<p><a href="x">one three</a></p>'));
        });

        it('should still reject names that are not element names', function(){
            ['a(', '.', '(a|aa)+', 'a*', 'a,', ',a', 'a,,b', ' ', '1a', '-a', '_a', 'a b', 'a<',
                'a>', 'a/b', 'a=b', 'a"', 'a\'', 'a\u0000', 'a\u00d7', 'a\u00f7', 'a\u037e',
                'a\ud800', '\u00e9a', 'a\u2027'].forEach(function(atomicTags){
                var error = thrownBy(function(){ diff('a', 'b', null, null, atomicTags); });

                expect(error, JSON.stringify(atomicTags)).to.be.an.instanceof(diff.InvalidOptionError);
                expect(error.message).to.match(/atomicTags/);
            });
        });
    });

    describe('8D.4 error classes (B2-9)', function(){
        it('should export InvalidOptionError, a TypeError subclass with its own name', function(){
            var error = new diff.InvalidOptionError('m');

            expect(error).to.be.an.instanceof(TypeError);
            expect(error).to.be.an.instanceof(Error);
            expect(error.name).to.equal('InvalidOptionError');
            expect(error.message).to.equal('m');
            expect(String(error)).to.equal('InvalidOptionError: m');
            expect(error.stack).to.be.a('string');
        });

        it('should export ReservedAttributeError, a TypeError subclass with its own name',
            function(){
                var error = new diff.ReservedAttributeError('m');

                expect(error).to.be.an.instanceof(TypeError);
                expect(error).not.to.be.an.instanceof(diff.InvalidOptionError);
                expect(error.name).to.equal('ReservedAttributeError');
            });

        it('should throw InvalidOptionError for every invalid option of every entry point',
            function(){
                var tokens = diff.htmlToTokens('a');
                var ops = diff._internal.calculateOperations(tokens, tokens);
                [
                    function(){ diff('a', 'b', 42); },
                    function(){ diff('a', 'b', null, 'x y'); },
                    function(){ diff('a', 'b', null, null, 'a('); },
                    function(){ diff('a', 'b', null, null, 42); },
                    function(){ diff.htmlToTokens('a', 'a('); },
                    function(){ diff._internal.renderOperations(tokens, tokens, ops, 'x y'); },
                    function(){ diff._internal.renderOperations(tokens, tokens, ops, null, 42); },
                    function(){ diff._internal.renderOperations(tokens, tokens, ops, null, null, '.'); }
                ].forEach(function(fn, index){
                    expect(thrownBy(fn), String(index)).to.be.an.instanceof(diff.InvalidOptionError);
                });
            });

        it('should throw ReservedAttributeError for a reserved attribute', function(){
            var error = thrownBy(function(){ diff('<p data-diff-node=x>a</p>', 'b'); });
            var tokens = diff.htmlToTokens('<p data-operation-index=1>a</p>');
            var renderError = thrownBy(function(){
                diff._internal.renderOperations(tokens, tokens, diff._internal.calculateOperations(tokens, tokens));
            });

            expect(error).to.be.an.instanceof(diff.ReservedAttributeError);
            expect(error).not.to.be.an.instanceof(diff.InvalidOptionError);
            expect(error.message).to.match(/data-diff-node/);
            expect(renderError).to.be.an.instanceof(diff.ReservedAttributeError);
        });
    });

    describe('8D.4 command line interface (A2-13, A2-14, B2-9, B2-14)', function(){
        var dir;

        function file(name){
            return path.join(dir, name);
        }

        /**
         * Runs the CLI in the temporary directory.
         * @param {Array.<string>} args The command line arguments.
         * @param {Object} options (Optional) Extra spawnSync options; `nodeArgs` are given to node
         *    before the CLI path.
         */
        function runCLI(args, options){
            options = options || {};
            var result = childProcess.spawnSync(process.execPath,
                (options.nodeArgs || []).concat([CLI]).concat(args), {
                    cwd: dir,
                    encoding: 'utf-8',
                    stdio: options.stdio,
                    maxBuffer: 64 * 1024 * 1024
                });
            if (result.error){
                throw result.error;
            }
            return {status: result.status, stdout: result.stdout, stderr: result.stderr};
        }

        before(function(){
            if (!fs.existsSync(CLI) || fs.statSync(CLI).mtimeMs < fs.statSync(CLI_SOURCE).mtimeMs){
                throw new Error('htmldiff-cli.js is missing or older than htmldiff-cli.ts; ' +
                    'run `npm run build`');
            }
        });

        beforeEach(function(){
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htmldiff-cli-8d-'));
            fs.writeFileSync(file('before.html'), '<p>a</p>');
            fs.writeFileSync(file('after.html'), '<p>a b</p>');
        });

        afterEach(function(){
            fs.readdirSync(dir).forEach(function(name){
                var target = file(name);
                if (fs.lstatSync(target).isDirectory()){
                    fs.chmodSync(target, 0o755);
                    fs.rmdirSync(target);
                } else {
                    fs.unlinkSync(target);
                }
            });
            fs.rmdirSync(dir);
        });

        describe('stdout', function(){
            it('should write exactly the diff, without an added newline', function(){
                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status).to.equal(0);
                expect(result.stderr).to.equal('');
                expect(result.stdout).to.equal('<p>a<ins data-operation-index="1"> b</ins></p>');
            });

            it('should write nothing for two empty documents', function(){
                fs.writeFileSync(file('before.html'), '');
                fs.writeFileSync(file('after.html'), '');

                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status).to.equal(0);
                expect(result.stdout).to.equal('');
            });

            it('should keep the bytes of a large output', function(){
                var big = '<p>' + 'word '.repeat(300000) + '</p>';
                fs.writeFileSync(file('before.html'), big);
                fs.writeFileSync(file('after.html'), big);

                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status).to.equal(0);
                expect(result.stdout.length).to.equal(big.length);
                expect(result.stdout === big).to.equal(true);
            });

            it('should fail with a message when stdout cannot be written (read-only)', function(){
                fs.writeFileSync(file('stdout.txt'), '');
                var readOnly = fs.openSync(file('stdout.txt'), 'r');
                var result;
                try {
                    result = runCLI(['before.html', 'after.html', '-'],
                        {stdio: ['ignore', readOnly, 'pipe']});
                } finally {
                    fs.closeSync(readOnly);
                }

                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: Couldn't write to stdout: /);
                expect(result.stderr).to.not.match(STACK_LINE);
            });

            it('should fail with a message when the reader of stdout has gone (EPIPE)', function(){
                if (process.platform === 'win32'){
                    this.skip();
                }
                // Larger than any pipe buffer, so the CLI is still writing when head exits.
                var big = '<p>' + 'word '.repeat(400000) + '</p>';
                fs.writeFileSync(file('before.html'), big);
                fs.writeFileSync(file('after.html'), big);
                childProcess.execFileSync('/bin/sh', ['-c',
                    '( "$0" "$1" before.html after.html - 2>err.txt; echo $? >status.txt ) | ' +
                    'head -c 1 >/dev/null', process.execPath, CLI], {cwd: dir, stdio: 'ignore'});

                expect(fs.readFileSync(file('status.txt'), 'utf-8')).to.equal('1\n');
                var stderr = fs.readFileSync(file('err.txt'), 'utf-8');
                expect(stderr).to.match(/^htmldiff: Couldn't write to stdout: .*EPIPE/);
                expect(stderr).to.not.match(STACK_LINE);
            });
        });

        describe('diagnostics and exit codes', function(){
            it('should print usage to stderr and exit 1 without arguments', function(){
                var result = runCLI([]);

                expect(result.status).to.equal(1);
                expect(result.stdout).to.equal('');
                expect(result.stderr).to.contain('Usage: htmldiff beforeFile afterFile');
            });

            it('should print usage to stdout and exit 0 for --help and -h', function(){
                ['--help', '-h'].forEach(function(flag){
                    var result = runCLI([flag]);

                    expect(result.status, flag).to.equal(0);
                    expect(result.stderr, flag).to.equal('');
                    expect(result.stdout, flag).to.contain('Usage: htmldiff beforeFile afterFile');
                    expect(result.stdout, flag).to.contain('--help');
                });
            });

            it('should name an option without its value on stderr', function(){
                var result = runCLI(['before.html', 'after.html', '-', '-t']);

                expect(result.status).to.equal(1);
                expect(result.stdout).to.equal('');
                expect(result.stderr).to.match(/^htmldiff: Option -t needs a value/);
            });

            it('should name an unknown option on stderr', function(){
                var result = runCLI(['before.html', 'after.html', '-', '-x', 'y']);

                expect(result.status).to.equal(1);
                expect(result.stdout).to.equal('');
                expect(result.stderr).to.match(/^htmldiff: Unknown option -x/);
            });

            it('should report missing file arguments on stderr', function(){
                var result = runCLI(['before.html', 'after.html']);

                expect(result.status).to.equal(1);
                expect(result.stdout).to.equal('');
                expect(result.stderr).to.match(/^htmldiff: Expected beforeFile, afterFile and diffedFile/);
            });

            it('should report a reserved attribute in an input as an input error', function(){
                fs.writeFileSync(file('before.html'), '<p data-diff-node="ins">a</p>');

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: .*data-diff-node/);
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(fs.existsSync(file('out.html'))).to.equal(false);
            });

            it('should show the stack of a TypeError that is not an option or input error',
                function(){
                    // A stand-in for a defect in the library: the module throws a plain TypeError.
                    fs.writeFileSync(file('defect.js'),
                        'var library = require(' + JSON.stringify(LIBRARY) + ');\n' +
                        'function broken(){ throw new TypeError("internal defect"); }\n' +
                        'Object.keys(library).forEach(function(k){ broken[k] = library[k]; });\n' +
                        'require.cache[' + JSON.stringify(LIBRARY) + '].exports = broken;\n');

                    var result = runCLI(['before.html', 'after.html', '-'],
                        {nodeArgs: ['--require', file('defect.js')]});

                    expect(result.status).to.not.equal(0);
                    expect(result.stderr).to.contain('internal defect');
                    expect(result.stderr).to.match(STACK_LINE);
                    expect(result.stdout).to.equal('');
                });
        });

        describe('output file', function(){
            it('should replace a longer existing output completely', function(){
                fs.writeFileSync(file('out.html'), 'x'.repeat(10000));

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(fs.readFileSync(file('out.html'), 'utf-8'))
                    .to.equal('<p>a<ins data-operation-index="1"> b</ins></p>');
            });

            it('should refuse an output that becomes an input after any check (race)', function(){
                // Between whatever the CLI checks and the moment it opens the output, the output
                // path is replaced by a hard link to the before file. Only a check of the opened
                // descriptor can notice; the before file must be left intact.
                // Phase 9D.1: only an existing output is opened (a missing one is created by
                // renaming a temporary file, which cannot write onto an input; the swap at the
                // rename is tested in review_phase9d.spec.js).
                fs.writeFileSync(file('out.html'), 'previous output');
                fs.writeFileSync(file('swap.js'),
                    'var fs = require("fs"); var path = require("path");\n' +
                    'var out = path.resolve("out.html"); var original = fs.openSync;\n' +
                    'fs.openSync = function(target, flags){\n' +
                    '    var reading = flags === undefined || flags === "r" || flags === 0;\n' +
                    '    if (!reading && path.resolve(String(target)) === out){\n' +
                    '        try { fs.unlinkSync(out); } catch (e) {}\n' +
                    '        fs.linkSync(path.resolve("before.html"), out);\n' +
                    '    }\n' +
                    '    return original.apply(fs, arguments);\n' +
                    '};\n');

                var result = runCLI(['before.html', 'after.html', 'out.html'],
                    {nodeArgs: ['--require', file('swap.js')]});

                expect(result.status).to.equal(1);
                expect(result.stderr).to.contain('is an input file');
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(fs.readFileSync(file('before.html'), 'utf-8')).to.equal('<p>a</p>');
            });

            it('should report a directory as output with a message', function(){
                fs.mkdirSync(file('outdir'));

                var result = runCLI(['before.html', 'after.html', 'outdir']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: Couldn't write file "outdir": /);
                expect(result.stderr).to.not.match(STACK_LINE);
            });

            it('should report a read-only output with a message and leave it unchanged', function(){
                if (process.getuid && process.getuid() === 0){
                    this.skip();
                }
                fs.writeFileSync(file('out.html'), 'keep');
                fs.chmodSync(file('out.html'), 0o444);

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: Couldn't write file "out.html": /);
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(fs.readFileSync(file('out.html'), 'utf-8')).to.equal('keep');
            });

            it('should write to a device such as /dev/null', function(){
                if (!fs.existsSync('/dev/null')){
                    this.skip();
                }
                var result = runCLI(['before.html', 'after.html', '/dev/null']);

                expect(result.status).to.equal(0);
                expect(result.stderr).to.equal('');
            });

            it('should report an unreadable input with a message', function(){
                fs.mkdirSync(file('indir'));

                var result = runCLI(['indir', 'after.html', '-']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: Couldn't read file "indir": /);
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(result.stdout).to.equal('');
            });
        });
    });

    describe('8D.5 packaging and documentation', function(){
        var packageJSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
        var readme = fs.readFileSync(README, 'utf-8');

        it('should ship the changelog the README links to', function(){
            expect(packageJSON.files).to.include('CHANGELOG.md');
            expect(fs.existsSync(path.join(ROOT, 'CHANGELOG.md'))).to.equal(true);
            expect(readme).to.contain('[`CHANGELOG.md`](CHANGELOG.md)');
        });

        it('should give the README example output byte for byte', function(){
            var call = /console\.log\(diff\('([^']*)', '([^']*)', '([^']*)'\)\);/.exec(readme);
            var result = /\nResult:\n\n```html\n([^\n]*)\n```/.exec(readme);

            expect(call, 'example call').to.not.equal(null);
            expect(result, 'example result').to.not.equal(null);
            expect(diff(call[1], call[2], call[3])).to.equal(result[1]);
        });

        it('should give every "<!-- before → after -->" example in the README byte for byte',
            function(){
                var pattern = /<!-- (.*?) → (.*?)(?: \(([^)]*)\))? -->\n\s*(.*)\n/g;
                var checked = 0;
                var match;
                while ((match = pattern.exec(readme)) !== null){
                    var options = match[3] ? JSON.parse('[' + match[3] + ']') : [];
                    expect(diff.apply(null, [match[1], match[2]].concat(options)), match[0])
                        .to.equal(match[4]);
                    checked += 1;
                }
                expect(checked).to.be.at.least(2);
            });
    });
});
