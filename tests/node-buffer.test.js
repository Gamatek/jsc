import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile, compileSourceToIR } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:buffer built-in module", () => {
    test("matches Node.js across Buffer, encodings, isAscii, isUtf8, atob/btoa, transcode, Blob, and File", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-buffer-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import bufMod from "node:buffer";
                import { Buffer, SlowBuffer, atob, btoa, isAscii, isUtf8, transcode, Blob, File, INSPECT_MAX_BYTES, kMaxLength, kStringMaxLength, constants } from "buffer";

                console.log("consts:", INSPECT_MAX_BYTES, constants.MAX_LENGTH === kMaxLength, constants.MAX_STRING_LENGTH === kStringMaxLength, bufMod.INSPECT_MAX_BYTES);

                const b1 = Buffer.from("hello world");
                const b2 = Buffer.from("68656c6c6f", "hex");
                const b3 = Buffer.from("aGVsbG8=", "base64");
                const b4 = Buffer.from([65, 66, 67]);
                console.log("from:", b1.toString(), b2.toString(), b3.toString(), b4.toString(), b1.toString("hex"), b2.toString("base64"), Buffer.from("hi?").toString("base64url"));
                console.log("print:", b4);

                const cat = Buffer.concat([b2, Buffer.from(" "), b4]);
                console.log("concat:", cat.toString(), cat.length, cat[0], cat.includes("ABC"), cat.indexOf("ABC"));

                const a = Buffer.alloc(4, 65);
                a[1] = 66;
                console.log("alloc:", a.toString(), Buffer.isBuffer(a), Buffer.isBuffer("no"), Buffer.byteLength("hello"), Buffer.byteLength("68656c6c6f", "hex"));
                console.log("cmp:", b2.equals(b3), Buffer.compare(b2, b3), b2.compare(b4) > 0);
                console.log("sub:", b1.subarray(0, 5).toString(), b1.slice(-5).toString());

                const dst = Buffer.alloc(5);
                const copied = b1.copy(dst, 0, 6, 11);
                console.log("copy:", copied, dst.toString());

                const w = Buffer.alloc(5, 95);
                const wn = w.write("hi", 1);
                console.log("write:", wn, w.toString());

                w.fill(88);
                console.log("fill:", w.toString());

                const sb = SlowBuffer(3);
                sb.fill(90);
                console.log("slow:", sb.toString());

                console.log("b64:", btoa("hello!"), atob("aGVsbG8h"));
                console.log("check:", isAscii(b1), isAscii(Buffer.from([0xC3, 0xA9])), isUtf8(Buffer.from([0xC3, 0xA9])), isUtf8(Buffer.from([0xFF, 0xFE])));
                console.log("transcode:", transcode(b2, "utf8", "utf8").toString());

                const blob = new Blob(["hi ", b4], { type: "text/plain" });
                console.log("blob:", blob.size, blob.type, await blob.text(), (await blob.bytes()).toString(), await blob.slice(3, 6).text());

                const blob2 = new Blob([blob, " ", new Blob(["end"])], { type: "text/plain" });
                console.log("blobNested:", blob2.size, await blob2.text());

                const file = new File(["data"], "note.txt", { type: "text/plain" });
                console.log("file:", file.name, file.size, file.type, await file.text());
                console.log("tpl:", \`\${blob} \${String(file)}\`);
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
                "consts: 50 true true 50",
                "from: hello world hello hello ABC 68656c6c6f20776f726c64 aGVsbG8= aGk_",
                "print: <Buffer 41 42 43>",
                "concat: hello ABC 9 104 true 6",
                "alloc: ABAA true false 5 5",
                "cmp: true 0 true",
                "sub: hello world",
                "copy: 5 world",
                "write: 2 _hi__",
                "fill: XXXXX",
                "slow: ZZZ",
                "b64: aGVsbG8h hello!",
                "check: true false true false",
                "transcode: hello",
                "blob: 6 text/plain hi ABC hi ABC ABC",
                "blobNested: 10 hi ABC end",
                "file: note.txt 4 text/plain data",
                "tpl: [object Blob] [object File]",
                "",
            ].join("\n");
            assert.equal(nativeRes.stdout.replace(/\r\n/g, "\n"), expected);
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("supports CommonJS require('node:buffer') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-buffer-cjs-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const { Buffer, btoa, atob } = require("node:buffer");
                console.log(Buffer.from("ok").toString("hex"), btoa("ab"), atob("YWI="));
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
                "6f6b YWI= ab\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });

    test("Opaque types do not unify with structural object types", () => {
        assert.throws(
            () =>
                compileSourceToIR(`
                    let p = new URLSearchParams("a=1");
                    p = { size: 1 };
                `),
            /Type mismatch/,
        );
        assert.throws(
            () =>
                compileSourceToIR(`
                    const xs = [new URLSearchParams("a=1")];
                    xs.push({ size: 1 });
                `),
            /Type mismatch/,
        );
    });
});
