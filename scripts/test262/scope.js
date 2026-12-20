// Features/folders intentionally outside jsc's static compilation target.
// Reported separately from the raw score so both numbers stay transparent.
export const OUT_OF_SCOPE_DIRS = [
    "language/eval-code",
    "language/statements/with",
    "language/arguments-object",
    "language/expressions/dynamic-import",
    "language/import/import-defer",
    "language/import/import-bytes",
    "language/import/import-attributes",
    "language/module-code/import-attributes",
    "language/module-code/source-phase-import",
    "language/expressions/import.meta",
    "language/expressions/delete",
    "language/expressions/in",
    "language/literals/bigint",
    "language/literals/regexp",
    "language/expressions/async-generator",
    "language/statements/async-generator",
    "language/expressions/generators",
    "language/statements/generators",
    "language/expressions/yield",
    "language/statements/for-await-of",
    "language/statements/using",
    "language/statements/await-using",
];

export const OUT_OF_SCOPE_FEATURES = new Set([
    "generators",
    "async-iteration",
    "Symbol",
    "Symbol.iterator",
    "Symbol.asyncIterator",
    "BigInt",
    "dynamic-import",
    "import-defer",
    "import-attributes",
    "source-phase-imports",
    "decorators",
    "explicit-resource-management",
    "regexp-dotall",
    "regexp-lookbehind",
    "regexp-named-groups",
    "regexp-unicode-property-escapes",
    "regexp-match-indices",
    "regexp-v-flag",
    "globalThis",
]);

export function isOutOfScope(relFile, meta) {
    const posix = relFile.replace(/\\/g, "/").replace(/^test\//, "");
    for (const prefix of OUT_OF_SCOPE_DIRS) {
        if (posix === prefix || posix.startsWith(prefix + "/")) {
            return `dir:${prefix}`;
        }
    }
    for (const feat of meta.features) {
        if (OUT_OF_SCOPE_FEATURES.has(feat)) {
            return `feature:${feat}`;
        }
    }
    return null;
}
