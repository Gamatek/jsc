import test from "node:test";
import assert from "node:assert/strict";
import { tokenize } from "../src/lexer.js";
import { parse, ParseError } from "../src/parser.js";

function parseSource(source) {
    return parse(tokenize(source));
}

test("respects operator precedence (multiplication before addition)", () => {
    const ast = parseSource("1 + 2 * 3;");
    const expr = ast.body[0].expression;

    assert.equal(expr.type, "BinaryExpr");
    assert.equal(expr.operator, "+");
    assert.equal(expr.left.value, 1);
    assert.equal(expr.right.type, "BinaryExpr");
    assert.equal(expr.right.operator, "*");
    assert.equal(expr.right.left.value, 2);
    assert.equal(expr.right.right.value, 3);
});

test("respects parentheses grouping", () => {
    const ast = parseSource("(1 + 2) * 3;");
    const expr = ast.body[0].expression;

    assert.equal(expr.operator, "*");
    assert.equal(expr.left.operator, "+");
    assert.equal(expr.right.value, 3);
});

test("parses function declaration with recursive call and if/else", () => {
    const ast = parseSource(`
    function fib(n) {
      if (n <= 1) {
        return n;
      } else {
        return fib(n - 1) + fib(n - 2);
      }
    }
  `);

    const fn = ast.body[0];
    assert.equal(fn.type, "FunctionDecl");
    assert.equal(fn.name, "fib");
    assert.deepEqual(fn.params, ["n"]);
    assert.equal(fn.body.body[0].type, "IfStmt");
    assert.equal(fn.body.body[0].consequent.body[0].type, "ReturnStmt");
    assert.equal(fn.body.body[0].alternate.body[0].argument.operator, "+");
});

test("parses for and while loops", () => {
    const ast = parseSource(`
    for (let i = 0; i < 10; i = i + 1) {
      console.log(i);
    }
    while (true) {
      return;
    }
  `);

    const forStmt = ast.body[0];
    assert.equal(forStmt.type, "ForStmt");
    assert.equal(forStmt.init.type, "VarDecl");
    assert.equal(forStmt.test.operator, "<");
    assert.equal(forStmt.update.type, "AssignExpr");

    const call = forStmt.body.body[0].expression;
    assert.equal(call.type, "CallExpr");
    assert.equal(call.callee.type, "MemberExpr");
    assert.equal(call.callee.object.name, "console");
    assert.equal(call.callee.property, "log");

    const whileStmt = ast.body[1];
    assert.equal(whileStmt.type, "WhileStmt");
    assert.equal(whileStmt.body.body[0].argument, null);
});

test("throws ParseError when const has no initializer", () => {
    assert.throws(() => parseSource("const x;"), ParseError);
});

test("throws ParseError on invalid assignment target", () => {
    assert.throws(() => parseSource("10 = 20;"), ParseError);
});

test("enforces strict ASI between statements on the same line", () => {
    assert.throws(() => parseSource("let a = 1 let b = 2"), ParseError);
    assert.throws(() => parseSource("const x = 1 return x"), ParseError);

    const astNewline = parseSource("let a = 1\nlet b = 2");
    assert.equal(astNewline.body.length, 2);

    const astBlock = parseSource("{ let a = 1 }");
    assert.equal(astBlock.body[0].body.length, 1);

    const astDoWhile = parseSource("do {} while (false) let x = 1");
    assert.equal(astDoWhile.body.length, 2);
});
