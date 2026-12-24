import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { tokenize } from "./lexer.js";
import { parse } from "./parser.js";
import { analyze } from "./analyzer.js";
import { generateLLVM, generateLLVMWithMeta } from "./codegen.js";
import { bundleEntryFile, remapModuleError } from "./bundler.js";
import {
    checkBuildCache,
    getRuntimeCacheDir,
    writeBuildCache,
} from "./cache.js";
import {
    DIRECT_DEFAULT_OPT_LEVEL,
    TOOLCHAIN_CANDIDATES,
    isWindowsTarget,
    loadUserConfig,
    resolveTarget,
} from "./config.js";

export { resolveTarget };

const RUNTIME_DIR = fileURLToPath(new URL("../runtime", import.meta.url));
const toolchainVersionCache = new Map();

export function getRuntimeSources() {
    return fs
        .readdirSync(RUNTIME_DIR)
        .filter((name) => name.endsWith(".c"))
        .sort()
        .map((name) => path.join(RUNTIME_DIR, name));
}

function getCachedToolchainVersion(toolchain) {
    if (toolchainVersionCache.has(toolchain.kind)) {
        return toolchainVersionCache.get(toolchain.kind);
    }
    const probe = spawnSync(toolchain.command, toolchain.probeArgs, {
        encoding: "utf8",
    });
    const ver =
        (probe.stdout || probe.stderr || "").trim().split("\n")[0] || "";
    toolchainVersionCache.set(toolchain.kind, ver);
    return ver;
}

function computeRuntimeCacheKey(toolchain, runtimeSources, compileFlags) {
    const hash = crypto.createHash("sha256");
    hash.update(toolchain.kind);
    hash.update("\0");
    hash.update(getCachedToolchainVersion(toolchain));
    hash.update("\0");
    hash.update(compileFlags.join(" "));
    const headerPath = path.join(RUNTIME_DIR, "runtime.h");
    if (fs.existsSync(headerPath)) {
        hash.update("\0runtime.h\0");
        hash.update(fs.readFileSync(headerPath));
    }
    for (const src of runtimeSources) {
        hash.update(`\0${path.basename(src)}\0`);
        hash.update(fs.readFileSync(src));
    }
    return hash.digest("hex").slice(0, 16);
}

function countLines(text) {
    let count = 1;
    let idx = text.indexOf("\n");
    while (idx !== -1) {
        count++;
        idx = text.indexOf("\n", idx + 1);
    }
    return count;
}

function ensureRuntimeObjectsSync(
    toolchain,
    runtimeSources,
    compileFlags,
    runtimeCacheDir,
    runtimeKey,
) {
    const dir = path.join(runtimeCacheDir, runtimeKey);
    fs.mkdirSync(dir, { recursive: true });

    const objPaths = [];
    for (const src of runtimeSources) {
        const name = path.parse(src).name;
        const objPath = path.join(dir, `${name}.o`);
        if (!fs.existsSync(objPath)) {
            const tmpObj = path.join(
                dir,
                `${name}.${process.pid}.${Math.random().toString(36).slice(2)}.o`,
            );
            const res = spawnSync(
                toolchain.command,
                [...compileFlags, "-c", src, "-o", tmpObj],
                { encoding: "utf8" },
            );
            if (res.error) throw res.error;
            if (res.status !== 0) {
                try {
                    fs.rmSync(tmpObj, { force: true });
                } catch {
                    /* ignore */
                }
                throw new Error(
                    `Runtime compile failed (${name}.c):\n${(res.stderr || res.stdout || "").trim()}`,
                );
            }
            try {
                fs.renameSync(tmpObj, objPath);
            } catch {
                try {
                    fs.rmSync(tmpObj, { force: true });
                } catch {
                    /* ignore */
                }
                if (!fs.existsSync(objPath))
                    throw new Error(
                        `Failed to cache runtime object '${objPath}'`,
                    );
            }
        }
        objPaths.push(objPath);
    }
    return objPaths;
}

