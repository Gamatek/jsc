import {
    PrimitiveType,
    SemanticError,
    T_BOOLEAN,
    T_BUFFER,
    T_NUMBER,
    T_STRING,
    T_VOID,
    createErrorType,
    createOpaqueType,
    resolve,
    unify,
} from "../types.js";

export const NODE_CHILD_PROCESS_EXPORTS = Object.freeze([
    "ChildProcess",
    "exec",
    "execFile",
    "execFileSync",
    "execSync",
    "spawn",
    "spawnSync",
]);

function createChildProcessType() {
    return createOpaqueType("ChildProcess");
}

function createChildStreamType() {
    return createOpaqueType("ChildStream");
}

function createSpawnSyncResultType(returnsString) {
    const outType = returnsString ? T_STRING : T_BUFFER;
    return {
        kind: "Object",
        fields: new Map([
            ["pid", T_NUMBER],
            ["stdout", outType],
            ["stderr", outType],
            ["status", T_NUMBER],
            ["signal", { kind: "Nullable", inner: T_STRING }],
            ["error", { kind: "Nullable", inner: createErrorType() }],
        ]),
        open: false,
        redirect: null,
    };
}

function analyzeOptionsObject(ctx, optNode, defaultReturnsString) {
    let returnsString = defaultReturnsString;
    if (optNode && optNode.type === "ObjectLiteral") {
        for (const p of optNode.properties) {
            if (p.spread) continue;
            if (p.key === "encoding" && p.value.type === "StringLiteral") {
                returnsString = p.value.value !== "buffer";
            }
        }
    }
    const ot = resolve(optNode.rawType);
    if (ot && ot.kind === "Object") {
        if (ot.fields.has("cwd"))
            unify(T_STRING, ot.fields.get("cwd"), optNode);
        if (ot.fields.has("encoding"))
            unify(T_STRING, ot.fields.get("encoding"), optNode);
        if (ot.fields.has("timeout"))
            unify(T_NUMBER, ot.fields.get("timeout"), optNode);
        if (ot.fields.has("input")) {
            const it = resolve(ot.fields.get("input"));
            if (
                !(
                    it.kind === "Concrete" &&
                    (it.name === PrimitiveType.STRING ||
                        it.name === PrimitiveType.BUFFER)
                )
            ) {
                unify(T_STRING, it, optNode);
            }
        }
        if (ot.fields.has("shell")) {
            const st = resolve(ot.fields.get("shell"));
            if (
                !(
                    st.kind === "Concrete" &&
                    (st.name === PrimitiveType.BOOLEAN ||
                        st.name === PrimitiveType.STRING)
                )
            ) {
                unify(T_BOOLEAN, st, optNode);
            }
        }
    }
    return { returnsString };
}

export function resolveNodeChildProcessCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_child_process__")
    ) {
        return callee.name.slice("__node_child_process__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_child_process"
    ) {
        return callee.property;
    }
    return null;
}

export function tryAnalyzeNodeChildProcessMember(ctx, expr, objType) {
    if (
        !objType ||
        objType.kind !== "Opaque" ||
        objType.name !== "ChildProcess"
    ) {
        return null;
    }
    switch (expr.property) {
        case "pid":
        case "exitCode":
            expr.builtin = {
                mod: "child_process",
                kind: "prop",
                name: `cp.${expr.property}`,
            };
            return ctx.setNodeType(expr, T_NUMBER);
        case "killed":
            expr.builtin = {
                mod: "child_process",
                kind: "prop",
                name: "cp.killed",
            };
            return ctx.setNodeType(expr, T_BOOLEAN);
        case "stdout":
        case "stderr":
            expr.builtin = {
                mod: "child_process",
                kind: "prop",
                name: `cp.${expr.property}`,
            };
            return ctx.setNodeType(expr, createChildStreamType());
        default:
            return null;
    }
}

export function tryAnalyzeNodeChildProcessOpaqueMethod(
    ctx,
    expr,
    objType,
    scope,
) {
    const prop = expr.callee.property;

    if (objType.name === "ChildProcess") {
        if (prop === "kill") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `ChildProcess.kill() expects 0..1 argument, got ${expr.args.length}`,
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
            expr.builtin = {
                mod: "child_process",
                kind: "method",
                name: "cp.kill",
            };
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "on" || prop === "once" || prop === "addListener") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `ChildProcess.${prop}() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            const cbType = ctx.analyzeExpression(expr.args[1], scope);
            const resolvedCb = resolve(cbType);
            const evName =
                expr.args[0].type === "StringLiteral"
                    ? expr.args[0].value
                    : "close";
            const arity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 0
                    ? 0
                    : evName === "spawn"
                      ? 0
                      : 1;
            const paramType = evName === "error" ? createErrorType() : T_NUMBER;
            unify(
                cbType,
                {
                    kind: "Fn",
                    params: arity === 0 ? [] : [paramType],
                    ret: T_VOID,
                },
                expr.args[1],
            );
            expr.builtin = {
                mod: "child_process",
                kind: "method",
                name: "cp.on",
                meta: { once: prop === "once" },
            };
            return ctx.setNodeType(expr, objType);
        }
        return null;
    }

    if (objType.name === "ChildStream") {
        if (prop === "on" || prop === "once" || prop === "addListener") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `ChildStream.${prop}() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            const cbType = ctx.analyzeExpression(expr.args[1], scope);
            const resolvedCb = resolve(cbType);
            const evName =
                expr.args[0].type === "StringLiteral"
                    ? expr.args[0].value
                    : "data";
            const arity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 0
                    ? 0
                    : evName === "end" || evName === "close"
                      ? 0
                      : 1;
            unify(
                cbType,
                {
                    kind: "Fn",
                    params: arity === 0 ? [] : [T_BUFFER],
                    ret: T_VOID,
                },
                expr.args[1],
            );
            expr.builtin = {
                mod: "child_process",
                kind: "method",
                name: "stream.on",
                meta: { once: prop === "once" },
            };
            return ctx.setNodeType(expr, objType);
        }
        return null;
    }

    return null;
}

