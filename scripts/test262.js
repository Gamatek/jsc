import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileSourceToIR, compileFile, detectToolchain } from "../src/compiler.js";
import { generateTest262SVG } from "./test262-svg.js";

const DEFAULT_ROOT = path.resolve("vendor/test262");

// Features/folders intentionally outside jsc's static compilation target.
// Reported separately from the raw score so both numbers stay transparent.
const OUT_OF_SCOPE_DIRS = [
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

const OUT_OF_SCOPE_FEATURES = new Set([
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

function isOutOfScope(relFile, meta) {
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

function formatDelta(diff, suffix = "") {
    if (diff === 0) return `0${suffix}`;
    return diff > 0 ? `+${diff}${suffix}` : `${diff}${suffix}`;
}

function parseFrontmatter(source) {
    const start = source.indexOf("/*---");
    const end = source.indexOf("---*/");
    if (start === -1 || end === -1 || end < start) {
        return { flags: [], includes: [], features: [], negative: null };
    }
    const yaml = source.slice(start + 5, end);

    const parseInlineList = (key) => {
        const m = yaml.match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`));
        return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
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

function collectTestFiles(targetPath) {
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
            } else if (entry.name.endsWith(".js") && !entry.name.includes("_FIXTURE")) {
                results.push(full);
            }
        }
    }
    walk(targetPath);
    return results.sort();
}

function hasDoNotEvaluate(source) {
    // `$` is not a `\w` char, so `\b\$DONOTEVALUATE` fails after whitespace or `(`
    return /(?<![\w$])\$DONOTEVALUATE\b/.test(source);
}

function buildHarness(source, meta) {
    const lines = [];
    const usesAssertMember = /\bassert\s*\./.test(source);
    const usesAssertCall = /\bassert\s*\(/.test(source);

    if (/\bTest262Error\b/.test(source)) {
        lines.push(`class Test262Error { constructor(msg = "") { this.name = "Test262Error"; this.message = msg; } }`);
    }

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

    if (hasDoNotEvaluate(source)) {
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
    return firstLine.replace(/\(\d+:\d+\)/g, "(L:C)");
}

function generalizeReason(reason) {
    return reason
        .replace(/^(?:Lexical|Syntax|Semantic) error \(L:C\):\s*/, "")
        .replace(/Variable '[^']+' is not declared/, "Variable '<X>' is not declared")
        .replace(/Function '[^']+' is not declared/, "Function '<X>' is not declared")
        .replace(/Class '[^']+' is not declared/, "Class '<X>' is not declared")
        .replace(/Type mismatch: expected '[^']+', got '[^']+'/, "Type mismatch: expected '<A>', got '<B>'")
        .replace(/Duplicate parameter '[^']+' in function '[^']+'/, "Duplicate parameter in function")
        .replace(/Function '[^']+' expects \d+ argument\(s\), got \d+/, "Function arity mismatch (direct call)")
        .replace(/Function arity mismatch: expected \d+ parameter\(s\), got \d+/, "Function arity mismatch (indirect call)")
        .replace(/Property '[^']+' does not exist on class '[^']+'/, "Missing property on class")
        .replace(/Property '[^']+' does not exist on object type '.*'/, "Missing property on object")
        .replace(/Method '[^']+' does not exist on (?:class|superclass) '[^']+'/, "Missing method on class")
        .replace(/Unexpected character '[^']+'/, "Unexpected character '<ch>'")
        .replace(/Unexpected token '[^']+'/, "Unexpected token '<tok>'")
        .replace(/Unsupported (?:binary|unary) operator '[^']+'/, "Unsupported operator")
        .replace(/Unsupported \w+ (?:method|constant) '[^']+'/, "Unsupported built-in member")
        .replace(/Cannot reassign constant variable '[^']+'/, "Cannot reassign const")
        .replace(/Cannot mutate constant variable '[^']+'/, "Cannot mutate const")
        .replace(/Runtime exit \d+:.*$/, "Runtime non-zero exit");
}

function getBucket(relFile, subpath) {
    const posixRel = relFile.replace(/\\/g, "/");
    const normSub = subpath.replace(/\\/g, "/").replace(/\/+$/, "");
    const stripped = posixRel.startsWith(normSub + "/")
        ? posixRel.slice(normSub.length + 1)
        : posixRel;
    const dirParts = stripped.split("/").slice(0, -1);
    if (dirParts.length === 0) return normSub || "(root)";
    return dirParts.slice(0, 2).join("/");
}

function addSample(map, key, sample, phase = null) {
    let entry = map.get(key);
    if (!entry) {
        entry = { count: 0, phase, samples: [] };
        map.set(key, entry);
    }
    entry.count++;
    if (entry.samples.length < 3) {
        entry.samples.push(sample.replace(/\\/g, "/"));
    }
}

function main() {
    const args = process.argv.slice(2);
    let subpath = "test/language";
    let limit = 0;
    let checkOnly = false;
    let verbose = false;
    let topErrors = 15;
    let svgPath = null;
    let savePath = null;
    let comparePath = null;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--limit") limit = Number(args[++i]);
        else if (arg === "--check-only") checkOnly = true;
        else if (arg === "--verbose" || arg === "-v") verbose = true;
        else if (arg === "--top") topErrors = Number(args[++i]);
        else if (arg === "--svg") svgPath = args[++i];
        else if (arg === "--save") savePath = args[++i];
        else if (arg === "--compare") comparePath = args[++i];
        else if (arg === "-h" || arg === "--help") {
            console.log(`Usage: node scripts/test262.js [subpath] [options]

Options:
    --check-only          Run Lexer -> Parser -> Analyzer -> LLVM IR only (fast)
    --limit <N>           Max tests to run (default: 0 = all)
    --top <N>             Number of top failure reasons to show (default: 15)
    --svg <file.svg>      Write a transparent SVG dashboard
    --save <file.json>    Save baseline snapshot for future comparisons
    --compare <file.json> Compare current run against a saved baseline
    -v, --verbose         Print each failing test file and error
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
        console.error(`No test262 *.js files found under: ${targetDir}`);
        process.exit(1);
    }
    if (limit > 0 && files.length > limit) {
        files = files.slice(0, limit);
    }

    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let corePassed = 0;
    let coreFailed = 0;
    let outOfScopeCount = 0;
    const skipReasons = new Map();
    const phaseCounts = new Map();
    const reasonCounts = new Map();
    const patternCounts = new Map();
    const corePatternCounts = new Map();
    const bucketStats = new Map();
    const missingSymbols = new Map();
    const featureCounts = new Map();

    const bumpSkip = (reason, bucket) => {
        skipped++;
        skipReasons.set(reason, (skipReasons.get(reason) ?? 0) + 1);
        bucket.skipped++;
    };

    const recordPass = (bucket, oosReason) => {
        passed++;
        bucket.passed++;
        if (!oosReason) {
            corePassed++;
            bucket.corePassed++;
        }
    };

    const recordFailure = (rel, phase, reason, meta, bucket, oosReason) => {
        failed++;
        bucket.failed++;
        phaseCounts.set(phase, (phaseCounts.get(phase) ?? 0) + 1);
        addSample(reasonCounts, reason, rel, phase);
        const gen = generalizeReason(reason);
        addSample(patternCounts, gen, rel, phase);
        if (!oosReason) {
            coreFailed++;
            bucket.coreFailed++;
            addSample(corePatternCounts, gen, rel, phase);
            if (phase === "LexerError" || phase === "ParseError") bucket.coreParse++;
            else if (phase === "SemanticError") bucket.coreSemantic++;
            else bucket.coreOther++;
        }

        if (phase === "LexerError" || phase === "ParseError") bucket.parse++;
        else if (phase === "SemanticError") bucket.semantic++;
        else bucket.other++;

        if (!oosReason) {
            const symMatch = reason.match(/(?:Variable|Function|Class) '([^']+)' is not declared/);
            if (symMatch) {
                missingSymbols.set(symMatch[1], (missingSymbols.get(symMatch[1]) ?? 0) + 1);
            }
            for (const feat of meta.features) {
                featureCounts.set(feat, (featureCounts.get(feat) ?? 0) + 1);
            }
        }
        if (verbose) console.log(`FAIL ${rel}: ${reason}`);
    };

    const tStart = performance.now();
    const tempDir = checkOnly ? null : fs.mkdtempSync(path.join(os.tmpdir(), "jsc-t262-"));

    try {
        for (let idx = 0; idx < files.length; idx++) {
            if (idx > 0 && idx % 1000 === 0) {
                process.stderr.write(`  ... ${idx} / ${files.length} processed\n`);
            }
            const file = files[idx];
            const rel = path.relative(DEFAULT_ROOT, file);
            const bucketKey = getBucket(rel, subpath);
            let bucket = bucketStats.get(bucketKey);
            if (!bucket) {
                bucket = { passed: 0, failed: 0, skipped: 0, parse: 0, semantic: 0, other: 0, corePassed: 0, coreFailed: 0, coreParse: 0, coreSemantic: 0, coreOther: 0 };
                bucketStats.set(bucketKey, bucket);
            }

            const rawSource = fs.readFileSync(file, "utf8");
            const meta = parseFrontmatter(rawSource);

            if (meta.includes.length > 0) {
                bumpSkip("requires harness includes", bucket);
                continue;
            }
            if (meta.flags.includes("raw")) {
                bumpSkip("raw flag", bucket);
                continue;
            }

            const oosReason = isOutOfScope(rel, meta);
            if (oosReason) outOfScopeCount++;
            bucket.outOfScope = Boolean(oosReason);

            const isNegativeParse = meta.negative && meta.negative.phase === "parse";
            const isNegativeRuntime = meta.negative && meta.negative.phase === "runtime";
            if (isNegativeParse && hasDoNotEvaluate(rawSource)) {
                bumpSkip("negative parse with $DONOTEVALUATE", bucket);
                continue;
            }
            const prepared = isNegativeParse ? rawSource : buildHarness(rawSource, meta);

            try {
                if (checkOnly) {
                    compileSourceToIR(prepared);
                    if (isNegativeParse) {
                        recordFailure(rel, "NegativeParse", "Expected parse error, but compiled successfully", meta, bucket, oosReason);
                    } else {
                        recordPass(bucket, oosReason);
                    }
                } else {
                    const jsFile = path.join(tempDir, `t_${idx}.js`);
                    const outFile = path.join(tempDir, `t_${idx}`);
                    fs.writeFileSync(jsFile, prepared, "utf8");
                    const compiled = compileFile({ inputPath: jsFile, outputPath: outFile });
                    if (isNegativeParse) {
                        recordFailure(rel, "NegativeParse", "Expected parse error, but compiled successfully", meta, bucket, oosReason);
                        continue;
                    }
                    const runRes = spawnSync(compiled.outputPath, [], { encoding: "utf8", timeout: 5000 });
                    const ok = isNegativeRuntime ? runRes.status !== 0 : runRes.status === 0;
                    if (ok) {
                        recordPass(bucket, oosReason);
                    } else {
                        const reason = isNegativeRuntime
                            ? "Expected runtime error, but exited 0"
                            : `Runtime exit ${runRes.status}: ${(runRes.stderr || "").trim().split("\n")[0] || "error"}`;
                        recordFailure(rel, "Runtime", reason, meta, bucket, oosReason);
                    }
                }
            } catch (err) {
                if (isNegativeParse && (err.name === "LexerError" || err.name === "ParseError")) {
                    recordPass(bucket, oosReason);
                    continue;
                }
                const phase = err.name || "Error";
                const reason = normalizeErrorReason(err);
                recordFailure(rel, phase, reason, meta, bucket, oosReason);
            }
        }
    } finally {
        if (tempDir) {
            try {
                fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
            } catch {
                // ignore transient OS lock
            }
        }
    }

    const durationMs = performance.now() - tStart;
    const executed = passed + failed;
    const pct = executed > 0 ? ((passed / executed) * 100).toFixed(1) : "0.0";
    const coreExecuted = corePassed + coreFailed;
    const corePct = coreExecuted > 0 ? ((corePassed / coreExecuted) * 100).toFixed(1) : "0.0";
    const mode = checkOnly ? "check-only (Lexer -> Parser -> Analyzer -> LLVM IR)" : "compile & run";

    let baseline = null;
    if (comparePath) {
        if (!fs.existsSync(comparePath)) {
            console.error(`Baseline file not found: ${comparePath}`);
            process.exit(1);
        }
        baseline = JSON.parse(fs.readFileSync(comparePath, "utf8"));
    }

    console.log(`\n=== test262 Progress (${subpath}) ===`);
    console.log(`Mode:         ${mode}`);
    console.log(`Duration:     ${(durationMs / 1000).toFixed(2)}s`);
    console.log(`Core JS:      ${corePassed} / ${coreExecuted} (${corePct}%)`);
    console.log(`Raw (all):    ${passed} / ${executed} (${pct}%)`);
    console.log(`Out-of-scope: ${outOfScopeCount}`);
    console.log(`Skipped:      ${skipped} / ${files.length}`);

    if (baseline) {
        const dCore = corePassed - (baseline.corePassed ?? 0);
        const dCorePct = Number(corePct) - Number(baseline.corePct ?? 0);
        const dRaw = passed - (baseline.passed ?? 0);
        console.log(`\nDelta vs ${comparePath}:`);
        console.log(`  Core JS:  ${formatDelta(dCore)} tests (${formatDelta(Number(dCorePct.toFixed(2)), "%")})`);
        console.log(`  Raw:      ${formatDelta(dRaw)} tests`);

        const bucketDeltas = [];
        for (const [name, s] of bucketStats.entries()) {
            const prev = baseline.buckets?.[name];
            if (!prev) continue;
            const diff = s.passed - prev.passed;
            if (diff !== 0) bucketDeltas.push([name, diff, prev.passed, s.passed]);
        }
        if (bucketDeltas.length > 0) {
            console.log("  Changed subfolders:");
            for (const [name, diff, before, after] of bucketDeltas.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 15)) {
                console.log(`    ${formatDelta(diff).padStart(5)}  ${name} (${before} -> ${after})`);
            }
        }
    }

    if (phaseCounts.size > 0) {
        console.log("\nFailures by phase:");
        for (const [phase, count] of [...phaseCounts.entries()].sort((a, b) => b[1] - a[1])) {
            console.log(`  ${String(count).padStart(5)}  ${phase}`);
        }
    }

    if (corePatternCounts.size > 0) {
        console.log(`\nTop ${topErrors} Core JS failure families:`);
        for (const [pat, info] of [...corePatternCounts.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, topErrors)) {
            console.log(`  ${String(info.count).padStart(5)}  ${pat}`);
        }
    }

    if (missingSymbols.size > 0) {
        console.log("\nTop 10 missing Core JS globals / functions / classes:");
        for (const [sym, count] of [...missingSymbols.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
            console.log(`  ${String(count).padStart(5)}  ${sym}`);
        }
    }

    if (svgPath) {
        const svg = generateTest262SVG({
            subpath,
            corePassed,
            coreFailed,
            coreExecuted,
            passed,
            executed,
            skipped,
            outOfScopeCount,
            bucketStats,
            corePatternCounts,
        });
        fs.mkdirSync(path.dirname(path.resolve(svgPath)), { recursive: true });
        fs.writeFileSync(svgPath, svg, "utf8");
        console.log(`\nSVG dashboard saved to: ${svgPath}`);
    }

    const summaryPayload = {
        timestamp: new Date().toISOString(),
        subpath,
        mode,
        durationMs,
        totalFiles: files.length,
        executed,
        passed,
        failed,
        skipped,
        corePassed,
        coreFailed,
        coreExecuted,
        corePct,
        rawPct: pct,
        outOfScopeCount,
        skipReasons: Object.fromEntries(skipReasons),
        phaseCounts: Object.fromEntries(phaseCounts),
        buckets: Object.fromEntries(bucketStats),
        missingSymbols: Object.fromEntries([...missingSymbols.entries()].sort((a, b) => b[1] - a[1])),
        features: Object.fromEntries([...featureCounts.entries()].sort((a, b) => b[1] - a[1])),
        coreFailureFamilies: Object.fromEntries([...corePatternCounts.entries()].sort((a, b) => b[1].count - a[1].count)),
        failureFamilies: Object.fromEntries([...patternCounts.entries()].sort((a, b) => b[1].count - a[1].count)),
        exactReasons: Object.fromEntries([...reasonCounts.entries()].sort((a, b) => b[1].count - a[1].count)),
    };

    if (savePath) {
        fs.mkdirSync(path.dirname(path.resolve(savePath)), { recursive: true });
        fs.writeFileSync(savePath, JSON.stringify(summaryPayload, null, 2), "utf8");
        console.log(`Baseline saved to: ${savePath}`);
    }

}

main();
