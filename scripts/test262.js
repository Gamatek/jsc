import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
    compileSourceToIR,
    compileFile,
    detectToolchain,
} from "../src/compiler.js";
import { generateTest262SVG } from "./test262/svg.js";
import { isImpossibleReason, isOutOfScope } from "./test262/scope.js";
import {
    buildHarness,
    collectTestFiles,
    hasDoNotEvaluate,
    parseFrontmatter,
} from "./test262/harness.js";
import {
    addSample,
    buildSnapshot,
    generalizeReason,
    getBucket,
    normalizeErrorReason,
    printSummary,
} from "./test262/report.js";

const DEFAULT_ROOT = path.resolve("vendor/test262");

function parseArgs(args) {
    const opts = {
        subpath: "test/language",
        limit: 0,
        checkOnly: false,
        verbose: false,
        topErrors: 15,
        svgPath: null,
        jsonPath: null,
        comparePath: null,
    };
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--limit") opts.limit = Number(args[++i]);
        else if (arg === "--check-only") opts.checkOnly = true;
        else if (arg === "--verbose" || arg === "-v") opts.verbose = true;
        else if (arg === "--top") opts.topErrors = Number(args[++i]);
        else if (arg === "--svg") opts.svgPath = args[++i];
        else if (arg === "--json") opts.jsonPath = args[++i];
        else if (arg === "--compare") opts.comparePath = args[++i];
        else if (arg === "-h" || arg === "--help") {
            console.log(`Usage: node scripts/test262.js [subpath] [options]

Options:
    --check-only          Run Lexer -> Parser -> Analyzer -> LLVM IR only (fast)
    --limit <N>           Max tests to run (default: 0 = all)
    --top <N>             Number of top failure reasons to show (default: 15)
    --json <file.json>    Save baseline snapshot for future comparisons
    --svg <file.svg>      Write a transparent SVG dashboard
    --compare <file.json> Compare current run against a saved baseline
    -v, --verbose         Print each failing test file and error
`);
            process.exit(0);
        } else {
            opts.subpath = arg;
        }
    }
    return opts;
}