async function ensureRuntimeObjectsAsync(
    toolchain,
    runtimeSources,
    compileFlags,
    runtimeCacheDir,
    runtimeKey,
) {
    const dir = path.join(runtimeCacheDir, runtimeKey);
    fs.mkdirSync(dir, { recursive: true });

    const objPaths = runtimeSources.map((src) =>
        path.join(dir, `${path.parse(src).name}.o`),
    );
    await Promise.all(
        runtimeSources.map(async (src, i) => {
            const objPath = objPaths[i];
            if (fs.existsSync(objPath)) return;
            const name = path.parse(src).name;
            const tmpObj = path.join(
                dir,
                `${name}.${process.pid}.${Math.random().toString(36).slice(2)}.o`,
            );
            const res = await runCommandAsync(toolchain.command, [
                ...compileFlags,
                "-c",
                src,
                "-o",
                tmpObj,
            ]);
            if (res.status !== 0) {
                try {
                    fs.rmSync(tmpObj, { force: true });
                } catch {
                    /* ignore */
                }
                throw new Error(
                    `Runtime compile failed (${name}.c):\n${(res.stderr || res.stdout || "").trim()}`,
                );
            }
            try {
                fs.renameSync(tmpObj, objPath);
            } catch {
                try {
                    fs.rmSync(tmpObj, { force: true });
                } catch {
                    /* ignore */
                }
                if (!fs.existsSync(objPath))
                    throw new Error(
                        `Failed to cache runtime object '${objPath}'`,
                    );
            }
        }),
    );
    return objPaths;
}

/**
 * Compiles JavaScript source code all the way to LLVM IR text.
 * @param {string} source
 * @returns {string}
 */
export function compileSourceToIR(source, filePath = null, options = {}) {
    try {
        const tokens = tokenize(source);
        const ast = parse(tokens);
        const analyzed = analyze(ast);
        return generateLLVM(analyzed, options);
    } catch (err) {
        if (err && typeof err === "object" && !err.source) {
            err.source = source;
            if (filePath && !err.filePath) err.filePath = filePath;
        }
        throw err;
    }
}

/**
 * Detects an available native compiler backend ('zig' preferred for cross-compilation, fallback to 'clang').
 * @returns {{ kind: "zig" | "clang", command: string } | null}
 */
export function detectToolchain(preferred = null) {
    const order = preferred
        ? [...TOOLCHAIN_CANDIDATES].sort((a, b) =>
              a.kind === preferred ? -1 : b.kind === preferred ? 1 : 0,
          )
        : TOOLCHAIN_CANDIDATES;

    for (const candidate of order) {
        const res = spawnSync(candidate.command, candidate.probeArgs, {
            encoding: "utf8",
        });
        if (!res.error && res.status === 0) {
            return candidate;
        }
    }
    return null;
}

export function getToolchainInfo(preferred = null) {
    const toolchain = detectToolchain(preferred);
    if (!toolchain) return null;
    return {
        ...toolchain,
        version: getCachedToolchainVersion(toolchain),
        label: toolchain.kind === "zig" ? "zig cc" : toolchain.command,
    };
}

function parseZigTargetsOutput(raw) {
    try {
        const data = JSON.parse(raw);
        return {
            native:
                data.native?.triple ?? `${process.arch}-${process.platform}`,
            archs: data.arch ?? [],
            osList: data.os ?? [],
            abis: data.abi ?? [],
        };
    } catch {
        // Zig 0.14+ emits ZON (.{ .arch = .{ ... }, .native = .{ .triple = "..." } })
        const extractZonList = (field) => {
            const m = raw.match(
                new RegExp(`\\.${field}\\s*=\\s*\\.\\{([\\s\\S]*?)\\n\\s*\\},`),
            );
            if (!m) return [];
            return [...m[1].matchAll(/"([^"]+)"/g)].map((hit) => hit[1]);
        };
        const tripleMatch = raw.match(/\.triple\s*=\s*"([^"]+)"/);
        return {
            native: tripleMatch
                ? tripleMatch[1]
                : `${process.arch}-${process.platform}`,
            archs: extractZonList("arch"),
            osList: extractZonList("os"),
            abis: extractZonList("abi"),
        };
    }
}

