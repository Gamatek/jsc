import fs from "node:fs";
import path from "node:path";

export function parseFrontmatter(source) {
    const start = source.indexOf("/*---");
    const end = source.indexOf("---*/");
    if (start === -1 || end === -1 || end < start) {
        return { flags: [], includes: [], features: [], negative: null };
    }
    const yaml = source.slice(start + 5, end);

    const parseInlineList = (key) => {
        const m = yaml.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`));
        return m
            ? m[1]
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
            : [];
    };

    const flags = parseInlineList("flags");
    const includes = parseInlineList("includes");
    const features = parseInlineList("features");

    let negative = null;
    const negBlock = yaml.match(/negative:\s*\n([\s\S]*?)(?:\n\S|$)/);
    if (negBlock) {
        const phaseM = negBlock[1].match(/phase:\s*(\S+)/);
        const typeM = negBlock[1].match(/type:\s*(\S+)/);
        negative = {
            phase: phaseM ? phaseM[1] : null,
            type: typeM ? typeM[1] : null,
        };
    }

    return { flags, includes, features, negative };
}

export function collectTestFiles(targetPath) {
    const results = [];
    if (!fs.existsSync(targetPath)) return results;
    const stat = fs.statSync(targetPath);
    if (stat.isFile()) {
        if (targetPath.endsWith(".js") && !targetPath.includes("_FIXTURE")) {
            results.push(targetPath);
        }
        return results;
    }

    function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (
                entry.name.endsWith(".js") &&
                !entry.name.includes("_FIXTURE")
            ) {
                results.push(full);
            }
        }
    }
    walk(targetPath);
    return results.sort();
}

export function hasDoNotEvaluate(source) {
    // `$` is not a `\w` char, so `\b\$DONOTEVALUATE` fails after whitespace or `(`
    return /(?<![\w$])\$DONOTEVALUATE\b/.test(source);
}

export function buildHarness(source, meta) {
    const lines = [];
    let transformed = source;

    if (/\bTest262Error\b/.test(source)) {
        lines.push(
            `class Test262Error { constructor(msg = "") { this.name = "Test262Error"; this.message = msg; } }`,
        );
    }

    if (/\bassert\.sameValue\s*\(/.test(transformed)) {
        lines.push(
            `function __t262_sameValue(a, b, msg = "sameValue failed") { if (a !== b) throw new Error(msg); }`,
        );
        transformed = transformed.replace(
            /\bassert\.sameValue\s*\(/g,
            "__t262_sameValue(",
        );
    }

    if (/\bassert\.notSameValue\s*\(/.test(transformed)) {
        lines.push(
            `function __t262_notSameValue(a, b, msg = "notSameValue failed") { if (a === b) throw new Error(msg); }`,
        );
        transformed = transformed.replace(
            /\bassert\.notSameValue\s*\(/g,
            "__t262_notSameValue(",
        );
    }

    if (/\bassert\.throws\s*\(/.test(transformed)) {
        lines.push(
            `function __t262_throws(ctor, fn, msg = "Expected throw") { let ok = false; try { fn(); } catch (e) { ok = true; } if (!ok) throw new Error(msg); }`,
        );
        transformed = transformed
            .replace(
                /\bassert\.throws\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*,/g,
                '__t262_throws("$1",',
            )
            .replace(/\bassert\.throws\s*\(/g, "__t262_throws(");
    }

    if (/\bassert\s*\(/.test(transformed)) {
        lines.push(
            `function assert(cond, msg = "Assertion failed") { if (!cond) throw new Error(msg); }`,
        );
    }

    if (hasDoNotEvaluate(source)) {
        lines.push(
            `function $DONOTEVALUATE() { throw new Error("Should not evaluate"); }`,
        );
    }

    if (meta.flags.includes("async")) {
        lines.push(`function $DONE() {}`);
    }

    return lines.length > 0
        ? `${lines.join("\n")}\n${transformed}`
        : transformed;
}
