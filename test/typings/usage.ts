// Compile-time test of js/htmldiff.d.ts: `npm run typingstest` (run by `npm test`) compiles this
// file with `tsc --noEmit`. Each @ts-expect-error line must fail to type-check, or tsc reports it.
import diff = require("../../js/htmldiff");
import diffDefault from "../../js/htmldiff";

const result: string = diff("<p>a</p>", "<p>b</p>");
const withOptions: string = diff("a", "b", "myClass", "my-prefix", "iframe,svg");
const withNullOptions: string = diff("a", "b", null, null, null);
const withUndefinedOptions: string = diff("a", "b", undefined, undefined, undefined);
const viaDefaultImport: string = diffDefault("a", "b");

const tokens: diff.Token[] = diff.htmlToTokens("<p>a b</p>");
const tokensWithAtomicTags: diff.Token[] = diff.htmlToTokens("<svg></svg>", "svg");
const tokensWithNull: diff.Token[] = diff.htmlToTokens("<p>a</p>", null);
const firstString: string = tokens[0].string;
const firstKey: string = tokens[0].key;
const firstUnterminated: true | undefined = tokens[0].unterminated;
const firstImplied: true | undefined = tokens[0].implied;
const viaDefaultImportTokens: diff.Token[] = diffDefault.htmlToTokens("a");

function errorKind(error: unknown): string {
    if (error instanceof diff.InvalidOptionError) {
        const name: "InvalidOptionError" = error.name;
        return name + error.message;
    }
    if (error instanceof diff.ReservedAttributeError) {
        const name: "ReservedAttributeError" = error.name;
        return name;
    }
    return "other";
}
const optionErrorAsTypeError: TypeError = new diff.InvalidOptionError("m");
const reservedErrorAsTypeError: TypeError = new diffDefault.ReservedAttributeError("m");

// @ts-expect-error The after document is required.
diff("a");
// @ts-expect-error className is a string, null or undefined.
diff("a", "b", 42);
// @ts-expect-error atomicTags is a comma separated string, not an array.
diff("a", "b", null, null, ["svg"]);
// @ts-expect-error htmlToTokens takes a string.
diff.htmlToTokens(42);
// @ts-expect-error The error classes are TypeErrors with their own names.
const wrongName: "TypeError" = new diff.InvalidOptionError("m").name;
// @ts-expect-error A token has no other properties.
tokens[0].length;
// @ts-expect-error The internal stages of diff are not declared (Phase 9D.4).
diff._internal;
// @ts-expect-error calculateOperations is internal, not declared.
diff.calculateOperations;
// @ts-expect-error findMatchingBlocks is internal, not declared.
diff.findMatchingBlocks;

export { result, withOptions, withNullOptions, withUndefinedOptions, viaDefaultImport,
    tokensWithAtomicTags, tokensWithNull, firstString, firstKey, firstUnterminated, firstImplied,
    viaDefaultImportTokens, errorKind, optionErrorAsTypeError, reservedErrorAsTypeError };
