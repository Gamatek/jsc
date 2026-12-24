export const TokenType = Object.freeze({
    // Literals & Identifiers
    NUMBER: "NUMBER",
    BIGINT: "BIGINT",
    REGEXP: "REGEXP",
    STRING: "STRING",
    IDENT: "IDENT",
    ESCAPED_KEYWORD: "ESCAPED_KEYWORD", // e.g. def\u{61}ult (IdentifierName only)
    HASH_IDENT: "HASH_IDENT", // #private
    TEMPLATE_NO_SUB: "TEMPLATE_NO_SUB", // `plain`
    TEMPLATE_HEAD: "TEMPLATE_HEAD", // `head ${
    TEMPLATE_MIDDLE: "TEMPLATE_MIDDLE", // } mid ${
    TEMPLATE_TAIL: "TEMPLATE_TAIL", // } tail`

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
    VOID: "VOID",
    DELETE: "DELETE",
    INSTANCEOF: "INSTANCEOF",
    DEBUGGER: "DEBUGGER",

    // Arithmetic operators
    PLUS: "PLUS", // +
    MINUS: "MINUS", // -
    STAR: "STAR", // *
    SLASH: "SLASH", // /
    PERCENT: "PERCENT", // %
    STAR_STAR: "STAR_STAR", // **
    PLUS_PLUS: "PLUS_PLUS", // ++
    MINUS_MINUS: "MINUS_MINUS", // --

    // Assignment & Comparison
    ASSIGN: "ASSIGN", // =
    PLUS_ASSIGN: "PLUS_ASSIGN", // +=
    MINUS_ASSIGN: "MINUS_ASSIGN", // -=
    STAR_ASSIGN: "STAR_ASSIGN", // *=
    SLASH_ASSIGN: "SLASH_ASSIGN", // /=
    PERCENT_ASSIGN: "PERCENT_ASSIGN", // %=
    STAR_STAR_ASSIGN: "STAR_STAR_ASSIGN", // **=
    EQ: "EQ", // ==
    STRICT_EQ: "STRICT_EQ", // ===
    NEQ: "NEQ", // !=
    STRICT_NEQ: "STRICT_NEQ", // !==
    LT: "LT", // <
    LTE: "LTE", // <=
    GT: "GT", // >
    GTE: "GTE", // >=

    // Bitwise operators
    BIT_AND: "BIT_AND", // &
    BIT_OR: "BIT_OR", // |
    BIT_XOR: "BIT_XOR", // ^
    BIT_NOT: "BIT_NOT", // ~
    LSHIFT: "LSHIFT", // <<
    RSHIFT: "RSHIFT", // >>
    UNSIGNED_RSHIFT: "UNSIGNED_RSHIFT", // >>>
    BIT_AND_ASSIGN: "BIT_AND_ASSIGN", // &=
    BIT_OR_ASSIGN: "BIT_OR_ASSIGN", // |=
    BIT_XOR_ASSIGN: "BIT_XOR_ASSIGN", // ^=
    LSHIFT_ASSIGN: "LSHIFT_ASSIGN", // <<=
    RSHIFT_ASSIGN: "RSHIFT_ASSIGN", // >>=
    UNSIGNED_RSHIFT_ASSIGN: "UNSIGNED_RSHIFT_ASSIGN", // >>>=

    // Logical operators
    AND: "AND", // &&
    OR: "OR", // ||
    BANG: "BANG", // !
    QUESTION_QUESTION: "QUESTION_QUESTION", // ??
    QUESTION_QUESTION_ASSIGN: "QUESTION_QUESTION_ASSIGN", // ??=
    AND_ASSIGN: "AND_ASSIGN", // &&=
    OR_ASSIGN: "OR_ASSIGN", // ||=

    // Punctuation
    LPAREN: "LPAREN", // (
    RPAREN: "RPAREN", // )
    LBRACE: "LBRACE", // {
    RBRACE: "RBRACE", // }
    LBRACKET: "LBRACKET", // [
    RBRACKET: "RBRACKET", // ]
    COMMA: "COMMA", // ,
    DOT: "DOT", // .
    DOT_DOT_DOT: "DOT_DOT_DOT", // ...
    SEMICOLON: "SEMICOLON", // ;
    QUESTION: "QUESTION", // ?
    QUESTION_DOT: "QUESTION_DOT", // ?.
    COLON: "COLON", // :
    ARROW: "ARROW", // =>

    // End of file
    EOF: "EOF",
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
    ["void", TokenType.VOID],
    ["delete", TokenType.DELETE],
    ["instanceof", TokenType.INSTANCEOF],
    ["debugger", TokenType.DEBUGGER],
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

const RE_ID_START = /^\p{ID_Start}$/u;
const RE_ID_CONTINUE = /^\p{ID_Continue}$/u;

// Unicode 17.0.0 ID_Start / ID_Continue code points not yet covered by Node 24 (Unicode 16.0.0)
const UNICODE17_ID_START = [
    [0x88f, 0x88f],
    [0xc5c, 0xc5c],
    [0xcdc, 0xcdc],
    [0xa7ce, 0xa7cf],
    [0xa7d2, 0xa7d2],
    [0xa7d4, 0xa7d4],
    [0xa7f1, 0xa7f1],
    [0x10940, 0x10959],
    [0x10ec5, 0x10ec7],
    [0x11db0, 0x11ddb],
    [0x16ea0, 0x16eb8],
    [0x16ebb, 0x16ed3],
    [0x16ff2, 0x16ff6],
    [0x187f8, 0x187ff],
    [0x18d09, 0x18d1e],
    [0x18d80, 0x18df2],
    [0x1e6c0, 0x1e6de],
    [0x1e6e0, 0x1e6e2],
    [0x1e6e4, 0x1e6e5],
    [0x1e6e7, 0x1e6ed],
    [0x1e6f0, 0x1e6f4],
    [0x1e6fe, 0x1e6ff],
    [0x2b73a, 0x2b73f],
    [0x2cea2, 0x2cead],
    [0x323b0, 0x33479],
];

const UNICODE17_ID_CONTINUE = [
    [0x1acf, 0x1add],
    [0x1ae0, 0x1aeb],
    [0x10efa, 0x10efb],
    [0x11b60, 0x11b67],
    [0x11de0, 0x11de9],
    [0x1e6e3, 0x1e6e3],
    [0x1e6e6, 0x1e6e6],
    [0x1e6ee, 0x1e6ef],
    [0x1e6f5, 0x1e6f5],
];

function inCodePointRanges(cp, ranges) {
    if (cp < 0x88f) return false;
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [start, end] = ranges[mid];
        if (cp < start) hi = mid - 1;
        else if (cp > end) lo = mid + 1;
        else return true;
    }
    return false;
}

function isIdentStart(ch) {
    if (
        (ch >= "a" && ch <= "z") ||
        (ch >= "A" && ch <= "Z") ||
        ch === "_" ||
        ch === "$"
    ) {
        return true;
    }
    const cp = ch.codePointAt(0);
    return (
        cp >= 0x80 &&
        (RE_ID_START.test(ch) || inCodePointRanges(cp, UNICODE17_ID_START))
    );
}

function isIdentPart(ch) {
    if (
        (ch >= "a" && ch <= "z") ||
        (ch >= "A" && ch <= "Z") ||
        (ch >= "0" && ch <= "9") ||
        ch === "_" ||
        ch === "$" ||
        ch === "\u200C" ||
        ch === "\u200D"
    ) {
        return true;
    }
    const cp = ch.codePointAt(0);
    return (
        cp >= 0x80 &&
        (RE_ID_CONTINUE.test(ch) ||
            inCodePointRanges(cp, UNICODE17_ID_START) ||
            inCodePointRanges(cp, UNICODE17_ID_CONTINUE))
    );
}

const RE_ZS = /\p{Zs}/u;

const TWO_CHAR_TOKENS = Object.freeze({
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
});

const SINGLE_CHAR_TOKENS = Object.freeze({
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
});

function isLineTerminator(ch) {
    return ch === "\n" || ch === "\r" || ch === "\u2028" || ch === "\u2029";
}

function isWhitespace(ch) {
    if (ch === " " || ch === "\t" || ch === "\v" || ch === "\f") return true;
    const code = ch.charCodeAt(0);
    if (code < 0x80) return false;
    return code === 0x00a0 || code === 0xfeff || RE_ZS.test(ch);
}

/**
 * Converts JavaScript source code into a list of tokens.
 * @param {string} source
 * @returns {Array<{ type: string, value: any, line: number, col: number }>}
 */
export function tokenize(source) {
    const tokens = [];
    const templateBraceDepths = [];
    const parenStack = [];
    let lastClosedParenKind = null;
    let pos = 0;
    let line = 1;
    let col = 1;

    function peek(offset = 0) {
        return pos + offset < source.length ? source[pos + offset] : "\0";
    }

    function peekCodePoint(offset = 0) {
        const idx = pos + offset;
        if (idx >= source.length) return "\0";
        const cp = source.codePointAt(idx);
        return cp > 0xffff ? source.slice(idx, idx + 2) : source[idx];
    }

    function advanceCodePoint() {
        const cp = source.codePointAt(pos);
        if (cp > 0xffff) {
            const pair = source.slice(pos, pos + 2);
            pos += 2;
            col += 2;
            return pair;
        }
        return advance();
    }

    function advance() {
        const ch = source[pos++];
        if (ch === "\r") {
            if (source[pos] === "\n") pos++;
            line++;
            col = 1;
        } else if (ch === "\n" || ch === "\u2028" || ch === "\u2029") {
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

            // Whitespace & line terminators
            if (isWhitespace(ch) || isLineTerminator(ch)) {
                advance();
                continue;
            }

            // Single-line comment: // ...
            if (ch === "/" && peek(1) === "/") {
                while (pos < source.length && !isLineTerminator(peek())) {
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
                    throw new LexerError(
                        "Unterminated multi-line comment",
                        startLine,
                        startCol,
                    );
                }
                continue;
            }

            // RegExp literal: /pattern/flags (when '/' cannot be division)
            if (ch === "/") {
                const prev =
                    tokens.length > 0 ? tokens[tokens.length - 1] : null;
                const prevEndsValue =
                    prev !== null &&
                    (prev.type === TokenType.IDENT ||
                        prev.type === TokenType.ESCAPED_KEYWORD ||
                        prev.type === TokenType.HASH_IDENT ||
                        prev.type === TokenType.NUMBER ||
                        prev.type === TokenType.BIGINT ||
                        prev.type === TokenType.STRING ||
                        prev.type === TokenType.REGEXP ||
                        prev.type === TokenType.TEMPLATE_NO_SUB ||
                        prev.type === TokenType.TEMPLATE_TAIL ||
                        prev.type === TokenType.TRUE ||
                        prev.type === TokenType.FALSE ||
                        prev.type === TokenType.NULL ||
                        prev.type === TokenType.THIS ||
                        prev.type === TokenType.SUPER ||
                        (prev.type === TokenType.RPAREN &&
                            lastClosedParenKind !== "stmt_cond") ||
                        prev.type === TokenType.RBRACKET ||
                        prev.type === TokenType.RBRACE ||
                        prev.type === TokenType.PLUS_PLUS ||
                        prev.type === TokenType.MINUS_MINUS);
                if (!prevEndsValue) {
                    const startLine = line;
                    const startCol = col;
                    advance(); // opening '/'
                    let pattern = "";
                    let inClass = false;
                    let closed = false;
                    while (pos < source.length) {
                        const rc = peek();
                        if (isLineTerminator(rc)) {
                            throw new LexerError(
                                "Unterminated regular expression literal",
                                startLine,
                                startCol,
                            );
                        }
                        if (rc === "\\") {
                            pattern += advance();
                            if (
                                pos >= source.length ||
                                isLineTerminator(peek())
                            ) {
                                throw new LexerError(
                                    "Unterminated regular expression literal",
                                    startLine,
                                    startCol,
                                );
                            }
                            pattern += advance();
                            continue;
                        }
                        if (rc === "[") inClass = true;
                        else if (rc === "]") inClass = false;
                        else if (rc === "/" && !inClass) {
                            advance();
                            closed = true;
                            break;
                        }
                        pattern += advance();
                    }
                    if (!closed) {
                        throw new LexerError(
                            "Unterminated regular expression literal",
                            startLine,
                            startCol,
                        );
                    }
                    let flags = "";
                    while (
                        pos < source.length &&
                        /[a-zA-Z0-9_$]/.test(peek())
                    ) {
                        flags += advance();
                    }
                    const seenFlags = new Set();
                    for (const f of flags) {
                        if (!"dgimsuy".includes(f) || seenFlags.has(f)) {
                            throw new LexerError(
                                `Invalid regular expression flags '${flags}'`,
                                startLine,
                                startCol,
                            );
                        }
                        seenFlags.add(f);
                    }
                    tokens.push({
                        type: TokenType.REGEXP,
                        value: { pattern, flags },
                        line: startLine,
                        col: startCol,
                    });
                    continue;
                }
            }

            break;
        }
    }

    function readNumber() {
        const startLine = line;
        const startCol = col;
        let raw = "";

        const readDigitsWithSep = (isValid, label) => {
            let digits = "";
            let prevUnderscore = false;
            while (pos < source.length) {
                const c = peek();
                if (c === "_") {
                    if (digits.length === 0 || prevUnderscore) {
                        throw new LexerError(
                            `Invalid numeric separator in ${label}`,
                            startLine,
                            startCol,
                        );
                    }
                    prevUnderscore = true;
                    advance();
                } else if (isValid(c)) {
                    prevUnderscore = false;
                    digits += advance();
                } else {
                    break;
                }
            }
            if (prevUnderscore) {
                throw new LexerError(
                    `Trailing numeric separator in ${label}`,
                    startLine,
                    startCol,
                );
            }
            return digits;
        };

        // Hex (0x), Binary (0b), Octal (0o)
        if (peek() === "0" && (peek(1) === "x" || peek(1) === "X")) {
            advance();
            advance();
            const digits = readDigitsWithSep(
                (c) =>
                    (c >= "0" && c <= "9") ||
                    (c >= "a" && c <= "f") ||
                    (c >= "A" && c <= "F"),
                "hexadecimal literal",
            );
            if (digits.length === 0) {
                throw new LexerError(
                    "Invalid hexadecimal literal",
                    startLine,
                    startCol,
                );
            }
            if (peek() === "n") {
                advance();
                return {
                    type: TokenType.BIGINT,
                    value: `0x${digits}`,
                    line: startLine,
                    col: startCol,
                };
            }
            return {
                type: TokenType.NUMBER,
                value: parseInt(digits, 16),
                line: startLine,
                col: startCol,
            };
        }
        if (peek() === "0" && (peek(1) === "b" || peek(1) === "B")) {
            advance();
            advance();
            const digits = readDigitsWithSep(
                (c) => c === "0" || c === "1",
                "binary literal",
            );
            if (digits.length === 0) {
                throw new LexerError(
                    "Invalid binary literal",
                    startLine,
                    startCol,
                );
            }
            if (peek() === "n") {
                advance();
                return {
                    type: TokenType.BIGINT,
                    value: `0b${digits}`,
                    line: startLine,
                    col: startCol,
                };
            }
            return {
                type: TokenType.NUMBER,
                value: parseInt(digits, 2),
                line: startLine,
                col: startCol,
            };
        }
        if (peek() === "0" && (peek(1) === "o" || peek(1) === "O")) {
            advance();
            advance();
            const digits = readDigitsWithSep(
                (c) => c >= "0" && c <= "7",
                "octal literal",
            );
            if (digits.length === 0) {
                throw new LexerError(
                    "Invalid octal literal",
                    startLine,
                    startCol,
                );
            }
            if (peek() === "n") {
                advance();
                return {
                    type: TokenType.BIGINT,
                    value: `0o${digits}`,
                    line: startLine,
                    col: startCol,
                };
            }
            return {
                type: TokenType.NUMBER,
                value: parseInt(digits, 8),
                line: startLine,
                col: startCol,
            };
        }

        raw += readDigitsWithSep(isDigit, "numeric literal");

        if (peek() === "n") {
            if (raw.length > 1 && raw[0] === "0") {
                throw new LexerError(
                    "Legacy octal BigInt literal is not allowed",
                    startLine,
                    startCol,
                );
            }
            advance();
            return {
                type: TokenType.BIGINT,
                value: raw,
                line: startLine,
                col: startCol,
            };
        }

        if (peek() === ".") {
            raw += advance(); // "."
            raw += readDigitsWithSep(isDigit, "numeric literal");
        }

        // Scientific notation: 1e6, 2.5e-3
        if (peek() === "e" || peek() === "E") {
            raw += advance();
            if (peek() === "+" || peek() === "-") {
                raw += advance();
            }
            const expDigits = readDigitsWithSep(
                isDigit,
                "scientific notation exponent",
            );
            if (expDigits.length === 0) {
                throw new LexerError(
                    "Invalid scientific notation exponent",
                    startLine,
                    startCol,
                );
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

    function readEscapeSequence(startLine, startCol, isTemplate = false) {
        advance(); // "\\"
        if (pos >= source.length) {
            throw new LexerError(
                isTemplate
                    ? "Unterminated template literal"
                    : "Unterminated string literal",
                startLine,
                startCol,
            );
        }
        const esc = advance();
        switch (esc) {
            case "n":
                return "\n";
            case "t":
                return "\t";
            case "r":
                return "\r";
            case "b":
                return "\b";
            case "f":
                return "\f";
            case "v":
                return "\v";
            case "0":
                return "\0";
            case "\\":
                return "\\";
            case '"':
                return '"';
            case "'":
                return "'";
            case "`":
                return "`";
            case "$":
                return "$";
            case "\n":
            case "\r":
            case "\u2028":
            case "\u2029":
                return ""; // LineContinuation (advance() already consumed \r\n)
            case "x": {
                if (
                    pos + 2 <= source.length &&
                    /^[0-9a-fA-F]{2}$/.test(source.slice(pos, pos + 2))
                ) {
                    const hex = advance() + advance();
                    return String.fromCharCode(parseInt(hex, 16));
                }
                throw new LexerError(
                    "Invalid hex escape sequence",
                    startLine,
                    startCol,
                );
            }
            case "u": {
                if (peek() === "{") {
                    advance(); // "{"
                    let hex = "";
                    while (pos < source.length && peek() !== "}") {
                        hex += advance();
                    }
                    if (peek() !== "}" || !/^[0-9a-fA-F]+$/.test(hex)) {
                        throw new LexerError(
                            "Invalid unicode escape sequence",
                            startLine,
                            startCol,
                        );
                    }
                    advance(); // "}"
                    const cp = parseInt(hex, 16);
                    if (cp > 0x10ffff) {
                        throw new LexerError(
                            "Unicode code point out of range",
                            startLine,
                            startCol,
                        );
                    }
                    return String.fromCodePoint(cp);
                }
                if (
                    pos + 4 <= source.length &&
                    /^[0-9a-fA-F]{4}$/.test(source.slice(pos, pos + 4))
                ) {
                    const hex = advance() + advance() + advance() + advance();
                    return String.fromCharCode(parseInt(hex, 16));
                }
                throw new LexerError(
                    "Invalid unicode escape sequence",
                    startLine,
                    startCol,
                );
            }
            default:
                return esc;
        }
    }

    function readString() {
        const startLine = line;
        const startCol = col;
        const quote = advance(); // "\"" or "'"
        let value = "";

        while (pos < source.length && peek() !== quote) {
            const ch = peek();

            if (ch === "\n" || ch === "\r") {
                throw new LexerError(
                    "Newline not allowed inside string literal",
                    startLine,
                    startCol,
                );
            }

            if (ch === "\\") {
                value += readEscapeSequence(startLine, startCol, false);
            } else {
                value += advance();
            }
        }

        if (pos >= source.length) {
            throw new LexerError(
                "Unterminated string literal",
                startLine,
                startCol,
            );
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
                    type: isHead
                        ? TokenType.TEMPLATE_NO_SUB
                        : TokenType.TEMPLATE_TAIL,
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
                    type: isHead
                        ? TokenType.TEMPLATE_HEAD
                        : TokenType.TEMPLATE_MIDDLE,
                    value,
                    line: startLine,
                    col: startCol,
                };
            }

            if (ch === "\r") {
                advance(); // already consumes \r\n
                value += "\n";
                continue;
            }

            if (ch === "\\") {
                value += readEscapeSequence(startLine, startCol, true);
            } else {
                value += advance();
            }
        }

        throw new LexerError(
            "Unterminated template literal",
            startLine,
            startCol,
        );
    }

    function readIdentUnicodeEscape(startLine, startCol) {
        advance(); // "\\"
        advance(); // "u"
        if (peek() === "{") {
            advance(); // "{"
            let hex = "";
            while (pos < source.length && peek() !== "}") {
                hex += advance();
            }
            if (peek() !== "}" || !/^[0-9a-fA-F]+$/.test(hex)) {
                throw new LexerError(
                    "Invalid unicode escape sequence in identifier",
                    startLine,
                    startCol,
                );
            }
            advance(); // "}"
            const cp = parseInt(hex, 16);
            if (cp > 0x10ffff) {
                throw new LexerError(
                    "Unicode code point out of range",
                    startLine,
                    startCol,
                );
            }
            return String.fromCodePoint(cp);
        }
        if (
            pos + 4 <= source.length &&
            /^[0-9a-fA-F]{4}$/.test(source.slice(pos, pos + 4))
        ) {
            const hex = advance() + advance() + advance() + advance();
            return String.fromCharCode(parseInt(hex, 16));
        }
        throw new LexerError(
            "Invalid unicode escape sequence in identifier",
            startLine,
            startCol,
        );
    }

    function readIdentifierOrKeyword() {
        const startLine = line;
        const startCol = col;
        let raw = "";
        let hasEscape = false;

        while (true) {
            const cp = peekCodePoint();
            if (isIdentPart(cp)) {
                raw += advanceCodePoint();
            } else if (cp === "\\" && peek(1) === "u") {
                hasEscape = true;
                const decoded = readIdentUnicodeEscape(startLine, startCol);
                if (
                    raw.length === 0
                        ? !isIdentStart(decoded)
                        : !isIdentPart(decoded)
                ) {
                    throw new LexerError(
                        `Invalid unicode escape character '${decoded}' in identifier`,
                        startLine,
                        startCol,
                    );
                }
                raw += decoded;
            } else {
                break;
            }
        }

        const keywordType = KEYWORDS.get(raw);
        if (keywordType) {
            if (hasEscape) {
                return {
                    type: TokenType.ESCAPED_KEYWORD,
                    value: raw,
                    line: startLine,
                    col: startCol,
                };
            }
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
        while (pos < source.length && !isLineTerminator(peek())) {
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
        if (isDigit(ch) || (ch === "." && isDigit(peek(1)))) {
            tokens.push(readNumber());
            continue;
        }

        // Strings
        if (ch === '"' || ch === "'") {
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

        // Private identifiers: #name (including unicode escapes like #\u2118)
        if (
            ch === "#" &&
            (isIdentStart(peekCodePoint(1)) ||
                (peek(1) === "\\" && peek(2) === "u"))
        ) {
            advance(); // "#"
            let raw = "#";
            let isFirst = true;
            while (true) {
                const cp = peekCodePoint();
                if (isFirst ? isIdentStart(cp) : isIdentPart(cp)) {
                    raw += advanceCodePoint();
                    isFirst = false;
                } else if (cp === "\\" && peek(1) === "u") {
                    const decoded = readIdentUnicodeEscape(startLine, startCol);
                    if (
                        isFirst ? !isIdentStart(decoded) : !isIdentPart(decoded)
                    ) {
                        throw new LexerError(
                            `Invalid unicode escape character '${decoded}' in private identifier`,
                            startLine,
                            startCol,
                        );
                    }
                    raw += decoded;
                    isFirst = false;
                } else {
                    break;
                }
            }
            tokens.push({
                type: TokenType.HASH_IDENT,
                value: raw,
                line: startLine,
                col: startCol,
            });
            continue;
        }

        // Identifiers & Keywords
        if (isIdentStart(peekCodePoint()) || (ch === "\\" && peek(1) === "u")) {
            tokens.push(readIdentifierOrKeyword());
            continue;
        }

        // Multi-character operators (longest match first)
        if (
            ch === ">" &&
            peek(1) === ">" &&
            peek(2) === ">" &&
            peek(3) === "="
        ) {
            advance();
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.UNSIGNED_RSHIFT_ASSIGN,
                value: ">>>=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === ">" && peek(1) === ">" && peek(2) === ">") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.UNSIGNED_RSHIFT,
                value: ">>>",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "<" && peek(1) === "<" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.LSHIFT_ASSIGN,
                value: "<<=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === ">" && peek(1) === ">" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.RSHIFT_ASSIGN,
                value: ">>=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "." && peek(1) === "." && peek(2) === ".") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.DOT_DOT_DOT,
                value: "...",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "?" && peek(1) === "?" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.QUESTION_QUESTION_ASSIGN,
                value: "??=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "&" && peek(1) === "&" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.AND_ASSIGN,
                value: "&&=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "|" && peek(1) === "|" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.OR_ASSIGN,
                value: "||=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "*" && peek(1) === "*" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.STAR_STAR_ASSIGN,
                value: "**=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "?" && peek(1) === "." && !isDigit(peek(2))) {
            advance();
            advance();
            tokens.push({
                type: TokenType.QUESTION_DOT,
                value: "?.",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "=" && peek(1) === "=" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.STRICT_EQ,
                value: "===",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "!" && peek(1) === "=" && peek(2) === "=") {
            advance();
            advance();
            advance();
            tokens.push({
                type: TokenType.STRICT_NEQ,
                value: "!==",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "=" && peek(1) === "=") {
            advance();
            advance();
            tokens.push({
                type: TokenType.EQ,
                value: "==",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "!" && peek(1) === "=") {
            advance();
            advance();
            tokens.push({
                type: TokenType.NEQ,
                value: "!=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "<" && peek(1) === "=") {
            advance();
            advance();
            tokens.push({
                type: TokenType.LTE,
                value: "<=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === ">" && peek(1) === "=") {
            advance();
            advance();
            tokens.push({
                type: TokenType.GTE,
                value: ">=",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "&" && peek(1) === "&") {
            advance();
            advance();
            tokens.push({
                type: TokenType.AND,
                value: "&&",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        if (ch === "|" && peek(1) === "|") {
            advance();
            advance();
            tokens.push({
                type: TokenType.OR,
                value: "||",
                line: startLine,
                col: startCol,
            });
            continue;
        }
        const twoChar = ch + peek(1);
        const twoType = TWO_CHAR_TOKENS[twoChar];
        if (twoType) {
            advance();
            advance();
            tokens.push({
                type: twoType,
                value: twoChar,
                line: startLine,
                col: startCol,
            });
            continue;
        }

        // Single-character operators and punctuation
        const singleType = SINGLE_CHAR_TOKENS[ch];
        if (singleType) {
            if (singleType === TokenType.LPAREN) {
                const prevTok =
                    tokens.length > 0 ? tokens[tokens.length - 1] : null;
                const isStmtCond =
                    prevTok !== null &&
                    (prevTok.type === TokenType.IF ||
                        prevTok.type === TokenType.WHILE ||
                        prevTok.type === TokenType.FOR ||
                        (prevTok.type === TokenType.IDENT &&
                            prevTok.value === "with"));
                parenStack.push(isStmtCond ? "stmt_cond" : "expr");
            } else if (singleType === TokenType.RPAREN) {
                lastClosedParenKind =
                    parenStack.length > 0 ? parenStack.pop() : "expr";
            }
            advance();
            tokens.push({
                type: singleType,
                value: ch,
                line: startLine,
                col: startCol,
            });
            continue;
        }

        throw new LexerError(
            `Unexpected character '${ch}'`,
            startLine,
            startCol,
        );
    }

    tokens.push({ type: TokenType.EOF, value: null, line, col });
    return tokens;
}