export function queryAvailableTargets() {
    const zigCheck = spawnSync("zig", ["targets"], {
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
    });
    if (!zigCheck.error && zigCheck.status === 0) {
        return {
            source: "zig",
            ...parseZigTargetsOutput(zigCheck.stdout),
        };
    }
    return {
        source: "host",
        native: `${process.arch}-${process.platform}`,
        archs: [],
        osList: [],
        abis: [],
    };
}

/**
 * Compiles a .js file into a native executable (or emits LLVM IR).
 * @param {object} options
 * @param {string} options.inputPath
 * @param {string} [options.outputPath]
 * @param {string} [options.target]
 * @param {boolean} [options.emitIR]
 * @param {boolean} [options.keepIR]
 * @param {string} [options.optLevel]
 */
function compileFrontend(inputPath, onStage = null, { fastInt = false } = {}) {
    let sourceMap = null;
    try {
        onStage?.("bundle");
        const t0 = performance.now();
        const ast = bundleEntryFile(inputPath);
        sourceMap = ast.moduleSourceMap ?? null;
        const bundleMs = performance.now() - t0;

        onStage?.("analyze");
        const t1 = performance.now();
        const analyzed = analyze(ast);
        const analyzeMs = performance.now() - t1;

        onStage?.("codegen");
        const t2 = performance.now();
        const { ir, runtimeFiles } = generateLLVMWithMeta(analyzed, {
            fastInt,
        });
        const codegenMs = performance.now() - t2;

        const irBytes = Buffer.byteLength(ir, "utf8");
        const irLines = countLines(ir);
        const moduleCount = ast.moduleCount ?? 1;
        const moduleFiles = ast.moduleFiles ?? [path.resolve(inputPath)];

        onStage?.("frontend-done", {
            moduleCount,
            irBytes,
            irLines,
            bundleMs,
            analyzeMs,
            codegenMs,
        });

        return {
            ir,
            runtimeFiles,
            irBytes,
            irLines,
            moduleCount,
            moduleFiles,
            bundleMs,
            analyzeMs,
            codegenMs,
        };
    } catch (err) {
        if (err && typeof err === "object" && !err.source) {
            remapModuleError(err, sourceMap);
            if (!err.source) {
                try {
                    if (fs.existsSync(inputPath))
                        err.source = fs.readFileSync(inputPath, "utf8");
                } catch {
                    /* ignore */
                }
                if (!err.filePath) err.filePath = inputPath;
            }
        }
        throw err;
    }
}

function runCommandAsync(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
            stdout += chunk.toString("utf8");
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk.toString("utf8");
        });
        child.on("error", (err) => reject(err));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
}

