import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseCliArgs, CliArgError } from "../src/cli/args.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

const JSC_BIN = fileURLToPath(new URL("../bin/jsc.js", import.meta.url));

describe("CLI argument parser & commands", () => {
    test("resolves command aliases and grouped short flags", () => {
        const opts = parseCliArgs([
            "r",
            "-rvv",
            "app.js",
            "--",
            "--flag",
            "42",
        ]);
        assert.equal(opts.command, "run");
        assert.equal(opts.release, true);
        assert.equal(opts.verbose, 2);
        assert.deepEqual(opts.positional, ["app.js"]);
        assert.deepEqual(opts.passArgs, ["--flag", "42"]);
    });

    test("parses --flag=value and inline short value options", () => {
        const opts = parseCliArgs([
            "b",
            "--color=always",
            "--target=linux-x64",
            "--native-cpu",
            "--fast-int",
            "-obuild/app",
            "-Csub",
            "-O3",
        ]);
        assert.equal(opts.command, "build");
        assert.equal(opts.colorMode, "always");
        assert.equal(opts.target, "linux-x64");
        assert.equal(opts.nativeCpu, true);
        assert.equal(opts.fastInt, true);
        assert.equal(opts.outputPath, "build/app");
        assert.equal(opts.changeDir, "sub");
        assert.equal(opts.optLevel, "O3");
    });

    test("forwards trailing arguments for external plugins", () => {
        const opts = parseCliArgs(["fmt", "--check", "src/"]);
        assert.equal(opts.command, null);
        assert.deepEqual(opts.positional, ["fmt"]);
        assert.deepEqual(opts.passArgs, ["--check", "src/"]);
    });

    test("supports info and clean commands", () => {
        assert.equal(parseCliArgs(["info"]).command, "info");
        assert.equal(parseCliArgs(["clean"]).command, "clean");
    });

    test("suggests close match for misspelled long flags", () => {
        assert.throws(
            () => parseCliArgs(["build", "--relase"]),
            (err) =>
                err instanceof CliArgError && err.message.includes("--release"),
        );
    });

    test("rejects invalid --color and missing option values", () => {
        assert.throws(() => parseCliArgs(["--color", "rainbow"]), CliArgError);
        assert.throws(() => parseCliArgs(["-o"]), CliArgError);
        assert.throws(() => parseCliArgs(["-O9"]), CliArgError);
    });

    test("jsc info, jsc r handles standalone vs project, and jsc <file.js> suggests run", {
        skip: !hasToolchain,
    }, () => {
        const infoRes = spawnSync(
            process.execPath,
            [JSC_BIN, "info", "--color=never"],
            { encoding: "utf8" },
        );
        assert.equal(infoRes.status, 0, infoRes.stderr);
        assert.match(infoRes.stdout, /JSc\s+v/);
        assert.match(infoRes.stdout, /Toolchain/);
        assert.match(infoRes.stdout, /Runtime/);

        const standaloneDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-cli-standalone-"),
        );
        const projectDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-cli-project-"),
        );
        const ext = process.platform === "win32" ? ".exe" : "";
        try {
            // Standalone file outside a project: caches inside build/.cache without creating build/debug
            const jsFile = path.join(standaloneDir, "hello.js");
            fs.writeFileSync(
                jsFile,
                'console.log("hello-standalone");\n',
                "utf8",
            );

            const directRes = spawnSync(
                process.execPath,
                [JSC_BIN, "--color=never", jsFile],
                { encoding: "utf8" },
            );
            assert.notEqual(directRes.status, 0);
            assert.match(directRes.stderr, /use 'jsc run/);

            const standaloneRes = spawnSync(
                process.execPath,
                [
                    JSC_BIN,
                    "-C",
                    standaloneDir,
                    "r",
                    "hello.js",
                    "--color=never",
                ],
                { encoding: "utf8" },
            );
            assert.equal(standaloneRes.status, 0, standaloneRes.stderr);
            assert.equal(
                standaloneRes.stdout.replace(/\r\n/g, "\n"),
                "hello-standalone\n",
            );
            assert.equal(
                fs.existsSync(path.join(standaloneDir, "build", "debug")),
                false,
            );
            assert.equal(
                fs.existsSync(path.join(standaloneDir, "build", ".cache")),
                true,
            );

            // Missing file must fail immediately
            const missingRes = spawnSync(
                process.execPath,
                [JSC_BIN, "-C", standaloneDir, "r", "nope.js", "--color=never"],
                { encoding: "utf8" },
            );
            assert.notEqual(missingRes.status, 0);
            assert.match(missingRes.stderr, /Cannot find file/);

            // Inside a jsc project (package.json): `jsc r` builds into build/debug/<name> and runs it
            fs.writeFileSync(
                path.join(projectDir, "package.json"),
                JSON.stringify({
                    name: "demo",
                    type: "module",
                    main: "src/main.js",
                }),
                "utf8",
            );
            fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
            fs.writeFileSync(
                path.join(projectDir, "src", "main.js"),
                'console.log("hello-project");\n',
                "utf8",
            );

            const projectRes = spawnSync(
                process.execPath,
                [JSC_BIN, "-C", projectDir, "r", "--color=never"],
                { encoding: "utf8" },
            );
            assert.equal(projectRes.status, 0, projectRes.stderr);
            assert.equal(
                projectRes.stdout.replace(/\r\n/g, "\n"),
                "hello-project\n",
            );
            assert.equal(
                fs.existsSync(
                    path.join(projectDir, "build", "debug", `demo${ext}`),
                ),
                true,
            );

            // Explicit file inside a project (`jsc r other.js`) still runs via temp without creating build/debug/other
            fs.writeFileSync(
                path.join(projectDir, "other.js"),
                'console.log("hello-other");\n',
                "utf8",
            );
            const otherRes = spawnSync(
                process.execPath,
                [JSC_BIN, "-C", projectDir, "r", "other.js", "--color=never"],
                { encoding: "utf8" },
            );
            assert.equal(otherRes.status, 0, otherRes.stderr);
            assert.equal(
                otherRes.stdout.replace(/\r\n/g, "\n"),
                "hello-other\n",
            );
            assert.equal(
                fs.existsSync(
                    path.join(projectDir, "build", "debug", `other${ext}`),
                ),
                false,
            );
        } finally {
            cleanupTempDir(standaloneDir);
            cleanupTempDir(projectDir);
        }
    });
});
