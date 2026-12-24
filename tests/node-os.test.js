import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile } from "../src/compiler.js";
import { cleanupTempDir, hasToolchain } from "./helpers.js";

describe("node:os built-in module", () => {
    test("matches Node.js system info, constants, memory, priority, and userInfo", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-os-"));
        try {
            const mainFile = path.join(tempDir, "main.mjs");
            fs.writeFileSync(
                mainFile,
                `
                import os from "node:os";
                import * as osNs from "node:os";
                import { EOL, devNull, arch, platform, constants } from "os";

                console.log("consts:", EOL === os.EOL, devNull === os.devNull, JSON.stringify(EOL), devNull);
                console.log("id:", platform(), arch(), os.type(), os.machine(), osNs.endianness());
                console.log("host:", os.hostname().length > 0, os.homedir().length > 0, os.tmpdir().length > 0, os.release().length > 0);
                console.log("mem:", os.totalmem() > 0, os.freemem() >= 0, os.availableParallelism() >= 1, os.uptime() >= 0);
                const la = os.loadavg();
                console.log("loadavg:", la.length, la[0] >= 0, la[1] >= 0, la[2] >= 0);
                console.log("prio:", constants.priority.PRIORITY_LOW, constants.priority.PRIORITY_HIGHEST, typeof os.getPriority());
                const ui = os.userInfo();
                console.log("user:", ui.username.length > 0, ui.homedir.length > 0, typeof ui.uid, typeof ui.gid);
                const cpus = os.cpus();
                console.log("cpus:", cpus.length >= 1, cpus[0].model.length > 0, cpus[0].times.idle >= 0);
                const ifaces = os.networkInterfaces();
                console.log("ifaces:", ifaces.size >= 1);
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
                `consts: true true ${JSON.stringify(os.EOL)} ${os.devNull}`,
                `id: ${os.platform()} ${os.arch()} ${os.type()} ${os.machine()} ${os.endianness()}`,
                "host: true true true true",
                "mem: true true true true",
                "loadavg: 3 true true true",
                `prio: ${os.constants.priority.PRIORITY_LOW} ${os.constants.priority.PRIORITY_HIGHEST} number`,
                "user: true true number number",
                "cpus: true true true",
                "ifaces: true",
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

    test("supports CommonJS require('node:os') and destructuring", {
        skip: !hasToolchain,
    }, () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-node-os-cjs-"));
        try {
            const mainFile = path.join(tempDir, "main.cjs");
            fs.writeFileSync(
                mainFile,
                `
                const os = require("os");
                const { EOL, platform, arch } = require("node:os");
                console.log(EOL === os.EOL, platform(), arch());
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
                `true ${os.platform()} ${os.arch()}\n`,
            );
        } finally {
            cleanupTempDir(tempDir);
        }
    });
});
