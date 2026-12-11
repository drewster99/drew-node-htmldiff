#!/usr/bin/env node

import { readFileSync, realpathSync, statSync, writeFileSync, Stats } from "fs";
import { join, parse, resolve } from "path";
import diffHTML from "./js/htmldiff";

// Argument count.
const argc: number = process.argv.length;
// Name of the "executable", e. g. `htmldiff-cli`.
const cli: string = parse(__filename).name;
// Optional class attribute name for `<ins>` and `<del>` tags.
let className: string | null = null;
// Optional prefix for data-operation-index attribute.
let dataPrefix: string | null = null;
// Optional list of atomic tags.
let atomicTags: string | null = null;

/**
 * Read the version from the package.json next to this file, so that it has one source.
 * @returns The package version.
 */
function packageVersion(): string {
    const packageJSON = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf-8")) as { version: string };
    return packageJSON.version;
}

/**
 * Output usage info and version on the console.
 */
function printUsage(): void {
    const usage =
`${cli} v${packageVersion()}

Usage: ${cli} beforeFile afterFile diffedFile [Options]
       ${cli} --version

beforeFile:
  An HTML input file in its original form. An empty file is an empty document.

afterFile:
  An HTML input file, based on beforeFile but with changes.

diffedFile:
  Name of the diffed HTML output file. All differences between beforeFile
  and afterFile will be surrounded with <ins> and <del> tags. If diffedFile
  is - (minus) the result will be written with console.log() to stdout.
  diffedFile must not be one of the input files.

Options:

-c className (optional):
  className will be added as a class attribute on every <ins> and <del> tag.

-p dataPrefix (optional):
  The data prefix to use for data attributes: letters, digits and hyphens.
  The operation index data attribute will be named
  "data-$\{dataPrefix-}operation-index". If not used, the default attribute
  name "data-operation-index" will be added on every <ins> and <del> tag.
  The value of this attribute is an auto incremented counter.

-t atomicTags (optional):
  Comma separated list of tag names. The list has to be in the form
  "tag1,tag2,..." e. g. "head,script,style". An atomic tag is one whose
  child nodes should not be compared - the entire tag should be treated
  as one token. This is useful for tags where it does not make sense to
  insert <ins> and <del> tags. Each name matches a tag name exactly,
  ignoring case. If not used, this default list will be used:
  "iframe,object,math,svg,script,video,head,style,a,textarea".`;
    console.log(usage);
}

/**
 * Print an error message and exit with code 1.
 * @param message The message, without the program name.
 */
function fail(message: string): never {
    console.error(`${cli}: ${message}`);
    process.exit(1);
}

/**
 * The message of a caught exception, without its stack.
 * @param error The caught value.
 * @returns The message.
 */
function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Read content of a file and return content as a string. The encoding of the file is considered to
 * be in UTF-8 format. An empty file is an empty document.
 * @param fileName The name of the file to be read.
 * @returns The content of 'fileName' as a string. Exits with code 1 if it cannot be read.
 */
function readFileContent(fileName: string): string {
    try {
        return readFileSync(resolve(fileName), "utf-8");
    } catch (error) {
        return fail(`Couldn't read file "${fileName}": ${messageOf(error)}`);
    }
}

/**
 * Exit with code 1 if the output file is one of the input files, so that the diff cannot
 * overwrite its own input. Compares resolved real paths (symbolic links, `..`, relative and
 * absolute spellings) and, when the output exists, its device and inode (hard links).
 * @param outputFileName The output file name from the command line.
 * @param inputFileNames The input file names from the command line, which have been read.
 */
function rejectOutputThatIsAnInput(outputFileName: string, inputFileNames: string[]): void {
    let outputStats: Stats;
    try {
        outputStats = statSync(resolve(outputFileName));
    } catch (error) {
        // A path that does not exist cannot be an input, which has just been read. Any other
        // problem with the path is reported by the write.
        return;
    }
    const outputRealPath = realpathSync(resolve(outputFileName));
    for (const inputFileName of inputFileNames) {
        const inputStats = statSync(resolve(inputFileName));
        const isSameFile = realpathSync(resolve(inputFileName)) === outputRealPath ||
            (inputStats.dev === outputStats.dev && inputStats.ino === outputStats.ino);
        if (isSameFile) {
            fail(`The output file "${outputFileName}" is an input file ("${inputFileName}")`);
        }
    }
}

/**
 * Set the value of one the variables for the `diff` function based on a given switch name. The
 * function fails (return false) if the value of the variable is already set (duplicate switch) or
 * the switch name is unknown.
 * @param name The name of the switch (one of `-c`, `-p` or `-t`)
 * @param value The value of the switch given on the command line.
 * @returns `true` if the switch could be resolved, otherwise `false`.
 */
function resolveSwitch(name: string, value: string): boolean {
    switch (name) {
        case "-c":
            if (className !== null) { // Already assigned, double usage of switch
                return false;
            }
            className = value;
            return true;

        case "-p":
            if (dataPrefix !== null) {
                return false;
            }
            dataPrefix = value;
            return true;

        case "-t":
            if (atomicTags !== null) {
                return false;
            }
            atomicTags = value;
            return true;
    }
    // Unknown switch
    return false;
}

if (argc === 3 && process.argv[2] === "--version") {
    console.log(packageVersion());
    process.exit(0);
}

// Invalid argc
const validArgc: number[] = [5, 7, 9, 11];
if (validArgc.indexOf(argc) === -1) {
    printUsage();
    process.exit(1);
}

// Resolve switches
for (let index = 5; index < argc; index += 2) {
    if (!resolveSwitch(process.argv[index], process.argv[index + 1])) {
        printUsage();
        fail(`Unknown or repeated option ${process.argv[index]}`);
    }
}

// Execute diff
const beforeFileName: string = process.argv[2];
const afterFileName: string = process.argv[3];
const outputFileName: string = process.argv[4];
const beforeFile: string = readFileContent(beforeFileName);
const afterFile: string = readFileContent(afterFileName);
if (outputFileName !== "-") {
    rejectOutputThatIsAnInput(outputFileName, [beforeFileName, afterFileName]);
}

let diffedResult: string;
try {
    diffedResult = diffHTML(beforeFile, afterFile, className, dataPrefix, atomicTags);
} catch (error) {
    // The library throws TypeError for an invalid option; anything else is a defect, whose
    // stack trace is wanted.
    if (!(error instanceof TypeError)) {
        throw error;
    }
    fail(error.message);
}

if (outputFileName === "-") {
    console.log(diffedResult);
} else {
    try {
        writeFileSync(resolve(outputFileName), diffedResult);
    } catch (error) {
        fail(`Couldn't write file "${outputFileName}": ${messageOf(error)}`);
    }
}