function prepareBackend({
    inputPath,
    outputPath,
    target,
    strip,
    optLevel,
    nativeCpu = false,
}) {
    const userConfig = loadUserConfig(path.dirname(path.resolve(inputPath)));
    const toolchain = detectToolchain(userConfig.toolchain);
    if (!toolchain) {
        throw new Error("No toolchain found. Install 'zig' or 'clang'.");
    }

    const resolvedTarget = resolveTarget(target, userConfig);
    const isWindowsBinary = isWindowsTarget(resolvedTarget);
    const runtimeSources = getRuntimeSources();

    let finalOutput = outputPath;
    if (!finalOutput) {
        const parsed = path.parse(inputPath);
        finalOutput = path.join(parsed.dir, parsed.name);
    }
    if (isWindowsBinary && !finalOutput.toLowerCase().endsWith(".exe")) {
        finalOutput += ".exe";
    }

    fs.mkdirSync(path.dirname(path.resolve(finalOutput)), { recursive: true });

    const compileFlags = [
        ...toolchain.prefixArgs,
        `-${optLevel}`,
        "-fno-math-errno",
    ];
    if (nativeCpu && !resolvedTarget) {
        if (process.arch === "x64") {
            compileFlags.push("-march=native");
        } else if (process.arch === "arm64") {
            compileFlags.push("-mcpu=native");
        }
    }
    if (optLevel === "O3" && !isWindowsBinary && toolchain.kind === "zig") {
        compileFlags.push("-flto");
    }
    if (resolvedTarget) {
        if (toolchain.targetFlag === "separate") {
            compileFlags.push("-target", resolvedTarget);
        } else {
            compileFlags.push(`--target=${resolvedTarget}`);
        }
    }

    const args = [...compileFlags, "-Wno-override-module"];
    if (strip) {
        args.push("-s");
    }

    const toolLabel = toolchain.kind === "zig" ? "zig cc" : toolchain.command;
    const linkLabel = `${toolLabel} -${optLevel}${strip ? " -s" : ""}`;

    const extraLibs =
        !isWindowsBinary && toolchain.kind === "clang" ? ["-lm"] : [];
    const toolchainVersion = getCachedToolchainVersion(toolchain);
    const runtimeKey = computeRuntimeCacheKey(
        toolchain,
        runtimeSources,
        compileFlags,
    );
    const runtimeCacheDir = getRuntimeCacheDir(finalOutput, inputPath);

    return {
        finalOutput,
        toolchain,
        toolchainVersion,
        resolvedTarget,
        runtimeSources,
        runtimeKey,
        runtimeCacheDir,
        compileFlags,
        baseArgs: args,
        extraLibs,
        linkLabel,
    };
}

export function checkFile(inputPath) {
    const tStart = performance.now();
    const fe = compileFrontend(inputPath);
    return {
        irBytes: fe.irBytes,
        irLines: fe.irLines,
        moduleCount: fe.moduleCount,
        moduleFiles: fe.moduleFiles,
        timings: {
            bundleMs: fe.bundleMs,
            analyzeMs: fe.analyzeMs,
            codegenMs: fe.codegenMs,
            totalMs: performance.now() - tStart,
        },
    };
}

