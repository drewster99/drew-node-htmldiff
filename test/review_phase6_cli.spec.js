// Regression tests for Phase 6 of docs/plans/2026-12-11-review-fixes.md: the command line
// interface. They run the compiled CLI (htmldiff-cli.js, built from htmldiff-cli.ts by
// `npm run build`, which `npm test` runs first) in a child process against temporary files.
var childProcess = require('child_process');
var fs = require('fs');
var os = require('os');
var path = require('path');

var ROOT = path.join(__dirname, '..');
var CLI = path.join(ROOT, 'htmldiff-cli.js');
var CLI_SOURCE = path.join(ROOT, 'htmldiff-cli.ts');
var PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).version;
var DEFAULT_ATOMIC_TAGS = 'iframe,object,math,svg,script,video,head,style,a,textarea';

/**
 * Runs the CLI with the given arguments in the given directory.
 * @return {{status: number, stdout: string, stderr: string}} The exit code and output.
 */
function runCLI(args, cwd){
    var result = childProcess.spawnSync(process.execPath, [CLI].concat(args), {
        cwd: cwd,
        encoding: 'utf-8'
    });
    if (result.error){
        throw result.error;
    }
    return {status: result.status, stdout: result.stdout, stderr: result.stderr};
}

/** A stack trace line, as Node prints for an uncaught exception. */
var STACK_LINE = /^\s+at /m;

