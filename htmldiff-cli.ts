#!/usr/bin/env node

import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync, renameSync, unlinkSync, writeFileSync, writeSync, BigIntStats } from "fs";
import { randomBytes } from "crypto";
import { basename, dirname, isAbsolute, join, sep } from "path";
import { TextDecoder } from "util";
import diffHTML from "./js/htmldiff";

/** The program's name in messages and the usage: the command npm installs (`bin`). */
const cli = "htmldiff";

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
  An HTML input file in its original form, in UTF-8. An empty file is an
  empty document. A file that is not valid UTF-8 is refused.

afterFile:
  An HTML input file, based on beforeFile but with changes, in UTF-8.
  A byte order mark is not content: the output begins with afterFile's.

diffedFile:
  Name of the diffed HTML output file: the after document with the
  differences marked (see Output). If diffedFile is - (minus) the result is
  written to stdout, exactly as returned (no newline is added). diffedFile
  must not be one of the input files (by any spelling or link).
  An existing regular file is replaced only when the whole diff is written:
  the diff goes to a temporary file in the same directory, which is then
  renamed over diffedFile, keeping its permissions; if anything fails, the
  previous file is left as it was. The directory must be writable. If
  diffedFile is a symbolic link, the link stays and the file it reaches is
  replaced (links and ".." resolved in order, as the system resolves the
  name). Other hard links to a replaced file keep the old content.
  A device such as /dev/null is written directly.

Options:

-c className (optional):
  className is added as a class attribute to the
  <ins> and <del> elements only (elements marked by an attribute, see
  Output, get no class).

-p dataPrefix (optional):
  The data prefix to use for data attributes: letters, digits and hyphens.
  The operation index data attribute will be named
  "data-$\{dataPrefix-}operation-index", the prefix in lower case. If not used,
  it is named "data-operation-index". Every marker (see Output) carries it;
  its value numbers the change, and the deleted and inserted parts of one
  change share it.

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

Output:
  Changed text and whole elements are wrapped in <ins> and <del>; a change
  inside svg or MathML content shows the whole old and new svg or math
  element. Where a
  wrapper would be invalid or moved by the HTML parser, the change is marked
  by an attribute instead:
  - data-diff-node="del" / data-diff-node="ins" on the start tag of a
    deleted or inserted element (its text wrapped in <del> / <ins>), of a
    whole table row, cell, list item or option, and of col, source, track,
    param, area and inserted head content; a change inside a select shows
    the old and the new option.
  - data-diff-node="changed" on the one head emitted when the head changed.
  - <html data-diff-doctype="ins|del|changed"> right after the doctype
    when the doctype changed; the new doctype is emitted first.
  - <template data-diff-node="del"> around deleted content that would act
    (style, script, link, meta, base, iframe, embed, object, frame, a
    deleted head); in svg inside a marked foreignObject, in MathML inside a
    marked mtext. Inside a deleted element only such parts are inert.
  - data-diff-deleted-id, data-diff-deleted-on..., data-diff-deleted-autoplay
    and data-diff-deleted-autofocus: id, event handler, autoplay and
    autofocus attributes renamed in every deleted start tag; in a deleted
    source, src, srcset, media and type become data-diff-deleted-...
  - disabled on every deleted input, select, textarea, button and fieldset
    (a disabled it had becomes data-diff-deleted-disabled).
  The root, head and body attributes are the after document's.
  An input start tag carrying data-diff-node, data-diff-doctype, an
  attribute beginning with data-diff-deleted- or the operation index
  attribute is refused. The output is not sanitized.

Errors (invalid command line, unreadable input, input that is not valid
UTF-8, invalid option, reserved attribute in an input, output that is an
input, failed write) are reported on stderr with exit code 1.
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
 * Decodes input files: invalid UTF-8 throws instead of becoming U+FFFD, and a byte order mark is
 * kept, so that the document is exactly the file.
 */
const utf8Decoder = new TextDecoder("utf-8", {
    /** Throw on invalid UTF-8. */
    fatal: true,
    /** Keep a byte order mark in the text, as the file has it. */
    ignoreBOM: true,
});

/**
 * Open and read an input file. The file must be valid UTF-8. An empty file is an empty
 * document. Exits with code 1 and a message if the file cannot be read or is not valid UTF-8.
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
    let bytes: Buffer;
    try {
        stats = fstatSync(descriptor, exactStatsOptions);
        bytes = readFileSync(descriptor);
    } catch (error) {
        fail(`Couldn't read file "${name}": ${messageOf(error)}`);
    }
    let content: string;
    try {
        content = utf8Decoder.decode(bytes);
    } catch (error) {
        // Decoding replaced invalid bytes with U+FFFD before: the diff silently differed from
        // the files.
        fail(`Couldn't read file "${name}": not valid UTF-8`);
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

/** Symbolic links followed at most when resolving the output path, as the kernel's limit. */
const maximumSymbolicLinks = 40;

/**
 * The path the output is written to: the output name resolved as the operating system resolves
 * it, so that a link stays and the file it reaches is replaced. Every component is resolved in
 * order, a symbolic link before a ".." that follows it: `alias/../report`, with `alias` a link
 * to `real/sub`, is `real/report`, not `report` (A4-2: resolving ".." in the text first replaced
 * an unrelated file). An existing destination is its real path (realpath(3)). A missing one,
 * or a dangling link, is looked up in the real path of its directory; a dangling link's target
 * is read relative to the link's own directory and resolved the same way, so a dangling link
 * gives the path it reaches. Exits with code 1 and a message on a failure or too many links.
 * @param name The output file name from the command line.
 * @returns The canonical path of the file to replace or create.
 */
