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
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-cycle-"));
        try {
            fs.writeFileSync(path.join(tempDir, "a.js"), 'import { b } from "./b.js"; export const a = b + 1;', "utf8");
            fs.writeFileSync(path.join(tempDir, "b.js"), 'import { a } from "./a.js"; export const b = a + 1;', "utf8");
            assert.throws(() => bundleEntryFile(path.join(tempDir, "a.js")), ModuleError);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("default, named, aliases, diamond deps, cross-module classes, and isolation", { skip: !hasToolchain }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-mod-"));
        try {
            fs.writeFileSync(path.join(tempDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");

            fs.writeFileSync(path.join(tempDir, "shared.js"), `
                console.log("shared initialized once");
                const secret = 100;
                export function getBase() {
                    return secret;
                }
                export class Animal {
                    constructor(name) { this.name = name; }
                    speak() { return \`\${this.name} speaks\`; }
                }
            `, "utf8");

            fs.writeFileSync(path.join(tempDir, "math.js"), `
                import { getBase } from "./shared.js";
                const secret = "private-in-math";
                export function add(a, b) { return a + b; }
                function scale(x) { return x * 10 + getBase(); }
                export { scale as scaled };
                export default function cube(n) { return n * n * n; }
                export function mathSecret() { return secret; }
            `, "utf8");

            fs.writeFileSync(path.join(tempDir, "dog.js"), `
                import { Animal } from "./shared.js";
                export default class Dog extends Animal {
                    constructor(name, breed) {
                        super(name);
                        this.breed = breed;
                    }
                    speak() { return \`\${super.speak()} (Woof, \${this.breed})\`; }
                }
            `, "utf8");

            const mainFile = path.join(tempDir, "main.js");
            fs.writeFileSync(mainFile, `
                import cube, { add, scaled as s, mathSecret } from "./math.js";
                import Dog from "./dog.js";
                import { getBase } from "./shared.js";

                const secret = true;
                console.log(add(10, 32), cube(3), s(4), getBase());
                console.log("secrets isolated:", secret, mathSecret());

                const d = new Dog("Rex", "Husky");
                console.log(d.speak());
                console.log(d);
            `, "utf8");

            const nodeRes = spawnSync(process.execPath, [mainFile], {
                encoding: "utf8",
                env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
            });
            assert.equal(nodeRes.status, 0, `Node.js failed: ${nodeRes.stderr}`);

            const compiled = compileFile({ inputPath: mainFile, outputPath: path.join(tempDir, "app") });
            const nativeRes = spawnSync(compiled.outputPath, [], { encoding: "utf8" });
            assert.equal(nativeRes.status, 0, `Native binary failed: ${nativeRes.stderr}`);

            assert.equal(
                nativeRes.stdout.replace(/\r\n/g, "\n"),
                nodeRes.stdout.replace(/\r\n/g, "\n")
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
