export function formatDelta(diff, suffix = "") {
    if (diff === 0) return `0${suffix}`;
    return diff > 0 ? `+${diff}${suffix}` : `${diff}${suffix}`;
}

export function normalizeErrorReason(err) {
    const msg = err.message || String(err);
    const firstLine = msg.split("\n")[0];
    return firstLine.replace(/\(\d+:\d+\)/g, "(L:C)");
}

export function generalizeReason(reason) {
    return reason
        .replace(/^(?:Lexical|Syntax|Semantic) error \(L:C\):\s*/, "")
        .replace(
            /Variable '[^']+' is not declared/,
            "Variable '<X>' is not declared",
        )
        .replace(
            /Function '[^']+' is not declared/,
            "Function '<X>' is not declared",
        )
        .replace(/Class '[^']+' is not declared/, "Class '<X>' is not declared")
        .replace(
            /Type mismatch: expected '[^']+', got '[^']+'/,
            "Type mismatch: expected '<A>', got '<B>'",
        )
        .replace(
            /Duplicate parameter '[^']+' in function '[^']+'/,
            "Duplicate parameter in function",
        )
        .replace(
            /Function '[^']+' expects \d+ argument\(s\), got \d+/,
            "Function arity mismatch (direct call)",
        )
        .replace(
            /Function arity mismatch: expected \d+ parameter\(s\), got \d+/,
            "Function arity mismatch (indirect call)",
        )
        .replace(
            /Property '[^']+' does not exist on class '[^']+'/,
            "Missing property on class",
        )
        .replace(
            /Property '[^']+' does not exist on object type '.*'/,
            "Missing property on object",
        )
        .replace(
            /Method '[^']+' does not exist on (?:class|superclass) '[^']+'/,
            "Missing method on class",
        )
        .replace(/Unexpected character '[^']+'/, "Unexpected character '<ch>'")
        .replace(/Unexpected token '[^']+'/, "Unexpected token '<tok>'")
        .replace(
            /Unsupported (?:binary|unary) operator '[^']+'/,
            "Unsupported operator",
        )
        .replace(
            /Unsupported \w+ (?:method|constant) '[^']+'/,
            "Unsupported built-in member",
        )
        .replace(
            /Cannot reassign constant variable '[^']+'/,
            "Cannot reassign const",
        )
        .replace(
            /Cannot mutate constant variable '[^']+'/,
            "Cannot mutate const",
        )
        .replace(/Runtime exit \d+:.*$/, "Runtime non-zero exit");
}

export function getBucket(relFile, subpath) {
    const posixRel = relFile.replace(/\\/g, "/");
    const normSub = subpath.replace(/\\/g, "/").replace(/\/+$/, "");
    const stripped = posixRel.startsWith(normSub + "/")
        ? posixRel.slice(normSub.length + 1)
        : posixRel;
    const dirParts = stripped.split("/").slice(0, -1);
    if (dirParts.length === 0) return normSub || "(root)";
    return dirParts.slice(0, 2).join("/");
}

export function addSample(map, key, sample, phase = null) {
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

export function printSummary({
    subpath,
    mode,
    durationMs,
    totalFiles,
    passed,
    executed,
    pct,
    corePassed,
    coreExecuted,
    corePct,
    outOfScopeCount,
    skipped,
    baseline,
    comparePath,
    bucketStats,
    phaseCounts,
    corePatternCounts,
    missingSymbols,
    topErrors,
}) {
    console.log(`\n=== test262 Progress (${subpath}) ===`);
    console.log(`Mode:         ${mode}`);
    console.log(`Duration:     ${(durationMs / 1000).toFixed(2)}s`);
    console.log(`Core JS:      ${corePassed} / ${coreExecuted} (${corePct}%)`);
    console.log(`Raw (all):    ${passed} / ${executed} (${pct}%)`);
    console.log(`Out-of-scope: ${outOfScopeCount}`);
    console.log(`Skipped:      ${skipped} / ${totalFiles}`);

    if (baseline) {
        const dCore = corePassed - (baseline.corePassed ?? 0);
        const dCorePct = Number(corePct) - Number(baseline.corePct ?? 0);
        const dRaw = passed - (baseline.passed ?? 0);
        console.log(`\nDelta vs ${comparePath}:`);
        console.log(
            `  Core JS:  ${formatDelta(dCore)} tests (${formatDelta(Number(dCorePct.toFixed(2)), "%")})`,
        );
        console.log(`  Raw:      ${formatDelta(dRaw)} tests`);

        const bucketDeltas = [];
        for (const [name, s] of bucketStats.entries()) {
            const prev = baseline.buckets?.[name];
            if (!prev) continue;
            const diff = s.passed - prev.passed;
            if (diff !== 0)
                bucketDeltas.push([name, diff, prev.passed, s.passed]);
        }
        if (bucketDeltas.length > 0) {
            console.log("  Changed subfolders:");
            for (const [name, diff, before, after] of bucketDeltas
                .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
                .slice(0, 15)) {
                console.log(
                    `    ${formatDelta(diff).padStart(5)}  ${name} (${before} -> ${after})`,
                );
            }
        }
    }

    if (phaseCounts.size > 0) {
        console.log("\nFailures by phase:");
        for (const [phase, count] of [...phaseCounts.entries()].sort(
            (a, b) => b[1] - a[1],
        )) {
            console.log(`  ${String(count).padStart(5)}  ${phase}`);
        }
    }

    if (corePatternCounts.size > 0) {
        console.log(`\nTop ${topErrors} Core JS failure families:`);
        for (const [pat, info] of [...corePatternCounts.entries()]
            .sort((a, b) => b[1].count - a[1].count)
            .slice(0, topErrors)) {
            console.log(`  ${String(info.count).padStart(5)}  ${pat}`);
        }
    }

    if (missingSymbols.size > 0) {
        console.log("\nTop 10 missing Core JS globals / functions / classes:");
        for (const [sym, count] of [...missingSymbols.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 10)) {
            console.log(`  ${String(count).padStart(5)}  ${sym}`);
        }
    }
}

export function buildSnapshot(state) {
    const sortEntries = (map, byCountObject = false) =>
        Object.fromEntries(
            [...map.entries()].sort((a, b) =>
                byCountObject ? b[1].count - a[1].count : b[1] - a[1],
            ),
        );
    return {
        timestamp: new Date().toISOString(),
        subpath: state.subpath,
        mode: state.mode,
        durationMs: state.durationMs,
        totalFiles: state.totalFiles,
        executed: state.executed,
        passed: state.passed,
        failed: state.failed,
        skipped: state.skipped,
        corePassed: state.corePassed,
        coreFailed: state.coreFailed,
        coreExecuted: state.coreExecuted,
        corePct: state.corePct,
        rawPct: state.pct,
        outOfScopeCount: state.outOfScopeCount,
        skipReasons: Object.fromEntries(state.skipReasons),
        phaseCounts: Object.fromEntries(state.phaseCounts),
        buckets: Object.fromEntries(state.bucketStats),
        missingSymbols: sortEntries(state.missingSymbols),
        features: sortEntries(state.featureCounts),
        coreFailureFamilies: sortEntries(state.corePatternCounts, true),
        failureFamilies: sortEntries(state.patternCounts, true),
        exactReasons: sortEntries(state.reasonCounts, true),
    };
}
