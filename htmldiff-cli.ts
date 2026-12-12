#!/usr/bin/env node

import { closeSync, constants, fstatSync, ftruncateSync, openSync, readFileSync, writeFileSync, writeSync, BigIntStats } from "fs";
import { join, parse } from "path";
import diffHTML from "./js/htmldiff";

// Name of the "executable", e. g. `htmldiff-cli`.
const cli: string = parse(__filename).name;

// Interfaces and object literals rather than classes: the CLI supports Node.js 10, and the
// compiler (target ESNext) emits class fields, which need Node.js 12.

/** The options of one run, from the command line; `null` when not given. */
interface Options {
    className: string | null;
    dataPrefix: string | null;
    atomicTags: string | null;
}

/**
 * The option a command line switch sets.
 * @param name The switch, such as `-c`.
 * @returns The option's key in `Options`, or `null` for an unknown switch.
 */
function optionKey(name: string): keyof Options | null {
    switch (name) {
        case "-c":
            return "className";
        case "-p":
            return "dataPrefix";
        case "-t":
            return "atomicTags";
        default:
            return null;
    }
}

/** The options of `fstatSync` for exact device and inode numbers. */
const exactStatsOptions = {
    /** A Number loses precision above 2^53; Windows file IDs can exceed it. */
    bigint: true,
} as const;

/** An input file, read through its descriptor, which stays open until the run ends. */
interface InputFile {
    name: string;
    content: string;
    // The identity of the file that was read. The descriptor stays open, so that the inode
    // cannot be reused by another file before the output is compared with it.
    stats: BigIntStats;
}

/**
 * Read the version from the package.json next to this file, so that it has one source.
 * @returns The package version.
 */
function packageVersion(): string {
    const packageJSON = JSON.parse(readFileSync(join(__dirname, "package.json"), "utf-8")) as { version: string };
    return packageJSON.version;
}

/**
 * The usage text, with the version.
 * @returns The text, ending in a newline.
 */
function usage(): string {
    return `${cli} v${packageVersion()}

Usage: ${cli} beforeFile afterFile diffedFile [Options]
       ${cli} --version
       ${cli} --help

beforeFile:
  An HTML input file in its original form. An empty file is an empty document.

afterFile:
  An HTML input file, based on beforeFile but with changes.

diffedFile:
  Name of the diffed HTML output file. All differences between beforeFile
  and afterFile will be surrounded with <ins> and <del> tags. If diffedFile
  is - (minus) the result is written to stdout, exactly as returned (no
  newline is added). diffedFile must not be one of the input files.

Options:

-c className (optional):
  className will be added as a class attribute on every <ins> and <del> tag.

-p dataPrefix (optional):
  The data prefix to use for data attributes: letters, digits and hyphens.
  The operation index data attribute will be named
  "data-$\{dataPrefix-}operation-index", the prefix in lower case. If not used,
  the default attribute name "data-operation-index" will be added on every
  <ins> and <del> tag.
  The value of this attribute is an auto incremented counter.

-t atomicTags (optional):
  Comma separated list of tag names. The list has to be in the form
  "tag1,tag2,..." e. g. "head,script,style". An atomic tag is one whose
  child nodes should not be compared - the entire tag should be treated
  as one token. This is useful for tags where it does not make sense to
  insert <ins> and <del> tags. Each name is an ASCII letter followed by
  letters, digits, hyphens, periods, underscores or other characters of a
  custom element name, and matches a tag name exactly, ignoring ASCII case.
  If not used, or empty, this default list will be used:
  "iframe,object,math,svg,script,video,head,style,a,textarea".

Errors (unreadable input, invalid option, reserved attribute in an input,
output that is an input, failed write) are reported on stderr with exit
code 1.
`;
}

/**
 * Print an error message, and optionally the usage, to stderr and exit with code 1.
 * @param message The message, without the program name.
 * @param showUsage Whether the usage follows the message (for an invalid command line).
 */
