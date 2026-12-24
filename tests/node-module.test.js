import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:module built-in module", () => {
    test("matches Node.js across builtinModules, isBuiltin, findPackageJSON, globalPaths, and constants", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-module-"),
        );
        try {
            const pkgPath = path.join(tempDir, "package.json");
            fs.writeFileSync(
                pkgPath,
                JSON.stringify({ name: "demo-pkg", version: "1.0.0" }),
                "utf8",
            );
            const subDir = path.join(tempDir, "sub");
            fs.mkdirSync(subDir, { recursive: true });
            const mainFile = path.join(subDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                    import mod from "node:module";
                    import {
                        builtinModules,
                        isBuiltin,
                        findPackageJSON,
                        constants,
                        getCompileCacheDir,
                        flushCompileCache,
                        syncBuiltinESMExports,
                    } from "module";

                    console.log("len:", builtinModules.length === mod.builtinModules.length, builtinModules.includes("fs"), builtinModules.includes("crypto"), builtinModules.includes("child_process"), builtinModules.includes("module"));
                    console.log("isBuiltin:", isBuiltin("fs"), isBuiltin("node:fs"), isBuiltin("node:test"), isBuiltin("test"), isBuiltin("not-a-builtin"), mod.isBuiltin("crypto"));
                    const found = findPackageJSON(".", import.meta.url);
                    console.log("pkg:", (found ?? "").endsWith("package.json"));
                    console.log("consts:", constants.compileCacheStatus.FAILED, constants.compileCacheStatus.ENABLED, constants.compileCacheStatus.ALREADY_ENABLED, constants.compileCacheStatus.DISABLED);
                    flushCompileCache();
                    syncBuiltinESMExports();
                    console.log("ccd:", getCompileCacheDir() === undefined);
                    `,
                "utf8",
            );

            const nodeRes = spawnSync(process.execPath, [mainFile], {
                encoding: "utf8",
            });
            assert.equal(
                nodeRes.status,
                0,
                `Node.js failed: ${nodeRes.stderr}`,
            );

            const compiled = compileFile({
                inputPath: mainFile,
                outputPath: path.join(tempDir, "app"),
                noCache: true,
            });
            const nativeRes = spawnSync(compiled.outputPath, [], {
                encoding: "utf8",
            });
            assert.equal(
                nativeRes.status,
                0,
                `Native binary failed: ${nativeRes.stderr}`,
            );
            assert.equal(
                nativeRes.stdout.replace(/\r\n/g, "\n"),
                nodeRes.stdout.replace(/\r\n/g, "\n"),
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("supports CommonJS require('node:module') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-module-cjs-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                    const { isBuiltin, builtinModules } = require("node:module");
                    console.log(isBuiltin("node:path"), builtinModules.includes("path"));
                    `,
                "utf8",
            );
            const compiled = compileFile({
                inputPath: mainFile,
                outputPath: path.join(tempDir, "app"),
                noCache: true,
            });
            const nativeRes = spawnSync(compiled.outputPath, [], {
                encoding: "utf8",
            });
            assert.equal(
                nativeRes.status,
                0,
                `Native binary failed: ${nativeRes.stderr}`,
            );
            assert.equal(
                nativeRes.stdout.replace(/\r\n/g, "\n"),
                "true true\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
