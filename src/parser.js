import { TokenType } from "./lexer.js";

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
    let pos = 0;
    let nextDestrId = 0;

    function peek(offset = 0) {
        const idx = pos + offset;
        return idx < tokens.length ? tokens[idx] : tokens[tokens.length - 1];
    }

    function previous() {
        return tokens[pos - 1];
    }

    function isAtEnd() {
        return peek().type === TokenType.EOF;
    }

    function check(type) {
        return !isAtEnd() && peek().type === type;
    }

    function advance() {
        if (!isAtEnd()) pos++;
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

    // ==================== Statements ====================

    function parseStatement() {
        if (match(TokenType.SEMICOLON)) {
            const tok = previous();
            return { type: "EmptyStmt", line: tok.line, col: tok.col };
        }
        if (check(TokenType.IMPORT)) return parseImportDecl();
        if (check(TokenType.EXPORT)) return parseExportDecl();
        if (check(TokenType.CLASS)) return parseClassDecl();
        if (check(TokenType.ASYNC) && peek(1).type === TokenType.FUNCTION) return parseFunctionDecl(true);
        if (check(TokenType.FUNCTION)) return parseFunctionDecl(false);
        if (check(TokenType.VAR) || check(TokenType.LET) || check(TokenType.CONST)) return parseVarDecl(true);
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
        if (check(TokenType.IDENT) && peek(1).type === TokenType.COLON) {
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

    function parseBindingPattern() {
        const tok = peek();
        if (check(TokenType.IDENT)) {
            advance();
            return { type: "IdentPattern", name: tok.value, line: tok.line, col: tok.col };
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
                    elements.push({ type: "RestPattern", argument, line: restTok.line, col: restTok.col });
                    match(TokenType.COMMA);
                    break;
                }
                let pat = parseBindingPattern();
                let defaultValue = null;
                if (match(TokenType.ASSIGN)) {
                    defaultValue = parseAssignment();
                }
                elements.push({ pattern: pat, defaultValue, line: pat.line, col: pat.col });
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACKET, "Expected ']' after array destructuring pattern");
            return { type: "ArrayPattern", elements, line: tok.line, col: tok.col };
        }
        if (match(TokenType.LBRACE)) {
            const properties = [];
            while (!check(TokenType.RBRACE) && !isAtEnd()) {
                const keyTok = peek();
                if (!check(TokenType.IDENT) && !check(TokenType.STRING) && !check(TokenType.NUMBER)) {
                    throw new ParseError("Expected property name in object destructuring", keyTok.line, keyTok.col);
                }
                advance();
                const key = String(keyTok.value);
                let valuePattern;
                if (match(TokenType.COLON)) {
                    valuePattern = parseBindingPattern();
                } else if (keyTok.type === TokenType.IDENT) {
                    valuePattern = { type: "IdentPattern", name: key, line: keyTok.line, col: keyTok.col };
                } else {
                    const bad = peek();
                    throw new ParseError("Expected ':' after property name in destructuring", bad.line, bad.col);
                }
                let defaultValue = null;
                if (match(TokenType.ASSIGN)) {
                    defaultValue = parseAssignment();
                }
                properties.push({ key, value: valuePattern, defaultValue, line: keyTok.line, col: keyTok.col });
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACE, "Expected '}' after object destructuring pattern");
            return { type: "ObjectPattern", properties, line: tok.line, col: tok.col };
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
                tmpName = `__destr_${nextDestrId++}`;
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
                const tmpIdent = { type: "Identifier", name: tmpName, line: elem.line, col: elem.col };
                if (elem.type === "RestPattern") {
                    const sliceExpr = {
                        type: "CallExpr",
                        callee: { type: "MemberExpr", object: tmpIdent, property: "slice", line: elem.line, col: elem.col },
                        args: [{ type: "NumberLiteral", value: i, line: elem.line, col: elem.col }],
                        line: elem.line,
                        col: elem.col,
                    };
                    desugarBinding(elem.argument, sliceExpr, kind, outStmts);
                } else {
                    const idxExpr = {
                        type: "IndexExpr",
                        object: tmpIdent,
                        index: { type: "NumberLiteral", value: i, line: elem.line, col: elem.col },
                        line: elem.line,
                        col: elem.col,
                    };
                    let rhsExpr = idxExpr;
                    if (elem.defaultValue !== null) {
                        const defTmp = `__def_${nextDestrId++}`;
                        outStmts.push({
                            type: "VarDecl",
                            kind: "const",
                            name: defTmp,
                            init: idxExpr,
                            line: elem.line,
                            col: elem.col,
                        });
                        const defIdent = { type: "Identifier", name: defTmp, line: elem.line, col: elem.col };
                        rhsExpr = {
                            type: "TernaryExpr",
                            test: {
                                type: "BinaryExpr",
                                operator: "===",
                                left: defIdent,
                                right: { type: "Identifier", name: "undefined", line: elem.line, col: elem.col },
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
                tmpName = `__destr_${nextDestrId++}`;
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
                    object: { type: "Identifier", name: tmpName, line: prop.line, col: prop.col },
                    property: prop.key,
                    line: prop.line,
                    col: prop.col,
                };
                let rhsExpr = memberExpr;
                if (prop.defaultValue !== null) {
                    const defTmp = `__def_${nextDestrId++}`;
                    outStmts.push({
                        type: "VarDecl",
                        kind: "const",
                        name: defTmp,
                        init: memberExpr,
                        line: prop.line,
                        col: prop.col,
                    });
                    const defIdent = { type: "Identifier", name: defTmp, line: prop.line, col: prop.col };
                    rhsExpr = {
                        type: "TernaryExpr",
                        test: {
                            type: "BinaryExpr",
                            operator: "===",
                            left: defIdent,
                            right: { type: "Identifier", name: "undefined", line: prop.line, col: prop.col },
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
                        const tmpName = `__param_${nextDestrId++}`;
                        restParam = tmpName;
                        desugarBinding(
                            pat,
                            { type: "Identifier", name: tmpName, line: pat.line, col: pat.col },
                            "const",
                            prelude
                        );
                    }
                    break;
                }
                const pat = parseBindingPattern();
                const defVal = match(TokenType.ASSIGN) ? parseAssignment() : null;
                if (pat.type === "IdentPattern") {
                    params.push(pat.name);
                    paramDefaults.push(defVal);
                } else {
                    const tmpName = `__param_${nextDestrId++}`;
                    params.push(tmpName);
                    paramDefaults.push(defVal);
                    desugarBinding(
                        pat,
                        { type: "Identifier", name: tmpName, line: pat.line, col: pat.col },
                        "const",
                        prelude
                    );
                }
            } while (match(TokenType.COMMA));
        }

        expect(TokenType.RPAREN, "Expected ')' after parameters");
        return { params, paramDefaults, restParam, prelude };
    }

    function expectContextual(keyword, message) {
        if (check(TokenType.IDENT) && peek().value === keyword) {
            return advance();
        }
        const tok = peek();
        throw new ParseError(message, tok.line, tok.col);
    }

    function matchContextual(keyword) {
        if (check(TokenType.IDENT) && peek().value === keyword) {
            advance();
            return true;
        }
        return false;
    }

    function expectExportName(message) {
        const tok = peek();
        if (
            tok.type === TokenType.IDENT ||
            tok.type === TokenType.STRING ||
            (tok.type !== TokenType.EOF &&
                tok.type !== TokenType.NUMBER &&
                /^[a-zA-Z_$]/.test(String(tok.value)))
        ) {
            return { ...advance(), value: String(tok.value) };
        }
        throw new ParseError(message, tok.line, tok.col);
    }

    function parseNamedImportList(namedImports) {
        expect(TokenType.LBRACE, "Expected '{' in import statement");
        while (!check(TokenType.RBRACE) && !isAtEnd()) {
            const importedTok = expectExportName("Expected imported identifier");
            let local = importedTok.value;
            if (matchContextual("as")) {
                local = expect(TokenType.IDENT, "Expected local alias after 'as'").value;
            }
            namedImports.push({ imported: importedTok.value, local, line: importedTok.line, col: importedTok.col });
            if (!match(TokenType.COMMA)) break;
        }
        expect(TokenType.RBRACE, "Expected '}' after named imports");
    }

    function parseImportDecl() {
        const impTok = expect(TokenType.IMPORT, "Expected 'import'");

        // Side-effect import: import "./init.js";
        if (check(TokenType.STRING)) {
            const srcTok = advance();
            consumeOptionalSemicolon();
            return {
                type: "ImportDecl",
                defaultImport: null,
                namespaceImport: null,
                namedImports: [],
                source: srcTok.value,
                line: impTok.line,
                col: impTok.col,
            };
        }

        let defaultImport = null;
        let namespaceImport = null;
        const namedImports = [];

        if (match(TokenType.STAR)) {
            expectContextual("as", "Expected 'as' after '*' in import statement");
            namespaceImport = expect(TokenType.IDENT, "Expected namespace identifier after 'as'").value;
        } else if (check(TokenType.IDENT)) {
            defaultImport = advance().value;
            if (match(TokenType.COMMA)) {
                if (match(TokenType.STAR)) {
                    expectContextual("as", "Expected 'as' after '*' in import statement");
                    namespaceImport = expect(TokenType.IDENT, "Expected namespace identifier after 'as'").value;
                } else {
                    parseNamedImportList(namedImports);
                }
            }
        } else if (check(TokenType.LBRACE)) {
            parseNamedImportList(namedImports);
        } else {
            const bad = peek();
            throw new ParseError("Expected import specifier", bad.line, bad.col);
        }

        expectContextual("from", "Expected 'from' in import statement");
        const srcTok = expect(TokenType.STRING, "Expected module path string after 'from'");
        consumeOptionalSemicolon();

        return {
            type: "ImportDecl",
            defaultImport,
            namespaceImport,
            namedImports,
            source: srcTok.value,
            line: impTok.line,
            col: impTok.col,
        };
    }

    function parseExportDecl() {
        const expTok = expect(TokenType.EXPORT, "Expected 'export'");

        // export default ...
        if (match(TokenType.DEFAULT)) {
            if (check(TokenType.ASYNC) && peek(1).type === TokenType.FUNCTION) {
                const asyncTok = advance();
                advance(); // "function"
                let name = null;
                if (check(TokenType.IDENT)) {
                    name = advance().value;
                }
                const { params, paramDefaults, restParam, prelude } = parseParamList();
                const body = prependPrelude(parseBlockStmt(), prelude);
                return {
                    type: "ExportDecl",
                    isDefault: true,
                    declaration: {
                        type: "FunctionDecl",
                        name,
                        params,
                        paramDefaults,
                        restParam,
                        body,
                        isAsync: true,
                        line: asyncTok.line,
                        col: asyncTok.col,
                    },
                    specifiers: null,
                    line: expTok.line,
                    col: expTok.col,
                };
            }
            if (check(TokenType.FUNCTION)) {
                const fnTok = advance();
                let name = null;
                if (check(TokenType.IDENT)) {
                    name = advance().value;
                }
                const { params, paramDefaults, restParam, prelude } = parseParamList();
                const body = prependPrelude(parseBlockStmt(), prelude);
                return {
                    type: "ExportDecl",
                    isDefault: true,
                    declaration: {
                        type: "FunctionDecl",
                        name,
                        params,
                        paramDefaults,
                        restParam,
                        body,
                        line: fnTok.line,
                        col: fnTok.col,
                    },
                    specifiers: null,
                    line: expTok.line,
                    col: expTok.col,
                };
            }
            if (check(TokenType.CLASS)) {
                const clsNode = parseClassDecl(false, true);
                return {
                    type: "ExportDecl",
                    isDefault: true,
                    declaration: clsNode,
                    specifiers: null,
                    line: expTok.line,
                    col: expTok.col,
                };
            }
            const expr = parseExpression();
            consumeOptionalSemicolon();
            return {
                type: "ExportDecl",
                isDefault: true,
                declaration: expr,
                specifiers: null,
                line: expTok.line,
                col: expTok.col,
            };
        }

        // export * from "./mod.js";  /  export * as ns from "./mod.js";
        if (match(TokenType.STAR)) {
            let exportAllAs = null;
            if (matchContextual("as")) {
                exportAllAs = expectExportName("Expected namespace name after 'as'").value;
            }
            expectContextual("from", "Expected 'from' in export statement");
            const srcTok = expect(TokenType.STRING, "Expected module path string after 'from'");
            consumeOptionalSemicolon();
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: null,
                specifiers: null,
                exportAll: true,
                exportAllAs,
                source: srcTok.value,
                line: expTok.line,
                col: expTok.col,
            };
        }

        // export { a, b as c } [from "./mod.js"];
        if (match(TokenType.LBRACE)) {
            const specifiers = [];
            while (!check(TokenType.RBRACE) && !isAtEnd()) {
                const localTok = expectExportName("Expected exported identifier");
                let exported = localTok.value;
                if (matchContextual("as")) {
                    exported = expectExportName("Expected export alias after 'as'").value;
                }
                specifiers.push({ local: localTok.value, exported, line: localTok.line, col: localTok.col });
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACE, "Expected '}' after export list");
            let source = null;
            if (matchContextual("from")) {
                source = expect(TokenType.STRING, "Expected module path string after 'from'").value;
            }
            consumeOptionalSemicolon();
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: null,
                specifiers,
                source,
                line: expTok.line,
                col: expTok.col,
            };
        }

        // export var/const/let/function/class
        if (check(TokenType.VAR) || check(TokenType.LET) || check(TokenType.CONST)) {
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: parseVarDecl(true),
                specifiers: null,
                line: expTok.line,
                col: expTok.col,
            };
        }
        if (check(TokenType.ASYNC) && peek(1).type === TokenType.FUNCTION) {
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: parseFunctionDecl(true),
                specifiers: null,
                line: expTok.line,
                col: expTok.col,
            };
        }
        if (check(TokenType.FUNCTION)) {
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: parseFunctionDecl(false),
                specifiers: null,
                line: expTok.line,
                col: expTok.col,
            };
        }
        if (check(TokenType.CLASS)) {
            return {
                type: "ExportDecl",
                isDefault: false,
                declaration: parseClassDecl(),
                specifiers: null,
                line: expTok.line,
                col: expTok.col,
            };
        }

        const bad = peek();
        throw new ParseError("Expected declaration, '{', or 'default' after 'export'", bad.line, bad.col);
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
            if (check(TokenType.IDENT)) {
                className = advance().value;
            }
        } else {
            className = expect(TokenType.IDENT, "Expected class name").value;
        }

        let superClass = null;
        if (match(TokenType.EXTENDS)) {
            superClass = expect(TokenType.IDENT, "Expected superclass name after 'extends'").value;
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
            if (check(TokenType.IDENT) && peek().value === "static" && peek(1).type === TokenType.LBRACE) {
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
            let isPrivate = false;

            if (match(TokenType.LBRACKET)) {
                computedKey = parseAssignment();
                expect(TokenType.RBRACKET, "Expected ']' after computed property name");
                if (computedKey.type === "StringLiteral" || computedKey.type === "NumberLiteral") {
                    memberName = String(computedKey.value);
                    computedKey = null;
                } else {
                    memberName = `__computed_${nextDestrId++}`;
                }
            } else if (isClassPropertyNameStart(mTok)) {
                advance();
                memberName = String(mTok.value);
                isPrivate = mTok.type === TokenType.HASH_IDENT;
            } else {
                throw new ParseError("Expected member name in class body", mTok.line, mTok.col);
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

            const { params, paramDefaults, restParam, prelude } = parseParamList();
            const body = prependPrelude(parseBlockStmt(), prelude);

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
            } else if (memberName === "constructor" && computedKey === null) {
                if (constructorMethod !== null) {
                    throw new ParseError("A class may only have one constructor", mTok.line, mTok.col);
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
        const startTok = isAsync ? expect(TokenType.ASYNC, "Expected 'async'") : peek();
        const fnTok = expect(TokenType.FUNCTION, "Expected 'function'");
        const nameTok = expect(TokenType.IDENT, "Expected function name");
        const { params, paramDefaults, restParam, prelude } = parseParamList();
        const body = prependPrelude(parseBlockStmt(), prelude);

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
                throw new ParseError("Missing initializer in 'const' declaration", pat.line, pat.col);
            } else if (pat.type !== "IdentPattern") {
                throw new ParseError("Missing initializer in destructuring declaration", pat.line, pat.col);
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

        // Check for: for (var/let/const <pattern> of iterable)
        if (
            (check(TokenType.VAR) || check(TokenType.LET) || check(TokenType.CONST)) &&
            (peek(1).type === TokenType.IDENT || peek(1).type === TokenType.LBRACKET || peek(1).type === TokenType.LBRACE)
        ) {
            const savedPos = pos;
            const savedDestrId = nextDestrId;
            const kindTok = advance();
            let pat = null;
            try {
                pat = parseBindingPattern();
            } catch {
                pos = savedPos;
                nextDestrId = savedDestrId;
                pat = null;
            }
            if (pat !== null && check(TokenType.IDENT) && peek().value === "of") {
                advance(); // "of"
                const iterable = parseExpression();
                expect(TokenType.RPAREN, "Expected ')' after 'for...of' clause");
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
                const tmpName = `__forof_${nextDestrId++}`;
                const prelude = [];
                desugarBinding(
                    pat,
                    { type: "Identifier", name: tmpName, line: pat.line, col: pat.col },
                    kindTok.value,
                    prelude
                );
                const body = rawBody.type === "BlockStmt"
                    ? { ...rawBody, body: [...prelude, ...rawBody.body] }
                    : { type: "BlockStmt", body: [...prelude, rawBody], line: rawBody.line, col: rawBody.col };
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
            pos = savedPos;
            nextDestrId = savedDestrId;
        }

        // Init clause
        let init = null;
        if (!check(TokenType.SEMICOLON)) {
            if (check(TokenType.VAR) || check(TokenType.LET) || check(TokenType.CONST)) {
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
        consumeOptionalSemicolon();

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
                    throw new ParseError("More than one 'default' clause in 'switch' statement", clauseTok.line, clauseTok.col);
                }
                hasDefault = true;
                expect(TokenType.COLON, "Expected ':' after 'default'");
            } else {
                const bad = peek();
                throw new ParseError("Expected 'case' or 'default' in 'switch' body", bad.line, bad.col);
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
        if (check(TokenType.IDENT) && peek().line === tok.line) {
            label = advance().value;
        }
        consumeOptionalSemicolon();
        return { type: "BreakStmt", label, line: tok.line, col: tok.col };
    }

    function parseContinueStmt() {
        const tok = expect(TokenType.CONTINUE, "Expected 'continue'");
        let label = null;
        if (check(TokenType.IDENT) && peek().line === tok.line) {
            label = advance().value;
        }
        consumeOptionalSemicolon();
        return { type: "ContinueStmt", label, line: tok.line, col: tok.col };
    }

    function parseThrowStmt() {
        const tok = expect(TokenType.THROW, "Expected 'throw'");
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
                    catchParam = `__catch_${nextDestrId++}`;
                    desugarBinding(
                        pat,
                        { type: "Identifier", name: catchParam, line: pat.line, col: pat.col },
                        "const",
                        catchPrelude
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
            throw new ParseError("Missing 'catch' or 'finally' after 'try'", tryTok.line, tryTok.col);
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

    // ==================== Expressions ====================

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
        const savedPos = pos;
        let isAsync = false;
        let startTok = peek();

        if (check(TokenType.ASYNC)) {
            if (
                (peek(1).type === TokenType.IDENT && peek(2).type === TokenType.ARROW && peek(1).line === startTok.line) ||
                (peek(1).type === TokenType.LPAREN && peek(1).line === startTok.line)
            ) {
                isAsync = true;
                startTok = advance();
            }
        }

        // Case 1: single identifier parameter: [async] x => ...
        if (check(TokenType.IDENT) && peek(1).type === TokenType.ARROW && peek(1).line === peek().line) {
            const paramTok = advance();
            const arrowTok = advance();
            const body = parseArrowBody(arrowTok);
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
            pos = savedPos;
            return null;
        }

        if (!isAsync) startTok = peek();
        advance(); // "("
        const params = [];
        const paramDefaults = [];
        const prelude = [];
        let restParam = null;
        let arrowTok = null;
        const savedDestrId = nextDestrId;

        try {
            if (!check(TokenType.RPAREN)) {
                do {
                    if (check(TokenType.RPAREN)) break;
                    if (match(TokenType.DOT_DOT_DOT)) {
                        const pat = parseBindingPattern();
                        if (pat.type === "IdentPattern") {
                            restParam = pat.name;
                        } else {
                            const tmpName = `__param_${nextDestrId++}`;
                            restParam = tmpName;
                            desugarBinding(
                                pat,
                                { type: "Identifier", name: tmpName, line: pat.line, col: pat.col },
                                "const",
                                prelude
                            );
                        }
                        break;
                    }
                    const pat = parseBindingPattern();
                    const defVal = match(TokenType.ASSIGN) ? parseAssignment() : null;
                    if (pat.type === "IdentPattern") {
                        params.push(pat.name);
                        paramDefaults.push(defVal);
                    } else {
                        const tmpName = `__param_${nextDestrId++}`;
                        params.push(tmpName);
                        paramDefaults.push(defVal);
                        desugarBinding(
                            pat,
                            { type: "Identifier", name: tmpName, line: pat.line, col: pat.col },
                            "const",
                            prelude
                        );
                    }
                } while (match(TokenType.COMMA));
            }

            if (!check(TokenType.RPAREN)) {
                pos = savedPos;
                nextDestrId = savedDestrId;
                return null;
            }
            const closeTok = advance(); // ")"

            if (!check(TokenType.ARROW) || peek().line !== closeTok.line) {
                pos = savedPos;
                nextDestrId = savedDestrId;
                return null;
            }
            arrowTok = advance(); // "=>"
        } catch {
            pos = savedPos;
            nextDestrId = savedDestrId;
            return null;
        }

        // Committed to arrow function: errors inside body should propagate
        const body = prependPrelude(parseArrowBody(arrowTok), prelude);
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
            return { type: "IdentTarget", name: node.name, line: node.line, col: node.col };
        }
        if (node.type === "MemberExpr") {
            return { type: "MemberTarget", object: node.object, property: node.property, line: node.line, col: node.col };
        }
        if (node.type === "IndexExpr") {
            return { type: "IndexTarget", object: node.object, index: node.index, line: node.line, col: node.col };
        }
        if (node.type === "AssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: { type: "IdentTarget", name: node.name, line: node.line, col: node.col },
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "MemberAssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: { type: "MemberTarget", object: node.object, property: node.property, line: node.line, col: node.col },
                defaultValue: node.value,
                line: node.line,
                col: node.col,
            };
        }
        if (node.type === "IndexAssignExpr" && node.operator === "=") {
            return {
                type: "DefaultTarget",
                target: { type: "IndexTarget", object: node.object, index: node.index, line: node.line, col: node.col },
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
                        throw new ParseError("Rest element must be last element", el.line, el.col);
                    }
                    const argTarget = toAssignmentTarget(el.argument);
                    if (argTarget.type === "DefaultTarget") {
                        throw new ParseError("Rest element may not have a default initializer", el.line, el.col);
                    }
                    elements.push({ type: "RestTarget", target: argTarget, line: el.line, col: el.col });
                    continue;
                }
                elements.push(toAssignmentTarget(el));
            }
            return { type: "ArrayAssignPattern", elements, line: node.line, col: node.col };
        }
        if (node.type === "ObjectLiteral") {
            const properties = [];
            for (const prop of node.properties) {
                if (prop.spread || prop.kind !== "init" || prop.computedKey) {
                    throw new ParseError("Invalid assignment target", prop.line, prop.col);
                }
                properties.push({
                    key: prop.key,
                    target: toAssignmentTarget(prop.value),
                    line: prop.line,
                    col: prop.col,
                });
            }
            return { type: "ObjectAssignPattern", properties, line: node.line, col: node.col };
        }
        throw new ParseError("Invalid assignment target", node.line, node.col);
    }

    function parseAssignment() {
        const arrow = tryParseArrowFunction();
        if (arrow) return arrow;

        const expr = parseTernary();

        if (match(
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
            TokenType.OR_ASSIGN
        )) {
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
            if (assignTok.type === TokenType.ASSIGN && (expr.type === "ArrayLiteral" || expr.type === "ObjectLiteral")) {
                const pattern = toAssignmentTarget(expr);
                return {
                    type: "DestructureAssignExpr",
                    pattern,
                    value,
                    line: expr.line,
                    col: expr.col,
                };
            }
            throw new ParseError("Invalid assignment target", assignTok.line, assignTok.col);
        }

        if (expr.type === "ObjectLiteral" && expr.hasCoverInit) {
            throw new ParseError("Invalid shorthand property initializer", expr.line, expr.col);
        }

        return expr;
    }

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
            left = { type: "BinaryExpr", operator: op.value, left, right, line: op.line, col: op.col };
        }
        return left;
    }

    function parseBitwiseXor() {
        let left = parseBitwiseAnd();
        while (match(TokenType.BIT_XOR)) {
            const op = previous();
            const right = parseBitwiseAnd();
            left = { type: "BinaryExpr", operator: op.value, left, right, line: op.line, col: op.col };
        }
        return left;
    }

    function parseBitwiseAnd() {
        let left = parseEquality();
        while (match(TokenType.BIT_AND)) {
            const op = previous();
            const right = parseEquality();
            left = { type: "BinaryExpr", operator: op.value, left, right, line: op.line, col: op.col };
        }
        return left;
    }

    function parseEquality() {
        let left = parseComparison();
        while (match(TokenType.EQ, TokenType.STRICT_EQ, TokenType.NEQ, TokenType.STRICT_NEQ)) {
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
        while (match(TokenType.LT, TokenType.LTE, TokenType.GT, TokenType.GTE, TokenType.INSTANCEOF)) {
            const op = previous();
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
        while (match(TokenType.LSHIFT, TokenType.RSHIFT, TokenType.UNSIGNED_RSHIFT)) {
            const op = previous();
            const right = parseAdditive();
            left = { type: "BinaryExpr", operator: op.value, left, right, line: op.line, col: op.col };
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
        const left = parseUnary();
        if (match(TokenType.STAR_STAR)) {
            const op = previous();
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
            throw new ParseError("Invalid left-hand side expression in prefix operation", op.line, op.col);
        }

        if (match(TokenType.AWAIT)) {
            const op = previous();
            const argument = parseUnary();
            return {
                type: "AwaitExpr",
                argument,
                line: op.line,
                col: op.col,
            };
        }

        if (match(TokenType.TYPEOF, TokenType.VOID)) {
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

        if (match(TokenType.BANG, TokenType.MINUS, TokenType.PLUS, TokenType.BIT_NOT)) {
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
            throw new ParseError(`Expected property name after '${afterTokLabel}'`, nextTok.line, nextTok.col);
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
                    optionalSteps.push({ kind: "call", optional: true, args, line: qTok.line, col: qTok.col });
                } else if (match(TokenType.LBRACKET)) {
                    const index = parseExpression();
                    expect(TokenType.RBRACKET, "Expected ']' after index expression");
                    optionalSteps.push({ kind: "index", optional: true, index, line: qTok.line, col: qTok.col });
                } else {
                    const prop = readMemberPropertyName("?.");
                    optionalSteps.push({ kind: "member", optional: true, property: String(prop.value), line: qTok.line, col: qTok.col });
                }
            } else if (match(TokenType.LPAREN)) {
                const args = [];
                if (!check(TokenType.RPAREN)) {
                    do {
                        if (check(TokenType.RPAREN)) break;
                        args.push(parseAssignment());
                    } while (match(TokenType.COMMA));
                }
                expect(TokenType.RPAREN, "Expected ')' after arguments");
                if (optionalSteps !== null) {
                    optionalSteps.push({ kind: "call", optional: false, args, line: expr.line, col: expr.col });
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
                    optionalSteps.push({ kind: "member", optional: false, property: String(prop.value), line: expr.line, col: expr.col });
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
                expect(TokenType.RBRACKET, "Expected ']' after index expression");
                if (optionalSteps !== null) {
                    optionalSteps.push({ kind: "index", optional: false, index, line: expr.line, col: expr.col });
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

        if ((check(TokenType.PLUS_PLUS) || check(TokenType.MINUS_MINUS)) && peek().line === previous().line) {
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
            throw new ParseError("Invalid left-hand side expression in postfix operation", op.line, op.col);
        }

        return expr;
    }

    function parsePrimary() {
        const tok = peek();

        if (match(TokenType.NUMBER)) {
            return { type: "NumberLiteral", value: tok.value, line: tok.line, col: tok.col };
        }

        if (match(TokenType.STRING)) {
            return { type: "StringLiteral", value: tok.value, line: tok.line, col: tok.col };
        }

        if (match(TokenType.TEMPLATE_NO_SUB)) {
            return { type: "StringLiteral", value: tok.value, line: tok.line, col: tok.col };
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
                    throw new ParseError("Unterminated template literal expression", bad.line, bad.col);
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
            return { type: "BooleanLiteral", value: tok.value, line: tok.line, col: tok.col };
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
            let className = null;
            let classExpr = null;
            if (check(TokenType.CLASS)) {
                classExpr = parseClassDecl(true);
            } else if (check(TokenType.LPAREN) && peek(1).type === TokenType.CLASS) {
                advance(); // "("
                classExpr = parseClassDecl(true);
                expect(TokenType.RPAREN, "Expected ')' after class expression");
            } else {
                const classTok = expect(TokenType.IDENT, "Expected class name after 'new'");
                className = classTok.value;
                if (match(TokenType.DOT)) {
                    const propTok = readMemberPropertyName(".");
                    className = `${className}.${propTok.value}`;
                }
            }
            const args = [];
            if (match(TokenType.LPAREN)) {
                if (!check(TokenType.RPAREN)) {
                    do {
                        if (check(TokenType.RPAREN)) break;
                        args.push(parseAssignment());
                    } while (match(TokenType.COMMA));
                }
                expect(TokenType.RPAREN, "Expected ')' after constructor arguments");
            }
            return {
                type: "NewExpr",
                className,
                classExpr,
                args,
                line: tok.line,
                col: tok.col,
            };
        }

        if (match(TokenType.IDENT)) {
            return { type: "Identifier", name: tok.value, line: tok.line, col: tok.col };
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
                    peek(1).type !== TokenType.LPAREN
                ) {
                    propKind = advance().value;
                } else if (
                    check(TokenType.ASYNC) &&
                    peek(1).type !== TokenType.COLON &&
                    peek(1).type !== TokenType.COMMA &&
                    peek(1).type !== TokenType.RBRACE &&
                    peek(1).type !== TokenType.LPAREN
                ) {
                    advance();
                    isAsyncMethod = true;
                }

                let keyTok = peek();
                let key;
                let computedKey = null;
                if (match(TokenType.LBRACKET)) {
                    computedKey = parseAssignment();
                    expect(TokenType.RBRACKET, "Expected ']' after computed property name");
                    if (computedKey.type === "StringLiteral" || computedKey.type === "NumberLiteral") {
                        key = String(computedKey.value);
                        computedKey = null;
                    } else {
                        key = `__computed_${nextDestrId++}`;
                    }
                } else {
                    keyTok = advance();
                    if (keyTok.type === TokenType.IDENT || keyTok.type === TokenType.STRING || keyTok.type === TokenType.NUMBER) {
                        key = String(keyTok.value);
                    } else if (typeof keyTok.value === "string" || typeof keyTok.value === "boolean") {
                        key = String(keyTok.value);
                    } else {
                        throw new ParseError("Expected property name in object literal", keyTok.line, keyTok.col);
                    }
                }

                let value;
                if (check(TokenType.LPAREN)) {
                    // Method / getter / setter shorthand
                    const { params, paramDefaults, restParam, prelude } = parseParamList();
                    const body = prependPrelude(parseBlockStmt(), prelude);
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
                } else if (computedKey === null && keyTok.type === TokenType.IDENT && match(TokenType.ASSIGN)) {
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
                } else if (computedKey === null && keyTok.type === TokenType.IDENT) {
                    // Shorthand property: { x, y }
                    value = { type: "Identifier", name: key, line: keyTok.line, col: keyTok.col };
                } else {
                    const bad = peek();
                    throw new ParseError("Expected ':' after property name", bad.line, bad.col);
                }

                properties.push({ spread: false, kind: propKind, key, computedKey, value, line: keyTok.line, col: keyTok.col });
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
            if (check(TokenType.IDENT)) {
                name = advance().value;
            }
            const { params, paramDefaults, restParam, prelude } = parseParamList();
            const body = prependPrelude(parseBlockStmt(), prelude);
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
            if (check(TokenType.IDENT)) {
                name = advance().value;
            }
            const { params, paramDefaults, restParam, prelude } = parseParamList();
            const body = prependPrelude(parseBlockStmt(), prelude);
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

        throw new ParseError(`Unexpected token '${tok.value ?? tok.type}'`, tok.line, tok.col);
    }

    // ==================== Program ====================

    const body = [];
    while (!isAtEnd()) {
        body.push(parseStatement());
    }

    return {
        type: "Program",
        body,
    };
}