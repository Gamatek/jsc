import { TokenType } from "../lexer.js";

export function createModuleParsers(p) {
    const {
        ParseError,
        peek,
        previous,
        isAtEnd,
        check,
        advance,
        match,
        expect,
        consumeOptionalSemicolon,
    } = p;
    const parseVarDecl = (a) => p.parseVarDecl(a);
    const parseFunctionDecl = (a) => p.parseFunctionDecl(a);
    const parseClassDecl = (a, b) => p.parseClassDecl(a, b);
    const parseAssignment = () => p.parseAssignment();
    const parseExpression = () => p.parseExpression();
    const parseParamList = () => p.parseParamList();
    const parseBlockStmt = () => p.parseBlockStmt();
    const prependPrelude = (a, b) => p.prependPrelude(a, b);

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
                tok.type !== TokenType.TEMPLATE_NO_SUB &&
                tok.type !== TokenType.TEMPLATE_HEAD &&
                /^[a-zA-Z_$]/.test(String(tok.value)))
        ) {
            return { ...advance(), value: String(tok.value) };
        }
        throw new ParseError(message, tok.line, tok.col);
    }

    function parseNamedImportList(namedImports) {
        expect(TokenType.LBRACE, "Expected '{' in import statement");
        while (!check(TokenType.RBRACE) && !isAtEnd()) {
            const importedTok = expectExportName(
                "Expected imported identifier",
            );
            let local = importedTok.value;
            if (matchContextual("as")) {
                local = expect(
                    TokenType.IDENT,
                    "Expected local alias after 'as'",
                ).value;
            }
            namedImports.push({
                imported: importedTok.value,
                local,
                line: importedTok.line,
                col: importedTok.col,
            });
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
            expectContextual(
                "as",
                "Expected 'as' after '*' in import statement",
            );
            namespaceImport = expect(
                TokenType.IDENT,
                "Expected namespace identifier after 'as'",
            ).value;
        } else if (check(TokenType.IDENT)) {
            defaultImport = advance().value;
            if (match(TokenType.COMMA)) {
                if (match(TokenType.STAR)) {
                    expectContextual(
                        "as",
                        "Expected 'as' after '*' in import statement",
                    );
                    namespaceImport = expect(
                        TokenType.IDENT,
                        "Expected namespace identifier after 'as'",
                    ).value;
                } else {
                    parseNamedImportList(namedImports);
                }
            }
        } else if (check(TokenType.LBRACE)) {
            parseNamedImportList(namedImports);
        } else {
            const bad = peek();
            throw new ParseError(
                "Expected import specifier",
                bad.line,
                bad.col,
            );
        }

        expectContextual("from", "Expected 'from' in import statement");
        const srcTok = expect(
            TokenType.STRING,
            "Expected module path string after 'from'",
        );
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
                const { params, paramDefaults, restParam, prelude } =
                    parseParamList();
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
                const { params, paramDefaults, restParam, prelude } =
                    parseParamList();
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
                exportAllAs = expectExportName(
                    "Expected namespace name after 'as'",
                ).value;
            }
            expectContextual("from", "Expected 'from' in export statement");
            const srcTok = expect(
                TokenType.STRING,
                "Expected module path string after 'from'",
            );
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
                const localTok = expectExportName(
                    "Expected exported identifier",
                );
                let exported = localTok.value;
                if (matchContextual("as")) {
                    exported = expectExportName(
                        "Expected export alias after 'as'",
                    ).value;
                }
                specifiers.push({
                    local: localTok.value,
                    exported,
                    line: localTok.line,
                    col: localTok.col,
                });
                if (!match(TokenType.COMMA)) break;
            }
            expect(TokenType.RBRACE, "Expected '}' after export list");
            let source = null;
            if (matchContextual("from")) {
                source = expect(
                    TokenType.STRING,
                    "Expected module path string after 'from'",
                ).value;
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
        if (
            check(TokenType.VAR) ||
            check(TokenType.LET) ||
            check(TokenType.CONST)
        ) {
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
        throw new ParseError(
            "Expected declaration, '{', or 'default' after 'export'",
            bad.line,
            bad.col,
        );
    }

    return {
        parseImportDecl,
        parseExportDecl,
        expectContextual,
        matchContextual,
    };
}
