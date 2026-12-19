export const TokenType = Object.freeze({
    // Literals & Identifiers
    NUMBER: "NUMBER",
    STRING: "STRING",
    IDENT: "IDENT",
    HASH_IDENT: "HASH_IDENT",             // #private
    TEMPLATE_NO_SUB: "TEMPLATE_NO_SUB",   // `plain`
    TEMPLATE_HEAD: "TEMPLATE_HEAD",       // `head ${
    TEMPLATE_MIDDLE: "TEMPLATE_MIDDLE",   // } mid ${
    TEMPLATE_TAIL: "TEMPLATE_TAIL",       // } tail`

    // Keywords
    VAR: "VAR",
    LET: "LET",
    CONST: "CONST",
    FUNCTION: "FUNCTION",
    RETURN: "RETURN",
    IF: "IF",
    ELSE: "ELSE",
    WHILE: "WHILE",
    FOR: "FOR",
    TRUE: "TRUE",
    FALSE: "FALSE",
    DO: "DO",
    SWITCH: "SWITCH",
    CASE: "CASE",
    DEFAULT: "DEFAULT",
    BREAK: "BREAK",
    CONTINUE: "CONTINUE",
    CLASS: "CLASS",
    NEW: "NEW",
    THIS: "THIS",
    EXTENDS: "EXTENDS",
    SUPER: "SUPER",
    TRY: "TRY",
    CATCH: "CATCH",
    FINALLY: "FINALLY",
    THROW: "THROW",
    IMPORT: "IMPORT",
    EXPORT: "EXPORT",
    ASYNC: "ASYNC",
    AWAIT: "AWAIT",
    NULL: "NULL",
    TYPEOF: "TYPEOF",

    // Arithmetic operators
    PLUS: "PLUS",                       // +
    MINUS: "MINUS",                     // -
    STAR: "STAR",                       // *
    SLASH: "SLASH",                     // /
    PERCENT: "PERCENT",                 // %
    STAR_STAR: "STAR_STAR",             // **
    PLUS_PLUS: "PLUS_PLUS",             // ++
    MINUS_MINUS: "MINUS_MINUS",         // --

    // Assignment & Comparison
    ASSIGN: "ASSIGN",                   // =
    PLUS_ASSIGN: "PLUS_ASSIGN",         // +=
    MINUS_ASSIGN: "MINUS_ASSIGN",       // -=
    STAR_ASSIGN: "STAR_ASSIGN",         // *=
    SLASH_ASSIGN: "SLASH_ASSIGN",       // /=
    PERCENT_ASSIGN: "PERCENT_ASSIGN",   // %=
    EQ: "EQ",                           // ==
    STRICT_EQ: "STRICT_EQ",             // ===
    NEQ: "NEQ",                         // !=
    STRICT_NEQ: "STRICT_NEQ",           // !==
    LT: "LT",                           // <
    LTE: "LTE",                         // <=
    GT: "GT",                           // >
    GTE: "GTE",                         // >=

    // Bitwise operators
    BIT_AND: "BIT_AND",                               // &
    BIT_OR: "BIT_OR",                                 // |
    BIT_XOR: "BIT_XOR",                               // ^
    BIT_NOT: "BIT_NOT",                               // ~
    LSHIFT: "LSHIFT",                                 // <<
    RSHIFT: "RSHIFT",                                 // >>
    UNSIGNED_RSHIFT: "UNSIGNED_RSHIFT",               // >>>
    BIT_AND_ASSIGN: "BIT_AND_ASSIGN",                 // &=
    BIT_OR_ASSIGN: "BIT_OR_ASSIGN",                   // |=
    BIT_XOR_ASSIGN: "BIT_XOR_ASSIGN",                 // ^=
    LSHIFT_ASSIGN: "LSHIFT_ASSIGN",                   // <<=
    RSHIFT_ASSIGN: "RSHIFT_ASSIGN",                   // >>=
    UNSIGNED_RSHIFT_ASSIGN: "UNSIGNED_RSHIFT_ASSIGN", // >>>=

    // Logical operators
    AND: "AND",                                     // &&
    OR: "OR",                                       // ||
    BANG: "BANG",                                   // !
    QUESTION_QUESTION: "QUESTION_QUESTION",         // ??
    QUESTION_QUESTION_ASSIGN: "QUESTION_QUESTION_ASSIGN", // ??=

    // Punctuation
    LPAREN: "LPAREN",                   // (
    RPAREN: "RPAREN",                   // )
    LBRACE: "LBRACE",                   // {
    RBRACE: "RBRACE",                   // }
    LBRACKET: "LBRACKET",               // [
    RBRACKET: "RBRACKET",               // ]
    COMMA: "COMMA",                     // ,
    DOT: "DOT",                         // .
    DOT_DOT_DOT: "DOT_DOT_DOT",         // ...
    SEMICOLON: "SEMICOLON",             // ;
    QUESTION: "QUESTION",               // ?
    COLON: "COLON",                     // :
    ARROW: "ARROW",                     // =>

    // End of file
    EOF: "EOF"
});