export function tryAnalyzeNodeChildProcessCall(ctx, expr, scope) {
    const method = resolveNodeChildProcessCallTarget(expr.callee);
    if (method === null) return null;

    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `child_process.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    switch (method) {
        case "execSync": {
            reqArgs(1, 2);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            let returnsString = false;
            let optArgIdx = -1;
            if (expr.args.length === 2) {
                ctx.analyzeExpression(expr.args[1], scope);
                returnsString = analyzeOptionsObject(
                    ctx,
                    expr.args[1],
                    false,
                ).returnsString;
                optArgIdx = 1;
            }
            expr.builtin = {
                mod: "child_process",
                kind: "call",
                name: "execSync",
                meta: { returnsString, optArgIdx, useShell: true },
            };
            return ctx.setNodeType(expr, returnsString ? T_STRING : T_BUFFER);
        }

        case "execFileSync":
        case "spawnSync":
        case "spawn": {
            reqArgs(1, 3);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            let argsArgIdx = -1;
            let optArgIdx = -1;
            if (expr.args.length >= 2) {
                const t1 = resolve(ctx.analyzeExpression(expr.args[1], scope));
                if (t1.kind === "Array") {
                    unify(T_STRING, t1.elem, expr.args[1]);
                    argsArgIdx = 1;
                    if (expr.args.length === 3) {
                        ctx.analyzeExpression(expr.args[2], scope);
                        optArgIdx = 2;
                    }
                } else if (t1.kind === "Object") {
                    optArgIdx = 1;
                } else {
                    unify({ kind: "Array", elem: T_STRING }, t1, expr.args[1]);
                    argsArgIdx = 1;
                }
            }
            let returnsString = false;
            if (optArgIdx >= 0) {
                returnsString = analyzeOptionsObject(
                    ctx,
                    expr.args[optArgIdx],
                    false,
                ).returnsString;
            }
            expr.builtin = {
                mod: "child_process",
                kind: "call",
                name: method,
                meta: {
                    returnsString,
                    argsArgIdx,
                    optArgIdx,
                    useShell: false,
                },
            };
            if (method === "execFileSync") {
                return ctx.setNodeType(
                    expr,
                    returnsString ? T_STRING : T_BUFFER,
                );
            }
            if (method === "spawnSync") {
                return ctx.setNodeType(
                    expr,
                    createSpawnSyncResultType(returnsString),
                );
            }
            return ctx.setNodeType(expr, createChildProcessType());
        }

        case "exec":
        case "execFile": {
            const isExec = method === "exec";
            reqArgs(1, isExec ? 3 : 4);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            let argsArgIdx = -1;
            let optArgIdx = -1;
            let cbArgIdx = -1;

            for (let i = 1; i < expr.args.length; i++) {
                const ti = resolve(ctx.analyzeExpression(expr.args[i], scope));
                if (ti.kind === "Fn") {
                    cbArgIdx = i;
                } else if (!isExec && ti.kind === "Array" && argsArgIdx < 0) {
                    unify(T_STRING, ti.elem, expr.args[i]);
                    argsArgIdx = i;
                } else if (ti.kind === "Object" && optArgIdx < 0) {
                    optArgIdx = i;
                } else if (i === expr.args.length - 1 && cbArgIdx < 0) {
                    cbArgIdx = i;
                } else if (!isExec && argsArgIdx < 0) {
                    unify({ kind: "Array", elem: T_STRING }, ti, expr.args[i]);
                    argsArgIdx = i;
                }
            }

            let returnsString = true;
            if (optArgIdx >= 0) {
                returnsString = analyzeOptionsObject(
                    ctx,
                    expr.args[optArgIdx],
                    true,
                ).returnsString;
            }
            let cbArity = 0;
            if (cbArgIdx >= 0) {
                const cbNode = expr.args[cbArgIdx];
                const cbType = resolve(cbNode.rawType);
                const outT = returnsString ? T_STRING : T_BUFFER;
                const errT = { kind: "Nullable", inner: createErrorType() };
                if (cbType.kind === "Fn") {
                    cbArity = Math.min(3, cbType.params.length);
                } else {
                    cbArity = 3;
                }
                const params = [];
                if (cbArity >= 1) params.push(errT);
                if (cbArity >= 2) params.push(outT);
                if (cbArity >= 3) params.push(outT);
                unify(cbType, { kind: "Fn", params, ret: T_VOID }, cbNode);
            }

            expr.builtin = {
                mod: "child_process",
                kind: "call",
                name: method,
                meta: {
                    returnsString,
                    argsArgIdx,
                    optArgIdx,
                    cbArgIdx,
                    cbArity,
                    useShell: isExec,
                },
            };
            return ctx.setNodeType(expr, createChildProcessType());
        }

        default:
            throw new SemanticError(
                `Unsupported Node.js child_process method 'child_process.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