describe('Review fixes, Phase 6: command line interface', function(){
    var dir;

    before(function(){
        if (!fs.existsSync(CLI) || fs.statSync(CLI).mtimeMs < fs.statSync(CLI_SOURCE).mtimeMs){
            throw new Error('htmldiff-cli.js is missing or older than htmldiff-cli.ts; ' +
                'run `npm run build`');
        }
    });

    beforeEach(function(){
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'htmldiff-cli-'));
        fs.writeFileSync(path.join(dir, 'before.html'), '<p>a</p>');
        fs.writeFileSync(path.join(dir, 'after.html'), '<p>a b</p>');
    });

    afterEach(function(){
        fs.readdirSync(dir).forEach(function(name){
            fs.unlinkSync(path.join(dir, name));
        });
        fs.rmdirSync(dir);
    });

    // Phase 8D.4: stdout receives the diff exactly, without the newline console.log added.
    describe('ordinary use', function(){
        it('should write the diff to the output file', function(){
            var result = runCLI(['before.html', 'after.html', 'out.html'], dir);

            expect(result.status).to.equal(0);
            expect(result.stderr).to.equal('');
            expect(fs.readFileSync(path.join(dir, 'out.html'), 'utf-8')).to.equal(
                '<p>a<ins data-operation-index="1"> b</ins></p>');
        });

        it('should write the diff to stdout for -', function(){
            var result = runCLI(['before.html', 'after.html', '-', '-c', 'k', '-p', 'x'], dir);

            expect(result.status).to.equal(0);
            expect(result.stdout).to.equal(
                '<p>a<ins data-x-operation-index="1" class="k"> b</ins></p>');
        });

        it('should replace an existing output file that is not an input', function(){
            fs.writeFileSync(path.join(dir, 'out.html'), 'old');

            var result = runCLI(['before.html', 'after.html', 'out.html'], dir);

            expect(result.status).to.equal(0);
            expect(fs.readFileSync(path.join(dir, 'out.html'), 'utf-8')).to.equal(
                '<p>a<ins data-operation-index="1"> b</ins></p>');
        });
    });

    describe('6.1 empty input files', function(){
        it('should diff an empty before file as an empty document', function(){
            fs.writeFileSync(path.join(dir, 'before.html'), '');

            var result = runCLI(['before.html', 'after.html', '-'], dir);

            expect(result.status).to.equal(0);
            expect(result.stderr).to.equal('');
            expect(result.stdout).to.equal('<p data-diff-node="ins" data-operation-index="0">' +
                '<ins data-operation-index="0">a b</ins></p>');
        });

        it('should diff an empty after file as an empty document', function(){
            fs.writeFileSync(path.join(dir, 'after.html'), '');

            var result = runCLI(['before.html', 'after.html', '-'], dir);

            expect(result.status).to.equal(0);
            expect(result.stderr).to.equal('');
            expect(result.stdout).to.equal('<p data-diff-node="del" data-operation-index="0">' +
                '<del data-operation-index="0">a</del></p>');
        });

        it('should write an empty output for two empty files', function(){
            fs.writeFileSync(path.join(dir, 'before.html'), '');
            fs.writeFileSync(path.join(dir, 'after.html'), '');

            var result = runCLI(['before.html', 'after.html', 'out.html'], dir);

            expect(result.status).to.equal(0);
            expect(result.stderr).to.equal('');
            expect(fs.readFileSync(path.join(dir, 'out.html'), 'utf-8')).to.equal('');
        });

        it('should still fail clearly when an input file does not exist', function(){
            var result = runCLI(['missing.html', 'after.html', '-'], dir);

            expect(result.status).to.equal(1);
            expect(result.stderr).to.contain('missing.html');
            expect(result.stderr).to.not.match(STACK_LINE);
            expect(result.stdout).to.equal('');
        });
    });

    describe('6.2 invalid options and write failures', function(){
        it('should reject an invalid -t list with the library message and no stack trace',
            function(){
                var result = runCLI(['before.html', 'after.html', 'out.html', '-t', 'a('], dir);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.contain('atomicTags must be a comma separated list');
                expect(result.stderr).to.contain('"a("');
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(fs.existsSync(path.join(dir, 'out.html'))).to.equal(false);
            });

        it('should reject an invalid -p prefix with the library message and no stack trace',
            function(){
                var result = runCLI(['before.html', 'after.html', '-', '-p', 'x y'], dir);

                expect(result.status).to.equal(1);
                expect(result.stderr).to.contain('dataPrefix must be');
                expect(result.stderr).to.not.match(STACK_LINE);
                expect(result.stdout).to.equal('');
            });

        it('should report a write failure with a message and no stack trace', function(){
            var result = runCLI(['before.html', 'after.html', 'no-such-dir/out.html'], dir);

            expect(result.status).to.equal(1);
            expect(result.stderr).to.contain('no-such-dir/out.html');
            expect(result.stderr).to.not.match(STACK_LINE);
        });

        it('should reject a repeated option', function(){
            var result = runCLI(['before.html', 'after.html', '-', '-c', '', '-c', 'x'], dir);

            expect(result.status).to.equal(1);
            expect(result.stderr).to.contain('repeated option -c');
        });
    });

    describe('6.3 the output must not be an input', function(){
        /**
         * Expects the CLI to refuse the output and leave both inputs unchanged.
         */
        function expectRefused(result){
            expect(result.status).to.equal(1);
            expect(result.stderr).to.contain('is an input file');
            expect(result.stderr).to.not.match(STACK_LINE);
            expect(fs.readFileSync(path.join(dir, 'before.html'), 'utf-8')).to.equal('<p>a</p>');
            expect(fs.readFileSync(path.join(dir, 'after.html'), 'utf-8')).to.equal('<p>a b</p>');
        }

        it('should refuse the before file as output', function(){
            expectRefused(runCLI(['before.html', 'after.html', 'before.html'], dir));
        });

        it('should refuse the after file as output', function(){
            expectRefused(runCLI(['before.html', 'after.html', 'after.html'], dir));
        });

        it('should refuse another spelling of an input path', function(){
            expectRefused(runCLI(['before.html', 'after.html',
                path.join('..', path.basename(dir), '.', 'after.html')], dir));
        });

        it('should refuse an absolute path to an input', function(){
            expectRefused(runCLI(['before.html', 'after.html',
                path.join(dir, 'before.html')], dir));
        });

        it('should refuse a symbolic link to an input', function(){
            fs.symlinkSync('after.html', path.join(dir, 'link.html'));

            expectRefused(runCLI(['before.html', 'after.html', 'link.html'], dir));
        });

        it('should refuse an input reached through a symbolic link', function(){
            fs.symlinkSync('after.html', path.join(dir, 'link.html'));

            expectRefused(runCLI(['before.html', 'link.html', 'after.html'], dir));
        });

        it('should refuse a hard link to an input', function(){
            fs.linkSync(path.join(dir, 'before.html'), path.join(dir, 'hard.html'));

            expectRefused(runCLI(['before.html', 'after.html', 'hard.html'], dir));
        });
    });

    describe('6.6 help and version', function(){
        it('should print the package version for --version', function(){
            var result = runCLI(['--version'], dir);

            expect(result.status).to.equal(0);
            expect(result.stdout).to.equal(PACKAGE_VERSION + '\n');
        });

        it('should show the package version and the default atomic tags in the usage', function(){
            var result = runCLI([], dir);

            // Phase 8D.4: an invalid command line reports on stderr.
            expect(result.status).to.equal(1);
            expect(result.stderr).to.contain('v' + PACKAGE_VERSION + '\n');
            expect(result.stderr).to.contain('"' + DEFAULT_ATOMIC_TAGS + '"');
        });
    });
});
