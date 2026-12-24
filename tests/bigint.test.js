import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareWithNode, compileAndRun, hasToolchain } from "./helpers.js";

describe("BigInt", () => {
    test("arbitrary-precision literals, arithmetic, bitwise, comparisons, typeof, and conversions", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const a = 123456789012345678901234567890n;
            const b = 987654321098765432109876543210n;
            console.log("add:", a + b);
            console.log("sub:", a - b);
            console.log("mul:", a * b);
            console.log("div:", b / a, (-b) / a, b / (-a));
            console.log("mod:", b % a, (-b) % a, b % (-a));
            console.log("pow:", 2n ** 100n, (-3n) ** 5n, 5n ** 0n);
            console.log("bases:", 0xff_ffn, 0b1010_0101n, 0o77_7n, 1_000_000n);
            console.log("cmp:", a < b, a <= a, b > a, b >= a, a === a, a !== b);
            console.log("neg:", -0n === 0n, -(-42n), ~0n, ~5n, ~(-6n));
            console.log("bit:", 0b1100n & 0b1010n, 0b1100n | 0b1010n, 0b1100n ^ 0b1010n);
            console.log("negbit:", (-5n) & 3n, (-5n) | 2n, (-5n) ^ 3n);
            const bigNeg1 = -(1n << 1200n) - 123456789n;
            const bigNeg2 = -(1n << 1100n) - 987654321n;
            console.log("bigNegBit:", (bigNeg1 & bigNeg2) === (bigNeg2 & bigNeg1), (bigNeg1 ^ bigNeg2) > 0n, (bigNeg1 | bigNeg2) < 0n);
            console.log("shift:", 1n << 70n, (1n << 70n) >> 68n, (-17n) >> 2n, (-1n) >> 100n);
            console.log("typeof:", typeof a, typeof BigInt);
            console.log("conv:", String(a), Boolean(0n), Boolean(1n), BigInt(42), BigInt("999999999999999999999"), BigInt(true));
        `);
    });

    test("rejects invalid BigInt operations (unary +, mixing number, >>>, division by zero, numeric sep in string)", {
        skip: !hasToolchain,
    }, () => {
        assert.throws(() => compileAndRun("const x = +1n;"));
        assert.throws(() => compileAndRun("const x = 1n + 2;"));
        assert.throws(() => compileAndRun("const x = 1n >>> 1n;"));
        const divZero = compileAndRun("const x = 1n / 0n;");
        assert.notEqual(divZero.status, 0);
        assert.match(divZero.stderr, /Division by zero/);
        const sepStr = compileAndRun('const x = BigInt("1_000");');
        assert.notEqual(sepStr.status, 0);
        assert.match(sepStr.stderr, /SyntaxError/);
    });
});
