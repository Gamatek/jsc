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

    test("break, continue, and labeled jumps through try/finally", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const log = [];
            for (let i = 0; i < 6; i++) {
                try {
                    if (i === 1) continue;
                    if (i === 4) break;
                    log.push("body:" + String(i));
                } finally {
                    log.push("fin:" + String(i));
                }
            }
            console.log("loop:", log.join(","));

            const nested = [];
            outer: for (let i = 0; i < 3; i++) {
                for (let j = 0; j < 3; j++) {
                    try {
                        try {
                            if (i === 0 && j === 1) continue outer;
                            if (i === 1 && j === 1) break outer;
                            nested.push(String(i) + ":" + String(j));
                        } finally {
                            nested.push("inFin");
                        }
                    } finally {
                        nested.push("outFin");
                    }
                }
            }
            console.log("nested:", nested.join(","));

            function nestedTryReturn(x) {
                try {
                    try {
                        if (x > 0) return x * 10;
                    } finally {
                        console.log("ret-inFin");
                    }
                } finally {
                    console.log("ret-outFin");
                }
                return -1;
            }
            console.log("ret:", nestedTryReturn(7));
        `);
    });
});
