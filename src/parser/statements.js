import { TokenType } from "../lexer.js";

export function createStatementParsers(p) {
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
        consumeOptionalSemicolon,
        parseBindingPattern,
        desugarBinding,
        prependPrelude,
        parseParamList,
        parseImportDecl,
        parseExportDecl,
        expectContextual,
        matchContextual,
    } = p;
    const parseExpression = () => p.parseExpression();
    const parseAssignment = () => p.parseAssignment();

    function parseStatement() {
        if (match(TokenType.SEMICOLON)) {
            const tok = previous();
            return { type: "EmptyStmt", line: tok.line, col: tok.col };
        }
        if (check(TokenType.IMPORT)) return parseImportDecl();
        if (check(TokenType.EXPORT)) return parseExportDecl();
        if (check(TokenType.CLASS)) return parseClassDecl();
        if (check(TokenType.ASYNC) && peek(1).type === TokenType.FUNCTION)
            return parseFunctionDecl(true);
        if (check(TokenType.FUNCTION)) return parseFunctionDecl(false);
        if (
            check(TokenType.VAR) ||
            check(TokenType.LET) ||
            check(TokenType.CONST)
        )
            return parseVarDecl(true);
        if (check(TokenType.LBRACE)) return parseBlockStmt();
        if (check(TokenType.IF)) return parseIfStmt();
        if (check(TokenType.WHILE)) return parseWhileStmt();
        if (check(TokenType.FOR)) return parseForStmt();
        if (check(TokenType.RETURN)) return parseReturnStmt();
        if (check(TokenType.DO)) return parseDoWhileStmt();
        if (check(TokenType.SWITCH)) return parseSwitchStmt();
        if (check(TokenType.BREAK)) return parseBreakStmt();
        if (check(TokenType.CONTINUE)) return parseContinueStmt();
        if (check(TokenType.TRY)) return parseTryStmt();
        if (check(TokenType.THROW)) return parseThrowStmt();
        if (match(TokenType.DEBUGGER)) {
            const tok = previous();
            consumeOptionalSemicolon();
            return { type: "DebuggerStmt", line: tok.line, col: tok.col };
        }
        if (p.isIdentLike() && peek(1).type === TokenType.COLON) {
            const labelTok = advance();
            advance(); // ":"
            const body = parseStatement();
            return {
                type: "LabeledStmt",
                label: labelTok.value,
                body,
                line: labelTok.line,
                col: labelTok.col,
            };
        }
        return parseExprStmt();
    }

    function isClassPropertyNameStart(tok) {
        if (
            tok.type === TokenType.IDENT ||
            tok.type === TokenType.HASH_IDENT ||
            tok.type === TokenType.STRING ||
            tok.type === TokenType.NUMBER ||
            tok.type === TokenType.LBRACKET
        ) {
            return true;
        }
        return (
            tok.type !== TokenType.EOF &&
            tok.type !== TokenType.TEMPLATE_NO_SUB &&
            tok.type !== TokenType.TEMPLATE_HEAD &&
            (typeof tok.value === "string" || typeof tok.value === "boolean") &&
            /^[a-zA-Z_$]/.test(String(tok.value))
        );
    }

    function parseClassDecl(isExpression = false, allowAnonymous = false) {
        const clsTok = expect(TokenType.CLASS, "Expected 'class'");
        let className = null;
        if (isExpression || allowAnonymous) {
            if (p.isIdentLike()) {
                className = advance().value;
            }
        } else {
            className = p.expectIdentLike("Expected class name").value;
        }

        let superClass = null;
        if (match(TokenType.EXTENDS)) {
            superClass = p.expectIdentLike(
                "Expected superclass name after 'extends'",
            ).value;
            while (match(TokenType.DOT)) {
                const propTok = p.expectIdentLike(
                    "Expected property name after '.' in 'extends'",
                );
                superClass = `${superClass}.${propTok.value}`;
            }
        }

        expect(TokenType.LBRACE, "Expected '{' before class body");

        let constructorMethod = null;
        const methods = [];
        const staticMethods = [];
        const instanceFields = [];
        const staticFields = [];
        const getters = [];
        const setters = [];
        const staticGetters = [];
        const staticSetters = [];
        const staticBlocks = [];

        while (!check(TokenType.RBRACE) && !isAtEnd()) {
            if (match(TokenType.SEMICOLON)) continue;

            // Static initialization block: static { ... }
            if (
                check(TokenType.IDENT) &&
                peek().value === "static" &&
                peek(1).type === TokenType.LBRACE
            ) {
                advance(); // "static"
                staticBlocks.push(parseBlockStmt());
                continue;
            }

            let isStatic = false;
            if (
                check(TokenType.IDENT) &&
                peek().value === "static" &&
                peek(1).type !== TokenType.LPAREN &&
                peek(1).type !== TokenType.ASSIGN &&
                peek(1).type !== TokenType.SEMICOLON &&
                peek(1).type !== TokenType.RBRACE
            ) {
                advance();
                isStatic = true;
            }

            let kind = "method"; // "method" | "get" | "set"
            if (
                check(TokenType.IDENT) &&
                (peek().value === "get" || peek().value === "set") &&
                isClassPropertyNameStart(peek(1)) &&
                peek(1).type !== TokenType.LPAREN &&
                peek(1).type !== TokenType.ASSIGN &&
                peek(1).type !== TokenType.SEMICOLON &&
                peek(1).type !== TokenType.RBRACE
            ) {
                kind = advance().value;
            }

            let isAsync = false;
            if (
                kind === "method" &&
                check(TokenType.ASYNC) &&
                isClassPropertyNameStart(peek(1)) &&
                peek(1).type !== TokenType.LPAREN &&
                peek(1).type !== TokenType.ASSIGN &&
                peek(1).type !== TokenType.SEMICOLON &&
                peek(1).type !== TokenType.RBRACE
            ) {
                advance();
                isAsync = true;
            }

            const mTok = peek();
            let memberName;
            let computedKey = null;
            let wasComputed = false;
            let isPrivate = false;

            if (match(TokenType.LBRACKET)) {
                wasComputed = true;
                computedKey = parseAssignment();
                expect(
                    TokenType.RBRACKET,
                    "Expected ']' after computed property name",
                );
                const folded = p.evalConstPropertyKey(computedKey);
                if (folded !== null) {
                    memberName = folded;
                    computedKey = null;
                } else {
                    memberName = `__computed_${state.nextDestrId++}`;
                }
            } else if (isClassPropertyNameStart(mTok)) {
                advance();
                memberName = String(mTok.value);
                isPrivate = mTok.type === TokenType.HASH_IDENT;
            } else {
                throw new ParseError(
                    "Expected member name in class body",
                    mTok.line,
                    mTok.col,
                );
            }

            // Field declaration: [static] [#]name [= expr];
            if (kind === "method" && !isAsync && !check(TokenType.LPAREN)) {
                let init = null;
                if (match(TokenType.ASSIGN)) {
                    init = parseAssignment();
                }
                consumeOptionalSemicolon();
                const fieldNode = {
                    name: memberName,
                    computedKey,
                    init,
                    isStatic,
                    isPrivate,
                    line: mTok.line,
                    col: mTok.col,
                };
                if (isStatic) {
                    staticFields.push(fieldNode);
                } else {
                    instanceFields.push(fieldNode);
                }
                continue;
            }

            const { params, paramDefaults, restParam, prelude, body } =
                p.withFnContext(isAsync, () => {
                    const parsed = parseParamList();
                    return {
                        ...parsed,
                        body: prependPrelude(parseBlockStmt(), parsed.prelude),
                    };
                });

            const methodNode = {
                name: memberName,
                computedKey,
                params,
                paramDefaults,
                restParam,
                body,
                isAsync,
                isStatic,
                isPrivate,
                kind,
                line: mTok.line,
                col: mTok.col,
            };

            if (kind === "get") {
                if (isStatic) staticGetters.push(methodNode);
                else getters.push(methodNode);
            } else if (kind === "set") {
                if (isStatic) staticSetters.push(methodNode);
                else setters.push(methodNode);
            } else if (isStatic) {
                staticMethods.push(methodNode);
            } else if (
                memberName === "constructor" &&
                computedKey === null &&
                !wasComputed
            ) {
                if (constructorMethod !== null) {
                    throw new ParseError(
                        "A class may only have one constructor",
                        mTok.line,
                        mTok.col,
                    );
                }
                constructorMethod = methodNode;
            } else {
                methods.push(methodNode);
            }
        }

        expect(TokenType.RBRACE, "Expected '}' after class body");

        return {
            type: isExpression ? "ClassExpr" : "ClassDecl",
            name: className,
            superClass,
            constructorMethod,
            methods,
            staticMethods,
            instanceFields,
            staticFields,
            getters,
            setters,
            staticGetters,
            staticSetters,
            staticBlocks,
            line: clsTok.line,
            col: clsTok.col,
        };
    }

    function parseFunctionDecl(isAsync = false) {
        const startTok = isAsync
            ? expect(TokenType.ASYNC, "Expected 'async'")
            : peek();
        const fnTok = expect(TokenType.FUNCTION, "Expected 'function'");
        const nameTok = p.expectIdentLike("Expected function name");
        const { params, paramDefaults, restParam, body } = p.withFnContext(
            isAsync,
            () => {
                const parsed = parseParamList();
                return {
                    ...parsed,
                    body: prependPrelude(parseBlockStmt(), parsed.prelude),
                };
            },
        );

        return {
            type: "FunctionDecl",
            name: nameTok.value,
            params,
            paramDefaults,
            restParam,
            body,
            isAsync,
            line: startTok.line,
            col: startTok.col,
        };
    }

    function parseVarDecl(consumeSemi = true) {
        const kindTok = advance(); // VAR, LET, or CONST
        const kind = kindTok.value;

        const decls = [];
        do {
            const pat = parseBindingPattern();
            let init = null;
            if (match(TokenType.ASSIGN)) {
                init = parseAssignment();
            } else if (kind === "const") {
                throw new ParseError(
                    "Missing initializer in 'const' declaration",
                    pat.line,
                    pat.col,
                );
            } else if (pat.type !== "IdentPattern") {
                throw new ParseError(
                    "Missing initializer in destructuring declaration",
                    pat.line,
                    pat.col,
                );
            }
            if (pat.type === "IdentPattern") {
                decls.push({
                    type: "VarDecl",
                    kind,
                    name: pat.name,
                    init,
                    line: pat.line,
                    col: pat.col,
                });
            } else {
                desugarBinding(pat, init, kind, decls);
            }
        } while (match(TokenType.COMMA));

        if (consumeSemi) {
            consumeOptionalSemicolon();
        }

        if (decls.length === 1) {
            return decls[0];
        }
        return {
            type: "DestructureDecl",
            statements: decls,
            line: kindTok.line,
            col: kindTok.col,
        };
    }

    function parseBlockStmt() {
        const openTok = expect(TokenType.LBRACE, "Expected '{'");
        const body = [];

        while (!check(TokenType.RBRACE) && !isAtEnd()) {
            body.push(parseStatement());
        }

        expect(TokenType.RBRACE, "Expected '}' after block");

        return {
            type: "BlockStmt",
            body,
            line: openTok.line,
            col: openTok.col,
        };
    }

    function parseIfStmt() {
        const ifTok = expect(TokenType.IF, "Expected 'if'");
        expect(TokenType.LPAREN, "Expected '(' after 'if'");
        const test = parseExpression();
        expect(TokenType.RPAREN, "Expected ')' after 'if' condition");

        const consequent = parseStatement();
        let alternate = null;
        if (match(TokenType.ELSE)) {
            alternate = parseStatement();
        }

        return {
            type: "IfStmt",
            test,
            consequent,
            alternate,
            line: ifTok.line,
            col: ifTok.col,
        };
    }

    function parseWhileStmt() {
        const whileTok = expect(TokenType.WHILE, "Expected 'while'");
        expect(TokenType.LPAREN, "Expected '(' after 'while'");
        const test = parseExpression();
        expect(TokenType.RPAREN, "Expected ')' after 'while' condition");
        const body = parseStatement();

        return {
            type: "WhileStmt",
            test,
            body,
            line: whileTok.line,
            col: whileTok.col,
        };
    }

    function parseForStmt() {
        const forTok = expect(TokenType.FOR, "Expected 'for'");
        expect(TokenType.LPAREN, "Expected '(' after 'for'");

        const wrapForInIterable = (rawIterable, isForIn) =>
            isForIn
                ? {
                      type: "CallExpr",
                      callee: {
                          type: "MemberExpr",
                          object: {
                              type: "Identifier",
                              name: "Object",
                              line: forTok.line,
                              col: forTok.col,
                          },
                          property: "keys",
                          line: forTok.line,
                          col: forTok.col,
                      },
                      args: [rawIterable],
                      line: forTok.line,
                      col: forTok.col,
                  }
                : rawIterable;

        // Check for: for (var/let/const <pattern> of/in iterable)
        if (
            (check(TokenType.VAR) ||
                check(TokenType.LET) ||
                check(TokenType.CONST)) &&
            (peek(1).type === TokenType.IDENT ||
                peek(1).type === TokenType.LBRACKET ||
                peek(1).type === TokenType.LBRACE ||
                peek(1).type === TokenType.AWAIT)
        ) {
            const savedPos = state.pos;
            const savedDestrId = state.nextDestrId;
            const kindTok = advance();
            let pat = null;
            try {
                pat = parseBindingPattern();
            } catch {
                state.pos = savedPos;
                state.nextDestrId = savedDestrId;
                pat = null;
            }
            if (
                pat !== null &&
                check(TokenType.IDENT) &&
                (peek().value === "of" || peek().value === "in")
            ) {
                const isForIn = advance().value === "in";
                const iterable = wrapForInIterable(parseExpression(), isForIn);
                expect(
                    TokenType.RPAREN,
                    `Expected ')' after 'for...${isForIn ? "in" : "of"}' clause`,
                );
                const rawBody = parseStatement();
                if (pat.type === "IdentPattern") {
                    return {
                        type: "ForOfStmt",
                        kind: kindTok.value,
                        name: pat.name,
                        iterable,
                        body: rawBody,
                        line: forTok.line,
                        col: forTok.col,
                    };
                }
                const tmpName = `__forof_${state.nextDestrId++}`;
                const prelude = [];
                desugarBinding(
                    pat,
                    {
                        type: "Identifier",
                        name: tmpName,
                        line: pat.line,
                        col: pat.col,
                    },
                    kindTok.value,
                    prelude,
                );
                const body =
                    rawBody.type === "BlockStmt"
                        ? { ...rawBody, body: [...prelude, ...rawBody.body] }
                        : {
                              type: "BlockStmt",
                              body: [...prelude, rawBody],
                              line: rawBody.line,
                              col: rawBody.col,
                          };
                return {
                    type: "ForOfStmt",
                    kind: "const",
                    name: tmpName,
                    iterable,
                    body,
                    line: forTok.line,
                    col: forTok.col,
                };
            }
            state.pos = savedPos;
            state.nextDestrId = savedDestrId;
        }

        // Check for: for (<lhs> of/in iterable) with existing variable/member/index/destructuring target
        if (
            !check(TokenType.SEMICOLON) &&
            !check(TokenType.VAR) &&
            !check(TokenType.LET) &&
            !check(TokenType.CONST)
        ) {
            const savedPos = state.pos;
            const savedDestrId = state.nextDestrId;
            let lhsExpr = null;
            const prevAllowIn = state.allowIn;
            state.allowIn = false;
            try {
                lhsExpr = p.parseTernary();
            } catch {
                state.pos = savedPos;
                state.nextDestrId = savedDestrId;
                lhsExpr = null;
            } finally {
                state.allowIn = prevAllowIn;
            }
            if (
                lhsExpr !== null &&
                check(TokenType.IDENT) &&
                (peek().value === "of" || peek().value === "in")
            ) {
                const isForIn = advance().value === "in";
                const iterable = wrapForInIterable(parseExpression(), isForIn);
                expect(
                    TokenType.RPAREN,
                    `Expected ')' after 'for...${isForIn ? "in" : "of"}' clause`,
                );
                const rawBody = parseStatement();
                const tmpName = `__forof_${state.nextDestrId++}`;
                const tmpIdent = {
                    type: "Identifier",
                    name: tmpName,
                    line: lhsExpr.line,
                    col: lhsExpr.col,
                };
                let assignExpr;
                if (lhsExpr.type === "Identifier") {
                    assignExpr = {
                        type: "AssignExpr",
                        operator: "=",
                        name: lhsExpr.name,
                        value: tmpIdent,
                        line: lhsExpr.line,
                        col: lhsExpr.col,
                    };
                } else if (lhsExpr.type === "MemberExpr") {
                    assignExpr = {
                        type: "MemberAssignExpr",
                        operator: "=",
                        object: lhsExpr.object,
                        property: lhsExpr.property,
                        value: tmpIdent,
                        line: lhsExpr.line,
                        col: lhsExpr.col,
                    };
                } else if (lhsExpr.type === "IndexExpr") {
                    assignExpr = {
                        type: "IndexAssignExpr",
                        operator: "=",
                        object: lhsExpr.object,
                        index: lhsExpr.index,
                        value: tmpIdent,
                        line: lhsExpr.line,
                        col: lhsExpr.col,
                    };
                } else {
                    const target = p.toAssignmentTarget(lhsExpr);
                    if (!target || target.type === "DefaultTarget") {
                        throw new ParseError(
                            "Invalid left-hand side in for-loop",
                            lhsExpr.line,
                            lhsExpr.col,
                        );
                    }
                    assignExpr = {
                        type: "DestructureAssignExpr",
                        pattern: target,
                        value: tmpIdent,
                        line: lhsExpr.line,
                        col: lhsExpr.col,
                    };
                }
                const assignStmt = {
                    type: "ExprStmt",
                    expression: assignExpr,
                    line: lhsExpr.line,
                    col: lhsExpr.col,
                };
                const body =
                    rawBody.type === "BlockStmt"
                        ? { ...rawBody, body: [assignStmt, ...rawBody.body] }
                        : {
                              type: "BlockStmt",
                              body: [assignStmt, rawBody],
                              line: rawBody.line,
                              col: rawBody.col,
                          };
                return {
                    type: "ForOfStmt",
                    kind: "const",
                    name: tmpName,
                    iterable,
                    body,
                    line: forTok.line,
                    col: forTok.col,
                };
            }
            state.pos = savedPos;
            state.nextDestrId = savedDestrId;
        }

        // Init clause
        let init = null;
        if (!check(TokenType.SEMICOLON)) {
            if (
                check(TokenType.VAR) ||
                check(TokenType.LET) ||
                check(TokenType.CONST)
            ) {
                init = parseVarDecl(false);
            } else {
                init = parseExpression();
            }
        }
        expect(TokenType.SEMICOLON, "Expected ';' after 'for' initializer");

        // Condition clause
        let test = null;
        if (!check(TokenType.SEMICOLON)) {
            test = parseExpression();
        }
        expect(TokenType.SEMICOLON, "Expected ';' after 'for' condition");

        // Update clause
        let update = null;
        if (!check(TokenType.RPAREN)) {
            update = parseExpression();
        }
        expect(TokenType.RPAREN, "Expected ')' after 'for' clauses");

        const body = parseStatement();

        return {
            type: "ForStmt",
            init,
            test,
            update,
            body,
            line: forTok.line,
            col: forTok.col,
        };
    }

    function parseReturnStmt() {
        const retTok = expect(TokenType.RETURN, "Expected 'return'");
        let argument = null;

        // Respect basic ASI: if next token is ';', '}', EOF, or on a new line, return nothing
        const next = peek();
        if (
            !check(TokenType.SEMICOLON) &&
            !check(TokenType.RBRACE) &&
            !isAtEnd() &&
            next.line === retTok.line
        ) {
            argument = parseExpression();
        }

        consumeOptionalSemicolon();

        return {
            type: "ReturnStmt",
            argument,
            line: retTok.line,
            col: retTok.col,
        };
    }

    function parseDoWhileStmt() {
        const doTok = expect(TokenType.DO, "Expected 'do'");
        const body = parseStatement();
        expect(TokenType.WHILE, "Expected 'while' after 'do' body");
        expect(TokenType.LPAREN, "Expected '(' after 'while'");
        const test = parseExpression();
        expect(TokenType.RPAREN, "Expected ')' after 'do...while' condition");
        match(TokenType.SEMICOLON);

        return {
            type: "DoWhileStmt",
            body,
            test,
            line: doTok.line,
            col: doTok.col,
        };
    }

    function parseSwitchStmt() {
        const swTok = expect(TokenType.SWITCH, "Expected 'switch'");
        expect(TokenType.LPAREN, "Expected '(' after 'switch'");
        const discriminant = parseExpression();
        expect(TokenType.RPAREN, "Expected ')' after 'switch' expression");
        expect(TokenType.LBRACE, "Expected '{' before 'switch' body");

        const cases = [];
        let hasDefault = false;

        while (!check(TokenType.RBRACE) && !isAtEnd()) {
            let test = null;
            let clauseTok;

            if (match(TokenType.CASE)) {
                clauseTok = previous();
                test = parseExpression();
                expect(TokenType.COLON, "Expected ':' after 'case' expression");
            } else if (match(TokenType.DEFAULT)) {
                clauseTok = previous();
                if (hasDefault) {
                    throw new ParseError(
                        "More than one 'default' clause in 'switch' statement",
                        clauseTok.line,
                        clauseTok.col,
                    );
                }
                hasDefault = true;
                expect(TokenType.COLON, "Expected ':' after 'default'");
            } else {
                const bad = peek();
                throw new ParseError(
                    "Expected 'case' or 'default' in 'switch' body",
                    bad.line,
                    bad.col,
                );
            }

            const consequent = [];
            while (
                !check(TokenType.CASE) &&
                !check(TokenType.DEFAULT) &&
                !check(TokenType.RBRACE) &&
                !isAtEnd()
            ) {
                consequent.push(parseStatement());
            }

            cases.push({
                test,
                consequent,
                line: clauseTok.line,
                col: clauseTok.col,
            });
        }

        expect(TokenType.RBRACE, "Expected '}' after 'switch' body");

        return {
            type: "SwitchStmt",
            discriminant,
            cases,
            line: swTok.line,
            col: swTok.col,
        };
    }

    function parseBreakStmt() {
        const tok = expect(TokenType.BREAK, "Expected 'break'");
        let label = null;
        if (p.isIdentLike() && peek().line === tok.line) {
            label = advance().value;
        }
        consumeOptionalSemicolon();
        return { type: "BreakStmt", label, line: tok.line, col: tok.col };
    }

    function parseContinueStmt() {
        const tok = expect(TokenType.CONTINUE, "Expected 'continue'");
        let label = null;
        if (p.isIdentLike() && peek().line === tok.line) {
            label = advance().value;
        }
        consumeOptionalSemicolon();
        return { type: "ContinueStmt", label, line: tok.line, col: tok.col };
    }

    function parseThrowStmt() {
        const tok = expect(TokenType.THROW, "Expected 'throw'");
        if (peek().line !== tok.line) {
            throw new ParseError(
                "Illegal newline after 'throw'",
                tok.line,
                tok.col,
            );
        }
        const argument = parseExpression();
        consumeOptionalSemicolon();
        return {
            type: "ThrowStmt",
            argument,
            line: tok.line,
            col: tok.col,
        };
    }

    function parseTryStmt() {
        const tryTok = expect(TokenType.TRY, "Expected 'try'");
        const block = parseBlockStmt();

        let catchParam = null;
        let handler = null;
        if (match(TokenType.CATCH)) {
            const catchPrelude = [];
            if (match(TokenType.LPAREN)) {
                const pat = parseBindingPattern();
                expect(TokenType.RPAREN, "Expected ')' after catch parameter");
                if (pat.type === "IdentPattern") {
                    catchParam = pat.name;
                } else {
                    catchParam = `__catch_${state.nextDestrId++}`;
                    desugarBinding(
                        pat,
                        {
                            type: "Identifier",
                            name: catchParam,
                            line: pat.line,
                            col: pat.col,
                        },
                        "const",
                        catchPrelude,
                    );
                }
            }
            handler = prependPrelude(parseBlockStmt(), catchPrelude);
        }

        let finalizer = null;
        if (match(TokenType.FINALLY)) {
            finalizer = parseBlockStmt();
        }

        if (handler === null && finalizer === null) {
            throw new ParseError(
                "Missing 'catch' or 'finally' after 'try'",
                tryTok.line,
                tryTok.col,
            );
        }

        return {
            type: "TryStmt",
            block,
            catchParam,
            handler,
            finalizer,
            line: tryTok.line,
            col: tryTok.col,
        };
    }

    function parseExprStmt() {
        const expr = parseExpression();
        consumeOptionalSemicolon();
        return {
            type: "ExprStmt",
            expression: expr,
            line: expr.line,
            col: expr.col,
        };
    }

    return {
        parseStatement,
        parseClassDecl,
        parseFunctionDecl,
        parseVarDecl,
        parseBlockStmt,
    };
}
