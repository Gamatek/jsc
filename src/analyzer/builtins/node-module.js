import {
    SemanticError,
    T_BOOLEAN,
    T_NUMBER,
    T_STRING,
    T_VOID,
    unify,
} from "../types.js";

export const NODE_MODULE_EXPORTS = Object.freeze([
    "builtinModules",
    "constants",
    "findPackageJSON",
    "flushCompileCache",
    "getCompileCacheDir",
    "globalPaths",
    "isBuiltin",
    "syncBuiltinESMExports",
]);

export const NODE_MODULE_COMPILE_CACHE_STATUS = Object.freeze({
    FAILED: 0,
    ENABLED: 1,
    ALREADY_ENABLED: 2,
    DISABLED: 3,
});

export function resolveNodeModuleCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_module__")
    ) {
        return callee.name.slice("__node_module__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_module"
    ) {
        return callee.property;
    }
    return null;
}

export function tryAnalyzeNodeModuleIdent(ctx, expr) {
    if (expr.name === "__node_module__builtinModules") {
        expr.builtin = { mod: "module", kind: "const", name: "builtinModules" };
        return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
    }
    if (expr.name === "__node_module__globalPaths") {
        expr.builtin = { mod: "module", kind: "const", name: "globalPaths" };
        return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
    }
    return null;
}

export function tryAnalyzeNodeModuleMember(ctx, expr, objType) {
    if (objType !== null) return null;
    const obj = expr.object;
    if (obj.type === "Identifier" && obj.name === "__node_module") {
        if (
            expr.property === "builtinModules" ||
            expr.property === "globalPaths"
        ) {
            expr.builtin = {
                mod: "module",
                kind: "const",
                name: expr.property,
            };
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        }
    }
    const isCacheStatus =
        obj.type === "MemberExpr" &&
        obj.property === "compileCacheStatus" &&
        ((obj.object.type === "Identifier" &&
            obj.object.name === "__node_module__constants") ||
            (obj.object.type === "MemberExpr" &&
                obj.object.object.type === "Identifier" &&
                obj.object.object.name === "__node_module" &&
                obj.object.property === "constants"));
    if (isCacheStatus) {
        if (Object.hasOwn(NODE_MODULE_COMPILE_CACHE_STATUS, expr.property)) {
            expr.builtin = {
                mod: "module",
                kind: "numConst",
                name: expr.property,
                meta: {
                    value: NODE_MODULE_COMPILE_CACHE_STATUS[expr.property],
                },
            };
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported module constant 'constants.compileCacheStatus.${expr.property}'`,
            expr.line,
            expr.col,
        );
    }
    return null;
}

export function tryAnalyzeNodeModuleCall(ctx, expr, scope) {
    const method = resolveNodeModuleCallTarget(expr.callee);
    if (method === null) return null;

    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `module.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    expr.builtin = { mod: "module", kind: "call", name: method };

    switch (method) {
        case "isBuiltin":
            reqArgs(1, 1);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "findPackageJSON":
            reqArgs(1, 2);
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
            return ctx.setNodeType(expr, {
                kind: "Nullable",
                inner: T_STRING,
            });

        case "getCompileCacheDir":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, {
                kind: "Nullable",
                inner: T_STRING,
            });

        case "flushCompileCache":
        case "syncBuiltinESMExports":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, T_VOID);

        default:
            throw new SemanticError(
                `Unsupported Node.js module method 'module.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
