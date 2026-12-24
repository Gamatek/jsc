import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:events built-in module", () => {
    test("EventEmitter on/once/off/prepend/removeAll/listenerCount/eventNames/maxListeners and async once()", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-events-"));
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import { EventEmitter, once, listenerCount, getMaxListeners, setMaxListeners, defaultMaxListeners, captureRejections, usingDomains } from "node:events";

                console.log("consts:", defaultMaxListeners, captureRejections, usingDomains);

                const ee = new EventEmitter();
                console.log("max0:", ee.getMaxListeners(), getMaxListeners(ee));
                setMaxListeners(20, ee);
                console.log("max1:", ee.getMaxListeners());

                const log = [];
                const onMsg = (msg) => {
                    log.push("on:" + msg);
                };
                ee.on("msg", onMsg);
                ee.prependListener("msg", (msg) => {
                    log.push("pre:" + msg);
                });
                ee.once("msg", (msg) => {
                    log.push("once:" + msg);
                });
                console.log("count1:", ee.listenerCount("msg"), listenerCount(ee, "msg"), ee.eventNames());

                const r1 = ee.emit("msg", "A");
                const r2 = ee.emit("msg", "B");
                const r3 = ee.emit("none", "X");
                console.log("emits:", r1, r2, r3, ee.listenerCount("msg"));
                console.log("log1:", log);

                ee.off("msg", onMsg);
                console.log("afterOff:", ee.listenerCount("msg"));
                ee.emit("msg", "C");
                console.log("log2:", log);

                ee.removeAllListeners("msg");
                console.log("afterAll:", ee.listenerCount("msg"));

                // listener throw caught cleanly via try/catch (js_try_exec safety)
                const errEe = new EventEmitter();
                errEe.on("boom", (x) => {
                    throw new Error("listener-err:" + x);
                });
                let caughtMsg = "";
                try {
                    errEe.emit("boom", "ok");
                } catch (e) {
                    caughtMsg = e.message;
                }
                console.log("caught:", caughtMsg);

                // async events.once()
                const numEe = new EventEmitter();
                const waiter = once(numEe, "tick");
                setTimeout(() => {
                    numEe.emit("tick", 42);
                }, 10);
                const val = await waiter;
                console.log("awaited:", val);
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
                "consts: 10 false false",
                "max0: 10 10",
                "max1: 20",
                "count1: 3 3 [ 'msg' ]",
                "emits: true true false 2",
                "log1: [ 'pre:A', 'on:A', 'once:A', 'pre:B', 'on:B' ]",
                "afterOff: 1",
                "log2: [ 'pre:A', 'on:A', 'once:A', 'pre:B', 'on:B', 'pre:C' ]",
                "afterAll: 0",
                "caught: listener-err:ok",
                "awaited: 42",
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

    test("supports CommonJS require('node:events') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-events-cjs-"));
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const { EventEmitter, defaultMaxListeners } = require("node:events");
                const ee = new EventEmitter();
                let sum = 0;
                ee.on("add", (n) => { sum += n; });
                ee.emit("add", 10);
                ee.emit("add", 32);
                console.log(sum, defaultMaxListeners);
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
                "42 10\n",
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