function main() {
    const opts = parseArgs(process.argv.slice(2));

    if (!fs.existsSync(DEFAULT_ROOT)) {
        console.error("test262 not found at vendor/test262.");
        console.error(
            "Clone it first with:\n    git clone --depth 1 https://github.com/tc39/test262.git vendor/test262",
        );
        process.exit(1);
    }
    if (!opts.checkOnly && !detectToolchain()) {
        console.error(
            "No toolchain (zig/clang) found. Run with --check-only or install zig.",
        );
        process.exit(1);
    }

    const targetDir = path.isAbsolute(opts.subpath)
        ? opts.subpath
        : path.join(DEFAULT_ROOT, opts.subpath);
    let files = collectTestFiles(targetDir);
    if (files.length === 0) {
        console.error(`No test262 *.js files found under: ${targetDir}`);
        process.exit(1);
    }
    if (opts.limit > 0 && files.length > opts.limit)
        files = files.slice(0, opts.limit);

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
        if (isImpossibleReason(oosReason)) bucket.impossibleFailed++;
        phaseCounts.set(phase, (phaseCounts.get(phase) ?? 0) + 1);
        addSample(reasonCounts, reason, rel, phase);
        const gen = generalizeReason(reason);
        addSample(patternCounts, gen, rel, phase);

        if (phase === "LexerError" || phase === "ParseError") bucket.parse++;
        else if (phase === "SemanticError") bucket.semantic++;
        else bucket.other++;

        if (!oosReason) {
            coreFailed++;
            bucket.coreFailed++;
            addSample(corePatternCounts, gen, rel, phase);
            if (phase === "LexerError" || phase === "ParseError")
                bucket.coreParse++;
            else if (phase === "SemanticError") bucket.coreSemantic++;
            else bucket.coreOther++;

            const symMatch = reason.match(
                /(?:Variable|Function|Class) '([^']+)' is not declared/,
            );
            if (symMatch)
                missingSymbols.set(
                    symMatch[1],
                    (missingSymbols.get(symMatch[1]) ?? 0) + 1,
                );
            for (const feat of meta.features)
                featureCounts.set(feat, (featureCounts.get(feat) ?? 0) + 1);
        }
        if (opts.verbose) console.log(`FAIL ${rel}: ${reason}`);
    };

    const tStart = performance.now();
    const tempDir = opts.checkOnly
        ? null
        : fs.mkdtempSync(path.join(os.tmpdir(), "jsc-t262-"));

    try {
        for (let idx = 0; idx < files.length; idx++) {
            if (idx > 0 && idx % 1000 === 0)
                process.stderr.write(
                    `  ... ${idx} / ${files.length} processed\n`,
                );
            const file = files[idx];
            const rel = path.relative(DEFAULT_ROOT, file);
            const bucketKey = getBucket(rel, opts.subpath);
            let bucket = bucketStats.get(bucketKey);
            if (!bucket) {
                bucket = {
                    passed: 0,
                    failed: 0,
                    skipped: 0,
                    parse: 0,
                    semantic: 0,
                    other: 0,
                    corePassed: 0,
                    coreFailed: 0,
                    coreParse: 0,
                    coreSemantic: 0,
                    coreOther: 0,
                    impossibleFailed: 0,
                };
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

            const oosReason = isOutOfScope(rel, meta, rawSource);
            if (oosReason) outOfScopeCount++;
            bucket.outOfScope = Boolean(oosReason);

            const isNegativeParse = meta.negative?.phase === "parse";
            const isNegativeRuntime = meta.negative?.phase === "runtime";
            if (isNegativeParse && hasDoNotEvaluate(rawSource)) {
                bumpSkip("negative parse with $DONOTEVALUATE", bucket);
                continue;
            }
            const prepared = isNegativeParse
                ? rawSource
                : buildHarness(rawSource, meta);

            try {
                if (opts.checkOnly) {
                    compileSourceToIR(prepared);
                    if (isNegativeParse)
                        recordFailure(
                            rel,
                            "NegativeParse",
                            "Expected parse error, but compiled successfully",
                            meta,
                            bucket,
                            oosReason,
                        );
                    else recordPass(bucket, oosReason);
                } else {
                    const jsFile = path.join(tempDir, `t_${idx}.js`);
                    const outFile = path.join(tempDir, `t_${idx}`);
                    fs.writeFileSync(jsFile, prepared, "utf8");
                    const compiled = compileFile({
                        inputPath: jsFile,
                        outputPath: outFile,
                    });
                    if (isNegativeParse) {
                        recordFailure(
                            rel,
                            "NegativeParse",
                            "Expected parse error, but compiled successfully",
                            meta,
                            bucket,
                            oosReason,
                        );
                        continue;
                    }
                    const runRes = spawnSync(compiled.outputPath, [], {
                        encoding: "utf8",
                        timeout: 5000,
                    });
                    const ok = isNegativeRuntime
                        ? runRes.status !== 0
                        : runRes.status === 0;
                    if (ok) recordPass(bucket, oosReason);
                    else {
                        const reason = isNegativeRuntime
                            ? "Expected runtime error, but exited 0"
                            : `Runtime exit ${runRes.status}: ${(runRes.stderr || "").trim().split("\n")[0] || "error"}`;
                        recordFailure(
                            rel,
                            "Runtime",
                            reason,
                            meta,
                            bucket,
                            oosReason,
                        );
                    }
                }
            } catch (err) {
                if (
                    isNegativeParse &&
                    (err.name === "LexerError" || err.name === "ParseError")
                ) {
                    recordPass(bucket, oosReason);
                    continue;
                }
                recordFailure(
                    rel,
                    err.name || "Error",
                    normalizeErrorReason(err),
                    meta,
                    bucket,
                    oosReason,
                );
            }
        }
    } finally {
        if (tempDir) {
            try {
                fs.rmSync(tempDir, {
                    recursive: true,
                    force: true,
                    maxRetries: 5,
                    retryDelay: 50,
                });
            } catch {
                /* ignore */
            }
        }
    }

    const durationMs = performance.now() - tStart;
    const executed = passed + failed;
    const pct = executed > 0 ? ((passed / executed) * 100).toFixed(1) : "0.0";
    const coreExecuted = corePassed + coreFailed;
    const corePct =
        coreExecuted > 0
            ? ((corePassed / coreExecuted) * 100).toFixed(1)
            : "0.0";
    const mode = opts.checkOnly
        ? "check-only (Lexer -> Parser -> Analyzer -> LLVM IR)"
        : "compile & run";

    let baseline = null;
    if (opts.comparePath) {
        if (!fs.existsSync(opts.comparePath)) {
            console.error(`Baseline file not found: ${opts.comparePath}`);
            process.exit(1);
        }
        baseline = JSON.parse(fs.readFileSync(opts.comparePath, "utf8"));
    }

    printSummary({
        subpath: opts.subpath,
        mode,
        durationMs,
        totalFiles: files.length,
        passed,
        executed,
        pct,
        corePassed,
        coreExecuted,
        corePct,
        outOfScopeCount,
        skipped,
        baseline,
        comparePath: opts.comparePath,
        bucketStats,
        phaseCounts,
        corePatternCounts,
        missingSymbols,
        topErrors: opts.topErrors,
    });

    if (opts.svgPath) {
        const svg = generateTest262SVG({
            subpath: opts.subpath,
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
        fs.mkdirSync(path.dirname(path.resolve(opts.svgPath)), {
            recursive: true,
        });
        fs.writeFileSync(opts.svgPath, svg, "utf8");
        console.log(`\nSVG dashboard saved to: ${opts.svgPath}`);
    }

    if (opts.jsonPath) {
        const payload = buildSnapshot({
            subpath: opts.subpath,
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
            pct,
            outOfScopeCount,
            skipReasons,
            phaseCounts,
            bucketStats,
            missingSymbols,
            featureCounts,
            corePatternCounts,
            patternCounts,
            reasonCounts,
        });
        fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), {
            recursive: true,
        });
        fs.writeFileSync(
            opts.jsonPath,
            JSON.stringify(payload, null, 2),
            "utf8",
        );
        console.log(`Baseline saved to: ${opts.jsonPath}`);
    }
}

main();
