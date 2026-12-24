import test from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../src/lexer.js";
import { parse } from "../src/parser.js";
import { analyze, PrimitiveType, SemanticError } from "../src/analyzer.js";

function analyzeSource(source) {
    return analyze(parse(tokenize(source)));
}

test("infers variable and expression types automatically", () => {
    const { ast } = analyzeSource(`
        let x = 10;
        let y = x + 3.5;
        let flag = y > 5;
        const msg = "hello";
    `);

    assert.equal(ast.body[0].inferredType, PrimitiveType.NUMBER);
    assert.equal(ast.body[1].inferredType, PrimitiveType.NUMBER);
    assert.equal(ast.body[2].inferredType, PrimitiveType.BOOLEAN);
    assert.equal(ast.body[3].inferredType, PrimitiveType.STRING);
});

test("infers parameter and return types of functions from usage (Rust-style)", () => {
    const { functions } = analyzeSource(`
        function add(a, b) {
            return a + b;
        }
        console.log(add(10, 32));
    `);

    const addFn = functions.get("add");
    assert.deepEqual(addFn.paramTypes, [
        PrimitiveType.NUMBER,
        PrimitiveType.NUMBER,
    ]);
    assert.equal(addFn.returnType, PrimitiveType.NUMBER);
});

test("infers string concatenation in generic add function", () => {
    const { functions } = analyzeSource(`
        function concat(a, b) {
            return a + b;
        }
        console.log(concat("Hello, ", "world!"));
    `);

    const fn = functions.get("concat");
    assert.deepEqual(fn.paramTypes, [
        PrimitiveType.STRING,
        PrimitiveType.STRING,
    ]);
    assert.equal(fn.returnType, PrimitiveType.STRING);
});

test("infers recursive function types and supports hoisting", () => {
    const { functions } = analyzeSource(`
        console.log(fib(10));

        function fib(n) {
            if (n <= 1) {
                return n;
            }
            return fib(n - 1) + fib(n - 2);
        }
    `);

    const fibFn = functions.get("fib");
    assert.deepEqual(fibFn.paramTypes, [PrimitiveType.NUMBER]);
    assert.equal(fibFn.returnType, PrimitiveType.NUMBER);
});

test("infers void return type for functions without return value", () => {
    const { functions } = analyzeSource(`
        function greet(name) {
            console.log("Hi", name);
        }
        greet("Alice");
    `);

    const greetFn = functions.get("greet");
    assert.deepEqual(greetFn.paramTypes, [PrimitiveType.STRING]);
    assert.equal(greetFn.returnType, PrimitiveType.VOID);
});

test("handles variable shadowing in nested blocks with unique symbol names", () => {
    const { ast } = analyzeSource(`
        let x = 1;
        {
            let x = "shadowed";
            console.log(x);
        }
        console.log(x);
    `);

    const outerSym = ast.body[0].symbol;
    const innerSym = ast.body[1].body[0].symbol;

    assert.equal(outerSym.type, PrimitiveType.NUMBER);
    assert.equal(innerSym.type, PrimitiveType.STRING);
    assert.notEqual(outerSym.uniqueName, innerSym.uniqueName);
});

test("rejects type mismatch on variable reassignment", () => {
    assert.throws(
        () =>
            analyzeSource(`
            let x = 10;
            x = "not a number";
        `),
        SemanticError,
    );
});

test("rejects reassigning a const variable", () => {
    assert.throws(
        () =>
            analyzeSource(`
            const x = 10;
            x = 20;
        `),
        SemanticError,
    );
});

test("rejects assigning void function result to a variable", () => {
    assert.throws(
        () =>
            analyzeSource(`
            function sayHi() {
                console.log("hi");
            }
            let x = sayHi();
        `),
        SemanticError,
    );
});

test("rejects adding booleans", () => {
    assert.throws(
        () =>
            analyzeSource(`
            function add(a, b) {
                return a + b;
            }
            add(true, false);
        `),
        SemanticError,
    );
});

test("rejects calling a function with wrong argument count", () => {
    assert.throws(
        () =>
            analyzeSource(`
            function double(x) {
                return x * 2;
            }
            double(1, 2);
        `),
        SemanticError,
    );
});

test("rejects function whose parameter type cannot be inferred", () => {
    assert.throws(
        () =>
            analyzeSource(`
            function unused(x) {
                return x;
            }
        `),
        SemanticError,
    );
});

test("regression: handles cyclic class in console.log without stack overflow", () => {
    assert.doesNotThrow(() =>
        analyzeSource(`
        class Node {
            constructor(v) {
                this.value = v;
                this.next = null;
            }
        }
        const a = new Node(1);
        const b = new Node(2);
        a.next = b;
        console.log(a);
    `),
    );
});

test("regression: rejects private method call on deferred TypeVar parameter", () => {
    assert.throws(
        () =>
            analyzeSource(`
            class Secret {
                #hidden() { return 42; }
            }
            function leak(x) {
                return x.#hidden();
            }
            leak(new Secret());
        `),
        SemanticError,
    );
});

test("regression: DeferredMethodCall resolves before DeferredArrayCtor", () => {
    const { ast } = analyzeSource(`
        class Sizer {
            len() { return 5; }
        }
        function make(s) {
            return new Array(s.len()).fill(0);
        }
        const arr = make(new Sizer());
        console.log(arr.length);
    `);
    assert.ok(ast);
});

test("regression: parameter defaults can read enclosing scope and try preserves loop break/continue", () => {
    assert.doesNotThrow(() =>
        analyzeSource(`
        function outer(a) {
            const addA = (b = a) => b;
            return addA();
        }
        console.log(outer(5));

        for (let i = 0; i < 5; i++) {
            try {
                if (i === 2) continue;
                if (i === 4) break;
            } catch (e) {
                console.log(e.message);
            }
        }
    `),
    );
});

test("fixpoint constraint solver resolves chained deferred constraints regardless of order", () => {
    assert.doesNotThrow(() =>
        analyzeSource(`
            class Inner {
                val() { return 3; }
            }
            class Outer {
                get() { return new Inner(); }
            }
            function chained(o) {
                const a = o.get();
                const n = a.val();
                return new Array(n).fill(0);
            }
            const res = chained(new Outer());
            console.log(res.length);

            function restThenValues(obj) {
                const { drop, ...rest } = obj;
                return Object.values(rest);
            }
            const vals = restThenValues({ drop: "x", a: 1, b: 2 });
            console.log(vals.length);
        `),
    );
});
