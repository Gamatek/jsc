import { TokenType } from "../lexer.js";

export function createPrimaryExprParsers(p) {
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
        parseParamList,
        prependPrelude,
        parseBlockStmt,
        parseClassDecl,
        expectContextual,
    } = p;
    const parseExpression = () => p.parseExpression();
    const parseAssignment = () => p.parseAssignment();

    function parseTernary() {
        const expr = parseNullishCoalescing();

        if (match(TokenType.QUESTION)) {
            const qTok = previous();
            const consequent = parseAssignment();
            expect(TokenType.COLON, "Expected ':' in ternary expression");
            const alternate = parseAssignment();
            return {
                type: "TernaryExpr",
                test: expr,
                consequent,
                alternate,
                line: qTok.line,
                col: qTok.col,
            };
        }

        return expr;
    }

    function parseNullishCoalescing() {
        let left = parseLogicalOr();
        while (match(TokenType.QUESTION_QUESTION)) {
            const op = previous();
            const right = parseLogicalOr();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseLogicalOr() {
        let left = parseLogicalAnd();
        while (match(TokenType.OR)) {
            const op = previous();
            const right = parseLogicalAnd();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseLogicalAnd() {
        let left = parseBitwiseOr();
        while (match(TokenType.AND)) {
            const op = previous();
            const right = parseBitwiseOr();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseBitwiseOr() {
        let left = parseBitwiseXor();
        while (match(TokenType.BIT_OR)) {
            const op = previous();
            const right = parseBitwiseXor();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseBitwiseXor() {
        let left = parseBitwiseAnd();
        while (match(TokenType.BIT_XOR)) {
            const op = previous();
            const right = parseBitwiseAnd();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseBitwiseAnd() {
        let left = parseEquality();
        while (match(TokenType.BIT_AND)) {
            const op = previous();
            const right = parseEquality();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseEquality() {
        let left = parseComparison();
        while (
            match(
                TokenType.EQ,
                TokenType.STRICT_EQ,
                TokenType.NEQ,
                TokenType.STRICT_NEQ,
            )
        ) {
            const op = previous();
            const right = parseComparison();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseComparison() {
        let left = parseShift();
        while (
            match(
                TokenType.LT,
                TokenType.LTE,
                TokenType.GT,
                TokenType.GTE,
                TokenType.INSTANCEOF,
            ) ||
            (state.allowIn !== false &&
                check(TokenType.IDENT) &&
                peek().value === "in")
        ) {
            const op =
                check(TokenType.IDENT) && peek().value === "in"
                    ? advance()
                    : previous();
            const right = parseShift();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseShift() {
        let left = parseAdditive();
        while (
            match(TokenType.LSHIFT, TokenType.RSHIFT, TokenType.UNSIGNED_RSHIFT)
        ) {
            const op = previous();
            const right = parseAdditive();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseAdditive() {
        let left = parseMultiplicative();
        while (match(TokenType.PLUS, TokenType.MINUS)) {
            const op = previous();
            const right = parseMultiplicative();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseMultiplicative() {
        let left = parseExponentiation();
        while (match(TokenType.STAR, TokenType.SLASH, TokenType.PERCENT)) {
            const op = previous();
            const right = parseExponentiation();
            left = {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseExponentiation() {
        const startsUnary =
            check(TokenType.BANG) ||
            check(TokenType.BIT_NOT) ||
            check(TokenType.PLUS) ||
            check(TokenType.MINUS) ||
            check(TokenType.TYPEOF) ||
            check(TokenType.VOID) ||
            check(TokenType.DELETE) ||
            check(TokenType.PLUS_PLUS) ||
            check(TokenType.MINUS_MINUS);
        const left = parseUnary();
        if (match(TokenType.STAR_STAR)) {
            const op = previous();
            if (
                startsUnary &&
                (left.type === "UnaryExpr" ||
                    (left.type === "UpdateExpr" && left.prefix))
            ) {
                throw new ParseError(
                    "Unary operator used immediately before exponentiation expression; parentheses are required",
                    op.line,
                    op.col,
                );
            }
            const right = parseExponentiation();
            return {
                type: "BinaryExpr",
                operator: op.value,
                left,
                right,
                line: op.line,
                col: op.col,
            };
        }
        return left;
    }

    function parseUnary() {
        if (match(TokenType.PLUS_PLUS, TokenType.MINUS_MINUS)) {
            const op = previous();
            const argument = parseUnary();
            if (argument.type === "Identifier") {
                return {
                    type: "UpdateExpr",
                    operator: op.value,
                    name: argument.name,
                    prefix: true,
                    line: op.line,
                    col: op.col,
                };
            }
            if (argument.type === "IndexExpr") {
                return {
                    type: "IndexUpdateExpr",
                    operator: op.value,
                    object: argument.object,
                    index: argument.index,
                    prefix: true,
                    line: op.line,
                    col: op.col,
                };
            }
            if (argument.type === "MemberExpr") {
                return {
                    type: "MemberUpdateExpr",
                    operator: op.value,
                    object: argument.object,
                    property: argument.property,
                    prefix: true,
                    line: op.line,
                    col: op.col,
                };
            }
            throw new ParseError(
                "Invalid left-hand side expression in prefix operation",
                op.line,
                op.col,
            );
        }

        if (check(TokenType.AWAIT) && p.canStartAwaitExpr()) {
            const op = advance();
            const argument = parseUnary();
            return {
                type: "AwaitExpr",
                argument,
                line: op.line,
                col: op.col,
            };
        }

        if (match(TokenType.TYPEOF, TokenType.VOID, TokenType.DELETE)) {
            const op = previous();
            const argument = parseUnary();
            if (
                op.type === TokenType.DELETE &&
                argument.type === "MemberExpr" &&
                typeof argument.property === "string" &&
                argument.property.startsWith("#")
            ) {
                throw new ParseError(
                    "Private fields can not be deleted",
                    op.line,
                    op.col,
                );
            }
            return {
                type: "UnaryExpr",
                operator: op.value,
                argument,
                line: op.line,
                col: op.col,
            };
        }

        if (
            match(
                TokenType.BANG,
                TokenType.MINUS,
                TokenType.PLUS,
                TokenType.BIT_NOT,
            )
        ) {
            const op = previous();
            const argument = parseUnary();
            return {
                type: "UnaryExpr",
                operator: op.value,
                argument,
                line: op.line,
                col: op.col,
            };
        }
        return parseCallAndMember();
    }

    function readMemberPropertyName(afterTokLabel) {
        const nextTok = peek();
        const isIdentifierName =
            nextTok.type === TokenType.IDENT ||
            nextTok.type === TokenType.HASH_IDENT ||
            (nextTok.type !== TokenType.STRING &&
                nextTok.type !== TokenType.NUMBER &&
                nextTok.type !== TokenType.EOF &&
                nextTok.type !== TokenType.TEMPLATE_NO_SUB &&
                nextTok.type !== TokenType.TEMPLATE_HEAD &&
                /^[a-zA-Z_$]/.test(String(nextTok.value)));
        if (!isIdentifierName) {
            throw new ParseError(
                `Expected property name after '${afterTokLabel}'`,
                nextTok.line,
                nextTok.col,
            );
        }
        return advance();
    }

    function parseCallAndMember() {
        let expr = parsePrimary();
        let optionalSteps = null;

        while (true) {
            if (match(TokenType.QUESTION_DOT)) {
                const qTok = previous();
                if (optionalSteps === null) {
                    optionalSteps = [];
                }
                if (match(TokenType.LPAREN)) {
                    const args = [];
                    if (!check(TokenType.RPAREN)) {
                        do {
                            if (check(TokenType.RPAREN)) break;
                            args.push(parseAssignment());
                        } while (match(TokenType.COMMA));
                    }
                    expect(TokenType.RPAREN, "Expected ')' after arguments");
                    optionalSteps.push({
                        kind: "call",
                        optional: true,
                        args,
                        line: qTok.line,
                        col: qTok.col,
                    });
                } else if (match(TokenType.LBRACKET)) {
                    const index = parseExpression();
                    expect(
                        TokenType.RBRACKET,
                        "Expected ']' after index expression",
                    );
                    optionalSteps.push({
                        kind: "index",
                        optional: true,
                        index,
                        line: qTok.line,
                        col: qTok.col,
                    });
                } else {
                    const prop = readMemberPropertyName("?.");
                    optionalSteps.push({
                        kind: "member",
                        optional: true,
                        property: String(prop.value),
                        line: qTok.line,
                        col: qTok.col,
                    });
                }
            } else if (match(TokenType.LPAREN)) {
                const args = parseCallArgs("Expected ')' after arguments");
                if (optionalSteps !== null) {
                    optionalSteps.push({
                        kind: "call",
                        optional: false,
                        args,
                        line: expr.line,
                        col: expr.col,
                    });
                } else {
                    expr = {
                        type: "CallExpr",
                        callee: expr,
                        args,
                        line: expr.line,
                        col: expr.col,
                    };
                }
            } else if (match(TokenType.DOT)) {
                const prop = readMemberPropertyName(".");
                if (optionalSteps !== null) {
                    optionalSteps.push({
                        kind: "member",
                        optional: false,
                        property: String(prop.value),
                        line: expr.line,
                        col: expr.col,
                    });
                } else {
                    expr = {
                        type: "MemberExpr",
                        object: expr,
                        property: String(prop.value),
                        line: expr.line,
                        col: expr.col,
                    };
                }
            } else if (match(TokenType.LBRACKET)) {
                const index = parseExpression();
                expect(
                    TokenType.RBRACKET,
                    "Expected ']' after index expression",
                );
                if (optionalSteps !== null) {
                    optionalSteps.push({
                        kind: "index",
                        optional: false,
                        index,
                        line: expr.line,
                        col: expr.col,
                    });
                } else {
                    expr = {
                        type: "IndexExpr",
                        object: expr,
                        index,
                        line: expr.line,
                        col: expr.col,
                    };
                }
            } else {
                break;
            }
        }

        if (optionalSteps !== null) {
            expr = {
                type: "OptionalChainExpr",
                base: expr,
                steps: optionalSteps,
                line: expr.line,
                col: expr.col,
            };
        }

        if (
            (check(TokenType.PLUS_PLUS) || check(TokenType.MINUS_MINUS)) &&
            peek().line === previous().line
        ) {
            const op = advance();
            if (expr.type === "Identifier") {
                return {
                    type: "UpdateExpr",
                    operator: op.value,
                    name: expr.name,
                    prefix: false,
                    line: expr.line,
                    col: expr.col,
                };
            }
            if (expr.type === "IndexExpr") {
                return {
                    type: "IndexUpdateExpr",
                    operator: op.value,
                    object: expr.object,
                    index: expr.index,
                    prefix: false,
                    line: expr.line,
                    col: expr.col,
                };
            }
            if (expr.type === "MemberExpr") {
                return {
                    type: "MemberUpdateExpr",
                    operator: op.value,
                    object: expr.object,
                    property: expr.property,
                    prefix: false,
                    line: expr.line,
                    col: expr.col,
                };
            }
            throw new ParseError(
                "Invalid left-hand side expression in postfix operation",
                op.line,
                op.col,
            );
        }

        return expr;
    }

    function parseCallArgs(closingMsg) {
        const args = [];
        if (!check(TokenType.RPAREN)) {
            do {
                if (check(TokenType.RPAREN)) break;
                if (match(TokenType.DOT_DOT_DOT)) {
                    const spreadTok = previous();
                    args.push({
                        type: "SpreadElement",
                        argument: parseAssignment(),
                        line: spreadTok.line,
                        col: spreadTok.col,
                    });
                } else {
                    args.push(parseAssignment());
                }
            } while (match(TokenType.COMMA));
        }
        expect(TokenType.RPAREN, closingMsg);
        return args;
    }

    function parsePrimary() {
        const tok = peek();

        if (match(TokenType.NUMBER)) {
            return {
                type: "NumberLiteral",
                value: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.BIGINT)) {
            return {
                type: "BigIntLiteral",
                value: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.REGEXP)) {
            return {
                type: "RegExpLiteral",
                pattern: tok.value.pattern,
                flags: tok.value.flags,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.STRING)) {
            return {
                type: "StringLiteral",
                value: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.TEMPLATE_NO_SUB)) {
            return {
                type: "StringLiteral",
                value: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.TEMPLATE_HEAD)) {
            const quasis = [tok.value];
            const expressions = [];

            while (true) {
                expressions.push(parseExpression());
                if (match(TokenType.TEMPLATE_MIDDLE)) {
                    quasis.push(previous().value);
                } else if (match(TokenType.TEMPLATE_TAIL)) {
                    quasis.push(previous().value);
                    break;
                } else {
                    const bad = peek();
                    throw new ParseError(
                        "Unterminated template literal expression",
                        bad.line,
                        bad.col,
                    );
                }
            }

            return {
                type: "TemplateLiteral",
                quasis,
                expressions,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.TRUE, TokenType.FALSE)) {
            return {
                type: "BooleanLiteral",
                value: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.NULL)) {
            return { type: "NullLiteral", line: tok.line, col: tok.col };
        }

        if (match(TokenType.IMPORT)) {
            expect(TokenType.DOT, "Expected '.' after 'import' in expression");
            expectContextual("meta", "Expected 'meta' after 'import.'");
            return { type: "ImportMetaExpr", line: tok.line, col: tok.col };
        }

        if (match(TokenType.THIS)) {
            return { type: "ThisExpr", line: tok.line, col: tok.col };
        }

        if (match(TokenType.SUPER)) {
            return { type: "SuperExpr", line: tok.line, col: tok.col };
        }

        if (match(TokenType.NEW)) {
            const newTok = previous();
            if (match(TokenType.DOT)) {
                const prop = expect(
                    TokenType.IDENT,
                    "Expected 'target' after 'new.'",
                );
                if (prop.value !== "target") {
                    throw new ParseError(
                        `Unknown meta-property 'new.${prop.value}'`,
                        prop.line,
                        prop.col,
                    );
                }
                return {
                    type: "NewTargetExpr",
                    line: newTok.line,
                    col: newTok.col,
                };
            }
            let className = null;
            let classExpr = null;
            if (check(TokenType.CLASS)) {
                classExpr = parseClassDecl(true);
            } else if (
                check(TokenType.LPAREN) &&
                peek(1).type === TokenType.CLASS
            ) {
                advance(); // "("
                classExpr = parseClassDecl(true);
                expect(TokenType.RPAREN, "Expected ')' after class expression");
            } else {
                const classTok = p.expectIdentLike(
                    "Expected class name after 'new'",
                );
                className = classTok.value;
                while (match(TokenType.DOT)) {
                    const propTok = readMemberPropertyName(".");
                    className = `${className}.${propTok.value}`;
                }
            }
            const args = match(TokenType.LPAREN)
                ? parseCallArgs("Expected ')' after constructor arguments")
                : [];
            return {
                type: "NewExpr",
                className,
                classExpr,
                args,
                line: tok.line,
                col: tok.col,
            };
        }

        if (
            match(TokenType.IDENT) ||
            (!p.state.inAsync && match(TokenType.AWAIT))
        ) {
            return {
                type: "Identifier",
                name: tok.value,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.LPAREN)) {
            const expr = parseExpression();
            expect(TokenType.RPAREN, "Expected ')' after expression");
            return expr;
        }

        if (match(TokenType.LBRACKET)) {
            const elements = [];
            while (!check(TokenType.RBRACKET) && !isAtEnd()) {
                if (match(TokenType.COMMA)) {
                    elements.push(null);
                    continue;
                }
                if (match(TokenType.DOT_DOT_DOT)) {
                    const spreadTok = previous();
                    elements.push({
                        type: "SpreadElement",
                        argument: parseAssignment(),
                        line: spreadTok.line,
                        col: spreadTok.col,
                    });
                } else {
                    elements.push(parseAssignment());
                }
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACKET, "Expected ']' after array elements");
            return {
                type: "ArrayLiteral",
                elements,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.LBRACE)) {
            const properties = [];
            let hasCoverInit = false;
            while (!check(TokenType.RBRACE) && !isAtEnd()) {
                if (match(TokenType.DOT_DOT_DOT)) {
                    const spreadTok = previous();
                    properties.push({
                        spread: true,
                        argument: parseAssignment(),
                        line: spreadTok.line,
                        col: spreadTok.col,
                    });
                    if (!match(TokenType.COMMA)) break;
                    continue;
                }

                // Getter/setter/async method modifiers
                let propKind = "init";
                let isAsyncMethod = false;
                if (
                    check(TokenType.IDENT) &&
                    (peek().value === "get" || peek().value === "set") &&
                    peek(1).type !== TokenType.COLON &&
                    peek(1).type !== TokenType.COMMA &&
                    peek(1).type !== TokenType.RBRACE &&
                    peek(1).type !== TokenType.LPAREN &&
                    peek(1).type !== TokenType.ASSIGN
                ) {
                    propKind = advance().value;
                } else if (
                    check(TokenType.ASYNC) &&
                    peek(1).type !== TokenType.COLON &&
                    peek(1).type !== TokenType.COMMA &&
                    peek(1).type !== TokenType.RBRACE &&
                    peek(1).type !== TokenType.LPAREN &&
                    peek(1).type !== TokenType.ASSIGN
                ) {
                    advance();
                    isAsyncMethod = true;
                }

                let keyTok = peek();
                let key;
                let computedKey = null;
                if (match(TokenType.LBRACKET)) {
                    computedKey = parseAssignment();
                    expect(
                        TokenType.RBRACKET,
                        "Expected ']' after computed property name",
                    );
                    const folded = p.evalConstPropertyKey(computedKey);
                    if (folded !== null) {
                        key = folded;
                        computedKey = null;
                    } else {
                        key = `__computed_${state.nextDestrId++}`;
                    }
                } else {
                    keyTok = advance();
                    if (
                        keyTok.type === TokenType.IDENT ||
                        keyTok.type === TokenType.STRING ||
                        keyTok.type === TokenType.NUMBER
                    ) {
                        key = String(keyTok.value);
                    } else if (
                        typeof keyTok.value === "string" ||
                        typeof keyTok.value === "boolean"
                    ) {
                        key = String(keyTok.value);
                    } else {
                        throw new ParseError(
                            "Expected property name in object literal",
                            keyTok.line,
                            keyTok.col,
                        );
                    }
                }

                let value;
                if (check(TokenType.LPAREN)) {
                    // Method / getter / setter shorthand
                    const { params, paramDefaults, restParam, body } =
                        p.withFnContext(isAsyncMethod, () => {
                            const parsed = parseParamList();
                            return {
                                ...parsed,
                                body: prependPrelude(
                                    parseBlockStmt(),
                                    parsed.prelude,
                                ),
                            };
                        });
                    value = {
                        type: "FunctionExpr",
                        name: key,
                        params,
                        paramDefaults,
                        restParam,
                        body,
                        isArrow: false,
                        isAsync: isAsyncMethod,
                        line: keyTok.line,
                        col: keyTok.col,
                    };
                } else if (match(TokenType.COLON)) {
                    value = parseAssignment();
                } else if (
                    computedKey === null &&
                    p.isIdentLike(keyTok) &&
                    match(TokenType.ASSIGN)
                ) {
                    // CoverInitializedName for object destructuring assignment: ({ x = 1 } = obj)
                    hasCoverInit = true;
                    const defExpr = parseAssignment();
                    value = {
                        type: "AssignExpr",
                        operator: "=",
                        name: key,
                        value: defExpr,
                        line: keyTok.line,
                        col: keyTok.col,
                    };
                } else if (computedKey === null && p.isIdentLike(keyTok)) {
                    // Shorthand property: { x, y }
                    value = {
                        type: "Identifier",
                        name: key,
                        line: keyTok.line,
                        col: keyTok.col,
                    };
                } else {
                    const bad = peek();
                    throw new ParseError(
                        "Expected ':' after property name",
                        bad.line,
                        bad.col,
                    );
                }

                properties.push({
                    spread: false,
                    kind: propKind,
                    key,
                    computedKey,
                    value,
                    line: keyTok.line,
                    col: keyTok.col,
                });
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACE, "Expected '}' after object literal");
            return {
                type: "ObjectLiteral",
                properties,
                hasCoverInit,
                line: tok.line,
                col: tok.col,
            };
        }

        if (check(TokenType.ASYNC) && peek(1).type === TokenType.FUNCTION) {
            const asyncTok = advance();
            advance(); // "function"
            let name = null;
            if (p.isIdentLike()) {
                name = advance().value;
            }
            const { params, paramDefaults, restParam, body } = p.withFnContext(
                true,
                () => {
                    const parsed = parseParamList();
                    return {
                        ...parsed,
                        body: prependPrelude(parseBlockStmt(), parsed.prelude),
                    };
                },
            );
            return {
                type: "FunctionExpr",
                name,
                params,
                paramDefaults,
                restParam,
                body,
                isArrow: false,
                isAsync: true,
                line: asyncTok.line,
                col: asyncTok.col,
            };
        }

        if (check(TokenType.CLASS)) {
            return parseClassDecl(true);
        }

        if (match(TokenType.FUNCTION)) {
            const fnTok = previous();
            let name = null;
            if (p.isIdentLike()) {
                name = advance().value;
            }
            const { params, paramDefaults, restParam, body } = p.withFnContext(
                false,
                () => {
                    const parsed = parseParamList();
                    return {
                        ...parsed,
                        body: prependPrelude(parseBlockStmt(), parsed.prelude),
                    };
                },
            );
            return {
                type: "FunctionExpr",
                name,
                params,
                paramDefaults,
                restParam,
                body,
                isArrow: false,
                isAsync: false,
                line: fnTok.line,
                col: fnTok.col,
            };
        }

        throw new ParseError(
            `Unexpected token '${tok.value ?? tok.type}'`,
            tok.line,
            tok.col,
        );
    }

    return { parseTernary };
}
