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

export const NODE_BUFFER_EXPORTS = Object.freeze([
    "Blob",
    "Buffer",
    "File",
    "INSPECT_MAX_BYTES",
    "SlowBuffer",
    "atob",
    "btoa",
    "constants",
    "isAscii",
    "isUtf8",
    "kMaxLength",
    "kStringMaxLength",
    "transcode",
]);

export const NODE_BUFFER_NUMBER_CONSTANTS = Object.freeze({
    INSPECT_MAX_BYTES: 50,
    kMaxLength: 9007199254740991,
    kStringMaxLength: 536870888,
});

export const NODE_BUFFER_OBJ_CONSTANTS = Object.freeze({
    MAX_LENGTH: 9007199254740991,
    MAX_STRING_LENGTH: 536870888,
});

export function createBlobType(isFile = false) {
    return createOpaqueType(isFile ? "File" : "Blob");
}

export function resolveNodeBufferCallTarget(callee) {
    if (callee.type === "Identifier") {
        if (callee.name.startsWith("__node_buffer__")) {
            return {
                ns: "mod",
                method: callee.name.slice("__node_buffer__".length),
            };
        }
        if (callee.name === "atob" || callee.name === "btoa") {
            return { ns: "mod", method: callee.name };
        }
        return null;
    }
    if (callee.type === "MemberExpr") {
        const obj = callee.object;
        if (obj.type === "Identifier") {
            if (obj.name === "__node_buffer") {
                return { ns: "mod", method: callee.property };
            }
            if (
                obj.name === "Buffer" ||
                obj.name === "__node_buffer__Buffer" ||
                obj.name === "__node_buffer__SlowBuffer"
            ) {
                return { ns: "Buffer", method: callee.property };
            }
        }
        if (
            obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_buffer" &&
            (obj.property === "Buffer" || obj.property === "SlowBuffer")
        ) {
            return { ns: "Buffer", method: callee.property };
        }
    }
    return null;
}

export function tryAnalyzeNodeBufferConstIdent(ctx, expr) {
    if (expr.name.startsWith("__node_buffer__")) {
        const key = expr.name.slice("__node_buffer__".length);
        if (Object.hasOwn(NODE_BUFFER_NUMBER_CONSTANTS, key)) {
            expr.builtin = {
                mod: "buffer",
                kind: "numConst",
                name: key,
                meta: { value: NODE_BUFFER_NUMBER_CONSTANTS[key] },
            };
            return ctx.setNodeType(expr, T_NUMBER);
        }
    }
    return null;
}