export function compileFile({
    inputPath,
    outputPath = null,
    target = null,
    emitIR = false,
    keepIR = false,
    strip = false,
    optLevel = DIRECT_DEFAULT_OPT_LEVEL,
    nativeCpu = false,
    fastInt = false,
    noCache = false,
    onStage = null,
}) {
    const tStart = performance.now();

    if (emitIR) {
        const fe = compileFrontend(inputPath, onStage, { fastInt });
        return {
            ir: fe.ir,
            irBytes: fe.irBytes,
            irLines: fe.irLines,
            moduleCount: fe.moduleCount,
            moduleFiles: fe.moduleFiles,
            strip,
            cached: false,
            outputPath: null,
            toolchain: null,
            timings: {
                bundleMs: fe.bundleMs,
                analyzeMs: fe.analyzeMs,
                codegenMs: fe.codegenMs,
                linkMs: 0,
                totalMs: performance.now() - tStart,
            },
        };
    }

    const be = prepareBackend({
        inputPath,
        outputPath,
        target,
        strip,
        optLevel,
        nativeCpu,
    });
    if (!noCache && fs.existsSync(inputPath)) {
        const hit = checkBuildCache({
            entryPath: inputPath,
            outputPath: be.finalOutput,
            keepIR,
            toolchainKind: be.toolchain.kind,
            toolchainVersion: be.toolchainVersion,
            optLevel,
            strip,
            target: be.resolvedTarget,
            nativeCpu,
            fastInt,
            runtimeKey: be.runtimeKey,
        });
        if (hit) {
            return {
                ...hit,
                timings: {
                    bundleMs: 0,
                    analyzeMs: 0,
                    codegenMs: 0,
                    linkMs: 0,
                    totalMs: performance.now() - tStart,
                },
            };
        }
    }

    const fe = compileFrontend(inputPath, onStage, { fastInt });
    const tempDir = keepIR
        ? path.dirname(path.resolve(be.finalOutput))
        : fs.mkdtempSync(path.join(os.tmpdir(), "jsc-"));
    const irFilePath = keepIR
        ? `${path.resolve(be.finalOutput)}.ll`
        : path.join(tempDir, "module.ll");

    try {
        fs.writeFileSync(irFilePath, fe.ir, "utf8");
        onStage?.("link", {
            linkLabel: be.linkLabel,
            toolchain: be.toolchain.kind,
        });

        const tLink = performance.now();
        const neededSet = new Set(fe.runtimeFiles);
        const selectedRuntimeSources = be.runtimeSources.filter((src) =>
            neededSet.has(path.basename(src)),
        );
        const runtimeObjs = ensureRuntimeObjectsSync(
            be.toolchain,
            selectedRuntimeSources,
            be.compileFlags,
            be.runtimeCacheDir,
            be.runtimeKey,
        );
        const args = [
            ...be.baseArgs,
            irFilePath,
            ...runtimeObjs,
            ...be.extraLibs,
            "-o",
            be.finalOutput,
        ];
        const result = spawnSync(be.toolchain.command, args, {
            encoding: "utf8",
        });
        const linkMs = performance.now() - tLink;

        if (result.error) throw result.error;
        if (result.status !== 0) {
            const details = (result.stderr || result.stdout || "").trim();
            throw new Error(
                `Compilation failed (${be.toolchain.command}):\n${details}`,
            );
        }

        const binaryBytes = fs.statSync(be.finalOutput).size;
        if (!noCache) {
            writeBuildCache({
                entryPath: inputPath,
                outputPath: be.finalOutput,
                moduleFiles: fe.moduleFiles,
                moduleCount: fe.moduleCount,
                binaryBytes,
                irBytes: fe.irBytes,
                irLines: fe.irLines,
                toolchainKind: be.toolchain.kind,
                toolchainVersion: be.toolchainVersion,
                optLevel,
                strip,
                target: be.resolvedTarget,
                nativeCpu,
                fastInt,
                runtimeKey: be.runtimeKey,
            });
        }
        return {
            ir: fe.ir,
            irBytes: fe.irBytes,
            irLines: fe.irLines,
            irPath: keepIR ? irFilePath : null,
            moduleCount: fe.moduleCount,
            moduleFiles: fe.moduleFiles,
            strip,
            cached: false,
            binaryBytes,
            outputPath: be.finalOutput,
            toolchain: be.toolchain.kind,
            optLevel,
            target: be.resolvedTarget,
            timings: {
                bundleMs: fe.bundleMs,
                analyzeMs: fe.analyzeMs,
                codegenMs: fe.codegenMs,
                linkMs,
                totalMs: performance.now() - tStart,
            },
        };
    } finally {
        if (!keepIR) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    }
}

