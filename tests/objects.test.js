import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SemanticError } from "../src/analyzer.js";
import { analyzeSource, compareWithNode, hasToolchain } from "./helpers.js";

describe("objects", () => {
    test("rejects accessing a non-existent property", () => {
        assert.throws(
            () => analyzeSource("const p = { x: 1, y: 2 }; console.log(p.z);"),
            SemanticError,
        );
    });

    test("literals, shorthand, structural inference, and mutations", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const x = 10;
            const y = 20;
            const pt = { x, y };
            console.log(pt, pt.x, pt.y);

            const user = { name: "Alice", age: 30, active: true };
            console.log(user);

            user.age = 31;
            user.age++;
            user.name += " Smith";
            console.log(user);

            function formatUser(u) {
                u.age += 1;
                return \`\${u.name} (\${u.age})\`;
            }
            console.log(formatUser(user));
            console.log("mutated age:", user.age);
            console.log({});
        `);
    });

    test("nested objects, arrays of objects, method shorthand, and closure methods", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const rect = {
                origin: { x: 2, y: 3 },
                size: { w: 10, h: 5 },
            };
            console.log(rect, rect.origin.x + rect.size.w);

            const points = [
                { x: 1, y: 2 },
                { y: 4, x: 3 },
                { x: 5, y: 6 },
            ];
            console.log(points[0], points[1].x, points[1].y, points[2]);
            console.log(points.map(p => p.x + p.y));

            const calc = {
                add(x, y) { return x + y; },
                mul(x, y) { return x * y; },
                dist({ x, y }) { return Math.sqrt(x * x + y * y); },
            };
            console.log(calc.add(3, 4), calc.mul(5, 6), calc.dist({ x: 3, y: 4 }));

            function makeCounterObj(start) {
                let count = start;
                return {
                    inc: () => { count++; return count; },
                    get: () => count,
                };
            }
            const counter = makeCounterObj(10);
            console.log(counter.get(), counter.inc(), counter.inc(), counter.get());
        `);
    });

    test("destructuring (with renaming) and spread (with overrides)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const user = { name: "Alice", age: 30, role: "admin" };
            const { name, age: userAge } = user;
            console.log(name, userAge);

            function describeUser() {
                return \`\${name} is \${userAge}\`;
            }
            console.log(describeUser());

            const base = { x: 1, y: 2 };
            const extra = { z: 3 };
            const updated = { ...base, y: 20, ...extra };
            console.log(updated);
            console.log("original unchanged:", base);

            // Nested destructuring, trailing commas, string/number keys, defaults, for...of, catch
            const nested = { a: { b: [10, 20, 30] }, "meta-tag": "ok", };
            const { a: { b: [first, , third] }, "meta-tag": tag, } = nested;
            console.log("nested:", first, third, tag);

            const [keepNull = 99] = [null];
            const [useDef = 99] = [undefined];
            console.log("default:", keepNull, useDef);

            const people = [{ name: "Ada", age: 36 }, { name: "Grace", age: 85 }];
            for (const { name: n, age: a } of people) {
                console.log("for-of:", n, a);
            }

            try {
                throw new TypeError("oops");
            } catch ({ name: errName, message: errMsg }) {
                console.log("catch:", errName, errMsg);
            }

            // Destructuring assignment: swap, holes, rest, nested, defaults, member targets
            let p = 1, q = 2;
            [p, q] = [q, p];
            console.log("swap:", p, q);

            let head = 0, thirdVal = 0, tail = [0];
            [head, , thirdVal, ...tail] = [10, 20, 30, 40, 50];
            console.log("arr assign:", head, thirdVal, tail);

            let ox = 0, oy = 0, odef = 0;
            ({ x: ox, y: oy } = { x: 7, y: 8 });
            ({ z: odef = 55 } = { z: undefined });
            console.log("obj assign:", ox, oy, odef);

            const box = { v: 0 };
            const slot = [0];
            [box.v, slot[0]] = [111, 222];
            console.log("targets:", box.v, slot[0]);

            let fibOut = [];
            for (let f0 = 0, f1 = 1; f0 < 20; [f0, f1] = [f1, f0 + f1]) {
                fibOut.push(f0);
            }
            console.log("fib swap loop:", fibOut.join(","));
        `);
    });

    test("getters and literal computed property names", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let calls = 0;
            const obj = {
                ["answer"]: 42,
                [1]: "one",
                get next() {
                    calls++;
                    return calls * 10;
                },
            };
            console.log(obj.answer, obj.next, obj.next, calls);
        `);
    });

    test("constant-folded computed property keys and static object indexing", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const o = {
                [1.2]: "A",
                [1e55]: "B",
                [-0]: "C",
                [Infinity]: "D",
                [-Infinity]: "E",
                [NaN]: "F",
                ["x" + "y"]: "G",
                [\`tpl\`]: "H",
            };
            console.log(o["1.2"], o["1e+55"], o[0], o[Infinity], o[-Infinity], o[NaN], o.xy, o["tpl"]);
        `);
    });

    test("unicode-escaped keywords and reserved names as property keys", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const src = { def\\u{61}ult: 42, cl\\u0061ss: "ok" };
            const { default: d, cl\\u0061ss: c } = src;
            let a = 0;
            ({ def\\u{61}ult: a } = src);
            console.log(src.def\\u{61}ult, src.class, d, c, a);
        `);
    });

    test("object literal setters and duplicate computed setters", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let stored = 0;
            let calls = 0;
            const obj = {
                get val() { return stored; },
                set val(v) { calls += 100; stored = -1; },
                set ["val"](v) { calls++; stored = v * 2; },
            };
            obj.val = 21;
            console.log(obj.val, stored, calls);
        `);
    });

    test("object rest destructuring in declarations and parameters", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const all = { a: 1, b: "two", c: true, d: 4 };
            const { a, c, ...rest } = all;
            console.log(a, c, rest, rest.b, rest.d);

            function pick({ a, ...other }) {
                return other;
            }
            console.log(pick({ a: 10, x: 20, y: 30 }));
        `);
    });
});
