// Features/folders intentionally outside jsc's static compilation target.
// Reported separately from the raw score so both numbers stay transparent.
export const OUT_OF_SCOPE_DIRS = [
    "language/eval-code",
    "language/statements/with",
    "language/expressions/dynamic-import",
    "language/import/import-defer",
    "language/import/import-bytes",
    "language/import/import-attributes",
    "language/module-code/import-attributes",
    "language/module-code/source-phase-import",
    "language/expressions/import.meta",
    "language/expressions/delete",
    "language/expressions/in",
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

function stripCommentsAndStrings(src) {
    let out = "";
    let i = 0;
    const len = src.length;
    const tmplBraces = [];
    let lastSig = "";

    const canStartRegex = () =>
        lastSig === "" || "=(,[!&|?:;{}~^+-*%<>".includes(lastSig);

    while (i < len) {
        const ch = src[i];
        const next = src[i + 1];

        if (ch === "/" && next === "/") {
            i += 2;
            while (
                i < len &&
                src[i] !== "\n" &&
                src[i] !== "\r" &&
                src[i] !== "\u2028" &&
                src[i] !== "\u2029"
            )
                i++;
            out += " ";
            continue;
        }
        if (ch === "/" && next === "*") {
            i += 2;
            while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++;
            i += 2;
            out += " ";
            continue;
        }
        if (ch === "'" || ch === '"') {
            const q = ch;
            i++;
            while (i < len && src[i] !== q) {
                if (src[i] === "\\") i++;
                i++;
            }
            i++;
            out += ' "" ';
            lastSig = '"';
            continue;
        }
        if (ch === "`") {
            i++;
            while (i < len && src[i] !== "`") {
                if (src[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (src[i] === "$" && src[i + 1] === "{") {
                    i += 2;
                    tmplBraces.push(1);
                    out += " ( ";
                    lastSig = "(";
                    break;
                }
                i++;
            }
            if (tmplBraces.length === 0 || src[i] === "`") {
                i++;
                out += ' "" ';
                lastSig = '"';
            }
            continue;
        }
        if (ch === "/" && canStartRegex()) {
            i++;
            let inClass = false;
            while (i < len) {
                const rc = src[i];
                if (rc === "\\") {
                    i += 2;
                    continue;
                }
                if (rc === "[") inClass = true;
                else if (rc === "]") inClass = false;
                else if (rc === "/" && !inClass) break;
                else if (rc === "\n" || rc === "\r") break;
                i++;
            }
            if (src[i] === "/") {
                i++;
                while (i < len && /[a-z]/i.test(src[i])) i++;
            }
            out += " /x/ ";
            lastSig = "x";
            continue;
        }
        if (tmplBraces.length > 0) {
            if (ch === "{") tmplBraces[tmplBraces.length - 1]++;
            else if (ch === "}") {
                tmplBraces[tmplBraces.length - 1]--;
                if (tmplBraces[tmplBraces.length - 1] === 0) {
                    tmplBraces.pop();
                    i++;
                    while (i < len && src[i] !== "`") {
                        if (src[i] === "\\") {
                            i += 2;
                            continue;
                        }
                        if (src[i] === "$" && src[i + 1] === "{") {
                            i += 2;
                            tmplBraces.push(1);
                            out += " , ";
                            lastSig = ",";
                            break;
                        }
                        i++;
                    }
                    if (src[i] === "`") {
                        i++;
                        out += " ) ";
                        lastSig = ")";
                    }
                    continue;
                }
            }
        }
        out += ch;
        if (!/\s/.test(ch)) lastSig = ch;
        i++;
    }
    return out;
}

const OUT_OF_SCOPE_PATTERNS = [
    ["construct:eval", /(?<![.\w$])eval\b(?!\s*:)/],
    ["construct:with", /(?:^|[;{}\n])\s*with\s*\(/],
    ["construct:Function-ctor", /(?<![.\w$])Function\s*\(/],
    ["construct:generator", /\bfunction\s*\*/],
    ["construct:dynamic-import", /(?<![.\w$])import\s*\(/],
];

export function detectOutOfScopeConstruct(rawSource) {
    const code = stripCommentsAndStrings(rawSource);
    for (const [reason, re] of OUT_OF_SCOPE_PATTERNS) {
        if (re.test(code)) return reason;
    }
    return null;
}

const IMPOSSIBLE_REASONS = new Set([
    "dir:language/eval-code",
    "dir:language/statements/with",
    "construct:eval",
    "construct:with",
    "construct:Function-ctor",
]);

export function isImpossibleReason(oosReason) {
    return oosReason !== null && IMPOSSIBLE_REASONS.has(oosReason);
}

export function isOutOfScope(relFile, meta, rawSource = null) {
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
    if (rawSource) {
        const construct = detectOutOfScopeConstruct(rawSource);
        if (construct) return construct;
    }
    return null;
}