export function tryAnalyzeNodeBufferMember(ctx, expr, objType) {
    if (
        objType?.kind === "Opaque" &&
        (objType.name === "Blob" || objType.name === "File")
    ) {
        if (
            expr.property === "size" ||
            expr.property === "type" ||
            (objType.name === "File" && expr.property === "name")
        ) {
            expr.builtin = {
                mod: "buffer",
                kind: "prop",
                name: `blob.${expr.property}`,
            };
            return ctx.setNodeType(
                expr,
                expr.property === "size" ? T_NUMBER : T_STRING,
            );
        }
        return null;
    }
    if (objType !== null) return null;
    const obj = expr.object;
    if (
        obj.type === "Identifier" &&
        obj.name === "__node_buffer" &&
        Object.hasOwn(NODE_BUFFER_NUMBER_CONSTANTS, expr.property)
    ) {
        expr.builtin = {
            mod: "buffer",
            kind: "numConst",
            name: expr.property,
            meta: { value: NODE_BUFFER_NUMBER_CONSTANTS[expr.property] },
        };
        return ctx.setNodeType(expr, T_NUMBER);
    }
    const isConstObj =
        (obj.type === "Identifier" &&
            obj.name === "__node_buffer__constants") ||
        (obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_buffer" &&
            obj.property === "constants");
    if (isConstObj) {
        if (Object.hasOwn(NODE_BUFFER_OBJ_CONSTANTS, expr.property)) {
            expr.builtin = {
                mod: "buffer",
                kind: "numConst",
                name: expr.property,
                meta: { value: NODE_BUFFER_OBJ_CONSTANTS[expr.property] },
            };
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported buffer constant 'constants.${expr.property}'`,
            expr.line,
            expr.col,
        );
    }
    return null;
}

export function tryAnalyzeNodeBufferNew(ctx, expr, scope) {
    if (expr.className === "Blob" || expr.className === "__node_buffer__Blob") {
        if (expr.args.length > 2) {
            throw new SemanticError(
                `new Blob() expects 0..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        if (expr.args.length >= 1) {
            ctx.analyzeExpression(expr.args[0], scope);
        }
        if (expr.args.length === 2) {
            const ot = resolve(ctx.analyzeExpression(expr.args[1], scope));
            if (ot.kind === "Object" && ot.fields.has("type")) {
                unify(T_STRING, ot.fields.get("type"), expr.args[1]);
            }
        }
        expr.builtin = { mod: "buffer", kind: "new", name: "Blob" };
        return ctx.setNodeType(expr, createBlobType(false));
    }
    if (expr.className === "File" || expr.className === "__node_buffer__File") {
        if (expr.args.length < 2 || expr.args.length > 3) {
            throw new SemanticError(
                `new File() expects 2..3 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        ctx.analyzeExpression(expr.args[0], scope);
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[1], scope),
            expr.args[1],
        );
        if (expr.args.length === 3) {
            const ot = resolve(ctx.analyzeExpression(expr.args[2], scope));
            if (ot.kind === "Object" && ot.fields.has("type")) {
                unify(T_STRING, ot.fields.get("type"), expr.args[2]);
            }
        }
        expr.builtin = { mod: "buffer", kind: "new", name: "File" };
        return ctx.setNodeType(expr, createBlobType(true));
    }
    return null;
}

export function tryAnalyzeBlobMethodCall(ctx, expr, objType, scope) {
    if (
        objType?.kind !== "Opaque" ||
        (objType.name !== "Blob" && objType.name !== "File")
    ) {
        return null;
    }
    const m = expr.callee.property;
    expr.builtin = { mod: "buffer", kind: "method", name: `blob.${m}` };
    if (m === "text") {
        const prom = { kind: "Promise", value: T_STRING };
        ctx.trackedPromises.push(prom);
        return ctx.setNodeType(expr, prom);
    }
    if (m === "bytes") {
        const prom = { kind: "Promise", value: T_BUFFER };
        ctx.trackedPromises.push(prom);
        return ctx.setNodeType(expr, prom);
    }
    if (m === "slice") {
        for (let i = 0; i < Math.min(2, expr.args.length); i++) {
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[i], scope),
                expr.args[i],
            );
        }
        if (expr.args.length >= 3) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[2], scope),
                expr.args[2],
            );
        }
        return ctx.setNodeType(expr, createBlobType(false));
    }
    throw new SemanticError(
        `Unsupported Blob method '.${m}()'`,
        expr.line,
        expr.col,
    );
}

export function tryAnalyzeNodeBufferCall(ctx, expr, scope) {
    const target = resolveNodeBufferCallTarget(expr.callee);
    if (target === null) return null;
    const { ns, method } = target;
    const req = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const exp = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `${ns === "Buffer" ? "Buffer." : "buffer."}${method}() expects ${exp} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    if (ns === "Buffer") {
        const meta = {};
        expr.builtin = { mod: "buffer", kind: "static", name: method, meta };
        switch (method) {
            case "from": {
                req(1, 2);
                const t0 = resolve(ctx.analyzeExpression(expr.args[0], scope));
                if (
                    t0.kind === "Concrete" &&
                    t0.name === PrimitiveType.STRING
                ) {
                    meta.fromMode = "string";
                    if (expr.args.length === 2) {
                        unify(
                            T_STRING,
                            ctx.analyzeExpression(expr.args[1], scope),
                            expr.args[1],
                        );
                    }
                } else if (t0.kind === "Array") {
                    unify(T_NUMBER, t0.elem, expr.args[0]);
                    meta.fromMode = "array";
                } else if (
                    t0.kind === "Concrete" &&
                    t0.name === PrimitiveType.BUFFER
                ) {
                    meta.fromMode = "buffer";
                } else {
                    unify(T_STRING, t0, expr.args[0]);
                    meta.fromMode = "string";
                }
                return ctx.setNodeType(expr, T_BUFFER);
            }
            case "alloc":
            case "allocUnsafe":
                req(1, 2);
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
                return ctx.setNodeType(expr, T_BUFFER);
            case "concat": {
                req(1, 1);
                const lt = ctx.analyzeExpression(expr.args[0], scope);
                unify({ kind: "Array", elem: T_BUFFER }, lt, expr.args[0]);
                return ctx.setNodeType(expr, T_BUFFER);
            }
            case "isBuffer": {
                req(1, 1);
                const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
                meta.isBufferResult =
                    t.kind === "Concrete" && t.name === PrimitiveType.BUFFER;
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            case "byteLength":
                req(1, 2);
                unify(
                    T_STRING,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
                if (expr.args.length === 2) {
                    unify(
                        T_STRING,
                        ctx.analyzeExpression(expr.args[1], scope),
                        expr.args[1],
                    );
                }
                return ctx.setNodeType(expr, T_NUMBER);
            case "compare":
                req(2, 2);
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
                return ctx.setNodeType(expr, T_NUMBER);
            default:
                throw new SemanticError(
                    `Unsupported Buffer method 'Buffer.${method}()'`,
                    expr.line,
                    expr.col,
                );
        }
    }

    expr.builtin = { mod: "buffer", kind: "call", name: method };
    switch (method) {
        case "SlowBuffer":
            req(1, 1);
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BUFFER);
        case "atob":
        case "btoa":
            req(1, 1);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_STRING);
        case "isAscii":
        case "isUtf8":
            req(1, 1);
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);
        case "transcode":
            req(3, 3);
            unify(
                T_BUFFER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[2], scope),
                expr.args[2],
            );
            return ctx.setNodeType(expr, T_BUFFER);
        default:
            throw new SemanticError(
                `Unsupported Node.js buffer method 'buffer.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