export async function compileFileAsync({
    inputPath,
    outputPath = null,
    target = null,
    emitIR = false,
    keepIR = false,
    strip = false,
    optLevel = DIRECT_DEFAULT_OPT_LEVEL,
    nativeCpu = false,
    fastInt = false,
    noCache = false,
    onStage = null,
}) {
    const tStart = performance.now();

    if (emitIR) {
        const fe = compileFrontend(inputPath, onStage, { fastInt });
        return {
            ir: fe.ir,
            irBytes: fe.irBytes,
            irLines: fe.irLines,
            moduleCount: fe.moduleCount,
            moduleFiles: fe.moduleFiles,
            strip,
            cached: false,
            outputPath: null,
            toolchain: null,
            timings: {
                bundleMs: fe.bundleMs,
                analyzeMs: fe.analyzeMs,
                codegenMs: fe.codegenMs,
                linkMs: 0,
                totalMs: performance.now() - tStart,
            },
        };
    }

    const be = prepareBackend({
        inputPath,
        outputPath,
        target,
        strip,
        optLevel,
        nativeCpu,
    });
    if (!noCache && fs.existsSync(inputPath)) {
        const hit = checkBuildCache({
            entryPath: inputPath,
            outputPath: be.finalOutput,
            keepIR,
            toolchainKind: be.toolchain.kind,
            toolchainVersion: be.toolchainVersion,
            optLevel,
            strip,
            target: be.resolvedTarget,
            nativeCpu,
            fastInt,
            runtimeKey: be.runtimeKey,
        });
        if (hit) {
            return {
                ...hit,
                timings: {
                    bundleMs: 0,
                    analyzeMs: 0,
                    codegenMs: 0,
                    linkMs: 0,
                    totalMs: performance.now() - tStart,
                },
            };
        }
    }

    const fe = compileFrontend(inputPath, onStage, { fastInt });
    const tempDir = keepIR
        ? path.dirname(path.resolve(be.finalOutput))
        : fs.mkdtempSync(path.join(os.tmpdir(), "jsc-"));
    const irFilePath = keepIR
        ? `${path.resolve(be.finalOutput)}.ll`
        : path.join(tempDir, "module.ll");

    try {
        fs.writeFileSync(irFilePath, fe.ir, "utf8");
        onStage?.("link", {
            linkLabel: be.linkLabel,
            toolchain: be.toolchain.kind,
        });

        const tLink = performance.now();
        const neededSet = new Set(fe.runtimeFiles);
        const selectedRuntimeSources = be.runtimeSources.filter((src) =>
            neededSet.has(path.basename(src)),
        );
        const runtimeObjs = await ensureRuntimeObjectsAsync(
            be.toolchain,
            selectedRuntimeSources,
            be.compileFlags,
            be.runtimeCacheDir,
            be.runtimeKey,
        );
        const args = [
            ...be.baseArgs,
            irFilePath,
            ...runtimeObjs,
            ...be.extraLibs,
            "-o",
            be.finalOutput,
        ];
        const result = await runCommandAsync(be.toolchain.command, args);
        const linkMs = performance.now() - tLink;

        if (result.status !== 0) {
            const details = (result.stderr || result.stdout || "").trim();
            throw new Error(
                `Compilation failed (${be.toolchain.command}):\n${details}`,
            );
        }

        const binaryBytes = fs.statSync(be.finalOutput).size;
        if (!noCache) {
            writeBuildCache({
                entryPath: inputPath,
                outputPath: be.finalOutput,
                moduleFiles: fe.moduleFiles,
                moduleCount: fe.moduleCount,
                binaryBytes,
                irBytes: fe.irBytes,
                irLines: fe.irLines,
                toolchainKind: be.toolchain.kind,
                toolchainVersion: be.toolchainVersion,
                optLevel,
                strip,
                target: be.resolvedTarget,
                nativeCpu,
                fastInt,
                runtimeKey: be.runtimeKey,
            });
        }
        return {
            ir: fe.ir,
            irBytes: fe.irBytes,
            irLines: fe.irLines,
            irPath: keepIR ? irFilePath : null,
            moduleCount: fe.moduleCount,
            moduleFiles: fe.moduleFiles,
            strip,
            cached: false,
            binaryBytes,
            outputPath: be.finalOutput,
            toolchain: be.toolchain.kind,
            optLevel,
            target: be.resolvedTarget,
            timings: {
                bundleMs: fe.bundleMs,
                analyzeMs: fe.analyzeMs,
                codegenMs: fe.codegenMs,
                linkMs,
                totalMs: performance.now() - tStart,
            },
        };
    } finally {
        if (!keepIR) {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    }
}
