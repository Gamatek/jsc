import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkFile, compileSourceToIR } from "../src/compiler.js";
import { bundleEntryFile } from "../src/bundler.js";
import { formatDiagnostic, formatBuildFailure } from "../src/diagnostic.js";

describe("diagnostics & bundler metadata", () => {
    test("formats type errors with category, token underline, and JS help hint", () => {
        const source = 'const name = "jsc";\nconst bad = name + 42;\n';
        let caught = null;
        try {
            compileSourceToIR(source, path.resolve("examples/app.js"));
        } catch (err) {
            caught = err;
        }
        assert.ok(caught);
        const formatted = formatDiagnostic(caught, { colorMode: "never" });
        assert.match(
            formatted,
            /^error\[type\]: Type mismatch: expected 'string', got 'number'/,
        );
        assert.match(formatted, /--> examples[\\/]app\.js:2:/);
        assert.match(formatted, /\^+/);
        assert.match(
            formatted,
            /help: jsc does not implicitly coerce between string and number/,
        );
    });

    test("formats const reassignment error with actionable hint", () => {
        let caught = null;
        try {
            compileSourceToIR("const count = 1;\ncount = 2;\n");
        } catch (err) {
            caught = err;
        }
        const formatted = formatDiagnostic(caught, { colorMode: "never" });
        assert.match(
            formatted,
            /error\[type\]: Cannot reassign constant variable 'count'/,
        );
        assert.match(formatted, /\^\^\^\^\^/);
        assert.match(formatted, /help: declare the variable with 'let'/);
    });

    test("attaches imported module filePath and source on parse errors", () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-diag-"));
        try {
            const entry = path.join(tempDir, "main.js");
            const broken = path.join(tempDir, "broken.js");
            fs.writeFileSync(
                entry,
                'import { x } from "./broken.js";\nconsole.log(x);\n',
                "utf8",
            );
            fs.writeFileSync(broken, "export const x = ;\n", "utf8");

            let caught = null;
            try {
                bundleEntryFile(entry);
            } catch (err) {
                caught = err;
            }
            assert.ok(caught);
            assert.equal(caught.filePath, broken);
            assert.equal(caught.source, "export const x = ;\n");

            const formatted = formatDiagnostic(caught, {
                colorMode: "never",
                cwd: tempDir,
            });
            assert.match(formatted, /^error\[syntax\]:/);
            assert.match(formatted, /--> broken\.js:1:18/);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("reports moduleCount and moduleFiles from bundleEntryFile", () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-modcnt-"));
        try {
            const entry = path.join(tempDir, "main.js");
            const helper = path.join(tempDir, "helper.js");
            fs.writeFileSync(helper, "export const v = 1;\n", "utf8");
            fs.writeFileSync(
                entry,
                'import { v } from "./helper.js";\nconsole.log(v);\n',
                "utf8",
            );

            const ast = bundleEntryFile(entry);
            assert.equal(ast.moduleCount, 2);
            assert.deepEqual(ast.moduleFiles, [helper, entry]);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("reports imported module filePath, source, and line on semantic errors", () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-diag-mod-"));
        try {
            const entry = path.join(tempDir, "index.js");
            const dep = path.join(tempDir, "decoder.js");
            const depLines = [
                ...Array.from(
                    { length: 5 },
                    (_, i) => `const _unused${i} = ${i};`,
                ),
                "module.exports = class Decoder {",
                "    [Symbol.for('nodejs.util.inspect.custom')]() {",
                "        return 'x';",
                "    }",
                "};",
                "",
            ];
            fs.writeFileSync(dep, depLines.join("\n"), "utf8");
            fs.writeFileSync(
                entry,
                'const Decoder = require("./decoder");\nconsole.log(new Decoder());\n',
                "utf8",
            );

            let caught = null;
            try {
                checkFile(entry);
            } catch (err) {
                caught = err;
            }
            assert.ok(caught);
            assert.equal(caught.filePath, dep);
            assert.equal(caught.line, 7);
            assert.equal(caught.source, depLines.join("\n"));

            const formatted = formatDiagnostic(caught, {
                colorMode: "never",
                cwd: tempDir,
            });
            assert.match(
                formatted,
                /^error\[type\]: Dynamic computed class member names are not supported yet/,
            );
            assert.match(formatted, /--> decoder\.js:7:5/);
            assert.match(
                formatted,
                /\[Symbol\.for\('nodejs\.util\.inspect\.custom'\)\]/,
            );
            assert.match(
                formatted,
                /help: class member keys must be static identifiers or constant literals/,
            );
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("remaps entry module line numbers on semantic errors after imports", () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-diag-entry-"),
        );
        try {
            const entry = path.join(tempDir, "main.js");
            const helper = path.join(tempDir, "helper.js");
            const helperSrc =
                "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n";
            const entrySrc =
                'import { a } from "./helper.js";\nconst bad = "x" + a;\n';
            fs.writeFileSync(helper, helperSrc, "utf8");
            fs.writeFileSync(entry, entrySrc, "utf8");

            let caught = null;
            try {
                checkFile(entry);
            } catch (err) {
                caught = err;
            }
            assert.ok(caught);
            assert.equal(caught.filePath, entry);
            assert.equal(caught.line, 2);
            assert.equal(caught.source, entrySrc);

            const formatted = formatDiagnostic(caught, {
                colorMode: "never",
                cwd: tempDir,
            });
            assert.match(formatted, /--> main\.js:2:/);
            assert.match(formatted, /const bad = "x" \+ a;/);
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    });

    test("formats build failure summary cleanly", () => {
        assert.equal(
            formatBuildFailure(12.4, { colorMode: "never" }),
            "✗ build failed in 12ms",
        );
        assert.equal(
            formatBuildFailure(1450, { colorMode: "never" }),
            "✗ build failed in 1.45s",
        );
    });
});
