import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SemanticError } from "../src/analyzer.js";
import { analyzeSource, compareWithNode, hasToolchain } from "./helpers.js";

describe("functions & closures", () => {
    test("rejects infinite recursive self-application type", () => {
        assert.throws(
            () => analyzeSource("function bad(f) { return f(f); }"),
            SemanticError,
        );
    });

    test("recursive functions (Fibonacci)", { skip: !hasToolchain }, () => {
        compareWithNode(`
            function fib(n) {
                if (n <= 1) return n;
                return fib(n - 1) + fib(n - 2);
            }
            for (let i = 0; i <= 10; i = i + 1) {
                console.log(i, fib(i));
            }
        `);
    });

    test("arrow functions, function expressions, and higher-order callbacks", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const factor = 10;
            const double = x => x * 2;
            const add = (a, b) => a + b;
            const scaled = (x) => {
                return x * factor;
            };
            const sub = function(a, b) {
                return a - b;
            };
            const logVal = v => console.log("logged:", v);

            console.log(double(21), add(10, 32), scaled(3), sub(50, 8));
            logVal(99);

            function applyTwice(fn, value) {
                return fn(fn(value));
            }
            function inc(n) {
                return n + 1;
            }

            console.log(applyTwice(inc, 10));
            console.log(applyTwice(double, 3));
            console.log(applyTwice(n => n * 3, 2));

            let op = add;
            console.log(op(5, 6));
            op = sub;
            console.log(op(5, 6));
            console.log(((a, b) => a * b)(6, 7));
        `);
    });

    test("default parameters on functions and arrows", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const defaultName = "World";
            function greet(name = defaultName, times = 1) {
                for (let i = 0; i < times; i++) {
                    console.log(\`Hello, \${name}!\`);
                }
            }
            greet();
            greet("Alice");
            greet("Bob", 2);

            const power = (base, exp = 2) => base ** exp;
            console.log(power(5), power(2, 8));
        `);
    });

    test("rest parameters on functions and arrows", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function sum(label, ...nums) {
                let s = 0;
                for (const n of nums) s += n;
                return \`\${label}=\${s}\`;
            }
            const joinAll = (...words) => words.join("-");
            console.log(sum("total", 1, 2, 3, 4, 5));
            console.log(sum("empty"));
            console.log(joinAll("a", "b", "c"));

            function pairFromRest(prefix, ...[a, b]) {
                return \`\${prefix}:\${a + b}\`;
            }
            const headArrow = (...[first, ...tail]) => \`\${first}|\${tail.length}\`;
            const lenFromRest = (...{ length }) => length;
            console.log(pairFromRest("p", 10, 32));
            console.log(headArrow(1, 2, 3, 4));
            console.log(lenFromRest("a", "b", "c"));
            console.log(((...nums) => nums.length)(10, 20, 30, 40));
        `);
    });

    test("destructured parameters (nested, rest, renamed, defaults)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function sumPair([a, b]) {
                return a + b;
            }
            console.log(sumPair([10, 32]));

            function nested([[x, y], ...rest]) {
                return \`\${x},\${y}|\${rest.length}\`;
            }
            console.log(nested([[1, 2], [3, 4], [5, 6]]));

            function withDefault([a, b] = [7, 8]) {
                return a * b;
            }
            console.log(withDefault(), withDefault([3, 4]));

            const formatUser = ({ name, age: years }) => \`\${name}:\${years}\`;
            console.log(formatUser({ name: "Alice", age: 30 }));

            const first = ([x]) => x;
            console.log(first(["hello", "world"]));
        `);
    });

    test("closures capturing parameters and mutable local state", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function makeAdder(x) {
                return (y) => x + y;
            }
            const add5 = makeAdder(5);
            const add10 = makeAdder(10);
            console.log(add5(3), add10(3), add5(add10(1)));

            function makeCounter(start = 0) {
                let count = start;
                return () => {
                    count++;
                    return count;
                };
            }
            const c1 = makeCounter();
            const c2 = makeCounter(10);
            console.log(c1(), c1(), c2(), c1(), c2());
        `);
    });

    test("multi-level currying, compose(), shared captures, and interop", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const curry = a => b => c => a + b * 10 + c * 100;
            console.log(curry(1)(2)(3));

            function compose(f, g) {
                return x => f(g(x));
            }
            function double(n) {
                return n * 2;
            }
            const inc = n => n + 1;
            const doubleThenInc = compose(inc, double);
            const incThenDouble = compose(double, inc);
            console.log(doubleThenInc(10), incThenDouble(10));

            function apply(fn, x) {
                return fn(x);
            }
            function makeMultiplier(k) {
                return n => n * k;
            }
            console.log(apply(double, 7), apply(makeMultiplier(5), 7));

            function testShared() {
                let value = 10;
                const read = () => value;
                const add = (delta) => { value += delta; };
                add(5);
                value *= 2;
                console.log(read());
                return read;
            }
            const reader = testShared();
            console.log(reader());
        `);
    });

    test("nested function declarations with hoisting, closures, and mutual recursion", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function makeCalculator(offset) {
                // Called before declaration (hoisted within function)
                const base = addOffset(5);

                function addOffset(n) {
                    return n + offset;
                }

                function fact(n) {
                    if (n <= 1) return 1;
                    return n * fact(n - 1);
                }

                function isEven(n) {
                    if (n === 0) return true;
                    return isOdd(n - 1);
                }

                function isOdd(n) {
                    if (n === 0) return false;
                    return isEven(n - 1);
                }

                return {
                    base,
                    fact5: fact(5),
                    even6: isEven(6),
                    odd6: isOdd(6),
                    sum: addOffset(base),
                };
            }

            console.log(makeCalculator(10));

            {
                console.log("block hoisted:", greet("jsc"));
                function greet(name) {
                    return \`hello \${name}\`;
                }
            }
        `);
    });
});
