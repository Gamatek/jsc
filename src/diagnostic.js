import path from "node:path";
import { supportsColor } from "./cli/ui.js";

const ERROR_CATEGORIES = Object.freeze({
    LexerError: "syntax",
    ParseError: "syntax",
    SemanticError: "type",
    ModuleError: "module",
    ProjectError: "project",
    CliArgError: "cli",
});

function getCategory(err) {
    return ERROR_CATEGORIES[err?.name] ?? "error";
}

function stripErrorPrefix(message) {
    return (message || "")
        .replace(/^(?:Lexical|Syntax|Semantic) error \(\d+:\d+\):\s*/, "")
        .replace(/^Module error:\s*/, "");
}

function formatLocation(filePath, line, col, cwd) {
    if (!filePath) return `<input>:${line}:${col}`;
    const rel = path.relative(cwd, path.resolve(filePath));
    const display =
        rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : filePath;
    return `${display}:${line}:${col}`;
}

function measureTokenSpan(lineText, offset) {
    if (!lineText || offset >= lineText.length) return 1;
    const slice = lineText.slice(offset);
    const match = slice.match(
        /^(?:[A-Za-z_$#][A-Za-z0-9_$]*|[0-9][0-9_]*(?:\.[0-9_]+)?|"[^"\n]*"|'[^'\n]*'|===|!==|>>>=|>>>|<<=|>>=|\?\?=|==|!=|<=|>=|&&|\|\||\*\*|\+\+|--|\+=|-=|\*=|\/=|%=|\?\?|=>)/,
    );
    return match ? Math.max(1, match[0].length) : 1;
}

export function getDiagnosticHint(cleanMsg, err = null) {
    if (err?.help) return err.help;
    if (
        /Type mismatch: expected '(?:string|number)', got '(?:number|string)'/.test(
            cleanMsg,
        )
    ) {
        return "jsc does not implicitly coerce between string and number; use String(...), Number(...), or `${...}`";
    }
    if (/Cannot (?:reassign|mutate) constant variable/.test(cleanMsg)) {
        return "declare the variable with 'let' instead of 'const' if it needs to be mutated";
    }
    if (/Cannot infer type for parameter/.test(cleanMsg)) {
        return "call this function at least once so jsc can infer its parameter types";
    }
    if (/Operator '\+' cannot be applied to type/.test(cleanMsg)) {
        return "operator '+' only supports 'number' or 'string'; convert operands explicitly with String(...) or Number(...)";
    }
    if (/Node\.js built-in module/.test(cleanMsg)) {
        return "Node.js built-in modules are not implemented in jsc's C99 runtime yet";
    }
    if (/Cannot resolve module/.test(cleanMsg)) {
        return "check the import path or verify the package is installed in node_modules";
    }
    if (/Package subpath .* is not exported/.test(cleanMsg)) {
        return "check the package's 'exports' field in package.json";
    }
    if (/Only relative ES module imports are supported/.test(cleanMsg)) {
        return "use a relative module path starting with './' or '../'";
    }
    if (
        /Dynamic computed class member names are not supported yet/.test(
            cleanMsg,
        )
    ) {
        return "class member keys must be static identifiers or constant literals (e.g. 'foo' or ['foo'])";
    }
    if (
        /^(?:Variable|Function) '(?:Object|Symbol|eval|RegExp|Proxy|Reflect)' is not declared/.test(
            cleanMsg,
        )
    ) {
        return "this dynamic JavaScript built-in is not supported yet";
    }
    return null;
}

/**
 * Formats a compiler error with Rust/JS-style source context, token underline, and hints.
 * Falls back cleanly when line/col/source metadata is unavailable.
 * @param {Error & { line?: number, col?: number, filePath?: string, source?: string, help?: string }} err
 * @param {{ colorMode?: string, cwd?: string }} [options]
 * @returns {string}
 */
export function formatDiagnostic(
    err,
    { colorMode = "auto", cwd = process.cwd() } = {},
) {
    const color = supportsColor(colorMode, process.stderr);
    const redBold = (s) => (color ? `\x1b[1;31m${s}\x1b[0m` : s);
    const cyan = (s) => (color ? `\x1b[36m${s}\x1b[0m` : s);
    const yellow = (s) => (color ? `\x1b[33m${s}\x1b[0m` : s);
    const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);

    const category = getCategory(err);
    const cleanMsg = stripErrorPrefix(err?.message ?? String(err));
    const header =
        category === "error"
            ? `${redBold("error")}: ${cleanMsg}`
            : `${redBold(`error[${category}]`)}: ${cleanMsg}`;

    if (
        !err ||
        typeof err.line !== "number" ||
        typeof err.col !== "number" ||
        err.line < 1 ||
        !err.source
    ) {
        const hint = getDiagnosticHint(cleanMsg, err);
        return hint ? `${header}\n  ${yellow("help:")} ${hint}` : header;
    }

    const lines = err.source.replace(/\r\n/g, "\n").split("\n");
    const lineIdx = err.line - 1;
    const gutterWidth = String(err.line).length;
    const pad = " ".repeat(gutterWidth);
    const location = formatLocation(err.filePath, err.line, err.col, cwd);

    const out = [header, `${cyan(`  --> ${location}`)}`, `${cyan(`${pad} |`)}`];

    if (lineIdx > 0 && lines[lineIdx - 1] !== undefined) {
        const prevNum = String(err.line - 1).padStart(gutterWidth, " ");
        out.push(dim(`${prevNum} | ${lines[lineIdx - 1]}`));
    }

    if (lines[lineIdx] !== undefined) {
        const curLine = lines[lineIdx];
        const curNum = String(err.line).padStart(gutterWidth, " ");
        const caretOffset = Math.max(0, err.col - 1);
        const spanLen = measureTokenSpan(curLine, caretOffset);
        out.push(`${cyan(`${curNum} |`)} ${curLine}`);
        out.push(
            `${cyan(`${pad} |`)} ${" ".repeat(caretOffset)}${redBold("^".repeat(spanLen))}`,
        );
    }

    const hint = getDiagnosticHint(cleanMsg, err);
    if (hint) {
        out.push(`${cyan(`${pad} |`)}`);
        out.push(`  ${yellow("help:")} ${hint}`);
    }

    return out.join("\n");
}

export function formatBuildFailure(
    durationMs = null,
    { colorMode = "auto" } = {},
) {
    const color = supportsColor(colorMode, process.stderr);
    const redBold = (s) => (color ? `\x1b[1;31m${s}\x1b[0m` : s);
    const dim = (s) => (color ? `\x1b[2m${s}\x1b[0m` : s);
    const timePart =
        typeof durationMs === "number"
            ? ` ${dim(`in ${durationMs >= 1000 ? `${(durationMs / 1000).toFixed(2)}s` : `${Math.round(durationMs)}ms`}`)}`
            : "";
    return `${redBold("✗")} build failed${timePart}`;
}
