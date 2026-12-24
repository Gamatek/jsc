import {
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

export const NODE_URL_EXPORTS = Object.freeze([
    "URL",
    "URLPattern",
    "URLSearchParams",
    "Url",
    "domainToASCII",
    "domainToUnicode",
    "fileURLToPath",
    "fileURLToPathBuffer",
    "format",
    "parse",
    "pathToFileURL",
    "resolve",
    "resolveObject",
    "urlToHttpOptions",
]);

export function createUrlObjectType() {
    return {
        kind: "Object",
        fields: new Map([
            ["href", T_STRING],
            ["protocol", T_STRING],
            ["origin", T_STRING],
            ["username", T_STRING],
            ["password", T_STRING],
            ["host", T_STRING],
            ["hostname", T_STRING],
            ["port", T_STRING],
            ["pathname", T_STRING],
            ["search", T_STRING],
            ["hash", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

function createLegacyUrlType() {
    return {
        kind: "Object",
        fields: new Map([
            ["href", T_STRING],
            ["protocol", T_STRING],
            ["host", T_STRING],
            ["hostname", T_STRING],
            ["port", T_STRING],
            ["pathname", T_STRING],
            ["path", T_STRING],
            ["search", T_STRING],
            ["query", T_STRING],
            ["hash", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

function createHttpOptionsType() {
    return {
        kind: "Object",
        fields: new Map([
            ["protocol", T_STRING],
            ["hostname", T_STRING],
            ["host", T_STRING],
            ["port", T_STRING],
            ["path", T_STRING],
            ["pathname", T_STRING],
            ["search", T_STRING],
            ["hash", T_STRING],
            ["auth", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

export function createUrlSearchParamsType() {
    return createOpaqueType("URLSearchParams");
}

export function tryAnalyzeNodeUrlMember(ctx, expr, objType) {
    if (
        objType?.kind === "Opaque" &&
        objType.name === "URLSearchParams" &&
        expr.property === "size"
    ) {
        expr.builtin = { mod: "url", kind: "prop", name: "usp.size" };
        return ctx.setNodeType(expr, T_NUMBER);
    }
    return null;
}

export function tryAnalyzeUspMethodCall(ctx, expr, objType, scope) {
    if (objType?.kind !== "Opaque" || objType.name !== "URLSearchParams") {
        return null;
    }
    const m = expr.callee.property;
    const req = (n) => {
        if (expr.args.length !== n) {
            throw new SemanticError(
                `URLSearchParams.${m}() expects ${n} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };
    const strArg = (i) => {
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[i], scope),
            expr.args[i],
        );
    };
    expr.builtin = { mod: "url", kind: "method", name: `usp.${m}` };
    switch (m) {
        case "get":
            req(1);
            strArg(0);
            return ctx.setNodeType(expr, { kind: "Nullable", inner: T_STRING });
        case "has":
            req(1);
            strArg(0);
            return ctx.setNodeType(expr, T_BOOLEAN);
        case "set":
        case "append":
            req(2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, T_VOID);
        case "delete":
            req(1);
            strArg(0);
            return ctx.setNodeType(expr, T_VOID);
        case "toString":
            req(0);
            return ctx.setNodeType(expr, T_STRING);
        default:
            throw new SemanticError(
                `Unsupported URLSearchParams method '${m}()'`,
                expr.line,
                expr.col,
            );
    }
}

export function resolveNodeUrlCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_url__")
    ) {
        return callee.name.slice("__node_url__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_url"
    ) {
        return callee.property;
    }
    return null;
}

export function createUrlPatternType() {
    return createOpaqueType("URLPattern");
}

export function tryAnalyzeUrlPatMethodCall(ctx, expr, objType, scope) {
    if (objType?.kind !== "Opaque" || objType.name !== "URLPattern") {
        return null;
    }
    const m = expr.callee.property;
    if (m === "test") {
        if (expr.args.length < 1 || expr.args.length > 2) {
            throw new SemanticError(
                `URLPattern.test() expects 1..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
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
        expr.builtin = { mod: "url", kind: "method", name: "urlpat.test" };
        return ctx.setNodeType(expr, T_BOOLEAN);
    }
    throw new SemanticError(
        `Unsupported URLPattern method '${m}()'`,
        expr.line,
        expr.col,
    );
}

export function tryAnalyzeNodeUrlOpaqueMethod(ctx, expr, objType, scope) {
    return (
        tryAnalyzeUspMethodCall(ctx, expr, objType, scope) ??
        tryAnalyzeUrlPatMethodCall(ctx, expr, objType, scope)
    );
}

export function tryAnalyzeNodeUrlNew(ctx, expr, scope) {
    if (expr.className === "Url" || expr.className === "__node_url__Url") {
        if (expr.args.length !== 0) {
            throw new SemanticError(
                `new Url() expects 0 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        expr.builtin = { mod: "url", kind: "new", name: "Url" };
        return ctx.setNodeType(expr, createLegacyUrlType());
    }
    if (
        expr.className === "URLPattern" ||
        expr.className === "__node_url__URLPattern"
    ) {
        if (expr.args.length < 1 || expr.args.length > 2) {
            throw new SemanticError(
                `new URLPattern() expects 1..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        let initIsObj = false;
        const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
        if (t.kind === "Object") {
            for (const key of [
                "protocol",
                "hostname",
                "port",
                "pathname",
                "search",
                "hash",
            ]) {
                if (t.fields.has(key))
                    unify(T_STRING, t.fields.get(key), expr.args[0]);
            }
            initIsObj = true;
        } else {
            unify(T_STRING, t, expr.args[0]);
        }
        if (expr.args.length === 2) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
        }
        expr.builtin = {
            mod: "url",
            kind: "new",
            name: "URLPattern",
            meta: { initIsObj },
        };
        return ctx.setNodeType(expr, createUrlPatternType());
    }
    if (expr.className === "URL" || expr.className === "__node_url__URL") {
        if (expr.args.length < 1 || expr.args.length > 2) {
            throw new SemanticError(
                `new URL() expects 1..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        let baseIsObj = false;
        if (expr.args.length === 2) {
            const bt = resolve(ctx.analyzeExpression(expr.args[1], scope));
            if (bt.kind === "Object" && bt.fields.has("href")) {
                baseIsObj = true;
            } else {
                unify(T_STRING, bt, expr.args[1]);
            }
        }
        expr.builtin = {
            mod: "url",
            kind: "new",
            name: "URL",
            meta: { baseIsObj },
        };
        return ctx.setNodeType(expr, createUrlObjectType());
    }
    if (
        expr.className === "URLSearchParams" ||
        expr.className === "__node_url__URLSearchParams"
    ) {
        if (expr.args.length > 1) {
            throw new SemanticError(
                `new URLSearchParams() expects 0..1 arguments, got ${expr.args.length}`,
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
        expr.builtin = { mod: "url", kind: "new", name: "URLSearchParams" };
        return ctx.setNodeType(expr, createUrlSearchParamsType());
    }
    return null;
}

export function tryAnalyzeNodeUrlCall(ctx, expr, scope) {
    const method = resolveNodeUrlCallTarget(expr.callee);
    if (method === null) return null;
    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `url.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };
    const strArg = (i) => {
        unify(
            T_STRING,
            ctx.analyzeExpression(expr.args[i], scope),
            expr.args[i],
        );
    };

    const meta = {};
    expr.builtin = { mod: "url", kind: "call", name: method, meta };

    switch (method) {
        case "fileURLToPath": {
            reqArgs(1, 1);
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (t.kind === "Object" && t.fields.has("href")) {
                meta.urlArgIsObj = true;
            } else {
                unify(T_STRING, t, expr.args[0]);
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        case "fileURLToPathBuffer": {
            reqArgs(1, 1);
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (t.kind === "Object" && t.fields.has("href")) {
                meta.urlArgIsObj = true;
            } else {
                unify(T_STRING, t, expr.args[0]);
            }
            return ctx.setNodeType(expr, T_BUFFER);
        }
        case "pathToFileURL":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, createUrlObjectType());

        case "parse":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, createLegacyUrlType());

        case "resolve":
            reqArgs(2, 2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, T_STRING);

        case "resolveObject":
            reqArgs(2, 2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, createLegacyUrlType());

        case "domainToASCII":
        case "domainToUnicode":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_STRING);

        case "format": {
            reqArgs(1, 1);
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (t.kind !== "Object") {
                throw new SemanticError(
                    "url.format() expects a URL object",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            return ctx.setNodeType(expr, T_STRING);
        }

        case "urlToHttpOptions": {
            reqArgs(1, 1);
            const t = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (
                t.kind !== "Object" ||
                !t.fields.has("protocol") ||
                !t.fields.has("hostname")
            ) {
                throw new SemanticError(
                    "url.urlToHttpOptions() expects a URL object",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            return ctx.setNodeType(expr, createHttpOptionsType());
        }

        default:
            throw new SemanticError(
                `Unsupported Node.js url method 'url.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
