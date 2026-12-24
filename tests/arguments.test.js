import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareWithNode, compileAndRun, hasToolchain } from "./helpers.js";

describe("arguments object", () => {
    test("length, indexing, iteration, extra args, and arrow capture", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function countOnly() {
                return arguments.length;
            }
            console.log("countOnly:", countOnly(), countOnly(1, 2, 3));

            function sumAll() {
                let total = 0;
                for (let i = 0; i < arguments.length; i++) {
                    total += arguments[i];
                }
                return total;
            }
            console.log("sumAll:", sumAll(), sumAll(10, 20, 30, 40));

            function joinStrings() {
                let out = "";
                for (const s of arguments) {
                    out += s;
                }
                return out;
            }
            console.log("joinStrings:", joinStrings("A", "B", "C", "D"));

            function fixedPlusExtra(a, b) {
                return a + b + arguments[2] + arguments.length;
            }
            console.log("fixedPlusExtra:", fixedPlusExtra(10, 20, 30));

            function heterogeneousLength(a, b) {
                return arguments.length;
            }
            console.log("hetero:", heterogeneousLength("hi", 42), heterogeneousLength("x", 1, 2));

            function withRest(first, ...rest) {
                let total = 0;
                for (let i = 0; i < arguments.length; i++) {
                    total += arguments[i];
                }
                return total + rest.length;
            }
            console.log("withRest:", withRest(1, 2, 3, 4));

            function withRestLength(a, ...rest) {
                return arguments.length + rest.length;
            }
            console.log("withRestLen:", withRestLength("ok", 1, 2));

            function arrowCapture(x) {
                const getter = () => arguments[0] + arguments[1] + arguments.length;
                return x + getter();
            }
            console.log("arrow:", arrowCapture(5, 10));

            function shadowedParam(arguments) {
                return arguments + 1;
            }
            console.log("shadowParam:", shadowedParam(41));

            function shadowedLocal() {
                const arguments = [9, 8, 7];
                return arguments[0] + arguments.length;
            }
            console.log("shadowLocal:", shadowedLocal());

            const fnExpr = function(a) {
                return arguments[0] + arguments.length;
            };
            console.log("fnExpr:", fnExpr(7, 3));

            const obj = {
                mul(a, b) {
                    return a * b + arguments.length;
                },
            };
            console.log("objMethod:", obj.mul(3, 4));

            class Box {
                constructor(v) {
                    this.n = v + arguments.length;
                }
                add(x) {
                    return this.n + arguments[0] + arguments.length;
                }
            }
            const box = new Box(10);
            console.log("class:", box.n, box.add(5));

            function uncalledLength() {
                return arguments.length;
            }
            console.log("typeof:", typeof uncalledLength);
        `);
    });

    test("nested non-arrow functions have independent arguments", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function outer(a) {
                function inner(b, c) {
                    return arguments.length * 10 + arguments[0];
                }
                return arguments.length + inner(2, 3);
            }
            console.log(outer(1));
        `);
    });

    test("rejects top-level arguments", () => {
        assert.throws(
            () => compileAndRun("console.log(arguments);"),
            /not declared/i,
        );
    });
});
