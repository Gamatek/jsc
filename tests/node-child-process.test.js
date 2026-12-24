import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:child_process built-in module", () => {
    test("matches Node.js across spawnSync, execSync, execFileSync, spawn, exec, and execFile", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-cp-"));
        try {
            const nodeBin = JSON.stringify(process.execPath);
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                    import cp from "node:child_process";
                    import {
                        spawnSync,
                        execSync,
                        execFileSync,
                        spawn,
                        exec,
                        execFile,
                    } from "child_process";

                    const NODE = ${nodeBin};

                    // 1. spawnSync with encoding: "utf8"
                    const s1 = spawnSync(NODE, ["-e", "process.stdout.write('out-1'); process.stderr.write('err-1');"], { encoding: "utf8" });
                    console.log("spawnSync-str:", s1.status, s1.stdout, s1.stderr, s1.pid > 0, s1.signal === null, s1.error === null);

                    // 2. spawnSync default Buffer + stdin input
                    const s2 = spawnSync(NODE, ["-e", "let d=''; process.stdin.on('data', c => d+=c); process.stdin.on('end', () => process.stdout.write(d.toUpperCase()));"], { input: "hello pipe" });
                    console.log("spawnSync-in:", s2.status, s2.stdout.toString("utf8"));

                    // 3. spawnSync non-zero exit & ENOENT error
                    const s3 = spawnSync(NODE, ["-e", "process.exit(42)"]);
                    console.log("spawnSync-exit:", s3.status);
                    const s4 = spawnSync("__definitely_nonexistent_binary_jsc_xyz__");
                    console.log("spawnSync-enoent:", s4.error !== null);

                    // 4. execFileSync (Buffer & string)
                    const ef1 = execFileSync(NODE, ["-e", "process.stdout.write('ef-buf')"]);
                    const ef2 = execFileSync(NODE, ["-e", "process.stdout.write('ef-str')"], { encoding: "utf8" });
                    console.log("execFileSync:", ef1.toString("utf8"), ef2);

                    // 5. execSync (shell) + throws on non-zero exit
                    const ex1 = execSync("echo hello-shell", { encoding: "utf8" }).trim();
                    console.log("execSync:", ex1);

                    let execThrew = false;
                    try {
                        cp.execFileSync(NODE, ["-e", "process.exit(7)"]);
                    } catch (e) {
                        execThrew = true;
                    }
                    console.log("execSync-throw:", execThrew);

                    // 6. async spawn with stdout/stderr data + close events
                    const child = spawn(NODE, ["-e", "process.stdout.write('async-out'); process.stderr.write('async-err');"]);
                    let gotOut = "";
                    let gotErr = "";
                    child.stdout.on("data", (chunk) => {
                        gotOut += chunk.toString("utf8");
                    });
                    child.stderr.on("data", (chunk) => {
                        gotErr += chunk.toString("utf8");
                    });
                    child.on("close", (code) => {
                        console.log("spawn-async:", child.pid > 0, code, gotOut, gotErr);
                    });

                    // 7. async execFile callback
                    execFile(NODE, ["-e", "process.stdout.write('cb-ok'); process.stderr.write('cb-err');"], (err, stdout, stderr) => {
                        console.log("execFile-cb:", err === null, stdout, stderr);
                    });

                    // 8. async exec callback
                    exec("echo exec-cb-ok", (err, stdout) => {
                        console.log("exec-cb:", err === null, stdout.trim());
                    });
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

            const lines = nativeRes.stdout
                .replace(/\r\n/g, "\n")
                .trim()
                .split("\n");
            // Sync outputs are deterministic in order; async outputs may finish in any order
            const syncLines = lines.slice(0, 6);
            const asyncLines = lines.slice(6).sort();

            assert.deepEqual(syncLines, [
                "spawnSync-str: 0 out-1 err-1 true true true",
                "spawnSync-in: 0 HELLO PIPE",
                "spawnSync-exit: 42",
                "spawnSync-enoent: true",
                "execFileSync: ef-buf ef-str",
                "execSync: hello-shell",
            ]);
            assert.equal(lines[6], "execSync-throw: true");
            const asyncOnly = lines.slice(7).sort();
            assert.deepEqual(asyncOnly, [
                "exec-cb: true exec-cb-ok",
                "execFile-cb: true cb-ok cb-err",
                "spawn-async: true 0 async-out async-err",
            ]);
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("supports CommonJS require('node:child_process') and ChildProcess.kill()", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-cp-cjs-"),
        );
        try {
            const nodeBin = JSON.stringify(process.execPath);
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                    const { execFileSync, spawn } = require("node:child_process");
                    const NODE = ${nodeBin};

                    const out = execFileSync(NODE, ["-e", "process.stdout.write('cjs-cp-ok')"], { encoding: "utf8" });
                    console.log("cjs:", out);

                    const sleeper = spawn(NODE, ["-e", "setTimeout(() => {}, 10000);"]);
                    const killed = sleeper.kill();
                    console.log("kill:", sleeper.pid > 0, killed, sleeper.killed);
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
                "cjs: cjs-cp-ok\nkill: true true true\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