function resolvedOutputPath(name: string): string {
    let path = name;
    for (let links = 0; links <= maximumSymbolicLinks; links += 1) {
        try {
            return realpathSync.native(path);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                fail(`Couldn't write file "${name}": ${messageOf(error)}`);
            }
        }
        let directory = "";
        try {
            directory = realpathSync.native(dirname(path));
        } catch (error) {
            fail(`Couldn't write file "${name}": ${messageOf(error)}`);
        }
        const last = join(directory, basename(path));
        let target = "";
        try {
            if (!lstatSync(last).isSymbolicLink()) {
                return last;
            }
            target = readlinkSync(last);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                return last;
            }
            fail(`Couldn't write file "${name}": ${messageOf(error)}`);
        }
        // Not joined: join() would resolve a ".." in the target before the links before it.
        path = isAbsolute(target) ? target : directory + sep + target;
    }
    fail(`Couldn't write file "${name}": more than ${maximumSymbolicLinks} symbolic links`);
}

/**
 * Exit with code 1 and a message if an opened output file is one of the inputs.
 * @param name The output file name from the command line.
 * @param stats The identity of the opened output file.
 * @param inputs The input files.
 */
function rejectInputAsOutput(name: string, stats: BigIntStats, inputs: InputFile[]): void {
    for (const input of inputs) {
        if (input.stats.dev === stats.dev && input.stats.ino === stats.ino) {
            fail(`The output file "${name}" is an input file ("${input.name}")`);
        }
    }
}

/**
 * Write the diff through a descriptor to a file that cannot be replaced by renaming (a device
 * such as /dev/null, a pipe): opened without truncation, compared with the inputs, then written.
 * Exits with code 1 and a message on refusal or on any failure.
 * @param name The output file name from the command line.
 * @param path The resolved output path.
 * @param content The diff.
 * @param inputs The input files.
 */
function writeOutputInPlace(name: string, path: string, content: string, inputs: InputFile[]): void {
    let descriptor: number;
    let stats: BigIntStats;
    try {
        descriptor = openSync(path, constants.O_WRONLY);
        stats = fstatSync(descriptor, exactStatsOptions);
    } catch (error) {
        fail(`Couldn't write file "${name}": ${messageOf(error)}`);
    }
    rejectInputAsOutput(name, stats, inputs);
    try {
        // A regular file arrives here only if it replaced the path after the first check.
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
 * Write the diff to the output file, refusing an output that is one of the inputs. A regular
 * file (or a missing one) is never written in place: the diff is written to a new temporary file
 * in the same directory, flushed, and renamed over the output, so a failure at any point leaves
 * the previous output as it was and removes the temporary file. An existing output is first
 * opened for writing (so a read-only output is refused, as before) and the identity (device +
 * inode) of the opened file is compared with the inputs; the temporary file gets its
 * permissions. A rename replaces the name and never writes into the file the name named, so a
 * link made between the check and the rename cannot redirect the diff onto an input. Exits with
 * code 1 and a message on refusal or on any failure.
 * @param name The output file name from the command line.
 * @param content The diff.
 * @param inputs The input files.
 */
function writeOutputFile(name: string, content: string, inputs: InputFile[]): void {
    const path = resolvedOutputPath(name);
    let existing: BigIntStats | null = null;
    try {
        existing = lstatSync(path, exactStatsOptions);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            fail(`Couldn't write file "${name}": ${messageOf(error)}`);
        }
    }
    if (existing !== null && !existing.isFile()) {
        writeOutputInPlace(name, path, content, inputs);
        return;
    }
    let mode: number | null = null;
    if (existing !== null) {
        try {
            const descriptor = openSync(path, constants.O_WRONLY);
            const stats = fstatSync(descriptor, exactStatsOptions);
            closeSync(descriptor);
            rejectInputAsOutput(name, stats, inputs);
            mode = Number(stats.mode & BigInt(0o777));
        } catch (error) {
            fail(`Couldn't write file "${name}": ${messageOf(error)}`);
        }
    }
    const temporaryPath = join(dirname(path),
        `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
    let descriptor: number;
    try {
        descriptor = openSync(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o666);
    } catch (error) {
        fail(`Couldn't write file "${name}": couldn't create a temporary file next to it: ${messageOf(error)}`);
    }
    try {
        if (mode !== null) {
            fchmodSync(descriptor, mode);
        }
        writeFileSync(descriptor, content);
        fsyncSync(descriptor);
        closeSync(descriptor);
        renameSync(temporaryPath, path);
    } catch (error) {
        const message = `Couldn't write file "${name}": ${messageOf(error)}`;
        try {
            closeSync(descriptor);
        } catch (closeError) {
            // Already closed when the failure came later (fsync, close or rename).
        }
        try {
            unlinkSync(temporaryPath);
        } catch (unlinkError) {
            fail(`${message}; the temporary file "${temporaryPath}" could not be removed: ${messageOf(unlinkError)}`);
        }
        fail(message);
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
