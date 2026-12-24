import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { bundleEntryFile, ModuleError } from "../src/bundler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("ES modules", () => {
    test("detects circular dependencies", () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-mod-cycle-"),
        );
        try {
            fs.writeFileSync(
                path.join(tempDir, "a.js"),
                'import { b } from "./b.js"; export const a = b + 1;',
                "utf8",
            );
            fs.writeFileSync(
                path.join(tempDir, "b.js"),
                'import { a } from "./a.js"; export const b = a + 1;',
                "utf8",
            );
            assert.throws(
                () => bundleEntryFile(path.join(tempDir, "a.js")),
                (err) =>
                    err instanceof ModuleError &&
                    /a\.js -> .*b\.js -> .*a\.js/.test(err.message),
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("default, named, aliases, diamond deps, cross-module classes, and isolation", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "shared.js"),
                `
                console.log("shared initialized once");
                const secret = 100;
                export function getBase() {
                    return secret;
                }
                export class Animal {
                    constructor(name) { this.name = name; }
                    speak() { return \`\${this.name} speaks\`; }
                }
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "math.js"),
                `
                import { getBase } from "./shared.js";
                const secret = "private-in-math";
                export function add(a, b) { return a + b; }
                function scale(x) { return x * 10 + getBase(); }
                export { scale as scaled };
                export default function cube(n) { return n * n * n; }
                export function mathSecret() { return secret; }
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "dog.js"),
                `
                import { Animal } from "./shared.js";
                export default class Dog extends Animal {
                    constructor(name, breed) {
                        super(name);
                        this.breed = breed;
                    }
                    speak() { return \`\${super.speak()} (Woof, \${this.breed})\`; }
                }
            `,
                "utf8",
            );

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import cube, { add, scaled as s, mathSecret } from "./math.js";
                import Dog from "./dog.js";
                import { getBase } from "./shared.js";

                const secret = true;
                console.log(add(10, 32), cube(3), s(4), getBase());
                console.log("secrets isolated:", secret, mathSecret());

                const d = new Dog("Rex", "Husky");
                console.log(d.speak());
                console.log(d);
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

    test("namespace imports, re-exports, and CommonJS require/module.exports/exports", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-cjs-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "vec.js"),
                `
                export const FACTOR = 10;
                export function mul(a, b) { return a * b; }
                export class Vec {
                    constructor(x, y) { this.x = x; this.y = y; }
                    lenSq() { return this.x * this.x + this.y * this.y; }
                }
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "barrel.js"),
                `
                export { mul as multiply, FACTOR } from "./vec.js";
                export * from "./vec.js";
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "cjs-named.cjs"),
                `
                exports.add = function(a, b) { return a + b; };
                exports.BASE = 100;
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "cjs-obj.cjs"),
                `
                module.exports = {
                    sub: (a, b) => a - b,
                    TAG: "cjs-ok",
                };
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "cjs-fn.cjs"),
                `
                module.exports = function(n) { return n * n; };
            `,
                "utf8",
            );

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import * as vec from "./vec.js";
                import { multiply, FACTOR } from "./barrel.js";
                import { add, BASE } from "./cjs-named.cjs";
                import cjsObj from "./cjs-obj.cjs";
                import square from "./cjs-fn.cjs";
                const { sub, TAG } = cjsObj;

                const v = new vec.Vec(3, 4);
                console.log("ns:", vec.mul(2, vec.FACTOR), v.lenSq());
                console.log("barrel:", multiply(3, FACTOR));
                console.log("cjs:", add(BASE, 5), sub(10, 3), TAG, square(7));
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

    test("CommonJS require() with destructuring and namespace access", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-cjs-only-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "math.js"),
                `
                exports.double = (n) => n * 2;
                exports.offset = 5;
            `,
                "utf8",
            );

            fs.writeFileSync(
                path.join(tempDir, "greet.js"),
                `
                module.exports = function(name) { return "Hi " + name; };
            `,
                "utf8",
            );

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                const math = require("./math.js");
                const { double, offset } = require("./math.js");
                const greet = require("./greet.js");

                console.log(math.double(10) + math.offset, double(offset), greet("jsc"));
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

    test("import.meta (dirname, filename, url) per module", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-meta-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );
            fs.mkdirSync(path.join(tempDir, "sub"), { recursive: true });

            fs.writeFileSync(
                path.join(tempDir, "sub", "info.js"),
                `
                export const subDir = import.meta.dirname;
                export const subFile = import.meta.filename;
                export const subUrl = import.meta.url;
            `,
                "utf8",
            );

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import { subDir, subFile, subUrl } from "./sub/info.js";
                const meta = import.meta;
                console.log(import.meta.dirname);
                console.log(import.meta.filename);
                console.log(import.meta.url);
                console.log(meta.dirname, meta.filename, meta.url);
                console.log(subDir);
                console.log(subFile);
                console.log(subUrl);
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

    test("resolves directory index.js, node_modules packages, subpaths, and exports", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-nm-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );

            // Relative directory with index.js
            const dirUtil = path.join(tempDir, "utils");
            fs.mkdirSync(dirUtil, { recursive: true });
            fs.writeFileSync(
                path.join(dirUtil, "index.js"),
                "export const tag = 'dir-index';\n",
                "utf8",
            );

            // Bare package with side-effect subpath (like dotenv/config)
            const pkgDot = path.join(tempDir, "node_modules", "fake-dotenv");
            fs.mkdirSync(pkgDot, { recursive: true });
            fs.writeFileSync(
                path.join(pkgDot, "package.json"),
                JSON.stringify({ name: "fake-dotenv", main: "index.js" }),
                "utf8",
            );
            fs.writeFileSync(
                path.join(pkgDot, "index.js"),
                "export const loaded = 1;\n",
                "utf8",
            );
            fs.writeFileSync(
                path.join(pkgDot, "config.js"),
                "console.log('side-effect-config');\n",
                "utf8",
            );

            // Scoped package with conditional exports
            const pkgScoped = path.join(
                tempDir,
                "node_modules",
                "@acme",
                "math",
            );
            fs.mkdirSync(pkgScoped, { recursive: true });
            fs.writeFileSync(
                path.join(pkgScoped, "package.json"),
                JSON.stringify({
                    name: "@acme/math",
                    type: "module",
                    exports: {
                        ".": { import: "./esm.js", require: "./cjs.js" },
                        "./sub/*": "./sub/*.js",
                    },
                }),
                "utf8",
            );
            fs.writeFileSync(
                path.join(pkgScoped, "esm.js"),
                "export function triple(n) { return n * 3; }\n",
                "utf8",
            );
            fs.mkdirSync(path.join(pkgScoped, "sub"), { recursive: true });
            fs.writeFileSync(
                path.join(pkgScoped, "sub", "inc.js"),
                "export function inc(n) { return n + 1; }\n",
                "utf8",
            );

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import "fake-dotenv/config";
                import { tag } from "./utils";
                import { loaded } from "fake-dotenv";
                import { triple } from "@acme/math";
                import { inc } from "@acme/math/sub/inc";

                console.log(tag, loaded, triple(inc(6)));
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
                "side-effect-config\ndir-index 1 21\n",
            );

            // Node built-ins report a clear ModuleError
            const builtinFile = path.join(tempDir, "builtin.js");
            fs.writeFileSync(
                builtinFile,
                'import zlib from "node:zlib";\n',
                "utf8",
            );
            assert.throws(
                () => bundleEntryFile(builtinFile),
                /Node\.js built-in module 'node:zlib' is not supported yet/,
            );
            const bareBuiltinFile = path.join(tempDir, "bare-builtin.js");
            fs.writeFileSync(
                bareBuiltinFile,
                'import http from "http";\n',
                "utf8",
            );
            assert.throws(
                () => bundleEntryFile(bareBuiltinFile),
                /Node\.js built-in module 'http' is not supported yet/,
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("rest parameter shadows module-level variable of the same name", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-rest-"));
        try {
            fs.writeFileSync(
                path.join(tempDir, "package.json"),
                JSON.stringify({ type: "module" }),
                "utf8",
            );
            fs.writeFileSync(
                path.join(tempDir, "helper.js"),
                `
                export const x = 999;
                export function sumRest(...x) {
                    let s = 0;
                    for (const v of x) s += v;
                    return s;
                }
                `,
                "utf8",
            );
            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(
                mainFile,
                `
                import { x, sumRest } from "./helper.js";
                console.log(x, sumRest(1, 2, 3, 4));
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
            assert.equal(nativeRes.status, 0, nativeRes.stderr);
            assert.equal(nativeRes.stdout.replace(/\r\n/g, "\n"), "999 10\n");
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