const KEYWORDS = new Map([
    ["var", TokenType.VAR],
    ["let", TokenType.LET],
    ["const", TokenType.CONST],
    ["function", TokenType.FUNCTION],
    ["return", TokenType.RETURN],
    ["if", TokenType.IF],
    ["else", TokenType.ELSE],
    ["while", TokenType.WHILE],
    ["for", TokenType.FOR],
    ["true", TokenType.TRUE],
    ["false", TokenType.FALSE],
    ["do", TokenType.DO],
    ["switch", TokenType.SWITCH],
    ["case", TokenType.CASE],
    ["default", TokenType.DEFAULT],
    ["break", TokenType.BREAK],
    ["continue", TokenType.CONTINUE],
    ["class", TokenType.CLASS],
    ["new", TokenType.NEW],
    ["this", TokenType.THIS],
    ["extends", TokenType.EXTENDS],
    ["super", TokenType.SUPER],
    ["try", TokenType.TRY],
    ["catch", TokenType.CATCH],
    ["finally", TokenType.FINALLY],
    ["throw", TokenType.THROW],
    ["import", TokenType.IMPORT],
    ["export", TokenType.EXPORT],
    ["async", TokenType.ASYNC],
    ["await", TokenType.AWAIT],
    ["null", TokenType.NULL],
    ["typeof", TokenType.TYPEOF],
]);

export class LexerError extends Error {
    constructor(message, line, col) {
        super(`Lexical error (${line}:${col}): ${message}`);
        this.name = "LexerError";
        this.line = line;
        this.col = col;
    }
}

function isDigit(ch) {
    return ch >= "0" && ch <= "9";
}

function isIdentStart(ch) {
    return (
        (ch >= "a" && ch <= "z") ||
        (ch >= "A" && ch <= "Z") ||
        ch === "_" ||
        ch === "$"
    );
}

function isIdentPart(ch) {
    return isIdentStart(ch) || isDigit(ch);
}

/**
 * Converts JavaScript source code into a list of tokens.
 * @param {string} source
 * @returns {Array<{ type: string, value: any, line: number, col: number }>}
 */
