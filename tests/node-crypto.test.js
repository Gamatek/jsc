import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:crypto built-in module", () => {
    test("matches Node.js across hashes, HMAC, PBKDF2, HKDF, scrypt, AES-CBC/CTR/GCM, timingSafeEqual, checkPrimeSync, and constants", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-crypto-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                    import crypto from "node:crypto";
                    import {
                        createHash,
                        hash,
                        createHmac,
                        getHashes,
                        getCiphers,
                        getCipherInfo,
                        pbkdf2Sync,
                        hkdfSync,
                        scryptSync,
                        createCipheriv,
                        createDecipheriv,
                        timingSafeEqual,
                        checkPrimeSync,
                        constants,
                    } from "crypto";
                    import { Buffer } from "node:buffer";

                    // Hashes (streaming + copy + one-shot + encodings)
                    console.log("md5:", createHash("md5").update("hello world").digest("hex"));
                    console.log("sha1:", createHash("sha1").update("hello ").update("world").digest("hex"));
                    console.log("sha256:", createHash("sha256").update("hello world").digest("hex"));
                    console.log("sha384:", createHash("sha384").update("hello world").digest("hex"));
                    console.log("sha512:", createHash("sha512").update("hello world").digest("hex"));
                    console.log("sha256-b64:", createHash("sha256").update(Buffer.from("abc")).digest("base64"));
                    console.log("sha256-buf:", createHash("sha256").update("abc").digest().toString("hex"));

                    const hBase = createHash("sha256").update("prefix:");
                    const h1 = hBase.copy().update("a").digest("hex");
                    const h2 = hBase.copy().update("b").digest("hex");
                    console.log("copy:", h1, h2);

                    console.log("oneshot:", hash("sha256", "hello world"), hash("sha256", "hello world", "base64"));
                    console.log("oneshot-buf:", hash("sha256", Buffer.from("abc"), "buffer").toString("hex"));

                    // HMAC
                    console.log("hmac256:", createHmac("sha256", "secret").update("message").digest("hex"));
                    console.log("hmac512:", createHmac("sha512", Buffer.from("key")).update("The quick brown fox").digest("hex"));
                    console.log("hmac1:", crypto.createHmac("sha1", "key").update("The quick brown fox jumps over the lazy dog").digest("hex"));

                    // KDFs: PBKDF2, HKDF, Scrypt
                    console.log("pbkdf2:", pbkdf2Sync("password", "salt", 100, 32, "sha256").toString("hex"));
                    console.log("hkdf:", Buffer.from(hkdfSync("sha256", "secret-ikm", "my-salt", "my-info", 32)).toString("hex"));
                    console.log("scrypt:", scryptSync("password", "NaCl", 32, { N: 1024, r: 8, p: 1 }).toString("hex"));

                    // AES-256-CBC
                    const key32 = Buffer.from("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f", "hex");
                    const iv16 = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
                    const cbcEnc = createCipheriv("aes-256-cbc", key32, iv16);
                    const cbcCt = cbcEnc.update("Hello AES-256-CBC world!", "utf8", "hex") + cbcEnc.final("hex");
                    const cbcDec = createDecipheriv("aes-256-cbc", key32, iv16);
                    const cbcPt = cbcDec.update(cbcCt, "hex", "utf8") + cbcDec.final("utf8");
                    console.log("cbc:", cbcCt, cbcPt);

                    // AES-128-CTR
                    const key16 = Buffer.from("2b7e151628aed2a6abf7158809cf4f3c", "hex");
                    const ctrEnc = createCipheriv("aes-128-ctr", key16, iv16);
                    const ctrCt = ctrEnc.update("Streaming CTR mode!", "utf8", "hex") + ctrEnc.final("hex");
                    const ctrDec = createDecipheriv("aes-128-ctr", key16, iv16);
                    const ctrPt = ctrDec.update(ctrCt, "hex", "utf8") + ctrDec.final("utf8");
                    console.log("ctr:", ctrCt, ctrPt);

                    // AES-256-GCM with AAD + Auth Tag
                    const iv12 = Buffer.from("00112233445566778899aabb", "hex");
                    const aad = Buffer.from("header-aad");
                    const gcmEnc = createCipheriv("aes-256-gcm", key32, iv12);
                    gcmEnc.setAAD(aad);
                    const gcmCt = Buffer.concat([gcmEnc.update(Buffer.from("Secret GCM payload")), gcmEnc.final()]);
                    const tag = gcmEnc.getAuthTag();
                    const gcmDec = createDecipheriv("aes-256-gcm", key32, iv12);
                    gcmDec.setAAD(aad);
                    gcmDec.setAuthTag(tag);
                    const gcmPt = Buffer.concat([gcmDec.update(gcmCt), gcmDec.final()]).toString("utf8");
                    console.log("gcm:", gcmCt.toString("hex"), tag.toString("hex"), gcmPt);

                    // GCM tampered tag must throw
                    let gcmTampered = false;
                    try {
                        const badTag = Buffer.from(tag);
                        badTag[0] = badTag[0] ^ 1;
                        const badDec = createDecipheriv("aes-256-gcm", key32, iv12);
                        badDec.setAAD(aad);
                        badDec.setAuthTag(badTag);
                        badDec.update(gcmCt);
                        badDec.final();
                    } catch (e) {
                        gcmTampered = true;
                    }
                    console.log("gcm-tamper:", gcmTampered);

                    // timingSafeEqual
                    console.log("tse:", timingSafeEqual(Buffer.from("abcd"), Buffer.from("abcd")), timingSafeEqual(Buffer.from("abcd"), Buffer.from("abce")));

                    // checkPrimeSync
                    console.log("primes:", checkPrimeSync(2n), checkPrimeSync(17n), checkPrimeSync(18n), checkPrimeSync(1000000007n), checkPrimeSync(1000000009n));

                    // getCipherInfo & constants
                    const ci = getCipherInfo("aes-256-gcm");
                    console.log("ci:", ci?.name, ci?.mode, ci?.keyLength, ci?.ivLength);
                    console.log("consts:", constants.RSA_PKCS1_PADDING, constants.RSA_PKCS1_OAEP_PADDING);
                    console.log("hasAlg:", getHashes().includes("sha256"), getCiphers().includes("aes-256-gcm"));
                    `,
                "utf8",
            );

            const nodeRes = spawnSync(process.execPath, [mainFile], {
                encoding: "utf8",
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

    test("randomBytes, randomFillSync, getRandomValues, randomUUID, randomInt, and CommonJS require('node:crypto')", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(
            path.join(os.tmpdir(), "jsc-node-crypto-rand-"),
        );
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                    const {
                        randomBytes,
                        randomFillSync,
                        getRandomValues,
                        randomUUID,
                        randomInt,
                        createHash,
                    } = require("node:crypto");
                    const { Buffer } = require("node:buffer");

                    const rb1 = randomBytes(16);
                    const rb2 = randomBytes(16);
                    console.log("len:", rb1.length, !rb1.equals(rb2));

                    const fillBuf = Buffer.alloc(16, 0);
                    randomFillSync(fillBuf, 4, 8);
                    console.log("fill:", fillBuf[0] === 0, fillBuf[15] === 0);

                    const grv = Buffer.alloc(8, 0);
                    getRandomValues(grv);
                    console.log("grv:", grv.length);

                    const u1 = randomUUID();
                    const u2 = randomUUID();
                    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
                    console.log("uuid:", uuidRe.test(u1), uuidRe.test(u2), u1 !== u2);

                    let inRange = true;
                    for (let i = 0; i < 50; i++) {
                        const r = randomInt(10, 20);
                        if (r < 10 || r >= 20) inRange = false;
                    }
                    const r0 = randomInt(100);
                    console.log("rint:", inRange, r0 >= 0 && r0 < 100);

                    console.log("cjs-sha:", createHash("sha256").update("ok").digest("hex"));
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
                "len: 16 true",
                "fill: true true",
                "grv: 8",
                "uuid: true true true",
                "rint: true true",
                "cjs-sha: 2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df",
                "",
            ].join("\n");
            assert.equal(nativeRes.stdout.replace(/\r\n/g, "\n"), expected);
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