function fail(message: string, showUsage = false): never {
    try {
        // Synchronous, so that the whole message is written before the process exits.
        writeSync(2, `${cli}: ${message}\n${showUsage ? `\n${usage()}` : ""}`);
    } catch (error) {
        // stderr itself cannot be written: the exit code is the only report left.
    }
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
 * Write text to stdout exactly as given, and exit with code 1 and a message if the write fails
 * (a closed pipe, a descriptor not open for writing). On success the process ends normally, with
 * code 0, once the text is written.
 * @param text The text.
 */
function writeToStdout(text: string): void {
    process.stdout.on("error", failStdoutWrite);
    process.stdout.write(text, failStdoutWriteIfError);
}

/**
 * Exit with code 1 and a message for a failed write to stdout.
 * @param error The write error.
 */
function failStdoutWrite(error: unknown): never {
    fail(`Couldn't write to stdout: ${messageOf(error)}`);
}

/**
 * The completion of a write to stdout: exit with code 1 and a message if it failed.
 * @param error The write error, if any.
 */
function failStdoutWriteIfError(error: Error | null | undefined): void {
    if (error) {
        failStdoutWrite(error);
    }
}

/**
 * Open and read an input file. The encoding of the file is considered to be UTF-8. An empty file
 * is an empty document. Exits with code 1 and a message if the file cannot be read.
 * @param name The name of the file to be read.
 * @returns The file's name, content and identity; its descriptor stays open.
 */
function readInputFile(name: string): InputFile {
    let descriptor: number;
    try {
        descriptor = openSync(name, "r");
    } catch (error) {
        fail(`Couldn't read file "${name}": ${messageOf(error)}`);
    }
    let stats: BigIntStats;
    let content: string;
    try {
        stats = fstatSync(descriptor, exactStatsOptions);
        content = readFileSync(descriptor, "utf-8");
    } catch (error) {
        fail(`Couldn't read file "${name}": ${messageOf(error)}`);
    }
    return {
        /** As given on the command line, for messages. */
        name,
        /** The document. */
        content,
        /** For the comparison with the output. */
        stats,
    };
}

/**
 * Write the diff to the output file, refusing an output that is one of the inputs. The file is
 * opened without truncation (created if missing), and the identity (device + inode) of the open
 * file is compared with the inputs that were read; only then is it truncated and written,
 * through the same descriptor. So whatever the path names by then - another spelling of an
 * input, a symbolic or hard link to one, made before the run or during it - the file written is
 * the file checked. Exits with code 1 and a message on refusal or on any failure.
 * @param name The output file name from the command line.
 * @param content The diff.
 * @param inputs The input files.
 */
function writeOutputFile(name: string, content: string, inputs: InputFile[]): void {
    let descriptor: number;
    try {
        descriptor = openSync(name, constants.O_WRONLY | constants.O_CREAT, 0o666);
    } catch (error) {
        fail(`Couldn't write file "${name}": ${messageOf(error)}`);
    }
    let stats: BigIntStats;
    try {
        stats = fstatSync(descriptor, exactStatsOptions);
    } catch (error) {
        fail(`Couldn't write file "${name}": ${messageOf(error)}`);
    }
    for (const input of inputs) {
        if (input.stats.dev === stats.dev && input.stats.ino === stats.ino) {
            fail(`The output file "${name}" is an input file ("${input.name}")`);
        }
    }
    try {
        // A device such as /dev/null cannot be truncated, and needs no truncation.
        if (stats.isFile()) {
            ftruncateSync(descriptor, 0);
        }
        writeFileSync(descriptor, content);
        closeSync(descriptor);
    } catch (error) {
        fail(`Couldn't write file "${name}": ${messageOf(error)}`);
    }
}

/**
 * Read the options that follow the three file names. Exits with code 1, a message and the usage
 * for an unknown, repeated or incomplete option.
 * @param args The command line arguments after the file names.
 * @returns The options.
 */
function parseOptions(args: string[]): Options {
    const options: Options = {
        /** Not given yet. */
        className: null,
        /** Not given yet. */
        dataPrefix: null,
        /** Not given yet. */
        atomicTags: null,
    };
    for (let index = 0; index < args.length; index += 2) {
        const name = args[index];
        const key = optionKey(name);
        if (key === null) {
            fail(`Unknown option ${name}`, true);
        }
        if (index + 1 >= args.length) {
            fail(`Option ${name} needs a value`, true);
        }
        if (options[key] !== null) {
            fail(`Each option may be given once; repeated option ${name}`, true);
        }
        options[key] = args[index + 1];
    }
    return options;
}

/**
 * Run the command line interface.
 * @param args The command line arguments, without node and the script.
 */
function main(args: string[]): void {
    if (args.length === 1 && args[0] === "--version") {
        writeToStdout(`${packageVersion()}\n`);
        return;
    }
    if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
        writeToStdout(usage());
        return;
    }
    if (args.length < 3) {
        fail("Expected beforeFile, afterFile and diffedFile", true);
    }
    const [beforeFileName, afterFileName, outputFileName] = args;
    const options = parseOptions(args.slice(3));
    const inputs = [readInputFile(beforeFileName), readInputFile(afterFileName)];

    let diffedResult: string;
    try {
        diffedResult = diffHTML(inputs[0].content, inputs[1].content, options.className,
            options.dataPrefix, options.atomicTags);
    } catch (error) {
        // An invalid option and an input with a reserved attribute are the caller's errors; any
        // other exception is a defect, whose stack trace is wanted.
        if (error instanceof diffHTML.InvalidOptionError || error instanceof diffHTML.ReservedAttributeError) {
            fail(error.message);
        }
        throw error;
    }

    if (outputFileName === "-") {
        writeToStdout(diffedResult);
    } else {
        writeOutputFile(outputFileName, diffedResult, inputs);
    }
}

main(process.argv.slice(2));
