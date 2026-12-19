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
        const hostDebug = resolveBuildOutput(root, "app", { release: false, target: null });
        const hostRelease = resolveBuildOutput(root, "app", { release: true, target: null });
        const crossLinux = resolveBuildOutput(root, "app", { release: true, target: "x86_64-linux-musl" });
        const crossWin = resolveBuildOutput(root, "app", { release: false, target: "x86_64-windows-gnu" });

        assert.equal(hostDebug, path.join(root, "build", "debug", process.platform === "win32" ? "app.exe" : "app"));
        assert.equal(hostRelease, path.join(root, "build", "release", process.platform === "win32" ? "app.exe" : "app"));
        assert.equal(crossLinux, path.join(root, "build", "x86_64-linux-musl", "release", "app"));
        assert.equal(crossWin, path.join(root, "build", "x86_64-windows-gnu", "debug", "app.exe"));
    });

    test("compileFileAsync compiles and runs cleanly", { skip: !hasToolchain }, async () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-async-"));
        const jsFile = path.join(tempDir, "hello.js");
        const outFile = path.join(tempDir, "hello");
        try {
            fs.writeFileSync(jsFile, 'console.log("async-ok");\n', "utf8");

            const compiled = await compileFileAsync({ inputPath: jsFile, outputPath: outFile, optLevel: "O0" });
            assert.equal(compiled.moduleCount, 1);
            assert.ok(compiled.timings.linkMs > 0);

            const run = spawnSync(compiled.outputPath, [], { encoding: "utf8" });
            assert.equal(run.status, 0);
            assert.equal(run.stdout.trim(), "async-ok");
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
