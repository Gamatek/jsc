import { TokenType } from "./lexer.js";
import { createBindingParsers } from "./parser/bindings.js";
import { createModuleParsers } from "./parser/modules.js";
import { createStatementParsers } from "./parser/statements.js";
import { createAssignExprParsers } from "./parser/expressions-assign.js";
import { createPrimaryExprParsers } from "./parser/expressions-primary.js";

export class ParseError extends Error {
    constructor(message, line, col) {
        super(`Syntax error (${line}:${col}): ${message}`);
        this.name = "ParseError";
        this.line = line;
        this.col = col;
    }
}

/**
 * Parses a list of tokens into an Abstract Syntax Tree (AST).
 * @param {Array<{ type: string, value: any, line: number, col: number }>} tokens
 * @returns {{ type: "Program", body: Array<object> }}
 */
export function parse(tokens) {
    const state = { pos: 0, nextDestrId: 0, inAsync: false, fnDepth: 0 };

    const AWAIT_NON_OPERAND_TOKENS = new Set([
        TokenType.EOF, TokenType.SEMICOLON, TokenType.COMMA,
        TokenType.RPAREN, TokenType.RBRACKET, TokenType.RBRACE,
        TokenType.COLON, TokenType.QUESTION, TokenType.DOT, TokenType.QUESTION_DOT,
        TokenType.ASSIGN, TokenType.PLUS_ASSIGN, TokenType.MINUS_ASSIGN,
        TokenType.STAR_ASSIGN, TokenType.SLASH_ASSIGN, TokenType.PERCENT_ASSIGN,
        TokenType.STAR_STAR_ASSIGN, TokenType.BIT_AND_ASSIGN, TokenType.BIT_OR_ASSIGN,
        TokenType.BIT_XOR_ASSIGN, TokenType.LSHIFT_ASSIGN, TokenType.RSHIFT_ASSIGN,
        TokenType.UNSIGNED_RSHIFT_ASSIGN, TokenType.QUESTION_QUESTION_ASSIGN,
        TokenType.AND_ASSIGN, TokenType.OR_ASSIGN,
        TokenType.EQ, TokenType.STRICT_EQ, TokenType.NEQ, TokenType.STRICT_NEQ,
        TokenType.LT, TokenType.LTE, TokenType.GT, TokenType.GTE,
        TokenType.STAR, TokenType.SLASH, TokenType.PERCENT, TokenType.STAR_STAR,
        TokenType.BIT_AND, TokenType.BIT_OR, TokenType.BIT_XOR,
        TokenType.LSHIFT, TokenType.RSHIFT, TokenType.UNSIGNED_RSHIFT,
        TokenType.AND, TokenType.OR, TokenType.QUESTION_QUESTION,
        TokenType.INSTANCEOF, TokenType.ARROW,
    ]);

    function peek(offset = 0) {
        const idx = state.pos + offset;
        return idx < tokens.length ? tokens[idx] : tokens[tokens.length - 1];
    }

    function previous() {
        return tokens[state.pos - 1];
    }

    function isAtEnd() {
        return peek().type === TokenType.EOF;
    }

    function check(type) {
        return !isAtEnd() && peek().type === type;
    }

    function advance() {
        if (!isAtEnd()) state.pos++;
        return previous();
    }

    function match(...types) {
        for (const type of types) {
            if (check(type)) {
                advance();
                return true;
            }
        }
        return false;
    }

    function expect(type, message) {
        if (check(type)) {
            return advance();
        }
        const tok = peek();
        throw new ParseError(message, tok.line, tok.col);
    }

    function consumeOptionalSemicolon() {
        match(TokenType.SEMICOLON);
    }

    function isIdentLike(tok = peek()) {
        return tok.type === TokenType.IDENT || (tok.type === TokenType.AWAIT && !state.inAsync);
    }

    function expectIdentLike(message) {
        if (isIdentLike()) {
            return advance();
        }
        const tok = peek();
        throw new ParseError(message, tok.line, tok.col);
    }

    function withFnContext(isAsync, fn) {
        const prevAsync = state.inAsync;
        state.inAsync = Boolean(isAsync);
        state.fnDepth++;
        try {
            return fn();
        } finally {
            state.inAsync = prevAsync;
            state.fnDepth--;
        }
    }

    function canStartAwaitExpr() {
        if (state.inAsync) return true;
        if (state.fnDepth > 0) return false;
        const next = peek(1);
        if (AWAIT_NON_OPERAND_TOKENS.has(next.type)) return false;
        if (next.type === TokenType.IDENT && next.value === "in") return false;
        return true;
    }

    const p = {
        state,
        ParseError,
        peek,
        previous,
        isAtEnd,
        check,
        advance,
        match,
        expect,
        consumeOptionalSemicolon,
        isIdentLike,
        expectIdentLike,
        withFnContext,
        canStartAwaitExpr,
    };

    Object.assign(p, createBindingParsers(p));
    Object.assign(p, createModuleParsers(p));
    Object.assign(p, createStatementParsers(p));
    Object.assign(p, createAssignExprParsers(p));
    Object.assign(p, createPrimaryExprParsers(p));

    const body = [];
    while (!isAtEnd()) {
        body.push(p.parseStatement());
    }

    return {
        type: "Program",
        body,
    };
}
