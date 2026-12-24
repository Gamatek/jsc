import test from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../src/lexer.js";
import { parse } from "../src/parser.js";
import { analyze } from "../src/analyzer.js";
import { generateLLVM } from "../src/codegen.js";

function compileToIR(source, options = {}) {
    const tokens = tokenize(source);
    const ast = parse(tokens);
    const analyzed = analyze(ast);
    return generateLLVM(analyzed, options);
}

test("generates valid LLVM IR for arithmetic and console.log", () => {
    const ir = compileToIR(`
        let x = 10;
        let y = x * 2 + 5;
        console.log(y);
    `);

    assert.match(ir, /@x_0 = internal global double 0\.0, align 8/);
    assert.match(ir, /fmul double %t\d+, 2\.0/);
    assert.match(ir, /fadd double %t\d+, 5\.0/);
    assert.match(ir, /call void @js_print_number\(double %t\d+\)/);
    assert.match(ir, /call void @js_print_newline\(\)/);
    assert.match(ir, /define i32 @main\(\)/);
    assert.match(ir, /ret i32 0/);
});

test("generates LLVM IR for recursive function (Fibonacci, default double vs --fast-int)", () => {
    const src = `
        function fib(n) {
            if (n <= 1) {
                return n;
            }
            return fib(n - 1) + fib(n - 2);
        }
        console.log(fib(10));
    `;
    const defaultIr = compileToIR(src);
    assert.match(
        defaultIr,
        /define internal double @js_fn_fib\(ptr %env, double %param_0\)/,
    );

    const fastIr = compileToIR(src, { fastInt: true });
    assert.match(
        fastIr,
        /define internal fastcc i64 @js_fn_fib\(i64 %param_0\)/,
    );
    assert.match(fastIr, /icmp sle i64 %t\d+, 1/);
    assert.match(fastIr, /call fastcc i64 @js_fn_fib\(i64 %t\d+\)/);
    assert.match(fastIr, /call fastcc i64 @js_fn_fib\(i64 10\)/);
});

test("generates UTF-8 string constants and string concatenation calls", () => {
    const ir = compileToIR(`
        let msg = "Hello, " + "world!\\n";
        console.log(msg);
    `);

    assert.match(
        ir,
        /@\.str\.0 = private unnamed_addr constant \[8 x i8\] c"Hello, \\00"/,
    );
    assert.match(
        ir,
        /@\.str\.1 = private unnamed_addr constant \[8 x i8\] c"world!\\0A\\00"/,
    );
    assert.match(
        ir,
        /call ptr @js_string_concat\(ptr @\.str\.0, ptr @\.str\.1\)/,
    );
    assert.match(ir, /call void @js_print_string\(ptr %t\d+\)/);
});

test("generates short-circuit branching for && and ||", () => {
    const ir = compileToIR(`
        let a = true;
        let b = false;
        console.log(a && b, a || b);
    `);

    assert.match(ir, /and_rhs_/);
    assert.match(ir, /or_rhs_/);
    assert.match(ir, /call void @js_print_space\(\)/);
    assert.match(ir, /call void @js_print_bool\(i1 %t\d+\)/);
});

test("generates loop blocks for for and while loops", () => {
    const ir = compileToIR(`
        let sum = 0;
        for (let i = 0; i < 5; i = i + 1) {
            sum = sum + i;
        }
        while (sum > 0) {
            sum = sum - 1;
        }
    `);

    assert.match(ir, /for_cond_/);
    assert.match(ir, /for_body_/);
    assert.match(ir, /for_update_/);
    assert.match(ir, /while_cond_/);
    assert.match(ir, /while_body_/);
});

test("regression: i32Symbols excludes params, handles int64 TernaryExpr, emits distinct TBAA tags and zeroext", () => {
    const ir = compileToIR(
        `
        function bitParam(x) {
            x |= 1;
            return x;
        }
        function absI64(n) {
            return n > 0 ? n : -n;
        }
        var m = 1;
        m |= 2;
        var m = 5;
        const arr = [1, 2, 3];
        arr.push(absI64(-4));
        console.log(bitParam(4), m, arr.length, true);
    `,
        { fastInt: true },
    );

    assert.match(
        ir,
        /define internal double @js_fn_bitParam\(ptr %env, double %param_0\)/,
    );
    assert.match(
        ir,
        /define internal fastcc i64 @js_fn_absI64\(i64 %param_0\)/,
    );
    assert.match(ir, /ti64_then_/);
    assert.match(ir, /js_array_len/);
    assert.match(ir, /js_array_cap/);
    assert.match(ir, /declare void @js_print_bool\(i1 zeroext\)/);
    assert.doesNotMatch(ir, /@js_array_sort/);
});

test("selective runtime declarations omit unused module symbols", () => {
    const ir = compileToIR('console.log("hi");');
    assert.match(ir, /declare void @js_print_string/);
    assert.doesNotMatch(ir, /@js_fs_read_file_sync/);
    assert.doesNotMatch(ir, /@js_os_cpus/);
    assert.doesNotMatch(ir, /@js_bigint_add/);
});

test("vtables emit per-class globals and statically devirtualize non-overridden calls", () => {
    const ir = compileToIR(`
        class Animal {
            constructor(name) { this.name = name; }
            speak() { return this.name; }
            eat(n) { return n + 1; }
        }
        class Dog extends Animal {
            constructor(name) { super(name); }
            speak() { return this.name + "!"; }
        }
        function run(a) {
            return a.speak() + String(a.eat(2));
        }
        const d = new Dog("Rex");
        console.log(run(new Animal("A")), run(d), d.speak());
    `);

    assert.match(ir, /@js_vtable_Animal = internal unnamed_addr constant/);
    assert.match(ir, /@js_vtable_Dog = internal unnamed_addr constant/);
    // Non-overridden a.eat(2) is statically devirtualized to a direct call
    assert.match(ir, /call double @js_cls_Animal_eat\(/);
    // Leaf d.speak() is statically devirtualized to a direct call
    assert.match(ir, /call ptr @js_cls_Dog_speak\(/);
    // Overridden a.speak() inside run(a: Animal) uses indirect vtable dispatch
    assert.match(ir, /%vfn\d+ = load ptr, ptr %vslot\d+, align 8/);
});

test("regression: JSON.stringify on objects uses StringBuilder instead of concat chains", () => {
    const ir = compileToIR(`
        const o = { a: 1, b: 2, c: 3, d: 4 };
        console.log(JSON.stringify(o));
    `);

    assert.match(ir, /@js_sb_new/);
    assert.match(ir, /@js_sb_append_number/);
    assert.match(ir, /@js_sb_finish/);
    assert.doesNotMatch(ir, /call ptr @js_string_concat/);
});
