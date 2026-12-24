import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:url built-in module", () => {
    test("matches Node.js across URL, URLSearchParams, fileURLToPath, pathToFileURL, parse, format, resolve, and urlToHttpOptions", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-url-"));
        try {
            const samplePath = path
                .join(tempDir, "hello world.txt")
                .replace(/\\/g, "/");
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import url from "node:url";
                import { URL, URLPattern, URLSearchParams, Url, fileURLToPath, fileURLToPathBuffer, pathToFileURL, resolve, resolveObject, parse, format, domainToASCII, domainToUnicode, urlToHttpOptions } from "url";

                const u = new URL("https://user:pass@EXAMPLE.com:443/a/b/../c?x=1&y=2#frag");
                console.log("url:", u.href, u.protocol, u.origin, u.host, u.hostname, u.port, u.pathname, u.search, u.hash, u.username, u.password);

                const u2 = new URL("../d?z=3", u);
                console.log("rel:", u2.href, u2.pathname, u2.search);

                const u3 = new URL("http://localhost:8080/api");
                console.log("port:", u3.host, u3.hostname, u3.port, u3.origin);

                console.log("resolve:", resolve("https://example.com/a/b/c", "../d"));
                console.log("resolveObj:", resolveObject("https://example.com/a/b/c", "../d").href);
                console.log("legacyUrl:", typeof new Url() === "object");
                const pat = new URLPattern({ pathname: "/books/:id" });
                console.log("urlpat:", pat.test("https://example.com/books/42"), pat.test("https://example.com/movies/42"));

                const fu = pathToFileURL("${samplePath}");
                console.log("f2p:", fileURLToPath(fu) === fileURLToPath(fu.href), fileURLToPath(fu).endsWith("hello world.txt"));
                const fbuf = fileURLToPathBuffer(fu);
                console.log("f2pb:", fbuf.toString() === fileURLToPath(fu), fbuf.length === fbuf.toString().length, fbuf[0], fbuf.toString("hex"));

                const legacy = parse("http://example.com:3000/p?a=1#h");
                console.log("parse:", legacy.protocol, legacy.host, legacy.pathname, legacy.path, legacy.search, legacy.hash);

                console.log("format:", format({ protocol: "https:", hostname: "example.com", port: "8443", pathname: "/v1", search: "?ok=1", hash: "#top" }));

                const ho = urlToHttpOptions(u3);
                console.log("ho:", ho.protocol, ho.hostname, ho.port, ho.path);

                console.log("domain:", domainToASCII("EXAMPLE.COM"), domainToUnicode("EXAMPLE.COM"));

                const p = new URLSearchParams("?a=1&b=hello+world");
                console.log("usp1:", p.size, p.get("a"), p.get("b"), p.has("c"));
                p.append("a", "2");
                p.set("c", "x y");
                p.delete("b");
                console.log("usp2:", p.size, p.get("a"), p.get("c"), p.toString());

                let badUrl = false;
                try {
                    new URL("not a url");
                } catch (e) {
                    badUrl = e.name === "TypeError";
                }
                console.log("badUrl:", badUrl);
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

    test("supports CommonJS require('node:url') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-url-cjs-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const url = require("url");
                const { resolve, domainToASCII } = require("node:url");
                console.log(resolve("https://a.com/x/y", "z"), domainToASCII("A.COM"), url.parse("https://b.com/p").hostname);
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
                "https://a.com/x/z a.com b.com\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
