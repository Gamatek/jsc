import {
    SemanticError,
    T_BOOLEAN,
    T_STRING,
    resolve,
    unify,
} from "../types.js";

export const NODE_PATH_EXPORTS = Object.freeze([
    "basename",
    "delimiter",
    "dirname",
    "extname",
    "format",
    "isAbsolute",
    "join",
    "matchesGlob",
    "normalize",
    "parse",
    "posix",
    "relative",
    "resolve",
    "sep",
    "toNamespacedPath",
    "win32",
]);

function createPathPartsType() {
    return {
        kind: "Object",
        fields: new Map([
            ["root", T_STRING],
            ["dir", T_STRING],
            ["base", T_STRING],
            ["ext", T_STRING],
            ["name", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

export function resolveNodePathCallTarget(callee) {
    if (callee.type === "Identifier") {
        if (callee.name.startsWith("__node_path__")) {
            return {
                method: callee.name.slice("__node_path__".length),
                mode: -1,
            };
        }
        if (callee.name.startsWith("__node_path_posix__")) {
            return {
                method: callee.name.slice("__node_path_posix__".length),
                mode: 0,
            };
        }
        if (callee.name.startsWith("__node_path_win32__")) {
            return {
                method: callee.name.slice("__node_path_win32__".length),
                mode: 1,
            };
        }
        return null;
    }
    if (callee.type === "MemberExpr") {
        const obj = callee.object;
        if (obj.type === "Identifier") {
            if (obj.name === "__node_path")
                return { method: callee.property, mode: -1 };
            if (
                obj.name === "__node_path_posix" ||
                obj.name === "__node_path__posix"
            ) {
                return { method: callee.property, mode: 0 };
            }
            if (
                obj.name === "__node_path_win32" ||
                obj.name === "__node_path__win32"
            ) {
                return { method: callee.property, mode: 1 };
            }
        }
        if (
            obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_path"
        ) {
            if (obj.property === "posix")
                return { method: callee.property, mode: 0 };
            if (obj.property === "win32")
                return { method: callee.property, mode: 1 };
        }
    }
    return null;
}

export function tryAnalyzeNodePathConstMember(ctx, expr, objType) {
    if (objType !== null) return null;
    const prop = expr.property;
    if (prop !== "sep" && prop !== "delimiter") return null;
    const obj = expr.object;
    let mode = null;
    if (obj.type === "Identifier") {
        if (obj.name === "__node_path") mode = -1;
        else if (
            obj.name === "__node_path_posix" ||
            obj.name === "__node_path__posix"
        )
            mode = 0;
        else if (
            obj.name === "__node_path_win32" ||
            obj.name === "__node_path__win32"
        )
            mode = 1;
    } else if (
        obj.type === "MemberExpr" &&
        obj.object.type === "Identifier" &&
        obj.object.name === "__node_path"
    ) {
        if (obj.property === "posix") mode = 0;
        else if (obj.property === "win32") mode = 1;
    }
    if (mode === null) return null;
    expr.builtin = { mod: "path", kind: "const", name: prop, meta: { mode } };
    return ctx.setNodeType(expr, T_STRING);
}

export function tryAnalyzeNodePathConstIdent(ctx, expr) {
    const map = {
        __node_path__sep: { prop: "sep", mode: -1 },
        __node_path__delimiter: { prop: "delimiter", mode: -1 },
        __node_path_posix__sep: { prop: "sep", mode: 0 },
        __node_path_posix__delimiter: { prop: "delimiter", mode: 0 },
        __node_path_win32__sep: { prop: "sep", mode: 1 },
        __node_path_win32__delimiter: { prop: "delimiter", mode: 1 },
    };
    const hit = map[expr.name];
    if (!hit) return null;
    expr.builtin = {
        mod: "path",
        kind: "const",
        name: hit.prop,
        meta: { mode: hit.mode },
    };
    return ctx.setNodeType(expr, T_STRING);
}

export function tryAnalyzeNodePathCall(ctx, expr, scope) {
    const target = resolveNodePathCallTarget(expr.callee);
    if (target === null) return null;
    const { method, mode } = target;
    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `path.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };
    const strArg = (i) => {
        const t = ctx.analyzeExpression(expr.args[i], scope);
        unify(T_STRING, t, expr.args[i]);
    };

    expr.builtin = { mod: "path", kind: "call", name: method, meta: { mode } };

    switch (method) {
        case "basename":
            reqArgs(1, 2);
            strArg(0);
            if (expr.args.length === 2) strArg(1);
            return ctx.setNodeType(expr, T_STRING);

        case "dirname":
        case "extname":
        case "normalize":
        case "toNamespacedPath":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_STRING);

        case "isAbsolute":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "join":
        case "resolve":
            for (let i = 0; i < expr.args.length; i++) strArg(i);
            return ctx.setNodeType(expr, T_STRING);

        case "relative":
            reqArgs(2, 2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, T_STRING);

        case "matchesGlob":
            reqArgs(2, 2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "parse":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, createPathPartsType());

        case "format": {
            reqArgs(1, 1);
            const arg = expr.args[0];
            const t = resolve(ctx.analyzeExpression(arg, scope));
            if (t.kind !== "Object") {
                throw new SemanticError(
                    "path.format() expects a pathObject",
                    arg.line,
                    arg.col,
                );
            }
            for (const key of ["root", "dir", "base", "name", "ext"]) {
                if (t.fields.has(key)) {
                    unify(T_STRING, t.fields.get(key), arg);
                }
            }
            return ctx.setNodeType(expr, T_STRING);
        }

        default:
            throw new SemanticError(
                `Unsupported Node.js path method 'path.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
