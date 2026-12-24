import {
    SemanticError,
    T_BOOLEAN,
    T_NUMBER,
    T_STRING,
    T_VOID,
    unify,
} from "../types.js";

export const NODE_OS_EXPORTS = Object.freeze([
    "EOL",
    "arch",
    "availableParallelism",
    "constants",
    "cpus",
    "devNull",
    "endianness",
    "freemem",
    "getPriority",
    "homedir",
    "hostname",
    "loadavg",
    "machine",
    "networkInterfaces",
    "platform",
    "release",
    "setPriority",
    "tmpdir",
    "totalmem",
    "type",
    "uptime",
    "userInfo",
    "version",
]);

export const NODE_OS_PRIORITY_CONSTANTS = Object.freeze({
    PRIORITY_LOW: 19,
    PRIORITY_BELOW_NORMAL: 10,
    PRIORITY_NORMAL: 0,
    PRIORITY_ABOVE_NORMAL: -7,
    PRIORITY_HIGH: -14,
    PRIORITY_HIGHEST: -20,
});

function createUserInfoType() {
    return {
        kind: "Object",
        fields: new Map([
            ["uid", T_NUMBER],
            ["gid", T_NUMBER],
            ["username", T_STRING],
            ["homedir", T_STRING],
            ["shell", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

function createCpuType() {
    const times = {
        kind: "Object",
        fields: new Map([
            ["user", T_NUMBER],
            ["nice", T_NUMBER],
            ["sys", T_NUMBER],
            ["idle", T_NUMBER],
            ["irq", T_NUMBER],
        ]),
        open: false,
        redirect: null,
    };
    return {
        kind: "Object",
        fields: new Map([
            ["model", T_STRING],
            ["speed", T_NUMBER],
            ["times", times],
        ]),
        open: false,
        redirect: null,
    };
}

function createNetIfaceType() {
    return {
        kind: "Object",
        fields: new Map([
            ["address", T_STRING],
            ["netmask", T_STRING],
            ["family", T_STRING],
            ["mac", T_STRING],
            ["internal", T_BOOLEAN],
            ["cidr", T_STRING],
        ]),
        open: false,
        redirect: null,
    };
}

export function resolveNodeOsCallTarget(callee) {
    if (callee.type === "Identifier" && callee.name.startsWith("__node_os__")) {
        return callee.name.slice("__node_os__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_os"
    ) {
        return callee.property;
    }
    return null;
}

export function tryAnalyzeNodeOsConstIdent(ctx, expr) {
    if (expr.name === "__node_os__EOL") {
        expr.builtin = { mod: "os", kind: "const", name: "EOL" };
        return ctx.setNodeType(expr, T_STRING);
    }
    if (expr.name === "__node_os__devNull") {
        expr.builtin = { mod: "os", kind: "const", name: "devNull" };
        return ctx.setNodeType(expr, T_STRING);
    }
    return null;
}

export function tryAnalyzeNodeOsConstMember(ctx, expr, objType) {
    if (objType !== null) return null;
    const obj = expr.object;
    if (obj.type === "Identifier" && obj.name === "__node_os") {
        if (expr.property === "EOL" || expr.property === "devNull") {
            expr.builtin = { mod: "os", kind: "const", name: expr.property };
            return ctx.setNodeType(expr, T_STRING);
        }
    }
    const isPriorityObj =
        obj.type === "MemberExpr" &&
        obj.property === "priority" &&
        ((obj.object.type === "Identifier" &&
            obj.object.name === "__node_os__constants") ||
            (obj.object.type === "MemberExpr" &&
                obj.object.object.type === "Identifier" &&
                obj.object.object.name === "__node_os" &&
                obj.object.property === "constants"));
    if (isPriorityObj) {
        if (Object.hasOwn(NODE_OS_PRIORITY_CONSTANTS, expr.property)) {
            expr.builtin = {
                mod: "os",
                kind: "numConst",
                name: expr.property,
                meta: { value: NODE_OS_PRIORITY_CONSTANTS[expr.property] },
            };
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported os priority constant 'os.constants.priority.${expr.property}'`,
            expr.line,
            expr.col,
        );
    }
    return null;
}

export function tryAnalyzeNodeOsCall(ctx, expr, scope) {
    const method = resolveNodeOsCallTarget(expr.callee);
    if (method === null) return null;
    const reqArgs = (min, max) => {
        if (expr.args.length < min || expr.args.length > max) {
            const expected = min === max ? `${min}` : `${min}..${max}`;
            throw new SemanticError(
                `os.${method}() expects ${expected} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
    };

    expr.builtin = { mod: "os", kind: "call", name: method };

    switch (method) {
        case "arch":
        case "platform":
        case "type":
        case "machine":
        case "release":
        case "version":
        case "endianness":
        case "hostname":
        case "homedir":
        case "tmpdir":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, T_STRING);

        case "totalmem":
        case "freemem":
        case "availableParallelism":
        case "uptime":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, T_NUMBER);

        case "loadavg":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, { kind: "Array", elem: T_NUMBER });

        case "userInfo":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, createUserInfoType());

        case "cpus":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, {
                kind: "Array",
                elem: createCpuType(),
            });

        case "networkInterfaces":
            reqArgs(0, 0);
            return ctx.setNodeType(expr, {
                kind: "Map",
                key: T_STRING,
                val: { kind: "Array", elem: createNetIfaceType() },
            });

        case "getPriority":
            reqArgs(0, 1);
            if (expr.args.length === 1) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
            }
            return ctx.setNodeType(expr, T_NUMBER);

        case "setPriority":
            reqArgs(1, 2);
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            return ctx.setNodeType(expr, T_VOID);

        default:
            throw new SemanticError(
                `Unsupported Node.js os method 'os.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
