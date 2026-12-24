import test from "node:test";
import assert from "node:assert/strict";
import { tokenize, TokenType, LexerError } from "../src/lexer.js";

test("tokenizes a variable declaration and arithmetic expression", () => {
    const tokens = tokenize("let x = 10 + 3.5;");
    assert.deepEqual(
        tokens.map((t) => [t.type, t.value]),
        [
            [TokenType.LET, "let"],
            [TokenType.IDENT, "x"],
            [TokenType.ASSIGN, "="],
            [TokenType.NUMBER, 10],
            [TokenType.PLUS, "+"],
            [TokenType.NUMBER, 3.5],
            [TokenType.SEMICOLON, ";"],
            [TokenType.EOF, null],
        ],
    );
});

test("handles comments, strings, and escape sequences", () => {
    const code = `
        // Single-line comment
        /* Multi-line
           comment */
        console.log("Hello\\nworld");
    `;
    const tokens = tokenize(code);
    assert.deepEqual(
        tokens.map((t) => [t.type, t.value]),
        [
            [TokenType.IDENT, "console"],
            [TokenType.DOT, "."],
            [TokenType.IDENT, "log"],
            [TokenType.LPAREN, "("],
            [TokenType.STRING, "Hello\nworld"],
            [TokenType.RPAREN, ")"],
            [TokenType.SEMICOLON, ";"],
            [TokenType.EOF, null],
        ],
    );
});

test("distinguishes =, ==, ===, !, !=, !==, <=, >=, &&, ||", () => {
    const tokens = tokenize("= == === ! != !== <= >= && ||");
    assert.deepEqual(
        tokens.map((t) => t.type),
        [
            TokenType.ASSIGN,
            TokenType.EQ,
            TokenType.STRICT_EQ,
            TokenType.BANG,
            TokenType.NEQ,
            TokenType.STRICT_NEQ,
            TokenType.LTE,
            TokenType.GTE,
            TokenType.AND,
            TokenType.OR,
            TokenType.EOF,
        ],
    );
});

test("throws LexerError with line and column on unknown character", () => {
    assert.throws(
        () => tokenize("let x = @;"),
        (err) => err instanceof LexerError && err.line === 1 && err.col === 9,
    );
});

test("throws LexerError on unterminated string literal", () => {
    assert.throws(() => tokenize('let s = "oops;'), LexerError);
});

test("supports Unicode identifiers and validates unicode escapes", () => {
    const tokens = tokenize(
        "const café = 1; let π = 3.14; let \u0061 = 2; let 𝐱 = 5;",
    );
    const idents = tokens
        .filter((t) => t.type === TokenType.IDENT)
        .map((t) => t.value);
    assert.deepEqual(idents, ["café", "π", "a", "𝐱"]);

    assert.throws(() => tokenize("let \\u0020x = 1;"), LexerError);
    assert.throws(() => tokenize("let \\u0030x = 1;"), LexerError);
});

test("supports unicode escapes in private identifiers and validates numeric separators", () => {
    const tokens = tokenize("class C { #\\u2118 = 1; #x\\u0041 = 2; }");
    const privs = tokens
        .filter((t) => t.type === TokenType.HASH_IDENT)
        .map((t) => t.value);
    assert.deepEqual(privs, ["#\u2118", "#xA"]);

    assert.throws(() => tokenize("const x = 1__2;"), LexerError);
    assert.throws(() => tokenize("const x = 1_;"), LexerError);
    assert.throws(() => tokenize("const x = 0x_1;"), LexerError);
});

test("supports Unicode 17.0.0 identifier start and continue code points", () => {
    const tokens = tokenize(
        "let \u088f = 1; let _\u1acf = 2; let \\u088f = 3; class C { #_\u1acf = 4; #\\u088f = 5; }",
    );
    const idents = tokens
        .filter((t) => t.type === TokenType.IDENT)
        .map((t) => t.value);
    const privs = tokens
        .filter((t) => t.type === TokenType.HASH_IDENT)
        .map((t) => t.value);
    assert.deepEqual(idents, ["\u088f", "_\u1acf", "\u088f", "C"]);
    assert.deepEqual(privs, ["#_\u1acf", "#\u088f"]);
});