export function tokenize(source) {
    const tokens = [];
    const templateBraceDepths = [];
    let pos = 0;
    let line = 1;
    let col = 1;

    function peek(offset = 0) {
        return pos + offset < source.length ? source[pos + offset] : "\0";
    }

    function advance() {
        const ch = source[pos++];
        if (ch === "\n") {
            line++;
            col = 1;
        } else {
            col++;
        }
        return ch;
    }

    function skipWhitespaceAndComments() {
        while (pos < source.length) {
            const ch = peek();

            // Whitespace
            if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
                advance();
                continue;
            }

            // Single-line comment: // ...
            if (ch === "/" && peek(1) === "/") {
                while (pos < source.length && peek() !== "\n") {
                    advance();
                }
                continue;
            }

            // Multi-line comment: /* ... */
            if (ch === "/" && peek(1) === "*") {
                const startLine = line;
                const startCol = col;
                advance(); // "/"
                advance(); // "*"
                let closed = false;

                while (pos < source.length) {
                    if (peek() === "*" && peek(1) === "/") {
                        advance();
                        advance();
                        closed = true;
                        break;
                    }
                    advance();
                }

                if (!closed) {
                    throw new LexerError("Unterminated multi-line comment", startLine, startCol);
                }
                continue;
            }

            break;
        }
    }

    function readNumber() {
        const startLine = line;
        const startCol = col;
        let raw = "";

        // Hex (0x), Binary (0b), Octal (0o)
        if (peek() === "0" && (peek(1) === "x" || peek(1) === "X")) {
            advance(); advance();
            let digits = "";
            while (/[0-9a-fA-F_]/.test(peek())) {
                const c = advance();
                if (c !== "_") digits += c;
            }
            if (digits.length === 0) {
                throw new LexerError("Invalid hexadecimal literal", startLine, startCol);
            }
            return { type: TokenType.NUMBER, value: parseInt(digits, 16), line: startLine, col: startCol };
        }
        if (peek() === "0" && (peek(1) === "b" || peek(1) === "B")) {
            advance(); advance();
            let digits = "";
            while (/[01_]/.test(peek())) {
                const c = advance();
                if (c !== "_") digits += c;
            }
            if (digits.length === 0) {
                throw new LexerError("Invalid binary literal", startLine, startCol);
            }
            return { type: TokenType.NUMBER, value: parseInt(digits, 2), line: startLine, col: startCol };
        }
        if (peek() === "0" && (peek(1) === "o" || peek(1) === "O")) {
            advance(); advance();
            let digits = "";
            while (/[0-7_]/.test(peek())) {
                const c = advance();
                if (c !== "_") digits += c;
            }
            if (digits.length === 0) {
                throw new LexerError("Invalid octal literal", startLine, startCol);
            }
            return { type: TokenType.NUMBER, value: parseInt(digits, 8), line: startLine, col: startCol };
        }

        while (isDigit(peek()) || peek() === "_") {
            const c = advance();
            if (c !== "_") raw += c;
        }

        if (peek() === "." && (isDigit(peek(1)) || peek(1) === "e" || peek(1) === "E")) {
            raw += advance(); // "."
            while (isDigit(peek()) || peek() === "_") {
                const c = advance();
                if (c !== "_") raw += c;
            }
        }

        // Scientific notation: 1e6, 2.5e-3
        if (peek() === "e" || peek() === "E") {
            raw += advance();
            if (peek() === "+" || peek() === "-") {
                raw += advance();
            }
            let expDigits = "";
            while (isDigit(peek()) || peek() === "_") {
                const c = advance();
                if (c !== "_") expDigits += c;
            }
            if (expDigits.length === 0) {
                throw new LexerError("Invalid scientific notation exponent", startLine, startCol);
            }
            raw += expDigits;
        }

        return {
            type: TokenType.NUMBER,
            value: Number(raw),
            line: startLine,
            col: startCol,
        };
    }

    function readString() {
        const startLine = line;
        const startCol = col;
        const quote = advance(); // "\"" or "'"
        let value = "";

        while (pos < source.length && peek() !== quote) {
            const ch = peek();

            if (ch === "\n" || ch === "\r") {
                throw new LexerError("Newline not allowed inside string literal", startLine, startCol);
            }

            if (ch === "\\") {
                advance(); // "\\"
                if (pos >= source.length) {
                    throw new LexerError("Unterminated string literal", startLine, startCol);
                }
                const esc = advance();
                switch (esc) {
                    case "n": value += "\n"; break;
                    case "t": value += "\t"; break;
                    case "r": value += "\r"; break;
                    case "\\": value += "\\"; break;
                    case "\"": value += "\""; break;
                    case "'": value += "'"; break;
                    case "x": {
                        if (pos + 2 <= source.length && /^[0-9a-fA-F]{2}$/.test(source.slice(pos, pos + 2))) {
                            const hex = advance() + advance();
                            value += String.fromCharCode(parseInt(hex, 16));
                        } else {
                            throw new LexerError("Invalid hex escape sequence", startLine, startCol);
                        }
                        break;
                    }
                    default: value += esc; break;
                }
            } else {
                value += advance();
            }
        }

        if (pos >= source.length) {
            throw new LexerError("Unterminated string literal", startLine, startCol);
        }

        advance(); // closing quote
        return {
            type: TokenType.STRING,
            value,
            line: startLine,
            col: startCol,
        };
    }

    function readTemplateSegment(isHead) {
        const startLine = line;
        const startCol = col;
        advance(); // "`" or "}"
        let value = "";

        while (pos < source.length) {
            const ch = peek();

            if (ch === "`") {
                advance();
                if (!isHead) {
                    templateBraceDepths.pop();
                }
                return {
                    type: isHead ? TokenType.TEMPLATE_NO_SUB : TokenType.TEMPLATE_TAIL,
                    value,
                    line: startLine,
                    col: startCol,
                };
            }

            if (ch === "$" && peek(1) === "{") {
                advance(); // "$"
                advance(); // "{"
                if (isHead) {
                    templateBraceDepths.push(0);
                }
                return {
                    type: isHead ? TokenType.TEMPLATE_HEAD : TokenType.TEMPLATE_MIDDLE,
                    value,
                    line: startLine,
                    col: startCol,
                };
            }

            if (ch === "\r") {
                advance();
                if (peek() === "\n") advance();
                value += "\n";
                continue;
            }

            if (ch === "\\") {
                advance();
                if (pos >= source.length) {
                    throw new LexerError("Unterminated template literal", startLine, startCol);
                }
                const esc = advance();
                switch (esc) {
                    case "n": value += "\n"; break;
                    case "t": value += "\t"; break;
                    case "r": value += "\r"; break;
                    case "\\": value += "\\"; break;
                    case "`": value += "`"; break;
                    case "$": value += "$"; break;
                    case "\"": value += "\""; break;
                    case "'": value += "'"; break;
                    case "x": {
                        if (pos + 2 <= source.length && /^[0-9a-fA-F]{2}$/.test(source.slice(pos, pos + 2))) {
                            const hex = advance() + advance();
                            value += String.fromCharCode(parseInt(hex, 16));
                        } else {
                            throw new LexerError("Invalid hex escape sequence", startLine, startCol);
                        }
                        break;
                    }
                    default: value += esc; break;
                }
            } else {
                value += advance();
            }
        }

        throw new LexerError("Unterminated template literal", startLine, startCol);
    }

    function readIdentifierOrKeyword() {
        const startLine = line;
        const startCol = col;
        let raw = "";

        while (isIdentPart(peek())) {
            raw += advance();
        }

        const keywordType = KEYWORDS.get(raw);
        if (keywordType) {
            return {
                type: keywordType,
                value: raw === "true" ? true : raw === "false" ? false : raw,
                line: startLine,
                col: startCol,
            };
        }

        return {
            type: TokenType.IDENT,
            value: raw,
            line: startLine,
            col: startCol,
        };
    }

    // ECMA-262 §12.5 Hashbang comment (e.g. #!/usr/bin/env node)
    if (source.startsWith("#!")) {
        while (pos < source.length && peek() !== "\n") {
            advance();
        }
    }

    while (pos < source.length) {
        skipWhitespaceAndComments();
        if (pos >= source.length) break;

        const startLine = line;
        const startCol = col;
        const ch = peek();

        // Numbers
        if (isDigit(ch)) {
            tokens.push(readNumber());
            continue;
        }

        // Strings
        if (ch === "\"" || ch === "'") {
            tokens.push(readString());
            continue;
        }

        // Template literals
        if (ch === "`") {
            tokens.push(readTemplateSegment(true));
            continue;
        }

        // Track nested braces inside ${ ... }
        if (ch === "{" && templateBraceDepths.length > 0) {
            templateBraceDepths[templateBraceDepths.length - 1]++;
        }
        if (ch === "}" && templateBraceDepths.length > 0) {
            if (templateBraceDepths[templateBraceDepths.length - 1] === 0) {
                tokens.push(readTemplateSegment(false));
                continue;
            }
            templateBraceDepths[templateBraceDepths.length - 1]--;
        }

        // Private identifiers: #name
        if (ch === "#" && isIdentStart(peek(1))) {
            advance(); // "#"
            let raw = "#";
            while (isIdentPart(peek())) {
                raw += advance();
            }
            tokens.push({ type: TokenType.HASH_IDENT, value: raw, line: startLine, col: startCol });
            continue;
        }

        // Identifiers & Keywords
        if (isIdentStart(ch)) {
            tokens.push(readIdentifierOrKeyword());
            continue;
        }

        // Multi-character operators (longest match first)
        if (ch === ">" && peek(1) === ">" && peek(2) === ">" && peek(3) === "=") {
            advance(); advance(); advance(); advance();
            tokens.push({ type: TokenType.UNSIGNED_RSHIFT_ASSIGN, value: ">>>=", line: startLine, col: startCol });
            continue;
        }
        if (ch === ">" && peek(1) === ">" && peek(2) === ">") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.UNSIGNED_RSHIFT, value: ">>>", line: startLine, col: startCol });
            continue;
        }
        if (ch === "<" && peek(1) === "<" && peek(2) === "=") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.LSHIFT_ASSIGN, value: "<<=", line: startLine, col: startCol });
            continue;
        }
        if (ch === ">" && peek(1) === ">" && peek(2) === "=") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.RSHIFT_ASSIGN, value: ">>=", line: startLine, col: startCol });
            continue;
        }
        if (ch === "." && peek(1) === "." && peek(2) === ".") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.DOT_DOT_DOT, value: "...", line: startLine, col: startCol });
            continue;
        }
        if (ch === "?" && peek(1) === "?" && peek(2) === "=") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.QUESTION_QUESTION_ASSIGN, value: "??=", line: startLine, col: startCol });
            continue;
        }
        if (ch === "=" && peek(1) === "=" && peek(2) === "=") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.STRICT_EQ, value: "===", line: startLine, col: startCol });
            continue;
        }
        if (ch === "!" && peek(1) === "=" && peek(2) === "=") {
            advance(); advance(); advance();
            tokens.push({ type: TokenType.STRICT_NEQ, value: "!==", line: startLine, col: startCol });
            continue;
        }
        if (ch === "=" && peek(1) === "=") {
            advance(); advance();
            tokens.push({ type: TokenType.EQ, value: "==", line: startLine, col: startCol });
            continue;
        }
        if (ch === "!" && peek(1) === "=") {
            advance(); advance();
            tokens.push({ type: TokenType.NEQ, value: "!=", line: startLine, col: startCol });
            continue;
        }
        if (ch === "<" && peek(1) === "=") {
            advance(); advance();
            tokens.push({ type: TokenType.LTE, value: "<=", line: startLine, col: startCol });
            continue;
        }
        if (ch === ">" && peek(1) === "=") {
            advance(); advance();
            tokens.push({ type: TokenType.GTE, value: ">=", line: startLine, col: startCol });
            continue;
        }
        if (ch === "&" && peek(1) === "&") {
            advance(); advance();
            tokens.push({ type: TokenType.AND, value: "&&", line: startLine, col: startCol });
            continue;
        }
        if (ch === "|" && peek(1) === "|") {
            advance(); advance();
            tokens.push({ type: TokenType.OR, value: "||", line: startLine, col: startCol });
            continue;
        }
        const twoChar = ch + peek(1);
        const twoCharTokens = {
            "++": TokenType.PLUS_PLUS,
            "--": TokenType.MINUS_MINUS,
            "**": TokenType.STAR_STAR,
            "+=": TokenType.PLUS_ASSIGN,
            "-=": TokenType.MINUS_ASSIGN,
            "*=": TokenType.STAR_ASSIGN,
            "/=": TokenType.SLASH_ASSIGN,
            "%=": TokenType.PERCENT_ASSIGN,
            "<<": TokenType.LSHIFT,
            ">>": TokenType.RSHIFT,
            "&=": TokenType.BIT_AND_ASSIGN,
            "|=": TokenType.BIT_OR_ASSIGN,
            "^=": TokenType.BIT_XOR_ASSIGN,
            "=>": TokenType.ARROW,
            "??": TokenType.QUESTION_QUESTION,
        };
        if (twoCharTokens[twoChar]) {
            advance(); advance();
            tokens.push({ type: twoCharTokens[twoChar], value: twoChar, line: startLine, col: startCol });
            continue;
        }

        // Single-character operators and punctuation
        const singleCharTokens = {
            "+": TokenType.PLUS,
            "-": TokenType.MINUS,
            "*": TokenType.STAR,
            "/": TokenType.SLASH,
            "%": TokenType.PERCENT,
            "=": TokenType.ASSIGN,
            "<": TokenType.LT,
            ">": TokenType.GT,
            "!": TokenType.BANG,
            "(": TokenType.LPAREN,
            ")": TokenType.RPAREN,
            "{": TokenType.LBRACE,
            "}": TokenType.RBRACE,
            "[": TokenType.LBRACKET,
            "]": TokenType.RBRACKET,
            ",": TokenType.COMMA,
            ".": TokenType.DOT,
            ";": TokenType.SEMICOLON,
            "&": TokenType.BIT_AND,
            "|": TokenType.BIT_OR,
            "^": TokenType.BIT_XOR,
            "~": TokenType.BIT_NOT,
            "?": TokenType.QUESTION,
            ":": TokenType.COLON,
        };

        if (singleCharTokens[ch]) {
            advance();
            tokens.push({ type: singleCharTokens[ch], value: ch, line: startLine, col: startCol });
            continue;
        }

        throw new LexerError(`Unexpected character '${ch}'`, startLine, startCol);
    }

    tokens.push({ type: TokenType.EOF, value: null, line, col });
    return tokens;
}