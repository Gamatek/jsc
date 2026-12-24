import { TokenType } from "../lexer.js";

export function createBindingParsers(p) {
    const {
        state,
        ParseError,
        peek,
        previous,
        isAtEnd,
        check,
        advance,
        match,
        expect,
    } = p;
    const parseAssignment = (arg) => p.parseAssignment(arg);

    function parseBindingPattern() {
        const tok = peek();
        if (p.isIdentLike(tok)) {
            advance();
            return {
                type: "IdentPattern",
                name: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }
        if (match(TokenType.LBRACKET)) {
            const elements = [];
            while (!check(TokenType.RBRACKET) && !isAtEnd()) {
                if (match(TokenType.COMMA)) {
                    elements.push(null);
                    continue;
                }
                if (match(TokenType.DOT_DOT_DOT)) {
                    const restTok = previous();
                    const argument = parseBindingPattern();
                    elements.push({
                        type: "RestPattern",
                        argument,
                        line: restTok.line,
                        col: restTok.col,
                    });
                    match(TokenType.COMMA);
                    break;
                }
                let pat = parseBindingPattern();
                let defaultValue = null;
                if (match(TokenType.ASSIGN)) {
                    defaultValue = parseAssignment();
                }
                elements.push({
                    pattern: pat,
                    defaultValue,
                    line: pat.line,
                    col: pat.col,
                });
                if (!match(TokenType.COMMA)) break;
            }
            expect(
                TokenType.RBRACKET,
                "Expected ']' after array destructuring pattern",
            );
            return {
                type: "ArrayPattern",
                elements,
                line: tok.line,
                col: tok.col,
            };
        }
        if (match(TokenType.LBRACE)) {
            const properties = [];
            let rest = null;
            while (!check(TokenType.RBRACE) && !isAtEnd()) {
                if (match(TokenType.DOT_DOT_DOT)) {
                    const restTok = previous();
                    const argument = parseBindingPattern();
                    if (argument.type !== "IdentPattern") {
                        throw new ParseError(
                            "Rest element in object destructuring must be an identifier",
                            argument.line,
                            argument.col,
                        );
                    }
                    rest = {
                        argument,
                        line: restTok.line,
                        col: restTok.col,
                    };
                    if (check(TokenType.COMMA)) {
                        throw new ParseError(
                            "Rest element must be last element",
                            peek().line,
                            peek().col,
                        );
                    }
                    break;
                }
                const keyTok = peek();
                const isKwPropName =
                    keyTok.type !== TokenType.EOF &&
                    keyTok.type !== TokenType.TEMPLATE_NO_SUB &&
                    keyTok.type !== TokenType.TEMPLATE_HEAD &&
                    (typeof keyTok.value === "string" ||
                        typeof keyTok.value === "boolean") &&
                    /^[a-zA-Z_$]/.test(String(keyTok.value));
                if (
                    !check(TokenType.IDENT) &&
                    !check(TokenType.STRING) &&
                    !check(TokenType.NUMBER) &&
                    !isKwPropName
                ) {
                    throw new ParseError(
                        "Expected property name in object destructuring",
                        keyTok.line,
                        keyTok.col,
                    );
                }
                advance();
                const key = String(keyTok.value);
                let valuePattern;
                if (match(TokenType.COLON)) {
                    valuePattern = parseBindingPattern();
                } else if (p.isIdentLike(keyTok)) {
                    valuePattern = {
                        type: "IdentPattern",
                        name: key,
                        line: keyTok.line,
                        col: keyTok.col,
                    };
                } else {
                    const bad = peek();
                    throw new ParseError(
                        "Expected ':' after property name in destructuring",
                        bad.line,
                        bad.col,
                    );
                }
                let defaultValue = null;
                if (match(TokenType.ASSIGN)) {
                    defaultValue = parseAssignment();
                }
                properties.push({
                    key,
                    value: valuePattern,
                    defaultValue,
                    line: keyTok.line,
                    col: keyTok.col,
                });
                if (!match(TokenType.COMMA)) break;
            }
            expect(
                TokenType.RBRACE,
                "Expected '}' after object destructuring pattern",
            );
            return {
                type: "ObjectPattern",
                properties,
                rest,
                line: tok.line,
                col: tok.col,
            };
        }
        throw new ParseError("Expected parameter name", tok.line, tok.col);
    }

    function desugarBinding(pattern, sourceExpr, kind, outStmts) {
        if (pattern.type === "IdentPattern") {
            outStmts.push({
                type: "VarDecl",
                kind,
                name: pattern.name,
                init: sourceExpr,
                line: pattern.line,
                col: pattern.col,
            });
            return;
        }
        if (pattern.type === "ArrayPattern") {
            let tmpName;
            if (sourceExpr.type === "Identifier") {
                tmpName = sourceExpr.name;
            } else {
                tmpName = `__destr_${state.nextDestrId++}`;
                outStmts.push({
                    type: "VarDecl",
                    kind: "const",
                    name: tmpName,
                    init: sourceExpr,
                    line: pattern.line,
                    col: pattern.col,
                });
            }
            for (let i = 0; i < pattern.elements.length; i++) {
                const elem = pattern.elements[i];
                if (elem === null) continue;
                const tmpIdent = {
                    type: "Identifier",
                    name: tmpName,
                    line: elem.line,
                    col: elem.col,
                };
                if (elem.type === "RestPattern") {
                    const sliceExpr = {
                        type: "CallExpr",
                        callee: {
                            type: "MemberExpr",
                            object: tmpIdent,
                            property: "slice",
                            line: elem.line,
                            col: elem.col,
                        },
                        args: [
                            {
                                type: "NumberLiteral",
                                value: i,
                                line: elem.line,
                                col: elem.col,
                            },
                        ],
                        line: elem.line,
                        col: elem.col,
                    };
                    desugarBinding(elem.argument, sliceExpr, kind, outStmts);
                } else {
                    const idxExpr = {
                        type: "IndexExpr",
                        object: tmpIdent,
                        index: {
                            type: "NumberLiteral",
                            value: i,
                            line: elem.line,
                            col: elem.col,
                        },
                        line: elem.line,
                        col: elem.col,
                    };
                    let rhsExpr = idxExpr;
                    if (elem.defaultValue !== null) {
                        const defTmp = `__def_${state.nextDestrId++}`;
                        outStmts.push({
                            type: "VarDecl",
                            kind: "const",
                            name: defTmp,
                            init: idxExpr,
                            line: elem.line,
                            col: elem.col,
                        });
                        const defIdent = {
                            type: "Identifier",
                            name: defTmp,
                            line: elem.line,
                            col: elem.col,
                        };
                        rhsExpr = {
                            type: "TernaryExpr",
                            test: {
                                type: "BinaryExpr",
                                operator: "===",
                                left: defIdent,
                                right: {
                                    type: "Identifier",
                                    name: "undefined",
                                    line: elem.line,
                                    col: elem.col,
                                },
                                line: elem.line,
                                col: elem.col,
                            },
                            consequent: elem.defaultValue,
                            alternate: defIdent,
                            isDestrDefault: true,
                            line: elem.line,
                            col: elem.col,
                        };
                    }
                    desugarBinding(elem.pattern, rhsExpr, kind, outStmts);
                }
            }
            return;
        }
        if (pattern.type === "ObjectPattern") {
            let tmpName;
            if (sourceExpr.type === "Identifier") {
                tmpName = sourceExpr.name;
            } else {
                tmpName = `__destr_${state.nextDestrId++}`;
                outStmts.push({
                    type: "VarDecl",
                    kind: "const",
                    name: tmpName,
                    init: sourceExpr,
                    line: pattern.line,
                    col: pattern.col,
                });
            }
            for (const prop of pattern.properties) {
                const memberExpr = {
                    type: "MemberExpr",
                    object: {
                        type: "Identifier",
                        name: tmpName,
                        line: prop.line,
                        col: prop.col,
                    },
                    property: prop.key,
                    line: prop.line,
                    col: prop.col,
                };
                let rhsExpr = memberExpr;
                if (prop.defaultValue !== null) {
                    const defTmp = `__def_${state.nextDestrId++}`;
                    outStmts.push({
                        type: "VarDecl",
                        kind: "const",
                        name: defTmp,
                        init: memberExpr,
                        line: prop.line,
                        col: prop.col,
                    });
                    const defIdent = {
                        type: "Identifier",
                        name: defTmp,
                        line: prop.line,
                        col: prop.col,
                    };
                    rhsExpr = {
                        type: "TernaryExpr",
                        test: {
                            type: "BinaryExpr",
                            operator: "===",
                            left: defIdent,
                            right: {
                                type: "Identifier",
                                name: "undefined",
                                line: prop.line,
                                col: prop.col,
                            },
                            line: prop.line,
                            col: prop.col,
                        },
                        consequent: prop.defaultValue,
                        alternate: defIdent,
                        isDestrDefault: true,
                        line: prop.line,
                        col: prop.col,
                    };
                }
                desugarBinding(prop.value, rhsExpr, kind, outStmts);
            }
            if (pattern.rest) {
                const restExpr = {
                    type: "ObjectRestExpr",
                    object: {
                        type: "Identifier",
                        name: tmpName,
                        line: pattern.rest.line,
                        col: pattern.rest.col,
                    },
                    excludedKeys: pattern.properties.map((p) => p.key),
                    line: pattern.rest.line,
                    col: pattern.rest.col,
                };
                desugarBinding(pattern.rest.argument, restExpr, kind, outStmts);
            }
        }
    }

    function prependPrelude(body, prelude) {
        if (!prelude || prelude.length === 0) return body;
        return {
            ...body,
            body: [...prelude, ...body.body],
        };
    }

    function parseParamList() {
        expect(TokenType.LPAREN, "Expected '(' before parameters");

        const params = [];
        const paramDefaults = [];
        const prelude = [];
        let restParam = null;

        if (!check(TokenType.RPAREN)) {
            do {
                if (check(TokenType.RPAREN)) break; // trailing comma
                if (match(TokenType.DOT_DOT_DOT)) {
                    const pat = parseBindingPattern();
                    if (pat.type === "IdentPattern") {
                        restParam = pat.name;
                    } else {
                        const tmpName = `__param_${state.nextDestrId++}`;
                        restParam = tmpName;
                        desugarBinding(
                            pat,
                            {
                                type: "Identifier",
                                name: tmpName,
                                line: pat.line,
                                col: pat.col,
                            },
                            "const",
                            prelude,
                        );
                    }
                    break;
                }
                const pat = parseBindingPattern();
                const defVal = match(TokenType.ASSIGN)
                    ? parseAssignment()
                    : null;
                if (pat.type === "IdentPattern") {
                    params.push(pat.name);
                    paramDefaults.push(defVal);
                } else {
                    const tmpName = `__param_${state.nextDestrId++}`;
                    params.push(tmpName);
                    paramDefaults.push(defVal);
                    desugarBinding(
                        pat,
                        {
                            type: "Identifier",
                            name: tmpName,
                            line: pat.line,
                            col: pat.col,
                        },
                        "const",
                        prelude,
                    );
                }
            } while (match(TokenType.COMMA));
        }

        expect(TokenType.RPAREN, "Expected ')' after parameters");
        return { params, paramDefaults, restParam, prelude };
    }

    return {
        parseBindingPattern,
        desugarBinding,
        prependPrelude,
        parseParamList,
    };
}
