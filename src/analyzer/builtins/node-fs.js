import {
    SemanticError,
    T_BOOLEAN,
    T_NUMBER,
    T_STRING,
    T_VOID,
    resolve,
    unify,
} from "../types.js";

export const NODE_FS_EXPORTS = Object.freeze([
    "existsSync",
    "readFileSync",
    "writeFileSync",
    "appendFileSync",
    "unlinkSync",
    "renameSync",
    "copyFileSync",
    "mkdirSync",
    "rmdirSync",
    "rmSync",
    "readdirSync",
    "statSync",
    "lstatSync",
    "realpathSync",
    "accessSync",
    "mkdtempSync",
    "constants",
]);

export const NODE_FS_CONSTANTS = Object.freeze({
    F_OK: 0,
    X_OK: 1,
    W_OK: 2,
    R_OK: 4,
    COPYFILE_EXCL: 1,
    COPYFILE_FICLONE: 2,
    COPYFILE_FICLONE_FORCE: 4,
});

function createStatsType() {
    return {
        kind: "Object",
        fields: new Map([
            ["size", T_NUMBER],
            ["mtimeMs", T_NUMBER],
            ["mode", T_NUMBER],
            ["isFile", { kind: "Fn", params: [], ret: T_BOOLEAN }],
            ["isDirectory", { kind: "Fn", params: [], ret: T_BOOLEAN }],
            ["isSymbolicLink", { kind: "Fn", params: [], ret: T_BOOLEAN }],
        ]),
        open: false,
        redirect: null,
    };
}

function validateFsOptionsArg(ctx, optNode, allowedKeys, scope, methodName) {
    if (optNode.type === "ObjectLiteral") {
        for (const prop of optNode.properties) {
            if (prop.spread) continue;
            if (!allowedKeys.has(prop.key)) continue;
            const expected = allowedKeys.get(prop.key);
            const t = ctx.analyzeExpression(prop.value, scope);
            unify(expected, t, prop.value);
        }
        return;
    }
    const t = resolve(ctx.analyzeExpression(optNode, scope));
    if (t.kind === "Object") {
        for (const [k, expected] of allowedKeys.entries()) {
            if (t.fields.has(k)) {
                unify(expected, t.fields.get(k), optNode);
            }
        }
        return;
    }
    throw new SemanticError(
        `fs.${methodName}() options must be an object`,
        optNode.line,
        optNode.col,
    );
}

export function tryAnalyzeNodeFsConstantsMember(ctx, expr) {
    const obj = expr.object;
    const isConstantsObj =
        (obj.type === "Identifier" && obj.name === "__node_fs__constants") ||
        (obj.type === "MemberExpr" &&
            obj.object.type === "Identifier" &&
            obj.object.name === "__node_fs" &&
            obj.property === "constants");
    if (!isConstantsObj) return null;
    if (Object.hasOwn(NODE_FS_CONSTANTS, expr.property)) {
        expr.mathConstantValue = NODE_FS_CONSTANTS[expr.property];
        return ctx.setNodeType(expr, T_NUMBER);
    }
    throw new SemanticError(
        `Unsupported fs constant 'fs.constants.${expr.property}'`,
        expr.line,
        expr.col,
    );
}

export function tryAnalyzeNodeFsCall(ctx, expr, method, scope) {
    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `fs.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    const strArg = (i) => {
        const t = ctx.analyzeExpression(expr.args[i], scope);
        unify(T_STRING, t, expr.args[i]);
    };

    expr.nodeFsMethod = method;

    switch (method) {
        case "existsSync":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "readFileSync":
            reqArgs(1, 2);
            strArg(0);
            if (expr.args.length === 2) {
                const opt = expr.args[1];
                const t = resolve(ctx.analyzeExpression(opt, scope));
                if (t.kind === "Concrete" && t.name === "string") {
                    // encoding string (e.g. "utf8")
                } else if (t.kind === "Object" && t.fields.has("encoding")) {
                    unify(T_STRING, t.fields.get("encoding"), opt);
                } else if (t.kind !== "Object") {
                    unify(T_STRING, t, opt);
                }
            }
            return ctx.setNodeType(expr, T_STRING);

        case "writeFileSync":
        case "appendFileSync":
            reqArgs(2, 3);
            strArg(0);
            strArg(1);
            if (expr.args.length === 3) {
                const opt = expr.args[2];
                const t = resolve(ctx.analyzeExpression(opt, scope));
                if (t.kind === "Object" && t.fields.has("encoding")) {
                    unify(T_STRING, t.fields.get("encoding"), opt);
                } else if (t.kind !== "Object") {
                    unify(T_STRING, t, opt);
                }
            }
            return ctx.setNodeType(expr, T_VOID);

        case "unlinkSync":
        case "rmdirSync":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_VOID);

        case "renameSync":
            reqArgs(2, 2);
            strArg(0);
            strArg(1);
            return ctx.setNodeType(expr, T_VOID);

        case "copyFileSync":
            reqArgs(2, 3);
            strArg(0);
            strArg(1);
            if (expr.args.length === 3) {
                const modeT = ctx.analyzeExpression(expr.args[2], scope);
                unify(T_NUMBER, modeT, expr.args[2]);
            }
            return ctx.setNodeType(expr, T_VOID);

        case "mkdirSync":
            reqArgs(1, 2);
            strArg(0);
            if (expr.args.length === 2) {
                const opt = expr.args[1];
                const t = resolve(ctx.analyzeExpression(opt, scope));
                if (t.kind === "Object") {
                    if (t.fields.has("recursive")) {
                        unify(T_BOOLEAN, t.fields.get("recursive"), opt);
                    }
                    if (t.fields.has("mode")) {
                        unify(T_NUMBER, t.fields.get("mode"), opt);
                    }
                } else {
                    unify(T_NUMBER, t, opt);
                }
            }
            return ctx.setNodeType(expr, T_VOID);

        case "rmSync":
            reqArgs(1, 2);
            strArg(0);
            if (expr.args.length === 2) {
                validateFsOptionsArg(
                    ctx,
                    expr.args[1],
                    new Map([
                        ["recursive", T_BOOLEAN],
                        ["force", T_BOOLEAN],
                    ]),
                    scope,
                    method,
                );
            }
            return ctx.setNodeType(expr, T_VOID);

        case "readdirSync":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });

        case "statSync":
        case "lstatSync":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, createStatsType());

        case "realpathSync":
        case "mkdtempSync":
            reqArgs(1, 1);
            strArg(0);
            return ctx.setNodeType(expr, T_STRING);

        case "accessSync":
            reqArgs(1, 2);
            strArg(0);
            if (expr.args.length === 2) {
                const modeT = ctx.analyzeExpression(expr.args[1], scope);
                unify(T_NUMBER, modeT, expr.args[1]);
            }
            return ctx.setNodeType(expr, T_VOID);

        default:
            throw new SemanticError(
                `Unsupported Node.js fs method 'fs.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
