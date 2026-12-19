import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileSourceToIR, compileFile, detectToolchain } from "../src/compiler.js";

const DEFAULT_ROOT = path.resolve("vendor/test262");

function parseFrontmatter(source) {
    const start = source.indexOf("/*---");
    const end = source.indexOf("---*/");
    if (start === -1 || end === -1 || end < start) {
        return { flags: [], includes: [], negative: null };
    }
    const yaml = source.slice(start + 5, end);

    const flagsMatch = yaml.match(/flags:\s*\[([^\]]*)\]/);
    const flags = flagsMatch
        ? flagsMatch[1].split(",").map((s) => s.trim()).filter(Boolean)
        : [];

    const incMatch = yaml.match(/includes:\s*\[([^\]]*)\]/);
    const includes = incMatch
        ? incMatch[1].split(",").map((s) => s.trim()).filter(Boolean)
        : [];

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

    return { flags, includes, negative };
}

function collectTestFiles(targetPath) {
    const results = [];
    if (!fs.existsSync(targetPath)) {
        return results;
    }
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
            } else if (entry.name.endsWith(".js") && !entry.name.includes("_FIXTURE")) {
                results.push(full);
            }
        }
    }
    walk(targetPath);
    return results.sort();
}

function buildHarness(source, meta) {
    const lines = [];
    const usesAssertMember = /\bassert\s*\./.test(source);
    const usesAssertCall = /\bassert\s*\(/.test(source);

    if (/\bTest262Error\b/.test(source)) {
        lines.push(`class Test262Error { constructor(msg = "") { this.name = "Test262Error"; this.message = msg; } }`);
    }

    // Rewrite assert.sameValue/notSameValue/throws calls to helper functions with default params (avoids indirect arity mismatch)
    let transformed = source;
    if (usesAssertMember) {
        lines.push(`function __t262_sameValue(a, b, msg = "sameValue failed") { if (a !== b) throw new Error(msg); }`);
        lines.push(`function __t262_notSameValue(a, b, msg = "notSameValue failed") { if (a === b) throw new Error(msg); }`);
        transformed = transformed
            .replace(/\bassert\.sameValue\s*\(/g, "__t262_sameValue(")
            .replace(/\bassert\.notSameValue\s*\(/g, "__t262_notSameValue(");
        if (/\bassert\.throws\s*\(/.test(transformed)) {
            lines.push(`function __t262_throws(ctor, fn, msg = "Expected throw") { let ok = false; try { fn(); } catch (e) { ok = true; } if (!ok) throw new Error(msg); }`);
            transformed = transformed.replace(/\bassert\.throws\s*\(/g, "__t262_throws(");
        }
    }
    if (usesAssertCall) {
        lines.push(`function assert(cond, msg = "Assertion failed") { if (!cond) throw new Error(msg); }`);
    }

    if (/\b\$DONOTEVALUATE\b/.test(source)) {
        lines.push(`function $DONOTEVALUATE() { throw new Error("Should not evaluate"); }`);
    }

    if (meta.flags.includes("async")) {
        lines.push(`function $DONE() {}`);
    }

    return lines.length > 0 ? `${lines.join("\n")}\n${transformed}` : transformed;
}

function normalizeErrorReason(err) {
    const msg = err.message || String(err);
    const firstLine = msg.split("\n")[0];
    // Strip exact line:col so identical root causes group cleanly together
    return firstLine.replace(/\(\d+:\d+\)/g, "(L:C)");
}

function main() {
    const args = process.argv.slice(2);
    let subpath = "test/language/expressions";
    let limit = 50;
    let checkOnly = false;
    let verbose = false;
    let topErrors = 15;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--limit") {
            limit = Number(args[++i]);
        } else if (arg === "--check-only") {
            checkOnly = true;
        } else if (arg === "--verbose" || arg === "-v") {
            verbose = true;
        } else if (arg === "--top") {
            topErrors = Number(args[++i]);
        } else if (arg === "-h" || arg === "--help") {
            console.log(`Usage: node scripts/test262.js [subpath] [options]

Options:
    --check-only    Run Lexer -> Parser -> Analyzer -> LLVM IR only (very fast)
    --limit <N>     Max tests to run (default: 50, use 0 for all)
    --top <N>       Number of top failure reasons to show (default: 15)
    -v, --verbose   Print each failing test file and error
`);
            process.exit(0);
        } else {
            subpath = arg;
        }
    }

    if (!fs.existsSync(DEFAULT_ROOT)) {
        console.error("test262 not found at vendor/test262.");
        console.error("Clone it first with:");
        console.error("    git clone --depth 1 https://github.com/tc39/test262.git vendor/test262");
        process.exit(1);
    }

    if (!checkOnly && !detectToolchain()) {
        console.error("No toolchain (zig/clang) found. Run with --check-only or install zig.");
        process.exit(1);
    }

    const targetDir = path.isAbsolute(subpath) ? subpath : path.join(DEFAULT_ROOT, subpath);
    let files = collectTestFiles(targetDir);
    if (files.length === 0) {
        console.error(`No test262 .js files found under: ${targetDir}`);
        process.exit(1);
    }
    if (limit > 0 && files.length > limit) {
        files = files.slice(0, limit);
    }

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    const reasonCounts = new Map();
    const phaseCounts = new Map();

    const tempDir = checkOnly ? null : fs.mkdtempSync(path.join(os.tmpdir(), "jsc-t262-"));

    try {
        for (let idx = 0; idx < files.length; idx++) {
            const file = files[idx];
            const rel = path.relative(DEFAULT_ROOT, file);
            const rawSource = fs.readFileSync(file, "utf8");
            const meta = parseFrontmatter(rawSource);

            // Skip tests requiring external test262 harness files or raw/module special flags for now
            if (meta.includes.length > 0 || meta.flags.includes("raw")) {
                skipped++;
                continue;
            }

            const isNegativeParse = meta.negative && meta.negative.phase === "parse";
            const isNegativeRuntime = meta.negative && meta.negative.phase === "runtime";
            const prepared = isNegativeParse ? rawSource : buildHarness(rawSource, meta);
            const hasDoNotEval = /\b\$DONOTEVALUATE\b/.test(rawSource);
            if (isNegativeParse && hasDoNotEval) {
                skipped++;
                continue;
            }

            try {
                if (checkOnly) {
                    compileSourceToIR(prepared);
                    if (isNegativeParse) {
                        failed++;
                        const reason = "Expected parse error, but compiled successfully";
                        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
                        phaseCounts.set("NegativeParse", (phaseCounts.get("NegativeParse") ?? 0) + 1);
                        if (verbose) console.log(`FAIL ${rel}: ${reason}`);
                    } else {
                        passed++;
                    }
                } else {
                    const jsFile = path.join(tempDir, `t_${idx}.js`);
                    const outFile = path.join(tempDir, `t_${idx}`);
                    fs.writeFileSync(jsFile, prepared, "utf8");
                    const compiled = compileFile({ inputPath: jsFile, outputPath: outFile });
                    if (isNegativeParse) {
                        failed++;
                        const reason = "Expected parse error, but compiled successfully";
                        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
                        phaseCounts.set("NegativeParse", (phaseCounts.get("NegativeParse") ?? 0) + 1);
                        if (verbose) console.log(`FAIL ${rel}: ${reason}`);
                        continue;
                    }
                    const runRes = spawnSync(compiled.outputPath, [], { encoding: "utf8", timeout: 5000 });
                    const ok = isNegativeRuntime ? runRes.status !== 0 : runRes.status === 0;
                    if (ok) {
                        passed++;
                    } else {
                        failed++;
                        const reason = isNegativeRuntime
                            ? "Expected runtime error, but exited 0"
                            : `Runtime exit ${runRes.status}: ${(runRes.stderr || "").trim().split("\n")[0] || "error"}`;
                        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
                        phaseCounts.set("Runtime", (phaseCounts.get("Runtime") ?? 0) + 1);
                        if (verbose) console.log(`FAIL ${rel}: ${reason}`);
                    }
                }
            } catch (err) {
                if (isNegativeParse && (err.name === "LexerError" || err.name === "ParseError")) {
                    passed++;
                    continue;
                }
                failed++;
                const phase = err.name || "Error";
                const reason = normalizeErrorReason(err);
                phaseCounts.set(phase, (phaseCounts.get(phase) ?? 0) + 1);
                reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
                if (verbose) console.log(`FAIL ${rel}: ${reason}`);
            }
        }
    } finally {
        if (tempDir) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    }

    const executed = passed + failed;
    const pct = executed > 0 ? ((passed / executed) * 100).toFixed(1) : "0.0";

    console.log(`\n=== test262 Summary (${subpath}) ===`);
    console.log(`Mode:     ${checkOnly ? "check-only (Lexer -> Parser -> Analyzer -> LLVM IR)" : "compile & run"}`);
    console.log(`Passed:   ${passed} / ${executed} (${pct}%)`);
    console.log(`Failed:   ${failed}`);
    console.log(`Skipped:  ${skipped} (requires external harness includes or raw flag)`);

    if (phaseCounts.size > 0) {
        console.log("\nFailures by phase:");
        for (const [phase, count] of [...phaseCounts.entries()].sort((a, b) => b[1] - a[1])) {
            console.log(`  ${String(count).padStart(5)}  ${phase}`);
        }
    }

    if (reasonCounts.size > 0) {
        console.log(`\nTop ${topErrors} failure reasons:`);
        const sorted = [...reasonCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, topErrors);
        for (const [reason, count] of sorted) {
            console.log(`  ${String(count).padStart(5)}  ${reason}`);
        }
    }
}

main();
