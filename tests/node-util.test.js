import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:util built-in module", () => {
    test("format, inspect, isArray, isDeepStrictEqual, ANSI helpers, parseEnv, errors, TextEncoder/TextDecoder, MIMEType, types", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-util-"));
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import util from "node:util";
                import {
                    MIMEType,
                    TextDecoder,
                    TextEncoder,
                    format,
                    getSystemErrorMessage,
                    getSystemErrorName,
                    inherits,
                    inspect,
                    isArray,
                    isDeepStrictEqual,
                    parseEnv,
                    setTraceSigInt,
                    stripVTControlCharacters,
                    styleText,
                    toUSVString,
                } from "util";

                console.log("fmt1:", format("%s=%d%% (%s)", "ok", 100, "done"));
                console.log("fmt2:", format("extra", "a", 2));
                const fmtArgs = ["k", "v"];
                console.log("fmtSpread:", format("%s=%s", ...fmtArgs));
                console.log("inspect:", inspect("hi"), inspect(42));
                console.log("isArray:", isArray([1, 2]), isArray("no"));
                console.log(
                    "dseq:",
                    isDeepStrictEqual(1, 1),
                    isDeepStrictEqual(NaN, NaN),
                    isDeepStrictEqual(-0, 0),
                    isDeepStrictEqual("a", "a"),
                    isDeepStrictEqual("a", "b"),
                );

                const styled = styleText("red", "hello");
                console.log("styledHasEsc:", styled.includes("\\x1b[31m"), styled.includes("\\x1b[39m"));
                console.log("stripped:", stripVTControlCharacters(styled));
                console.log("stripOsc:", stripVTControlCharacters("\\x1b]0;title\\x07body"));
                console.log("usv:", toUSVString("abc"));

                const env = parseEnv("# comment\\nFOO=bar\\nexport BAZ=\\"a\\\\nb\\"\\nSINGLE='x=y'\\nNUM=42 # inline\\n");
                console.log("env:", env.get("FOO"), env.get("BAZ") === "a\\nb", env.get("SINGLE"), env.get("NUM"));

                console.log("errName:", getSystemErrorName(2), getSystemErrorName(-2));
                console.log("errMsgOk:", getSystemErrorMessage(2).length > 0);

                const enc = new TextEncoder();
                const dec = new TextDecoder();
                const encoded = enc.encode("héllo");
                console.log("codec:", enc.encoding, dec.encoding, encoded.length, dec.decode(encoded));
                console.log("bufEq:", isDeepStrictEqual(enc.encode("abc"), enc.encode("abc")));

                const mt = new MIMEType("Text/HTML; charset=utf-8");
                console.log("mime:", mt.type, mt.subtype, mt.essence);

                console.log(
                    "types:",
                    util.types.isRegExp(/a/),
                    util.types.isMap(env),
                    util.types.isUint8Array(encoded),
                    util.types.isDate("not-a-date"),
                    util.types.isPromise(Promise.resolve(1)),
                );

                inherits("a", "b");
                setTraceSigInt(false);
                console.log("done");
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
                "fmt1: ok=100% (done)",
                "fmt2: extra a 2",
                "fmtSpread: k=v",
                "inspect: hi 42",
                "isArray: true false",
                "dseq: true true false true false",
                "styledHasEsc: true true",
                "stripped: hello",
                "stripOsc: body",
                "usv: abc",
                "env: bar true x=y 42",
                "errName: ENOENT ENOENT",
                "errMsgOk: true",
                "codec: utf-8 utf-8 6 héllo",
                "bufEq: true",
                "mime: text html text/html",
                "types: true true true false true",
                "done",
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

    test("supports CommonJS require('node:util') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-util-cjs-"));
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const { format, parseEnv, TextEncoder, TextDecoder } = require("node:util");
                const env = parseEnv("KEY=val");
                const enc = new TextEncoder();
                const dec = new TextDecoder();
                console.log(format("%s:%s", "KEY", env.get("KEY")), dec.decode(enc.encode("ok")));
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
                "KEY:val ok\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
