import {
    PrimitiveType,
    SemanticError,
    T_BIGINT,
    T_BOOLEAN,
    T_BUFFER,
    T_NUMBER,
    T_STRING,
    T_VOID,
    createOpaqueType,
    resolve,
    unify,
} from "../types.js";

export const NODE_CRYPTO_EXPORTS = Object.freeze([
    "Cipheriv",
    "Decipheriv",
    "Hash",
    "Hmac",
    "checkPrimeSync",
    "constants",
    "createCipheriv",
    "createDecipheriv",
    "createHash",
    "createHmac",
    "getCipherInfo",
    "getCiphers",
    "getHashes",
    "getRandomValues",
    "hash",
    "hkdfSync",
    "pbkdf2Sync",
    "randomBytes",
    "randomFillSync",
    "randomInt",
    "randomUUID",
    "scryptSync",
    "timingSafeEqual",
]);

export const NODE_CRYPTO_CONSTANTS = Object.freeze({
    RSA_PKCS1_PADDING: 1,
    RSA_NO_PADDING: 3,
    RSA_PKCS1_OAEP_PADDING: 4,
    RSA_X931_PADDING: 5,
    RSA_PKCS1_PSS_PADDING: 6,
    RSA_PSS_SALTLEN_DIGEST: -1,
    RSA_PSS_SALTLEN_MAX_SIGN: -2,
    RSA_PSS_SALTLEN_AUTO: -2,
    POINT_CONVERSION_COMPRESSED: 2,
    POINT_CONVERSION_UNCOMPRESSED: 4,
    POINT_CONVERSION_HYBRID: 6,
});

function createHashType() {
    return createOpaqueType("Hash");
}

function createHmacType() {
    return createOpaqueType("Hmac");
}

function createCipherType(isDecipher) {
    return createOpaqueType(isDecipher ? "Decipheriv" : "Cipheriv");
}

