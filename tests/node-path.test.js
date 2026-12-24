import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:path built-in module", () => {
    test("matches Node.js across posix, win32, and default exports", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-path-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import path from "node:path";
                import * as pathNs from "node:path";
                import { join, dirname, basename, extname, sep, delimiter } from "path";
                import posixSub from "node:path/posix";
                import win32Sub from "node:path/win32";

                console.log("consts:", sep === path.sep, delimiter === path.delimiter, path.posix.sep, path.posix.delimiter, path.win32.sep, path.win32.delimiter);
                console.log("posix.join:", path.posix.join("/foo", "bar", "baz/asdf", "quux", ".."), posixSub.join("", "a", "./b"));
                console.log("win32.join:", path.win32.join("C:\\\\foo", "bar", "..", "baz.txt"), win32Sub.join("foo", "bar"));
                console.log("norm:", path.posix.normalize("/foo/bar//baz/asdf/quux/.."), path.posix.normalize("a/b/../../.."), path.posix.normalize(""));
                console.log("win32.norm:", path.win32.normalize("C://temp\\\\\\\\foo\\\\bar\\\\..\\\\baz"));
                console.log("abs:", path.posix.isAbsolute("/foo"), path.posix.isAbsolute("foo"), path.win32.isAbsolute("C:\\\\foo"), path.win32.isAbsolute("C:foo"), path.win32.isAbsolute("\\\\\\\\srv\\\\share"));
                console.log("dir:", path.posix.dirname("/foo/bar/baz.txt"), path.posix.dirname("/foo/"), path.posix.dirname("/"), path.posix.dirname("foo"), path.win32.dirname("C:\\\\foo\\\\bar.txt"), path.win32.dirname("C:\\\\"));
                console.log("base:", path.posix.basename("/foo/bar/baz.html"), path.posix.basename("/foo/bar/baz.html", ".html"), path.posix.basename("/foo/bar/baz.html", "baz.html"), pathNs.basename("a/b/c/"));
                console.log("ext:", path.posix.extname("index.html"), path.posix.extname("index.coffee.md"), path.posix.extname("index."), path.posix.extname(".index"), path.posix.extname(".index.md"), path.posix.extname("a/."));
                console.log("resolve:", path.posix.resolve("/foo/bar", "./baz"), path.posix.resolve("/foo/bar", "/tmp/file/"));
                console.log("win32.resolve:", path.win32.resolve("C:\\\\a\\\\b", "c", "..", "d"));
                console.log("rel:", path.posix.relative("/data/orandea/test/aaa", "/data/orandea/impl/bbb"), path.posix.relative("/a/b", "/a/b"));
                console.log("win32.rel:", path.win32.relative("C:\\\\orandea\\\\test\\\\aaa", "C:\\\\orandea\\\\impl\\\\bbb"), path.win32.relative("C:\\\\a", "D:\\\\b"));

                const pp = path.posix.parse("/home/user/dir/file.txt");
                console.log("parse:", pp.root, pp.dir, pp.base, pp.ext, pp.name);
                const pw = path.win32.parse("C:\\\\path\\\\dir\\\\file.txt");
                console.log("wparse:", pw.root, pw.dir, pw.base, pw.ext, pw.name);

                console.log("fmt1:", path.posix.format({ root: "/ignored", dir: "/home/user/dir", base: "file.txt" }));
                console.log("fmt2:", path.posix.format({ root: "/", base: "file.txt", ext: "ignored" }));
                console.log("fmt3:", path.posix.format({ dir: "/home/user", name: "file", ext: ".txt" }));

                console.log("ns.posix:", path.posix.toNamespacedPath("/a/b"));
                console.log("ns.win32:", path.win32.toNamespacedPath("C:\\\\foo\\\\bar"));

                console.log("glob:", path.posix.matchesGlob("/foo/bar/baz.js", "/foo/**/*.js"), path.posix.matchesGlob("/foo/bar.ts", "/foo/*.js"), path.posix.matchesGlob("src/a.js", "src/*.{js,ts}"), path.win32.matchesGlob("C:\\\\Foo\\\\Bar.JS", "c:\\\\foo\\\\*.js"));

                console.log("named:", dirname(join("a", "b", "c.txt")), basename("a/b/c.txt"), extname("a/b/c.txt"));
                `,
                "utf8",
            );

            const nodeRes = spawnSync(process.execPath, [mainFile], {
                encoding: "utf8",
                env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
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

    test("supports CommonJS require('node:path') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-path-cjs-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const path = require("path");
                const { join, basename, sep } = require("node:path");
                console.log(path.posix.join("a", "b", "c"), basename("/x/y/z.js", ".js"), sep === path.sep, join("x", "y").length > 0);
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
                "a/b/c z true true\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
