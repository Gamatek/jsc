import { TokenType } from "../lexer.js";

export function createAssignExprParsers(p) {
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
        parseBindingPattern,
        desugarBinding,
        prependPrelude,
        parseBlockStmt,
    } = p;
    const parseTernary = () => p.parseTernary();

    function parseExpression() {
        const first = parseAssignment();
        if (!check(TokenType.COMMA)) {
            return first;
        }
        const expressions = [first];
        while (match(TokenType.COMMA)) {
            expressions.push(parseAssignment());
        }
        return {
            type: "SequenceExpr",
            expressions,
            line: first.line,
            col: first.col,
        };
    }

    function parseArrowBody(arrowTok) {
        if (check(TokenType.LBRACE)) {
            return parseBlockStmt();
        }
        const exprBody = parseAssignment();
        return {
            type: "BlockStmt",
            body: [
                {
                    type: "ReturnStmt",
                    argument: exprBody,
                    line: exprBody.line,
                    col: exprBody.col,
                },
            ],
            line: arrowTok.line,
            col: arrowTok.col,
        };
    }

    function tryParseArrowFunction() {
        const savedPos = state.pos;
        let isAsync = false;
        let startTok = peek();

        if (check(TokenType.ASYNC)) {
            if (
                (peek(1).type === TokenType.IDENT &&
                    peek(2).type === TokenType.ARROW &&
                    peek(1).line === startTok.line) ||
                (peek(1).type === TokenType.LPAREN &&
                    peek(1).line === startTok.line)
            ) {
                isAsync = true;
                startTok = advance();
            }
        }

        // Case 1: single identifier parameter: [async] x => ...
        if (
            (check(TokenType.IDENT) || (!isAsync && check(TokenType.AWAIT))) &&
            peek(1).type === TokenType.ARROW &&
            peek(1).line === peek().line
        ) {
            const paramTok = advance();
            const arrowTok = advance();
            const body = p.withFnContext(isAsync, () =>
                parseArrowBody(arrowTok),
            );
            return {
                type: "FunctionExpr",
                name: null,
                params: [paramTok.value],
                paramDefaults: [null],
                restParam: null,
                body,
                isArrow: true,
                isAsync,
                line: startTok.line,
                col: startTok.col,
            };
        }

        // Case 2: parenthesized parameter list: [async] (a, b = 1) => ...
        if (!check(TokenType.LPAREN)) {
            state.pos = savedPos;
            return null;
        }

        if (!isAsync) startTok = peek();
        advance(); // "("
        const params = [];
        const paramDefaults = [];
        const prelude = [];
        let restParam = null;
        let arrowTok = null;
        const savedDestrId = state.nextDestrId;

        try {
            if (!check(TokenType.RPAREN)) {
                do {
                    if (check(TokenType.RPAREN)) break;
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

            if (!check(TokenType.RPAREN)) {
                state.pos = savedPos;
                state.nextDestrId = savedDestrId;
                return null;
            }
            const closeTok = advance(); // ")"

            if (!check(TokenType.ARROW) || peek().line !== closeTok.line) {
                state.pos = savedPos;
                state.nextDestrId = savedDestrId;
                return null;
            }
            arrowTok = advance(); // "=>"
        } catch {
            state.pos = savedPos;
            state.nextDestrId = savedDestrId;
            return null;
        }

        // Committed to arrow function: errors inside body should propagate
        const body = prependPrelude(
            p.withFnContext(isAsync, () => parseArrowBody(arrowTok)),
            prelude,
        );
        return {
            type: "FunctionExpr",
            name: null,
            params,
            paramDefaults,
            restParam,
            body,
            isArrow: true,
            isAsync,
            line: startTok.line,
            col: startTok.col,
        };
    }

    function toAssignmentTarget(node) {
        if (!node) return null;
        if (node.type === "Identifier") {
            return {
                type: "IdentTarget",
                name: node.name,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "MemberExpr") {
            return {
                type: "MemberTarget",
                object: node.object,
                property: node.property,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "IndexExpr") {
            return {
                type: "IndexTarget",
                object: node.object,
                index: node.index,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "AssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: {
                    type: "IdentTarget",
                    name: node.name,
                    line: node.line,
                    col: node.col,
                },
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "MemberAssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: {
                    type: "MemberTarget",
                    object: node.object,
                    property: node.property,
                    line: node.line,
                    col: node.col,
                },
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "IndexAssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: {
                    type: "IndexTarget",
                    object: node.object,
                    index: node.index,
                    line: node.line,
                    col: node.col,
                },
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "DestructureAssignExpr") {
            return {
                type: "DefaultTarget",
                target: node.pattern,
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "ArrayLiteral") {
            const elements = [];
            for (let i = 0; i < node.elements.length; i++) {
                const el = node.elements[i];
                if (el === null) {
                    elements.push(null);
                    continue;
                }
                if (el.type === "SpreadElement") {
                    if (i !== node.elements.length - 1) {
                        throw new ParseError(
                            "Rest element must be last element",
                            el.line,
                            el.col,
                        );
                    }
                    const argTarget = toAssignmentTarget(el.argument);
                    if (argTarget.type === "DefaultTarget") {
                        throw new ParseError(
                            "Rest element may not have a default initializer",
                            el.line,
                            el.col,
                        );
                    }
                    elements.push({
                        type: "RestTarget",
                        target: argTarget,
                        line: el.line,
                        col: el.col,
                    });
                    continue;
                }
                elements.push(toAssignmentTarget(el));
            }
            return {
                type: "ArrayAssignPattern",
                elements,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "ObjectLiteral") {
            const properties = [];
            for (const prop of node.properties) {
                if (prop.spread || prop.kind !== "init" || prop.computedKey) {
                    throw new ParseError(
                        "Invalid assignment target",
                        prop.line,
                        prop.col,
                    );
                }
                properties.push({
                    key: prop.key,
                    target: toAssignmentTarget(prop.value),
                    line: prop.line,
                    col: prop.col,
                });
            }
            return {
                type: "ObjectAssignPattern",
                properties,
                line: node.line,
                col: node.col,
            };
        }
        throw new ParseError("Invalid assignment target", node.line, node.col);
    }

    function parseAssignment() {
        const arrow = tryParseArrowFunction();
        if (arrow) return arrow;

        const expr = parseTernary();

        if (
            match(
                TokenType.ASSIGN,
                TokenType.PLUS_ASSIGN,
                TokenType.MINUS_ASSIGN,
                TokenType.STAR_ASSIGN,
                TokenType.SLASH_ASSIGN,
                TokenType.PERCENT_ASSIGN,
                TokenType.STAR_STAR_ASSIGN,
                TokenType.BIT_AND_ASSIGN,
                TokenType.BIT_OR_ASSIGN,
                TokenType.BIT_XOR_ASSIGN,
                TokenType.LSHIFT_ASSIGN,
                TokenType.RSHIFT_ASSIGN,
                TokenType.UNSIGNED_RSHIFT_ASSIGN,
                TokenType.QUESTION_QUESTION_ASSIGN,
                TokenType.AND_ASSIGN,
                TokenType.OR_ASSIGN,
            )
        ) {
            const assignTok = previous();
            const value = parseAssignment();
            if (expr.type === "Identifier") {
                return {
                    type: "AssignExpr",
                    operator: assignTok.value,
                    name: expr.name,
                    value,
                    line: expr.line,
                    col: expr.col,
                };
            }
            if (expr.type === "IndexExpr") {
                return {
                    type: "IndexAssignExpr",
                    operator: assignTok.value,
                    object: expr.object,
                    index: expr.index,
                    value,
                    line: expr.line,
                    col: expr.col,
                };
            }
            if (expr.type === "MemberExpr") {
                return {
                    type: "MemberAssignExpr",
                    operator: assignTok.value,
                    object: expr.object,
                    property: expr.property,
                    value,
                    line: expr.line,
                    col: expr.col,
                };
            }
            if (
                assignTok.type === TokenType.ASSIGN &&
                (expr.type === "ArrayLiteral" || expr.type === "ObjectLiteral")
            ) {
                const pattern = toAssignmentTarget(expr);
                return {
                    type: "DestructureAssignExpr",
                    pattern,
                    value,
                    line: expr.line,
                    col: expr.col,
                };
            }
            throw new ParseError(
                "Invalid assignment target",
                assignTok.line,
                assignTok.col,
            );
        }

        if (expr.type === "ObjectLiteral" && expr.hasCoverInit) {
            throw new ParseError(
                "Invalid shorthand property initializer",
                expr.line,
                expr.col,
            );
        }

        return expr;
    }

    return { parseExpression, parseAssignment, toAssignmentTarget };
}