function createCipherInfoType() {
    return {
        kind: "Object",
        fields: new Map([
            ["name", T_STRING],
            ["nid", T_NUMBER],
            ["blockSize", T_NUMBER],
            ["ivLength", T_NUMBER],
            ["keyLength", T_NUMBER],
            ["mode", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

function requireStringOrBuffer(ctx, arg, scope, label) {
    const t = resolve(ctx.analyzeExpression(arg, scope));
    if (
        t.kind === "Concrete" &&
        (t.name === PrimitiveType.STRING || t.name === PrimitiveType.BUFFER)
    ) {
        return t.name;
    }
    unify(T_STRING, t, arg);
    return PrimitiveType.STRING;
}

export function resolveNodeCryptoCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_crypto__")
    ) {
        return callee.name.slice("__node_crypto__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_crypto"
    ) {
        return callee.property;
    }
    return null;
}

export function tryAnalyzeNodeCryptoMember(ctx, expr, objType) {
    if (objType !== null) return null;
    const obj = expr.object;
    const isConstObj =
        (obj.type === "Identifier" &&
            obj.name === "__node_crypto__constants") ||
        (obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_crypto" &&
            obj.property === "constants");
    if (isConstObj) {
        if (Object.hasOwn(NODE_CRYPTO_CONSTANTS, expr.property)) {
            expr.builtin = {
                mod: "crypto",
                kind: "numConst",
                name: expr.property,
                meta: { value: NODE_CRYPTO_CONSTANTS[expr.property] },
            };
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported crypto constant 'constants.${expr.property}'`,
            expr.line,
            expr.col,
        );
    }
    return null;
}

export function tryAnalyzeNodeCryptoCall(ctx, expr, scope) {
    const method = resolveNodeCryptoCallTarget(expr.callee);
    if (method === null) return null;

    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `crypto.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    switch (method) {
        case "createHash": {
            reqArgs(1, 1);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtin = { mod: "crypto", kind: "call", name: "createHash" };
            return ctx.setNodeType(expr, createHashType());
        }

        case "hash": {
            reqArgs(2, 3);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            requireStringOrBuffer(ctx, expr.args[1], scope, "crypto.hash");
            let returnsBuffer = false;
            if (expr.args.length === 3) {
                unify(
                    T_STRING,
                    ctx.analyzeExpression(expr.args[2], scope),
                    expr.args[2],
                );
                if (
                    expr.args[2].type === "StringLiteral" &&
                    expr.args[2].value === "buffer"
                ) {
                    returnsBuffer = true;
                }
            }
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: "hash",
                meta: { returnsBuffer },
            };
            return ctx.setNodeType(expr, returnsBuffer ? T_BUFFER : T_STRING);
        }

        case "createHmac": {
            reqArgs(2, 2);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            requireStringOrBuffer(
                ctx,
                expr.args[1],
                scope,
                "crypto.createHmac",
            );
            expr.builtin = { mod: "crypto", kind: "call", name: "createHmac" };
            return ctx.setNodeType(expr, createHmacType());
        }

        case "getHashes":
            reqArgs(0, 0);
            expr.builtin = { mod: "crypto", kind: "call", name: "getHashes" };
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });

        case "getCiphers":
            reqArgs(0, 0);
            expr.builtin = { mod: "crypto", kind: "call", name: "getCiphers" };
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });

        case "getCipherInfo":
            reqArgs(1, 1);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: "getCipherInfo",
            };
            return ctx.setNodeType(expr, {
                kind: "Nullable",
                inner: createCipherInfoType(),
            });

        case "randomBytes":
            reqArgs(1, 1);
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtin = { mod: "crypto", kind: "call", name: "randomBytes" };
            return ctx.setNodeType(expr, T_BUFFER);

        case "randomFillSync":
        case "getRandomValues":
            reqArgs(1, 3);
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            if (expr.args.length >= 2) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            }
            if (expr.args.length === 3) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[2], scope),
                    expr.args[2],
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: "randomFillSync",
            };
            return ctx.setNodeType(expr, T_BUFFER);

        case "randomUUID":
            reqArgs(0, 1);
            if (expr.args.length === 1) {
                ctx.analyzeExpression(expr.args[0], scope);
            }
            expr.builtin = { mod: "crypto", kind: "call", name: "randomUUID" };
            return ctx.setNodeType(expr, T_STRING);

        case "randomInt":
            reqArgs(1, 2);
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            if (expr.args.length === 2) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            }
            expr.builtin = { mod: "crypto", kind: "call", name: "randomInt" };
            return ctx.setNodeType(expr, T_NUMBER);

        case "pbkdf2Sync":
            reqArgs(5, 5);
            requireStringOrBuffer(ctx, expr.args[0], scope, "pbkdf2Sync");
            requireStringOrBuffer(ctx, expr.args[1], scope, "pbkdf2Sync");
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[2], scope),
                expr.args[2],
            );
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[3], scope),
                expr.args[3],
            );
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[4], scope),
                expr.args[4],
            );
            expr.builtin = { mod: "crypto", kind: "call", name: "pbkdf2Sync" };
            return ctx.setNodeType(expr, T_BUFFER);

        case "hkdfSync":
            reqArgs(5, 5);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            requireStringOrBuffer(ctx, expr.args[1], scope, "hkdfSync");
            requireStringOrBuffer(ctx, expr.args[2], scope, "hkdfSync");
            requireStringOrBuffer(ctx, expr.args[3], scope, "hkdfSync");
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[4], scope),
                expr.args[4],
            );
            expr.builtin = { mod: "crypto", kind: "call", name: "hkdfSync" };
            return ctx.setNodeType(expr, T_BUFFER);

        case "scryptSync": {
            reqArgs(3, 4);
            requireStringOrBuffer(ctx, expr.args[0], scope, "scryptSync");
            requireStringOrBuffer(ctx, expr.args[1], scope, "scryptSync");
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[2], scope),
                expr.args[2],
            );
            if (expr.args.length === 4) {
                const ot = resolve(ctx.analyzeExpression(expr.args[3], scope));
                if (ot.kind === "Object") {
                    for (const k of [
                        "N",
                        "cost",
                        "r",
                        "blockSize",
                        "p",
                        "parallelization",
                    ]) {
                        if (ot.fields.has(k)) {
                            unify(T_NUMBER, ot.fields.get(k), expr.args[3]);
                        }
                    }
                }
            }
            expr.builtin = { mod: "crypto", kind: "call", name: "scryptSync" };
            return ctx.setNodeType(expr, T_BUFFER);
        }

        case "createCipheriv":
        case "createDecipheriv": {
            reqArgs(3, 3);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            requireStringOrBuffer(ctx, expr.args[1], scope, method);
            requireStringOrBuffer(ctx, expr.args[2], scope, method);
            const isDecipher = method === "createDecipheriv";
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: method,
                meta: { isDecipher },
            };
            return ctx.setNodeType(expr, createCipherType(isDecipher));
        }

        case "timingSafeEqual":
            reqArgs(2, 2);
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: "timingSafeEqual",
            };
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "checkPrimeSync": {
            reqArgs(1, 2);
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (
                !(
                    t.kind === "Concrete" &&
                    (t.name === PrimitiveType.NUMBER ||
                        t.name === PrimitiveType.BIGINT ||
                        t.name === PrimitiveType.BUFFER)
                )
            ) {
                unify(T_BIGINT, t, expr.args[0]);
            }
            if (expr.args.length === 2) {
                ctx.analyzeExpression(expr.args[1], scope);
            }
            expr.builtin = {
                mod: "crypto",
                kind: "call",
                name: "checkPrimeSync",
            };
            return ctx.setNodeType(expr, T_BOOLEAN);
        }

        default:
            throw new SemanticError(
                `Unsupported Node.js crypto method 'crypto.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}

export function tryAnalyzeNodeCryptoOpaqueMethod(ctx, expr, objType, scope) {
    const prop = expr.callee.property;

    if (objType.name === "Hash" || objType.name === "Hmac") {
        const isHmac = objType.name === "Hmac";
        if (prop === "update") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `${objType.name}.update() expects 1..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            requireStringOrBuffer(
                ctx,
                expr.args[0],
                scope,
                `${objType.name}.update`,
            );
            if (expr.args.length === 2) {
                unify(
                    T_STRING,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: isHmac ? "hmac.update" : "hash.update",
            };
            return ctx.setNodeType(expr, objType);
        }
        if (prop === "digest") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `${objType.name}.digest() expects 0..1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const hasEnc = expr.args.length === 1;
            if (hasEnc) {
                unify(
                    T_STRING,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: isHmac ? "hmac.digest" : "hash.digest",
                meta: { hasEnc },
            };
            return ctx.setNodeType(expr, hasEnc ? T_STRING : T_BUFFER);
        }
        if (!isHmac && prop === "copy") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Hash.copy() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            expr.builtin = { mod: "crypto", kind: "method", name: "hash.copy" };
            return ctx.setNodeType(expr, createHashType());
        }
        return null;
    }

    if (objType.name === "Cipheriv" || objType.name === "Decipheriv") {
        if (prop === "update") {
            if (expr.args.length < 1 || expr.args.length > 3) {
                throw new SemanticError(
                    `${objType.name}.update() expects 1..3 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const dataKind = requireStringOrBuffer(
                ctx,
                expr.args[0],
                scope,
                `${objType.name}.update`,
            );
            let hasOutEnc = false;
            let inEncArgIdx = -1;
            let outEncArgIdx = -1;
            if (dataKind === PrimitiveType.BUFFER) {
                // update(buf, [outputEncoding]) or update(buf, ignored, outputEncoding)
                if (expr.args.length === 2) {
                    unify(
                        T_STRING,
                        ctx.analyzeExpression(expr.args[1], scope),
                        expr.args[1],
                    );
                    hasOutEnc = true;
                    outEncArgIdx = 1;
                } else if (expr.args.length === 3) {
                    ctx.analyzeExpression(expr.args[1], scope);
                    unify(
                        T_STRING,
                        ctx.analyzeExpression(expr.args[2], scope),
                        expr.args[2],
                    );
                    hasOutEnc = true;
                    outEncArgIdx = 2;
                }
            } else {
                // update(str, [inputEncoding, [outputEncoding]])
                if (expr.args.length >= 2) {
                    unify(
                        T_STRING,
                        ctx.analyzeExpression(expr.args[1], scope),
                        expr.args[1],
                    );
                    inEncArgIdx = 1;
                }
                if (expr.args.length === 3) {
                    unify(
                        T_STRING,
                        ctx.analyzeExpression(expr.args[2], scope),
                        expr.args[2],
                    );
                    hasOutEnc = true;
                    outEncArgIdx = 2;
                }
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.update",
                meta: { hasOutEnc, inEncArgIdx, outEncArgIdx },
            };
            return ctx.setNodeType(expr, hasOutEnc ? T_STRING : T_BUFFER);
        }
        if (prop === "final") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `${objType.name}.final() expects 0..1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const hasOutEnc = expr.args.length === 1;
            if (hasOutEnc) {
                unify(
                    T_STRING,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.final",
                meta: { hasOutEnc },
            };
            return ctx.setNodeType(expr, hasOutEnc ? T_STRING : T_BUFFER);
        }
        if (prop === "setAAD") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `${objType.name}.setAAD() expects 1..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            requireStringOrBuffer(
                ctx,
                expr.args[0],
                scope,
                `${objType.name}.setAAD`,
            );
            if (expr.args.length === 2) {
                ctx.analyzeExpression(expr.args[1], scope);
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.setAAD",
            };
            return ctx.setNodeType(expr, objType);
        }
        if (prop === "getAuthTag" && objType.name === "Cipheriv") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Cipheriv.getAuthTag() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.getAuthTag",
            };
            return ctx.setNodeType(expr, T_BUFFER);
        }
        if (prop === "setAuthTag" && objType.name === "Decipheriv") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Decipheriv.setAuthTag() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.setAuthTag",
            };
            return ctx.setNodeType(expr, objType);
        }
        if (prop === "setAutoPadding") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `${objType.name}.setAutoPadding() expects 0..1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            if (expr.args.length === 1) {
                unify(
                    T_BOOLEAN,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
            }
            expr.builtin = {
                mod: "crypto",
                kind: "method",
                name: "cipher.setAutoPadding",
            };
            return ctx.setNodeType(expr, objType);
        }
        return null;
    }

    return null;
}
