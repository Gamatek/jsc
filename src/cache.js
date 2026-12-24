import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILD_DIR_NAME, isWindowsTarget } from "./config.js";
import { findProjectRoot } from "./project.js";

const SRC_DIR = fileURLToPath(new URL(".", import.meta.url));

let cachedCompilerSig = null;

function walkJsFiles(dir, out) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walkJsFiles(full, out);
        } else if (entry.name.endsWith(".js")) {
            out.push(full);
        }
    }
}

export function getCompilerSignature() {
    if (cachedCompilerSig !== null) return cachedCompilerSig;
    const files = [];
    walkJsFiles(SRC_DIR, files);
    files.sort();
    const hash = crypto.createHash("sha256");
    for (const f of files) {
        const stat = fs.statSync(f);
        hash.update(
            `${path.relative(SRC_DIR, f)}:${stat.size}:${Math.trunc(stat.mtimeMs)}\0`,
        );
    }
    cachedCompilerSig = hash.digest("hex").slice(0, 16);
    return cachedCompilerSig;
}

export function resolveCacheRoot(outputPath = null, inputPath = null) {
    if (outputPath) {
        const absOut = path.resolve(outputPath);
        const parts = absOut.split(path.sep);
        const idx = parts.lastIndexOf(BUILD_DIR_NAME);
        if (idx > 0 && idx < parts.length - 1) {
            return path.join(parts.slice(0, idx + 1).join(path.sep), ".cache");
        }
    }
    if (inputPath) {
        const projRoot = findProjectRoot(path.dirname(path.resolve(inputPath)));
        if (projRoot) {
            return path.join(projRoot, BUILD_DIR_NAME, ".cache");
        }
    }
    const cwdRoot = findProjectRoot(process.cwd()) ?? process.cwd();
    return path.join(cwdRoot, BUILD_DIR_NAME, ".cache");
}

export function getRuntimeCacheDir(outputPath = null, inputPath = null) {
    return path.join(resolveCacheRoot(outputPath, inputPath), "runtime");
}

function getFingerprintPath(outputPath, entryPath = null) {
    const absOut = path.resolve(outputPath);
    const dir = path.join(resolveCacheRoot(absOut, entryPath), "meta");
    const id = crypto
        .createHash("sha256")
        .update(absOut)
        .digest("hex")
        .slice(0, 16);
    return path.join(dir, `${id}.json`);
}

export function getStandaloneRunOutputPath(
    inputPath,
    { optLevel, strip, target, nativeCpu = false, fastInt = false },
) {
    const absIn = path.resolve(inputPath);
    const key = crypto
        .createHash("sha256")
        .update(
            `${absIn}\0${optLevel}\0${strip ? "1" : "0"}\0${target ?? "host"}\0${nativeCpu ? "1" : "0"}\0${fastInt ? "1" : "0"}`,
        )
        .digest("hex")
        .slice(0, 16);
    const baseName = path.parse(absIn).name;
    const ext = isWindowsTarget(target) ? ".exe" : "";
    return path.join(
        resolveCacheRoot(null, absIn),
        "run",
        key,
        `${baseName}${ext}`,
    );
}

export function computeBuildFingerprint({
    entryPath,
    moduleFiles,
    toolchainKind,
    toolchainVersion,
    optLevel,
    strip,
    target,
    nativeCpu = false,
    fastInt = false,
    runtimeKey,
}) {
    const hash = crypto.createHash("sha256");
    hash.update(`compiler:${getCompilerSignature()}\0`);
    hash.update(`entry:${path.resolve(entryPath)}\0`);
    hash.update(`tc:${toolchainKind}:${toolchainVersion}\0`);
    hash.update(
        `opts:${optLevel}:${strip ? "1" : "0"}:${target ?? "host"}:${nativeCpu ? "1" : "0"}:${fastInt ? "1" : "0"}\0`,
    );
    hash.update(`rt:${runtimeKey}\0`);

    for (const file of moduleFiles) {
        const absFile = path.resolve(file);
        if (!fs.existsSync(absFile)) return null;
        hash.update(`file:${absFile}\0`);
        hash.update(fs.readFileSync(absFile));
        hash.update("\0");
    }
    return hash.digest("hex");
}

export function checkBuildCache({
    entryPath,
    outputPath,
    keepIR,
    toolchainKind,
    toolchainVersion,
    optLevel,
    strip,
    target,
    nativeCpu = false,
    fastInt = false,
    runtimeKey,
}) {
    const absOut = path.resolve(outputPath);
    if (!fs.existsSync(absOut)) return null;

    const irPath = keepIR ? `${absOut}.ll` : null;
    if (irPath && !fs.existsSync(irPath)) return null;

    const metaPath = getFingerprintPath(absOut, entryPath);
    if (!fs.existsSync(metaPath)) return null;

    let saved;
    try {
        saved = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    } catch {
        return null;
    }

    if (
        !saved ||
        !Array.isArray(saved.moduleFiles) ||
        saved.moduleFiles.length === 0
    ) {
        return null;
    }

    let binStat;
    try {
        binStat = fs.statSync(absOut);
    } catch {
        return null;
    }
    if (binStat.size !== saved.binaryBytes) return null;

    const currentFp = computeBuildFingerprint({
        entryPath,
        moduleFiles: saved.moduleFiles,
        toolchainKind,
        toolchainVersion,
        optLevel,
        strip,
        target,
        nativeCpu,
        fastInt,
        runtimeKey,
    });

    if (currentFp === null || currentFp !== saved.fingerprint) {
        return null;
    }

    return {
        ir: null,
        irBytes: saved.irBytes ?? 0,
        irLines: saved.irLines ?? 0,
        irPath,
        moduleCount: saved.moduleCount ?? saved.moduleFiles.length,
        moduleFiles: saved.moduleFiles,
        strip,
        binaryBytes: binStat.size,
        outputPath,
        toolchain: toolchainKind,
        optLevel,
        target,
        cached: true,
    };
}

export function writeBuildCache({
    entryPath,
    outputPath,
    moduleFiles,
    moduleCount,
    binaryBytes,
    irBytes,
    irLines,
    toolchainKind,
    toolchainVersion,
    optLevel,
    strip,
    target,
    nativeCpu = false,
    fastInt = false,
    runtimeKey,
}) {
    const absOut = path.resolve(outputPath);
    const fingerprint = computeBuildFingerprint({
        entryPath,
        moduleFiles,
        toolchainKind,
        toolchainVersion,
        optLevel,
        strip,
        target,
        nativeCpu,
        fastInt,
        runtimeKey,
    });
    if (fingerprint === null) return;

    const metaPath = getFingerprintPath(absOut, entryPath);
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    const payload = JSON.stringify({
        fingerprint,
        outputPath: absOut,
        moduleCount,
        moduleFiles: moduleFiles.map((f) => path.resolve(f)),
        binaryBytes,
        irBytes,
        irLines,
        toolchain: toolchainKind,
        optLevel,
        strip,
        target,
    });

    const tmpPath = `${metaPath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
        fs.renameSync(tmpPath, metaPath);
    } catch {
        try {
            fs.writeFileSync(metaPath, payload, "utf8");
        } finally {
            try {
                fs.rmSync(tmpPath, { force: true });
            } catch {
                /* ignore */
            }
        }
    }
}
