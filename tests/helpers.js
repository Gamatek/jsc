import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { tokenize } from "../src/lexer.js";
import { parse } from "../src/parser.js";
import { analyze } from "../src/analyzer.js";
import { compileFile, detectToolchain } from "../src/compiler.js";

export const hasToolchain = detectToolchain() !== null;

export function cleanupTempDir(dir) {
    try {
        fs.rmSync(dir, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
        });
    } catch {
        // Windows Defender may briefly lock freshly executed temp binaries
    }
}

export function analyzeSource(source) {
    return analyze(parse(tokenize(source)));
}

export function compileAndRun(source, { esm = false } = {}) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-test-"));
    const jsFile = path.join(tempDir, "program.js");
    const outFile = path.join(tempDir, "program");

    try {
        if (esm) {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );
        }
        fs.writeFileSync(jsFile, source, "utf8");
        const compiled = compileFile({
            inputPath: jsFile,
            outputPath: outFile,
            noCache: true,
        });
        return spawnSync(compiled.outputPath, [], { encoding: "utf8" });
    } finally {
        cleanupTempDir(tempDir);
    }
}

export function compareWithNode(
    source,
    { esm = false, checkStderr = false } = {},
) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-cmp-"));
    const jsFile = path.join(tempDir, "program.js");
    const outFile = path.join(tempDir, "program");

    try {
        if (esm) {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );
        }
        fs.writeFileSync(jsFile, source, "utf8");

        const nodeRes = spawnSync(process.execPath, [jsFile], {
            encoding: "utf8",
            env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
        });
        assert.equal(nodeRes.status, 0, `Node.js failed: ${nodeRes.stderr}`);

        const compiled = compileFile({
            inputPath: jsFile,
            outputPath: outFile,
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
        if (checkStderr) {
            assert.equal(
                nativeRes.stderr.replace(/\r\n/g, "\n"),
                nodeRes.stderr.replace(/\r\n/g, "\n"),
            );
        }
    } finally {
        cleanupTempDir(tempDir);
    }
}
