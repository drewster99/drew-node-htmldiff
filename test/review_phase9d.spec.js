// Regression tests for Phase 9D of docs/plans/2026-12-11-review-fixes.md: command line
// interface, API surface, packaging and documentation after the third review.
// 9D.1: a regular output file is replaced by renaming a complete temporary file over it, so a
// failed write leaves the previous output intact. 9D.2: the program calls itself `htmldiff` (its
// installed name) and refuses input that is not valid UTF-8. 9D.3: `engines` states the Node.js
// version that has bigint `fstat`. 9D.4: the public surface is `diff`, `htmlToTokens`, the token
// type and the two error classes; the helpers the tests use live under `diff._internal`.
// 9D.5: `--help` and the README describe every marker form. 9D.6: a git install builds the CLI
// (`prepare`). 9D.7: no tool attribution in the repository's files.
// The CLI runs in a child process against temporary files.
var childProcess = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var CLI = path.join(ROOT, 'htmldiff-cli.js');
var CLI_SOURCE = path.join(ROOT, 'htmldiff-cli.ts');
var README = path.join(ROOT, 'README.md');

/** A stack trace line, as Node prints for an uncaught exception. */
var STACK_LINE = /^\s+at /m;

describe('Review fixes, Phase 9D: CLI, API, packaging, docs', function(){
    var diff = require('../js/htmldiff');
    var packageJSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
    var readme = fs.readFileSync(README, 'utf-8');

    describe('command line interface', function(){
        var dir;

        function file(name){
            return path.join(dir, name);
        }

        /**
         * Runs the CLI in the temporary directory.
         * @param {Array.<string>} args The command line arguments.
         * @param {Array.<string>} nodeArgs (Optional) Arguments given to node before the CLI path.
         * @return {{status: number, stdout: string, stderr: string}} The exit code and output.
         */
        function runCLI(args, nodeArgs){
            var result = childProcess.spawnSync(process.execPath,
                (nodeArgs || []).concat([CLI]).concat(args), {cwd: dir, encoding: 'utf-8'});
            if (result.error){
                throw result.error;
            }
            return {status: result.status, stdout: result.stdout, stderr: result.stderr};
        }

        /** Every name in the temporary directory, sorted. */
        function names(){
            return fs.readdirSync(dir).sort();
        }

        var EXPECTED = '<p>a<ins data-operation-index="1"> b</ins></p>';

        before(function(){
            if (!fs.existsSync(CLI) || fs.statSync(CLI).mtimeMs < fs.statSync(CLI_SOURCE).mtimeMs){
                throw new Error('htmldiff-cli.js is missing or older than htmldiff-cli.ts; ' +
                    'run `npm run build`');
            }
        });

        beforeEach(function(){
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htmldiff-cli-9d-'));
            fs.writeFileSync(file('before.html'), '<p>a</p>');
            fs.writeFileSync(file('after.html'), '<p>a b</p>');
        });

        afterEach(function(){
            fs.readdirSync(dir).forEach(function(name){
                var target = file(name);
                if (fs.lstatSync(target).isDirectory()){
                    fs.chmodSync(target, 0o755);
                    fs.readdirSync(target).forEach(function(inner){
                        fs.unlinkSync(path.join(target, inner));
                    });
                    fs.rmdirSync(target);
                } else {
                    fs.unlinkSync(target);
                }
            });
            fs.rmdirSync(dir);
        });

        describe('9D.1 a failed write keeps the previous output', function(){
            /**
             * A preload that makes every write to a file descriptor above 2 fail, as a full disk
             * would, after the file was opened (and, before the fix, truncated).
             */
            function writeFailurePreload(){
                fs.writeFileSync(file('nospace.js'),
                    'var fs = require("fs");\n' +
                    'function noSpace(){ var e = new Error("ENOSPC: no space left on device, write");' +
                    ' e.code = "ENOSPC"; throw e; }\n' +
                    '["writeFileSync", "writeSync"].forEach(function(name){\n' +
                    '    var original = fs[name];\n' +
                    '    fs[name] = function(target){\n' +
                    '        if (typeof target === "number" && target > 2){ noSpace(); }\n' +
                    '        return original.apply(fs, arguments);\n' +
                    '    };\n' +
                    '});\n');
                return ['--require', file('nospace.js')];
            }

            it('should leave the previous output and no temporary file when the write fails',
                function(){
                    fs.writeFileSync(file('out.html'), 'previous output');
                    var preload = writeFailurePreload();

                    var result = runCLI(['before.html', 'after.html', 'out.html'], preload);

                    expect(result.status).to.equal(1);
                    expect(result.stderr).to.match(/^htmldiff: Couldn't write file "out.html": .*ENOSPC/);
                    expect(result.stderr).to.not.match(STACK_LINE);
                    expect(fs.readFileSync(file('out.html'), 'utf-8')).to.equal('previous output');
                    expect(names()).to.deep.equal(['after.html', 'before.html', 'nospace.js',
                        'out.html']);
                });

            it('should create no output and leave no temporary file when a new output fails',
                function(){
                    var preload = writeFailurePreload();

                    var result = runCLI(['before.html', 'after.html', 'out.html'], preload);

                    expect(result.status).to.equal(1);
                    expect(names()).to.deep.equal(['after.html', 'before.html', 'nospace.js']);
                });

            it('should leave no temporary file after a successful write', function(){
                fs.writeFileSync(file('out.html'), 'previous output');

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(result.stderr).to.equal('');
                expect(fs.readFileSync(file('out.html'), 'utf-8')).to.equal(EXPECTED);
                expect(names()).to.deep.equal(['after.html', 'before.html', 'out.html']);
            });

            it('should replace the output file with a new file, not write into it', function(){
                // A second name for the old output keeps the old content: the output name now
                // names the complete new file (renamed over it), the old file was never written.
                fs.writeFileSync(file('out.html'), 'previous output');
                fs.linkSync(file('out.html'), file('other-name.html'));

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(fs.readFileSync(file('out.html'), 'utf-8')).to.equal(EXPECTED);
                expect(fs.readFileSync(file('other-name.html'), 'utf-8')).to.equal('previous output');
            });

            it('should keep the permissions of the replaced output file', function(){
                if (process.platform === 'win32'){
                    this.skip();
                }
                fs.writeFileSync(file('out.html'), 'previous output');
                fs.chmodSync(file('out.html'), 0o640);

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(fs.statSync(file('out.html')).mode & 0o777).to.equal(0o640);
            });

            it('should replace the target of a symbolic link and keep the link', function(){
                fs.writeFileSync(file('target.html'), 'previous output');
                fs.symlinkSync('target.html', file('out.html'));

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(fs.lstatSync(file('out.html')).isSymbolicLink()).to.equal(true);
                expect(fs.readFileSync(file('target.html'), 'utf-8')).to.equal(EXPECTED);
                expect(names()).to.deep.equal(['after.html', 'before.html', 'out.html',
                    'target.html']);
            });

            it('should create the target of a dangling symbolic link', function(){
                fs.symlinkSync('target.html', file('out.html'));

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(0);
                expect(fs.lstatSync(file('out.html')).isSymbolicLink()).to.equal(true);
                expect(fs.readFileSync(file('target.html'), 'utf-8')).to.equal(EXPECTED);
            });

            it('should leave an input intact when the output becomes a link to it before the rename',
                function(){
                    // Whatever the output name names at the last moment, a rename replaces the
                    // name; it never writes into the file the name named.
                    fs.writeFileSync(file('swap.js'),
                        'var fs = require("fs"); var path = require("path");\n' +
                        'var out = path.resolve("out.html"); var original = fs.renameSync;\n' +
                        'fs.renameSync = function(from, to){\n' +
                        '    if (path.resolve(String(to)) === out){\n' +
                        '        try { fs.unlinkSync(out); } catch (e) {}\n' +
                        '        fs.linkSync(path.resolve("before.html"), out);\n' +
                        '    }\n' +
                        '    return original.apply(fs, arguments);\n' +
                        '};\n');

                    var result = runCLI(['before.html', 'after.html', 'out.html'],
                        ['--require', file('swap.js')]);

                    expect(result.status).to.equal(0);
                    expect(fs.readFileSync(file('before.html'), 'utf-8')).to.equal('<p>a</p>');
                    expect(fs.readFileSync(file('out.html'), 'utf-8')).to.equal(EXPECTED);
                });

            it('should report an output directory that cannot hold the temporary file', function(){
                if (process.platform === 'win32' || (process.getuid && process.getuid() === 0)){
                    this.skip();
                }
                fs.mkdirSync(file('locked'));
                fs.writeFileSync(file('locked/out.html'), 'previous output');
                fs.chmodSync(file('locked'), 0o555);

                var result = runCLI(['before.html', 'after.html', 'locked/out.html']);

                fs.chmodSync(file('locked'), 0o755);
                expect(result.status).to.equal(1);
                expect(result.stderr).to.match(/^htmldiff: Couldn't write file "locked\/out.html": /);
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(fs.readFileSync(file('locked/out.html'), 'utf-8')).to.equal('previous output');
                expect(fs.readdirSync(file('locked'))).to.deep.equal(['out.html']);
            });
        });

        describe('9D.2 program name and UTF-8 input', function(){
            it('should call itself htmldiff in messages and in the usage', function(){
                var missing = runCLI(['before.html']);
                var help = runCLI(['--help']);

                expect(missing.stderr).to.match(/^htmldiff: Expected beforeFile, afterFile and diffedFile/);
                expect(help.stdout).to.match(/^htmldiff v/);
                expect(help.stdout).to.contain('Usage: htmldiff beforeFile afterFile diffedFile');
                expect(help.stdout).to.not.contain('htmldiff-cli');
            });

            it('should refuse an input that is not valid UTF-8', function(){
                fs.writeFileSync(file('before.html'), Buffer.from([0x3c, 0x70, 0x3e, 0xff, 0x61]));

                var result = runCLI(['before.html', 'after.html', 'out.html']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.equal(
                    'htmldiff: Couldn\'t read file "before.html": not valid UTF-8\n');
                expect(fs.existsSync(file('out.html'))).to.equal(false);
            });

            it('should refuse a truncated UTF-8 sequence at the end of the after file', function(){
                fs.writeFileSync(file('after.html'), Buffer.concat([Buffer.from('<p>a b'),
                    Buffer.from([0xe2, 0x82])]));

                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.equal(
                    'htmldiff: Couldn\'t read file "after.html": not valid UTF-8\n');
                expect(result.stdout).to.equal('');
            });

            it('should read valid UTF-8 and keep a byte order mark', function(){
                fs.writeFileSync(file('before.html'), '﻿<p>naïve</p>');
                fs.writeFileSync(file('after.html'), '﻿<p>naïve 😀</p>');

                var result = runCLI(['before.html', 'after.html', '-']);

                expect(result.status).to.equal(0);
                expect(result.stdout).to.equal(diff('﻿<p>naïve</p>', '﻿<p>naïve 😀</p>'));
                expect(result.stdout.charAt(0)).to.equal('﻿');
            });
        });

        describe('9D.5 --help describes the output', function(){
            var help;

            beforeEach(function(){
                help = runCLI(['--help']).stdout;
            });

            it('should name every marker form', function(){
                ['data-diff-node="del"', 'data-diff-node="ins"', 'data-diff-node="changed"',
                    'data-diff-doctype', 'data-diff-deleted-', '<template data-diff-node="del"',
                    'foreignObject', 'mtext', 'data-operation-index'].forEach(function(name){
                    expect(help, name).to.contain(name);
                });
            });

            it('should not promise that every difference is inside <ins> or <del>', function(){
                expect(help).to.not.match(/All differences[\s\S]{0,80}surrounded/);
                expect(help).to.not.match(/added on every\s+<ins> and <del> tag/);
            });

            it('should say that className is set on <ins> and <del> only', function(){
                expect(help).to.match(/-c className[\s\S]*<ins> and <del> elements only/);
            });

            it('should describe how the output file is written', function(){
                expect(help).to.contain('temporary file');
                expect(help).to.contain('symbolic link');
                expect(help).to.contain('not valid UTF-8');
            });
        });
    });

    describe('9D.3 engines', function(){
        it('should require Node.js 10.5.0, the first with bigint fstat', function(){
            var lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf-8'));

            expect(packageJSON.engines).to.deep.equal({node: '>=10.5.0'});
            expect(lock.packages[''].engines).to.deep.equal({node: '>=10.5.0'});
            expect(readme).to.contain('Requires Node.js 10.5 or later');
        });
    });

    describe('9D.4 public surface', function(){
        it('should export only the public functions and classes, and the internals apart',
            function(){
                expect(Object.keys(diff).sort()).to.deep.equal(['InvalidOptionError',
                    'ReservedAttributeError', '_internal', 'htmlToTokens']);
                expect(Object.keys(diff._internal).sort()).to.deep.equal(['calculateOperations',
                    'findMatchingBlocks', 'renderOperations']);
            });

        it('should not declare the internals in the typings', function(){
            var typings = fs.readFileSync(path.join(ROOT, 'js', 'htmldiff.d.ts'), 'utf-8');

            ['_internal', 'findMatchingBlocks', 'calculateOperations', 'renderOperations']
                .forEach(function(name){
                    expect(typings, name).to.not.contain(name);
                });
        });

        it('should document the internals as unsupported', function(){
            expect(readme).to.match(/`diff\._internal`[^\n]*not part of the supported API/);
        });
    });

    describe('9D.5 README', function(){
        it('should list every reserved attribute with the errors', function(){
            var errors = /### Errors\n([\s\S]*?)\n### /.exec(readme)[1];

            ['data-diff-node', 'data-diff-doctype', 'data-diff-deleted-'].forEach(function(name){
                expect(errors, name).to.contain(name);
            });
        });

        it('should not promise that every difference is inside <ins> or <del>', function(){
            expect(readme).to.not.match(/All differences[\s\S]{0,80}surrounded/);
            expect(readme).to.not.match(/on every inserted\s+`<ins>` and `<del>` tag/);
        });

        it('should describe the CLI output file, name and encoding', function(){
            var cli = /## Command line interface\n([\s\S]*?)\n## /.exec(readme)[1];

            ['temporary file', 'renamed', 'symbolic link', 'not valid UTF-8', 'htmldiff:']
                .forEach(function(phrase){
                    expect(cli, phrase).to.contain(phrase);
                });
        });

        it('should list the documented remainder under Known behaviour', function(){
            var known = /## Known behaviour\n([\s\S]*?)\n## /.exec(readme)[1];

            // Phase 10 (A4-9): the implied tbody left the remainder; a template mixing table
            // levels joined it.
            ['foster parenting', 'template', 'breakout', 'atomic element', 'select', 'quirks mode',
                'ignores', 'reopen', 'quadratic'].forEach(function(phrase){
                expect(known, phrase).to.contain(phrase);
            });
        });

        it('should explain installing from git', function(){
            expect(readme).to.contain('npm install github:drewster99/drew-node-htmldiff');
        });
    });

    describe('9D.6 a git install builds the CLI', function(){
        it('should build the CLI in prepare and keep the full make in prepack', function(){
            expect(packageJSON.scripts.prepare).to.equal('npm run build');
            expect(packageJSON.scripts.prepack).to.equal('npm run make');
            expect(packageJSON.bin).to.deep.equal({htmldiff: './htmldiff-cli.js'});
        });
    });

    describe('9D.7 no tool attribution', function(){
        it('should name no code-generation tool in any tracked file', function(){
            var inGit = childProcess.spawnSync('git', ['rev-parse', '--is-inside-work-tree'],
                {cwd: ROOT, encoding: 'utf-8'});
            if (inGit.status !== 0 || inGit.stdout.trim() !== 'true'){
                this.skip();
            }
            // Built from pieces so that this file does not match itself.
            var names = ['co' + 'dex', 'cla' + 'ude', '\\bL' + 'LM\\b', 'G' + 'PT', 'anth' + 'ropic',
                'open' + 'ai'];
            var result = childProcess.spawnSync('git', ['grep', '-n', '-I', '-i', '-E',
                names.join('|'), '--', '.', ':!node_modules'], {cwd: ROOT, encoding: 'utf-8'});

            expect(result.stdout).to.equal('');
            expect(result.status).to.equal(1);
        });
    });
});
