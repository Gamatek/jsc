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
    const state = { pos: 0, nextDestrId: 0 };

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
