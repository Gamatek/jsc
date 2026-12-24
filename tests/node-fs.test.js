import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:fs built-in module", () => {
    test("sync file, directory, stat, access, copy, mkdtemp, and error handling", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-fs-"));
        try {
            const base = path.join(tempDir, "sandbox").replace(/\\/g, "/");
            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import fs from "node:fs";
                import * as fsNs from "node:fs";
                import { readFileSync, writeFileSync, existsSync, constants } from "fs";

                const root = "${base}";
                console.log("before:", existsSync(root));
                fs.mkdirSync(root + "/a/b/c", { recursive: true });
                console.log("created:", fs.existsSync(root + "/a/b/c"));

                const file = root + "/hello.txt";
                writeFileSync(file, "hello ");
                fsNs.appendFileSync(file, "world", "utf8");
                console.log("read1:", readFileSync(file, "utf8"));
                console.log("read2:", fs.readFileSync(file, { encoding: "utf8" }));

                fs.accessSync(file, constants.F_OK | constants.R_OK);
                console.log("access: ok");

                const st = fs.statSync(file);
                console.log("stat:", st.size, st.isFile(), st.isDirectory(), st.isSymbolicLink(), st.mtimeMs > 0);
                const lst = fsNs.lstatSync(root + "/a");
                console.log("lstat:", lst.isFile(), lst.isDirectory(), lst.isSymbolicLink());

                const copyPath = root + "/copy.txt";
                fs.copyFileSync(file, copyPath);
                console.log("copy:", fs.readFileSync(copyPath, "utf8"));

                let exclFailed = false;
                try {
                    fs.copyFileSync(file, copyPath, constants.COPYFILE_EXCL);
                } catch (e) {
                    exclFailed = e.message.includes("EEXIST");
                }
                console.log("excl:", exclFailed);

                const renamed = root + "/renamed.txt";
                fs.renameSync(copyPath, renamed);
                console.log("renamed:", fs.existsSync(copyPath), fs.existsSync(renamed));

                const entries = fs.readdirSync(root);
                console.log("readdir:", entries.length, entries.includes("a"), entries.includes("hello.txt"), entries.includes("renamed.txt"));

                const real = fs.realpathSync(renamed);
                console.log("realpath:", real.endsWith("renamed.txt"));

                fs.unlinkSync(renamed);
                console.log("unlinked:", fs.existsSync(renamed));

                const tmp = fs.mkdtempSync(root + "/tmp-");
                console.log("mkdtemp:", fs.existsSync(tmp), fs.statSync(tmp).isDirectory());
                fs.rmdirSync(tmp);
                console.log("rmdir:", fs.existsSync(tmp));

                // fd-based operations
                const fdFile = root + "/fd.txt";
                const fd = fs.openSync(fdFile, "w+");
                const written = fs.writeSync(fd, "abcdef");
                fs.fsyncSync(fd);
                fs.fdatasyncSync(fd);
                const fst = fs.fstatSync(fd);
                fs.ftruncateSync(fd, 3);
                fs.closeSync(fd);
                console.log("fd:", written, fst.size, fst.isFile(), fs.readFileSync(fdFile, "utf8"));

                fs.truncateSync(fdFile, 2);
                fs.chmodSync(fdFile, 420);
                fs.utimesSync(fdFile, 1700000000, 1700000000);
                console.log("trunc:", fs.readFileSync(fdFile, "utf8"));

                const hardLink = root + "/hard.txt";
                fs.linkSync(fdFile, hardLink);
                console.log("link:", fs.existsSync(hardLink), fs.readFileSync(hardLink, "utf8"));

                const cpDir = root + "/copied";
                fs.cpSync(root + "/a", cpDir, { recursive: true });
                console.log("cp:", fs.existsSync(cpDir + "/b/c"));

                const sfs = fs.statfsSync(root);
                console.log("statfs:", sfs.bsize > 0, sfs.blocks > 0);

                fs.rmSync(root + "/nonexistent", { force: true });
                fs.rmSync(root, { recursive: true, force: true });
                console.log("rmrf:", fs.existsSync(root));

                let missingCaught = false;
                try {
                    fs.readFileSync(root + "/missing.txt");
                } catch (e) {
                    missingCaught = e.message.includes("ENOENT");
                }
                console.log("enoent:", missingCaught);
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

            const expected = [
                "before: false",
                "created: true",
                "read1: hello world",
                "read2: hello world",
                "access: ok",
                "stat: 11 true false false true",
                "lstat: false true false",
                "copy: hello world",
                "excl: true",
                "renamed: false true",
                "readdir: 3 true true true",
                "realpath: true",
                "unlinked: false",
                "mkdtemp: true true",
                "rmdir: false",
                "fd: 6 6 true abc",
                "trunc: ab",
                "link: true ab",
                "cp: true",
                "statfs: true true",
                "rmrf: false",
                "enoent: true",
                "",
            ].join("\n");
            assert.equal(
                nativeRes.stdout.replace(/\r\n/g, "\n"),
                expected,
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("supports CommonJS require('node:fs') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-fs-cjs-"));
        try {
            const target = path.join(tempDir, "note.txt").replace(/\\/g, "/");
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const fs = require("fs");
                const { readFileSync, existsSync } = require("node:fs");
                fs.writeFileSync("${target}", "cjs-ok");
                console.log(existsSync("${target}"), readFileSync("${target}", "utf8"));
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
                "true cjs-ok\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
