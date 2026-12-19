import test from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../src/lexer.js";
import { parse } from "../src/parser.js";
import { analyze } from "../src/analyzer.js";
import { generateLLVM } from "../src/codegen.js";

function compileToIR(source) {
    const tokens = tokenize(source);
    const ast = parse(tokens);
    const analyzed = analyze(ast);
    return generateLLVM(analyzed);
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

test("generates LLVM IR for recursive function (Fibonacci)", () => {
    const ir = compileToIR(`
        function fib(n) {
            if (n <= 1) {
                return n;
            }
            return fib(n - 1) + fib(n - 2);
        }
        console.log(fib(10));
    `);

    assert.match(ir, /define double @js_fn_fib\(ptr %env, double %param_0\)/);
    assert.match(ir, /fcmp ole double %t\d+, 1\.0/);
    assert.match(ir, /call double @js_fn_fib\(ptr null, double %t\d+\)/);
    assert.match(ir, /call double @js_fn_fib\(ptr null, double 10\.0\)/);
});

test("generates UTF-8 string constants and string concatenation calls", () => {
    const ir = compileToIR(`
        let msg = "Hello, " + "world!\\n";
        console.log(msg);
    `);

    assert.match(ir, /@\.str\.0 = private unnamed_addr constant \[8 x i8\] c"Hello, \\00"/);
    assert.match(ir, /@\.str\.1 = private unnamed_addr constant \[8 x i8\] c"world!\\0A\\00"/);
    assert.match(ir, /call ptr @js_string_concat\(ptr @\.str\.0, ptr @\.str\.1\)/);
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