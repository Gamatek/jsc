import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFileAsync } from "../src/compiler.js";
import { resolveBuildOutput } from "../src/project.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("compiler async & cross-compile paths", () => {
    test("resolves host vs cross-compile build output paths cleanly", () => {
        const root = path.resolve("fake-project");
        const hostDebug = resolveBuildOutput(root, "app", {
            release: false,
            target: null,
        });
        const hostRelease = resolveBuildOutput(root, "app", {
            release: true,
            target: null,
        });
        const crossLinux = resolveBuildOutput(root, "app", {
            release: true,
            target: "x86_64-linux-musl",
        });
        const crossWin = resolveBuildOutput(root, "app", {
            release: false,
            target: "x86_64-windows-gnu",
        });

        assert.equal(
            hostDebug,
            path.join(
                root,
                "build",
                "debug",
                process.platform === "win32" ? "app.exe" : "app",
            ),
        );
        assert.equal(
            hostRelease,
            path.join(
                root,
                "build",
                "release",
                process.platform === "win32" ? "app.exe" : "app",
            ),
        );
        assert.equal(
            crossLinux,
            path.join(root, "build", "x86_64-linux-musl", "release", "app"),
        );
        assert.equal(
            crossWin,
            path.join(root, "build", "x86_64-windows-gnu", "debug", "app.exe"),
        );
    });

    test("compileFileAsync compiles and runs cleanly", {
        skip: !hasToolchain,
    }, async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-async-"));
        const jsFile = path.join(tempDir, "hello.js");
        const outFile = path.join(tempDir, "hello");
        try {
            fs.writeFileSync(jsFile, 'console.log("async-ok");\n', "utf8");

            const compiled = await compileFileAsync({
                inputPath: jsFile,
                outputPath: outFile,
                optLevel: "O0",
            });
            assert.equal(compiled.moduleCount, 1);
            assert.ok(compiled.timings.linkMs > 0);

            const run = spawnSync(compiled.outputPath, [], {
                encoding: "utf8",
            });
            assert.equal(run.status, 0);
            assert.equal(run.stdout.trim(), "async-ok");
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("incremental build cache in build/.cache skips recompilation and invalidates on edits", {
        skip: !hasToolchain,
    }, async () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-cache-test-"),
        );
        const depFile = path.join(tempDir, "dep.js");
        const entryFile = path.join(tempDir, "main.js");
        const outFile = path.join(tempDir, "build", "debug", "app");
        try {
            fs.writeFileSync(depFile, 'export const msg = "v1";\n', "utf8");
            fs.writeFileSync(
                entryFile,
                'import { msg } from "./dep.js";\nconsole.log(msg);\n',
                "utf8",
            );

            const first = await compileFileAsync({
                inputPath: entryFile,
                outputPath: outFile,
                optLevel: "O0",
            });
            assert.equal(first.cached, false);
            assert.equal(
                fs.existsSync(path.join(tempDir, "build", ".cache")),
                true,
            );
            assert.equal(
                spawnSync(first.outputPath, [], {
                    encoding: "utf8",
                }).stdout.trim(),
                "v1",
            );

            // Unchanged -> instant cache hit, zero linking
            const second = await compileFileAsync({
                inputPath: entryFile,
                outputPath: outFile,
                optLevel: "O0",
            });
            assert.equal(second.cached, true);
            assert.equal(second.timings.linkMs, 0);
            assert.equal(
                spawnSync(second.outputPath, [], {
                    encoding: "utf8",
                }).stdout.trim(),
                "v1",
            );

            // Edit imported dependency -> cache invalidated automatically
            fs.writeFileSync(depFile, 'export const msg = "v2";\n', "utf8");
            const third = await compileFileAsync({
                inputPath: entryFile,
                outputPath: outFile,
                optLevel: "O0",
            });
            assert.equal(third.cached, false);
            assert.equal(
                spawnSync(third.outputPath, [], {
                    encoding: "utf8",
                }).stdout.trim(),
                "v2",
            );

            // Switching --fast-int or --native-cpu invalidates cache
            const fourth = await compileFileAsync({
                inputPath: entryFile,
                outputPath: outFile,
                optLevel: "O0",
                fastInt: true,
            });
            assert.equal(fourth.cached, false);

            const fifth = await compileFileAsync({
                inputPath: entryFile,
                outputPath: outFile,
                optLevel: "O0",
                fastInt: true,
                nativeCpu: true,
            });
            assert.equal(fifth.cached, false);
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
