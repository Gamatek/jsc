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
        ]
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
        ]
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
        ]
    );
});

test("throws LexerError with line and column on unknown character", () => {
    assert.throws(
        () => tokenize("let x = @;"),
        (err) => err instanceof LexerError && err.line === 1 && err.col === 9
    );
});

test("throws LexerError on unterminated string literal", () => {
    assert.throws(() => tokenize("let s = \"oops;"), LexerError);
});