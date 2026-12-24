import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareWithNode, compileAndRun, hasToolchain } from "./helpers.js";

describe("exceptions", () => {
    test("try/catch/finally, stack unwinding, rethrow, and return-from-try", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function level2(x) {
                if (x < 0) {
                    throw new Error(\`Negative value: \${x}\`);
                }
                return x * 10;
            }
            function level1(x) {
                return level2(x) + 1;
            }
            function safeRun(x) {
                try {
                    const res = level1(x);
                    console.log("ok:", res);
                    return res;
                } catch (e) {
                    console.log("caught:", e.name, e.message);
                    return -1;
                } finally {
                    console.log("finally for", x);
                }
            }

            console.log("r1:", safeRun(5));
            console.log("r2:", safeRun(-3));

            try {
                try {
                    console.log("inner try");
                    throw new Error("boom");
                } finally {
                    console.log("inner finally");
                }
            } catch (err) {
                console.log("outer caught:", err.message);
            }

            try {
                try {
                    throw new Error("rethrow-me");
                } catch (e) {
                    console.log("re throwing:", e.message);
                    throw e;
                } finally {
                    console.log("cleanup after catch rethrow");
                }
            } catch {
                console.log("caught without binding");
            }
        `);
    });

    test("uncaught exception exits non-zero and prints to stderr", {
        skip: !hasToolchain,
    }, () => {
        const res = compileAndRun('throw new Error("fatal crash");');
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /Error: fatal crash/);
    });
});
