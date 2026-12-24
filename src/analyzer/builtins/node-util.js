import {
    PrimitiveType,
    SemanticError,
    T_BOOLEAN,
    T_BUFFER,
    T_NUMBER,
    T_STRING,
    T_VOID,
    createOpaqueType,
    resolve,
    unify,
} from "../types.js";

export const NODE_UTIL_EXPORTS = Object.freeze([
    "MIMEType",
    "TextDecoder",
    "TextEncoder",
    "format",
    "getSystemErrorMessage",
    "getSystemErrorName",
    "inherits",
    "inspect",
    "isArray",
    "isDeepStrictEqual",
    "parseEnv",
    "setTraceSigInt",
    "stripVTControlCharacters",
    "styleText",
    "toUSVString",
    "types",
]);

function createMimeTypeObj() {
    return {
        kind: "Object",
        fields: new Map([
            ["type", T_STRING],
            ["subtype", T_STRING],
            ["essence", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

function createTextEncoderType() {
    return createOpaqueType("TextEncoder");
}

function createTextDecoderType() {
    return createOpaqueType("TextDecoder");
}

export function tryAnalyzeNodeUtilMember(ctx, expr, objType) {
    if (
        objType?.kind === "Opaque" &&
        (objType.name === "TextEncoder" || objType.name === "TextDecoder") &&
        expr.property === "encoding"
    ) {
        expr.builtin = { mod: "util", kind: "prop", name: "codec.encoding" };
        return ctx.setNodeType(expr, T_STRING);
    }
    return null;
}

export function resolveNodeUtilCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_util__")
    ) {
        return { ns: "mod", method: callee.name.slice("__node_util__".length) };
    }
    if (callee.type === "MemberExpr") {
        const obj = callee.object;
        if (obj.type === "Identifier") {
            if (obj.name === "__node_util")
                return { ns: "mod", method: callee.property };
            if (obj.name === "__node_util__types")
                return { ns: "types", method: callee.property };
        }
        if (
            obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_util" &&
            obj.property === "types"
        ) {
            return { ns: "types", method: callee.property };
        }
    }
    return null;
}

export function tryAnalyzeNodeUtilNew(ctx, expr, scope) {
    if (
        expr.className === "TextEncoder" ||
        expr.className === "__node_util__TextEncoder"
    ) {
        expr.builtin = { mod: "util", kind: "new", name: "TextEncoder" };
        return ctx.setNodeType(expr, createTextEncoderType());
    }
    if (
        expr.className === "TextDecoder" ||
        expr.className === "__node_util__TextDecoder"
    ) {
        if (expr.args.length > 1) {
            throw new SemanticError(
                `new TextDecoder() expects 0..1 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        if (expr.args.length === 1) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
        }
        expr.builtin = { mod: "util", kind: "new", name: "TextDecoder" };
        return ctx.setNodeType(expr, createTextDecoderType());
    }
    if (
        expr.className === "MIMEType" ||
        expr.className === "__node_util__MIMEType"
    ) {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `new MIMEType() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtin = { mod: "util", kind: "new", name: "MIMEType" };
        return ctx.setNodeType(expr, createMimeTypeObj());
    }
    return null;
}

export function tryAnalyzeTextCodecMethod(ctx, expr, objType, scope) {
    if (objType?.kind !== "Opaque") return null;
    if (objType.name === "TextEncoder" && expr.callee.property === "encode") {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `TextEncoder.encode() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtin = { mod: "util", kind: "method", name: "encode" };
        return ctx.setNodeType(expr, T_BUFFER);
    }
    if (objType.name === "TextDecoder" && expr.callee.property === "decode") {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `TextDecoder.decode() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_BUFFER,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtin = { mod: "util", kind: "method", name: "decode" };
        return ctx.setNodeType(expr, T_STRING);
    }
    return null;
}

export function tryAnalyzeNodeUtilCall(ctx, expr, scope) {
    const target = resolveNodeUtilCallTarget(expr.callee);
    if (target === null) return null;
    const { ns, method } = target;
    if (ns === "types") {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `util.types.${method}() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
        let constVal = false;
        switch (method) {
            case "isRegExp":
                constVal =
                    t.kind === "Concrete" && t.name === PrimitiveType.REGEXP;
                break;
            case "isPromise":
                constVal = t.kind === "Promise";
                break;
            case "isMap":
                constVal = t.kind === "Map";
                break;
            case "isSet":
                constVal = t.kind === "Set";
                break;
            case "isUint8Array":
            case "isTypedArray":
            case "isArrayBufferView":
                constVal =
                    t.kind === "Concrete" && t.name === PrimitiveType.BUFFER;
                break;
            case "isNativeError":
                constVal =
                    t.kind === "Object" &&
                    t.fields.has("name") &&
                    t.fields.has("message");
                break;
            case "isDate":
            case "isArrayBuffer":
            case "isAnyArrayBuffer":
            case "isBoxedPrimitive":
            case "isModuleNamespaceObject":
            case "isAsyncFunction":
                constVal = false;
                break;
            default:
                throw new SemanticError(
                    `Unsupported util.types method 'util.types.${method}()'`,
                    expr.line,
                    expr.col,
                );
        }
        expr.builtin = {
            mod: "util",
            kind: "types",
            name: method,
            meta: { value: constVal },
        };
        return ctx.setNodeType(expr, T_BOOLEAN);
    }

    const meta = {};
    expr.builtin = { mod: "util", kind: "call", name: method, meta };
    switch (method) {
        case "format":
            if (expr.args.length < 1) {
                throw new SemanticError(
                    "util.format() expects at least 1 argument",
                    expr.line,
                    expr.col,
                );
            }
            if (expr.args[0].type === "SpreadElement") {
                throw new SemanticError(
                    "Spread argument as first argument to util.format() is not supported",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            ctx.analyzeExpression(expr.args[0], scope);
            for (let i = 1; i < expr.args.length; i++) {
                const arg = expr.args[i];
                if (arg.type === "SpreadElement") {
                    const spreadType = ctx.analyzeExpression(
                        arg.argument,
                        scope,
                    );
                    unify(
                        spreadType,
                        { kind: "Array", elem: ctx.freshTypeVar() },
                        arg.argument,
                    );
                } else {
                    ctx.analyzeExpression(arg, scope);
                }
            }
            return ctx.setNodeType(expr, T_STRING);

        case "inspect":
            if (expr.args.length < 1) {
                throw new SemanticError(
                    "util.inspect() expects at least 1 argument",
                    expr.line,
                    expr.col,
                );
            }
            ctx.analyzeExpression(expr.args[0], scope);
            return ctx.setNodeType(expr, T_STRING);

        case "isArray": {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    "util.isArray() expects 1 argument",
                    expr.line,
                    expr.col,
                );
            }
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            meta.isArrayResult = t.kind === "Array" || t.kind === "Tuple";
            return ctx.setNodeType(expr, T_BOOLEAN);
        }

        case "isDeepStrictEqual": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    "util.isDeepStrictEqual() expects 2 arguments",
                    expr.line,
                    expr.col,
                );
            }
            const a = ctx.analyzeExpression(expr.args[0], scope);
            const b = ctx.analyzeExpression(expr.args[1], scope);
            unify(a, b, expr);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }

        case "stripVTControlCharacters":
        case "toUSVString":
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `util.${method}() expects 1 argument`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_STRING);

        case "styleText":
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    "util.styleText() expects 2 arguments",
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            return ctx.setNodeType(expr, T_STRING);

        case "getSystemErrorName":
        case "getSystemErrorMessage":
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `util.${method}() expects 1 argument`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_STRING);

        case "parseEnv":
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    "util.parseEnv() expects 1 argument",
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, {
                kind: "Map",
                key: T_STRING,
                val: T_STRING,
            });

        case "inherits":
        case "setTraceSigInt":
            for (const arg of expr.args) ctx.analyzeExpression(arg, scope);
            return ctx.setNodeType(expr, T_VOID);

        default:
            throw new SemanticError(
                `Unsupported Node.js util method 'util.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
