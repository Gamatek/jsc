import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PROFILES = Object.freeze({
    dev: Object.freeze({
        name: "dev",
        optLevel: "O0",
        strip: false,
        dir: "debug",
    }),
    release: Object.freeze({
        name: "release",
        optLevel: "O3",
        strip: true,
        dir: "release",
    }),
});

export const DIRECT_DEFAULT_OPT_LEVEL = "O2";
export const OPT_LEVELS = Object.freeze(["0", "1", "2", "3"]);
export const COLOR_MODES = Object.freeze(["auto", "always", "never"]);
export const ENTRY_CANDIDATES = Object.freeze([
    "index.js",
    "src/main.js",
    "main.js",
]);
export const BUILD_DIR_NAME = "build";

export const TOOLCHAIN_CANDIDATES = Object.freeze([
    Object.freeze({
        kind: "zig",
        command: "zig",
        probeArgs: ["version"],
        prefixArgs: ["cc"],
        targetFlag: "separate",
    }),
    Object.freeze({
        kind: "clang",
        command: "clang",
        probeArgs: ["--version"],
        prefixArgs: [],
        targetFlag: "equals",
    }),
]);

function readJsonSafe(filePath) {
    if (!fs.existsSync(filePath)) return null;
    try {
        return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
        return null;
    }
}

/**
 * Loads external jsc configuration without modifying compiler source:
 * Priority: ./jsc.config.json > ./package.json#jsc > ~/.jsc/config.json
 */
export function loadUserConfig(startDir = process.cwd()) {
    const merged = {
        targets: {},
        defaultTarget: null,
        toolchain: null,
        optLevel: null,
        sources: [],
    };

    const layers = [];

    // Global user config
    const globalPath = path.join(os.homedir(), ".jsc", "config.json");
    const globalCfg = readJsonSafe(globalPath);
    if (globalCfg && typeof globalCfg === "object") {
        layers.push(globalCfg);
        merged.sources.push(globalPath);
    }

    // Nearest project config (walk up to filesystem root)
    let dir = path.resolve(startDir);
    let projectPkgJsc = null;
    let projectPkgPath = null;
    let projectJscCfg = null;
    let projectJscPath = null;
    while (true) {
        if (!projectJscCfg) {
            const cfgPath = path.join(dir, "jsc.config.json");
            const cfg = readJsonSafe(cfgPath);
            if (cfg && typeof cfg === "object") {
                projectJscCfg = cfg;
                projectJscPath = cfgPath;
            }
        }
        if (!projectPkgJsc) {
            const pkgPath = path.join(dir, "package.json");
            const pkg = readJsonSafe(pkgPath);
            if (pkg?.jsc && typeof pkg.jsc === "object") {
                projectPkgJsc = pkg.jsc;
                projectPkgPath = `${pkgPath}#jsc`;
            }
        }
        if (projectJscCfg && projectPkgJsc) break;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }

    if (projectPkgJsc) {
        layers.push(projectPkgJsc);
        merged.sources.push(projectPkgPath);
    }
    if (projectJscCfg) {
        layers.push(projectJscCfg);
        merged.sources.push(projectJscPath);
    }

    for (const layer of layers) {
        if (layer.targets && typeof layer.targets === "object") {
            Object.assign(merged.targets, layer.targets);
        }
        if (typeof layer.defaultTarget === "string")
            merged.defaultTarget = layer.defaultTarget;
        if (typeof layer.toolchain === "string")
            merged.toolchain = layer.toolchain;
        if (typeof layer.optLevel === "string")
            merged.optLevel = layer.optLevel;
    }

    return merged;
}

export function resolveTarget(target, userConfig = null) {
    const cfg = userConfig ?? loadUserConfig();
    const raw = target ?? cfg.defaultTarget ?? null;
    if (!raw) return null;
    return cfg.targets[raw] ?? raw;
}

export function isWindowsTarget(resolvedTarget) {
    if (!resolvedTarget) return process.platform === "win32";
    return resolvedTarget.includes("windows");
}

export function getProfile(release = false) {
    return release ? PROFILES.release : PROFILES.dev;
}
