import { describe, test } from "node:test";
import { compareWithNode, hasToolchain } from "./helpers.js";

describe("builtins & standard library", () => {
    test("String(), Number(), and Boolean() conversions", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(String(42), String(3.5), String(true), String(false), String("ok"));
            console.log(Number("42"), Number("  -3.25  "), Number(""), Number("nope"), Number(true), Number(false));
            console.log(Boolean(0), Boolean(1), Boolean(-5), Boolean(0 / 0), Boolean(""), Boolean("hi"), Boolean(true));
        `);
    });

    test("template literals (multi-line, expressions, and nested)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const name = "jsc";
            const a = 6;
            const b = 7;

            console.log(\`Plain template\`);
            console.log(\`Hello \${name}! \${a} * \${b} = \${a * b}, ok=\${a < b}\`);
            console.log(\`Nested: \${\`inner(\${a + b})\`}\`);
            console.log(\`Line 1
Line 2\`);
        `);
    });

    test("Math, parseInt, parseFloat, isNaN, isFinite, and console.error/warn", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(
            `
            console.log(Math.abs(-7), Math.floor(3.9), Math.ceil(3.1), Math.trunc(-3.9));
            console.log(Math.round(2.5), Math.round(-2.5), Math.sqrt(81), Math.pow(2, 10));
            console.log(Math.sign(-5), Math.sign(0), Math.sign(5));
            console.log(Math.min(5, 2, 9, -1, 4), Math.max(5, 2, 9, -1, 4));
            console.log(Math.floor(Math.PI * 1000), Math.floor(Math.E * 1000));
            console.log(Math.log2(1024), Math.log10(1000), Math.cos(0), Math.sin(0));

            const r = Math.random();
            console.log("random in [0,1):", r >= 0 && r < 1);

            console.log(parseInt("42px"), parseInt("0xff"), parseInt("1011", 2), parseInt("nope"));
            console.log(parseFloat("3.14xyz"), parseFloat("  -2.5  "), parseFloat("nope"));
            console.log(isNaN(0 / 0), isNaN(42), isFinite(42), isFinite(1 / 0), isFinite(0 / 0));

            console.error("err:", 123, [1, 2]);
            console.warn("warn:", true);
        `,
            { checkStderr: true },
        );
    });

    test("String methods, indexing, length, split, replace, and fromCharCode", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const s = "  Hello, JavaScript World!  ";
            const t = s.trim();
            console.log(t, t.length, t[0], t[7]);
            console.log(t.toUpperCase());
            console.log(t.toLowerCase());
            console.log(t.slice(0, 5), t.slice(-6), t.substring(7, 17));
            console.log(t.indexOf("Script"), t.indexOf("Rust"), t.includes("World"), t.startsWith("Hello"), t.endsWith("!"));
            console.log("ha".repeat(3));
            console.log("a,b,c".split(","), "abc".split(""));
            console.log("foo bar foo".replace("foo", "baz"));
            console.log("foo bar foo".replaceAll("foo", "baz"));
            console.log("ABC".charCodeAt(0), String.fromCharCode(65));
        `);
    });

    test("JSON.stringify on primitives, arrays, objects, and classes", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(JSON.stringify(42), JSON.stringify(true), JSON.stringify(0 / 0), JSON.stringify(1 / 0));
            console.log(JSON.stringify("hello\\n\\"world\\"\\t\\\\"));
            console.log(JSON.stringify([1, 2, 3]));
            console.log(JSON.stringify({ name: "jsc", version: 1, fast: true, tags: ["llvm", "aot"] }));

            class Point {
                constructor(x, y) {
                    this.x = x;
                    this.y = y;
                }
                sum() { return this.x + this.y; }
            }
            console.log(JSON.stringify(new Point(10, 20)));
        `);
    });

    test("Map and Set collections", { skip: !hasToolchain }, () => {
        compareWithNode(`
            const scores = new Map();
            scores.set("alice", 100);
            scores.set("bob", 85);
            scores.set("alice", 120);
            console.log(scores.size, scores.has("alice"), scores.has("charlie"), scores.get("alice"), scores.get("bob"));
            console.log(scores.delete("bob"), scores.delete("bob"), scores.size);
            scores.clear();
            console.log(scores.size, scores.has("alice"));

            const numMap = new Map();
            for (let i = 0; i < 30; i++) {
                numMap.set(i, { doubled: i * 2 });
            }
            console.log(numMap.size, numMap.get(15).doubled, numMap.get(29).doubled);

            const visited = new Set();
            visited.add("a");
            visited.add("b");
            visited.add("a");
            console.log(visited.size, visited.has("a"), visited.has("c"));
            console.log(visited.delete("a"), visited.size, visited.has("a"));
            visited.clear();
            console.log(visited.size);
        `);
    });

    test("Object.is, Object.keys, Object.values, Object.hasOwn, Object.assign, and Object.freeze", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(
                Object.is(0 / 0, 0 / 0),
                Object.is(0, -0),
                Object.is(-0, -0),
                Object.is(42, 42),
                Object.is("a", "a"),
                Object.is(null, null),
                Object.is(null, undefined)
            );

            const scores = { alice: 10, bob: 20, carol: 30 };
            console.log(Object.keys(scores));
            console.log(Object.values(scores));
            const dynKey = "bob";
            console.log(Object.hasOwn(scores, "alice"), Object.hasOwn(scores, dynKey), Object.hasOwn(scores, "nope"));

            const cloned = Object.assign({}, { a: 1, b: 2 }, { b: 20, c: 3 });
            console.log("cloned:", cloned);

            const target = { a: 0, b: 0 };
            const ret = Object.assign(target, { a: 7 });
            console.log("mutated:", target, ret === target);

            const frozen = Object.freeze({ x: 99 });
            console.log("frozen:", frozen.x);
        `);
    });

    test("regression: runtime edge cases (repeat, replaceAll empty, slice NaN, split empty, Map churn, sort throw)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log("ab".repeat(3), "x".repeat(0), "".repeat(5));
            console.log("ab".replaceAll("", "-"), "".replaceAll("", "z"));
            console.log("hello".slice(NaN, 3), "hello".substring(NaN, 2));
            console.log("abc".split(""));

            const m = new Map();
            for (let i = 0; i < 200; i++) {
                m.set(\`k\${i}\`, i);
                if (i > 0) m.delete(\`k\${i - 1}\`);
            }
            console.log("map size:", m.size, m.has("k199"), m.get("k199"));

            let caught = false;
            try {
                const a = [3, 1, 2];
                a.sort((x, y) => {
                    if (x === 1 || y === 1) throw new Error("boom");
                    return x - y;
                });
            } catch (e) {
                caught = true;
                console.log("sort caught:", e.message);
            }
            console.log("after sort:", caught);
        `);
    });

    test("Math methods as first-class function values", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function applyUnary(f, x) { return f(x); }
            function applyBinary(f, a, b) { return f(a, b); }
            console.log(applyUnary(Math.abs, -7), applyUnary(Math.sqrt, 81), applyBinary(Math.pow, 2, 5));
            const vals = [1, 4, 9, 16];
            console.log(vals.map(Math.sqrt));
        `);
    });

    test("String.charAt, Array.toString, and Object.getOwnPropertyNames", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log("charAt:", "hello".charAt(), "hello".charAt(1), "hello".charAt(99) === "", "hello".charAt(-1) === "");
            console.log("arr str:", [1, 2, 3].toString(), ["a", "b"].toString());
            const obj = { alpha: 1, beta: 2 };
            console.log("own names:", Object.getOwnPropertyNames(obj));
        `);
    });

    test("ES6 Math methods (cbrt, trig, hyperbolic, atan2, hypot, imul, clz32, fround)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(Math.cbrt(27), Math.clz32(1), Math.clz32(0), Math.imul(2, 3), Math.imul(0xffffffff, 5));
            console.log(Math.hypot(), Math.hypot(-5), Math.hypot(3, 4), Math.hypot(3, 4, 12));
            console.log(Math.abs(Math.atan2(1, 1) - Math.PI / 4) < 1e-15, Math.asin(0), Math.acos(1), Math.atan(0));
            console.log(Math.sinh(0), Math.cosh(0), Math.tanh(0), Math.asinh(0), Math.acosh(1), Math.atanh(0));
            console.log(Math.expm1(0), Math.log1p(0), Math.fround(1.5));
        `);
    });
});
