import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SemanticError } from "../src/analyzer.js";
import { analyzeSource, compareWithNode, hasToolchain } from "./helpers.js";

describe("syntax & control flow", () => {
    test("rejects break outside loops or switch", () => {
        assert.throws(() => analyzeSource("break;"), SemanticError);
    });

    test("rejects continue outside loops", () => {
        assert.throws(
            () => analyzeSource("switch (1) { case 1: continue; }"),
            SemanticError,
        );
    });

    test("rejects mutating const with ++ or +=", () => {
        assert.throws(() => analyzeSource("const x = 1; x++;"), SemanticError);
        assert.throws(
            () => analyzeSource("const x = 1; x += 2;"),
            SemanticError,
        );
    });

    test("variables, shadowing, globals, and short-circuit logic", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const greeting = "Hello";
            function makeMessage(name) {
                return greeting + ", " + name + "!";
            }
            function sideEffect(label) {
                console.log("called:", label);
                return true;
            }

            console.log(makeMessage("World"));
            console.log("abc" === "abc", "abc" !== "def", "abc" === "xyz");

            let x = 10;
            {
                let x = "shadowed";
                console.log(x);
            }
            console.log(x);

            console.log(false && sideEffect("never1"));
            console.log(true || sideEffect("never2"));
            console.log(true && sideEffect("yes1"));
            console.log(false || sideEffect("yes2"));
        `);
    });

    test("arithmetic, unary operators, and while loops", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let total = 0;
            let i = 1;
            while (i <= 5) {
                total = total + i * 2;
                i = i + 1;
            }
            console.log(total, -total, total % 7, !false, !true);
        `);
    });

    test("compound assignments, ++/--, **, and ternary", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let x = 10;
            x += 5;
            x -= 3;
            x *= 2;
            x /= 4;
            x %= 4;
            console.log(x);

            let a = 5;
            let b = a++;
            let c = ++a;
            let d = a--;
            let e = --a;
            console.log(a, b, c, d, e);

            let msg = "Hi";
            msg += ", ";
            msg += "jsc!";
            console.log(msg);

            console.log(2 ** 3, 2 ** 3 ** 2, 2 ** -1);

            for (let i = -1; i <= 1; i++) {
                let label = i < 0 ? "neg" : i === 0 ? "zero" : "pos";
                console.log(i, label);
            }
        `);
    });

    test("break, continue, do...while, and switch with fallthrough", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let sum = 0;
            for (let i = 0; i < 10; i++) {
                if (i % 2 === 0) continue;
                if (i > 7) break;
                sum += i;
            }
            console.log("sum:", sum);

            let count = 0;
            do {
                count++;
            } while (count < 0);
            console.log("do-once:", count);

            function classify(n) {
                switch (n) {
                    case 1:
                    case 2:
                        return "small";
                    case 3:
                        return "three";
                    default:
                        return "other";
                }
            }
            console.log(classify(1), classify(2), classify(3), classify(99));

            function route(method) {
                let out = "";
                switch (method) {
                    case "GET":
                        out += "read-";
                    case "HEAD":
                        out += "ok";
                        break;
                    case "POST":
                        out += "write";
                        break;
                    default:
                        out += "unknown";
                }
                return out;
            }
            console.log(route("GET"), route("HEAD"), route("POST"), route("DELETE"));
        `);
    });

    test("bitwise operators and compound assignments", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(5 & 3, 5 | 3, 5 ^ 3, ~5, ~(-1));
            console.log(1 << 4, 32 >> 2, -8 >> 1, -1 >>> 0, -8 >>> 1);
            console.log(4294967295 | 0, 3.9 | 0);

            let flags = 1;
            flags |= 4;
            flags <<= 1;
            flags ^= 2;
            flags &= 15;
            flags >>= 1;
            console.log("flags:", flags);

            let u = -1;
            u >>>= 24;
            console.log("u:", u);
        `);
    });

    test("var, multi-declarations, empty stmt, comma operator, and numeric literals", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            ;
            var a = 1, b = 2, c = 3;
            console.log(a, b, c);
            console.log(0xff, 0b1010, 0o755, 1_000_000, 2.5e3, 1.5e-2);
            console.log(Number.MAX_SAFE_INTEGER, Number.isInteger(4.0), Number.isInteger(4.5), Number.isNaN(NaN), Number.isFinite(Infinity));

            let pairs = "";
            for (let i = 0, j = 4; i < j; i++, j--) {
                pairs += \`(\${i},\${j}) \`;
            }
            console.log(pairs, (10, 20, 30));
        `);
    });

    test("null, undefined, Nullable<T>, ??, ??=, and typeof", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log(null, undefined);
            console.log(null === null, null === undefined, null == undefined, null !== undefined, null != undefined);

            console.log(
                typeof 42,
                typeof "hi",
                typeof true,
                typeof undefined,
                typeof null,
                typeof (() => 1),
                typeof [1, 2],
                typeof { a: 1 },
                typeof doesNotExist
            );

            let score = null;
            console.log(score, score === null, score ?? 100, typeof score);
            score = 0;
            console.log(score, score === null, score ?? 100, typeof score);
            score = undefined;
            console.log(score, score === undefined, score == null, score ?? 42, typeof score);
            score ??= 77;
            console.log(score);
            score ??= 99;
            console.log(score);

            let name = null;
            console.log(name ?? "anon");
            name = "";
            console.log(\`[\${name ?? "anon"}]\`);
            name = "jsc";
            console.log(name ?? "anon", typeof name);
        `);
    });

    test("void operator, &&=, ||=, **=, and reference equality", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let calls = 0;
            function bump() {
                calls++;
                return true;
            }

            console.log(void 0, void (calls++), calls, typeof void 0, void 0 === undefined);

            let a = false;
            a &&= bump();
            console.log("short &&=:", a, calls);
            a = true;
            a &&= bump();
            console.log("eval &&=:", a, calls);

            let b = true;
            b ||= bump();
            console.log("short ||=:", b, calls);
            b = false;
            b ||= bump();
            console.log("eval ||=:", b, calls);

            let p = 3;
            p **= 4;
            console.log("pow=:", p);

            const box = { flag: false, n: 2 };
            box.flag ||= bump();
            box.n **= 5;
            console.log(box.flag, box.n, calls);

            const arr1 = [1, 2];
            const arr2 = [1, 2];
            const arrRef = arr1;
            console.log(arr1 === arrRef, arr1 === arr2, arr1 !== arr2);

            const o1 = { x: 1 };
            const o2 = { x: 1 };
            const oRef = o1;
            console.log(o1 === oRef, o1 === o2, o1 !== o2);
            console.log([o1, o2].includes(oRef), [o1, o2].indexOf(o2));
        `);
    });

    test("optional chaining (?. ?.[ ] ?.()) with short-circuiting", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let evals = 0;
            function side() {
                evals++;
                return 0;
            }

            console.log(null?.foo, undefined?.bar, null?.[side()], null?.(side()), evals);

            const t = true ? .5 : 1.5;
            console.log("ternary float:", t);

            let user = null;
            console.log("null user:", user?.name, user?.name ?? "anon", typeof user?.name);
            user = { name: "Ada", scores: [10, 20] };
            console.log("set user:", user?.name, user?.scores[1], user?.name ?? "anon");

            class Box {
                constructor(v) { this.v = v; }
                getVal() { return this.v * 2; }
            }
            let box = null;
            console.log("null box:", box?.getVal());
            box = new Box(21);
            console.log("set box:", box?.v, box?.getVal());

            const direct = { a: { b: 99 } };
            console.log("direct:", direct?.a.b);

            let fn = null;
            console.log("null fn:", fn?.(side()), evals);
            fn = (x) => x + 10;
            console.log("set fn:", fn?.(side()), evals);

            let arr = null;
            console.log("null arr:", arr?.[0], arr?.length);
            arr = [7, 8, 9];
            console.log("set arr:", arr?.[1], arr?.length);
        `);
    });

    test("for...in on objects/classes, exponent unary guard, and throw newline rule", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const obj = { a: 1, b: 2, c: 3 };
            const keys = [];
            for (const k in obj) {
                keys.push(k);
            }
            console.log("obj keys:", keys);

            class Pair {
                constructor(x, y) { this.x = x; this.y = y; }
            }
            const p = new Pair(10, 20);
            const pkeys = [];
            for (const k in p) {
                pkeys.push(k);
            }
            console.log("cls keys:", pkeys);
            console.log("neg pow:", (-2) ** 3);
        `);

        assert.throws(() => compileAndRun("const x = -2 ** 3;"));
        assert.throws(() => compileAndRun("throw\nnew Error('no');"));
    });

    test("var hoisting in top-level and function scopes", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log("before top:", hoistedTop === undefined);
            var hoistedTop = 42;
            console.log("after top:", hoistedTop);

            function check() {
                const seenBefore = inner === undefined;
                if (true) {
                    var inner = "ok";
                }
                console.log("fn:", seenBefore, inner);
            }
            check();
        `);
    });

    test("contextual await outside async scopes and instanceof Function", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            var await = 10;
            console.log("global await:", await);

            function takeAwait(await) {
                return await + 1;
            }
            console.log("param await:", takeAwait(41));

            async function namedAwait() {
                function inner() {
                    await = 99;
                }
                inner();
                return 7;
            }
            console.log("is fn:", namedAwait instanceof Function, (() => 1) instanceof Function, 42 instanceof Function);
            namedAwait().then((v) => console.log("async:", v, await));
        `);

        // Ensure 'await' as a parameter inside an async arrow is still rejected
        assert.throws(() => compileAndRun("const f = async await => await;"));
    });

    test("bare return statement yields undefined", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function emptyRet() { return; }
            function asiRet() {
                return
                42;
            }
            function tryRet() {
                try {
                    return;
                } finally {
                    console.log("finally ran");
                }
            }
            async function asyncRet() {
                return;
            }
            console.log("empty:", emptyRet() === undefined);
            console.log("asi:", asiRet() === undefined);
            console.log("try:", tryRet() === undefined);
            asyncRet().then((v) => console.log("async:", v === undefined));
        `);
    });

    test("await as label identifier outside async scopes", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let hits = 0;
            await: {
                hits++;
                break await;
                hits++;
            }
            console.log("label hits:", hits);
        `);
    });

    test("for...of and for...in with existing variable, member, and destructuring targets", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let item = 0;
            let sum = 0;
            for (item of [10, 20, 30]) sum += item;
            console.log("of:", sum, item);

            const box = { last: "" };
            const obj = { a: 1, b: 2 };
            const keys = [];
            for (box.last in obj) keys.push(box.last);
            console.log("in:", keys, box.last);

            let x = 0, y = 0;
            for ([x, y] of [[1, 2], [3, 4]]) {
                console.log("pair:", x, y);
            }
        `);
    });

    test("stacked loop labels with continue and break", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let count = 0;
            a: b: for (let i = 0; i < 3; i++) {
                c: d: for (let j = 0; j < 3; j++) {
                    count++;
                    if (j === 1) continue a;
                    continue c;
                }
            }
            console.log("stacked:", count);
        `);
    });

    test("typeof on built-ins, classes, and function values", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Widget {}
            const fn = () => 1;
            console.log(typeof Math, typeof JSON, typeof console);
            console.log(typeof Object, typeof Array, typeof Promise, typeof Error, typeof parseInt, typeof Widget);
            console.log(typeof fn, typeof (() => 2));
        `);
    });

    test("'in' operator on objects, classes, arrays, tuples, and alongside for...in", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const obj = { a: 1, b: "two" };
            const k = "b";
            console.log("obj:", "a" in obj, "z" in obj, k in obj);

            class Box {
                constructor(x) { this.x = x; }
                get val() { return this.x; }
                show() { return this.x; }
            }
            const box = new Box(7);
            console.log("cls:", "x" in box, "val" in box, "show" in box, "nope" in box);

            const arr = [10, 20, 30];
            const idx = 2;
            console.log("arr:", 0 in arr, idx in arr, 5 in arr, "length" in arr);

            const tup = ["hi", 42];
            console.log("tup:", 0 in tup, 2 in tup);

            function hasA(o) { return "a" in o; }
            console.log("fn:", hasA({ a: 1, b: 2 }), "c" in { a: 1, b: 2 });

            let key;
            let keys = "";
            for (key in obj) keys += key;
            console.log("forin:", keys);
        `);
    });

    test("'new.target' in functions and class constructors", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function plain() {
                return new.target === undefined && !new.target;
            }
            console.log("plain:", plain());

            class Widget {
                constructor() {
                    this.isNew = new.target !== undefined && !(!new.target);
                }
            }
            const w = new Widget();
            console.log("ctor:", w.isNew);
        `);
    });

    test("spread arguments in rest-param calls and parse support in new", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function sum(...nums) {
                let s = 0;
                for (const n of nums) s += n;
                return s;
            }
            const a = [1, 2, 3];
            const b = [4, 5];
            console.log("direct:", sum(...a), sum(10, ...a, 20, ...b));

            const joinWith = (sep, ...parts) => parts.join(sep);
            const words = ["x", "y", "z"];
            console.log("indirect:", joinWith("-", ...words), joinWith(",", "a", ...words));
        `);

        // Verify `new Foo(...args)` parses cleanly (no syntax error) and fails semantically when ctor has no rest support
        assert.throws(
            () =>
                analyzeSource(`
                    class Box { constructor(x) { this.x = x; } }
                    const args = [1];
                    new Box(...args);
                `),
            /Spread arguments are not supported in 'new Box/,
        );
    });

    test("rejects unsound Nullable<T> assignments and arithmetic without narrowing", () => {
        assert.throws(
            () =>
                analyzeSource(`
                    let x = null;
                    x = 42;
                    let y = 1;
                    y = x;
                `),
            /Cannot assign nullable type/,
        );
        assert.throws(
            () =>
                analyzeSource(`
                    let x = null;
                    x = 42;
                    const z = x + 1;
                `),
            /Type mismatch/,
        );
    });

    test("tokenizes RegExp literals after if/while/for condition parens", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            let hit = false;
            if (true) /abc/.test("abc") ? (hit = true) : (hit = false);
            let runs = 0;
            while (runs < 2) {
                if (runs === 0) /x/.test("x");
                runs++;
            }
            let flag = true;
            while (flag) flag = !/x/.test("x");
            console.log("re:", hit, runs, flag, (10 + 2) / 3);
        `);
    });

    test("supports unary delete operator on nullable properties and rejects delete on private fields or before **", {
        skip: !hasToolchain,
    }, () => {
        assert.throws(
            () => analyzeSource("delete a ** 2;"),
            /Unary operator used immediately before exponentiation/,
        );
        assert.throws(
            () => analyzeSource("class A { #x = 1; m() { delete this.#x; } }"),
            /Private fields can not be deleted/,
        );
        compareWithNode(`
            let val = null;
            val = 42;
            const obj = { a: val };
            const ok = delete obj.a;
            console.log("del:", ok, obj.a === undefined);
        `);
    });
});
