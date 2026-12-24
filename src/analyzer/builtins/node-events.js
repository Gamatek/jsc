import {
    SemanticError,
    T_BOOLEAN,
    T_NUMBER,
    T_STRING,
    T_VOID,
    createOpaqueType,
    resolve,
    unify,
} from "../types.js";

export const NODE_EVENTS_EXPORTS = Object.freeze([
    "EventEmitter",
    "captureRejections",
    "defaultMaxListeners",
    "getMaxListeners",
    "init",
    "listenerCount",
    "once",
    "setMaxListeners",
    "usingDomains",
]);

export const NODE_EVENTS_CONSTANTS = Object.freeze({
    defaultMaxListeners: { type: "number", value: 10 },
    captureRejections: { type: "boolean", value: false },
    usingDomains: { type: "boolean", value: false },
});

export function createEventEmitterType(payloadType) {
    return createOpaqueType("EventEmitter", [payloadType]);
}

export function resolveNodeEventsCallTarget(callee) {
    if (
        callee.type === "Identifier" &&
        callee.name.startsWith("__node_events__")
    ) {
        return callee.name.slice("__node_events__".length);
    }
    if (
        callee.type === "MemberExpr" &&
        callee.object.type === "Identifier" &&
        callee.object.name === "__node_events"
    ) {
        return callee.property;
    }
    return null;
}

export function tryAnalyzeNodeEventsConstIdent(ctx, expr) {
    if (expr.name.startsWith("__node_events__")) {
        const key = expr.name.slice("__node_events__".length);
        if (Object.hasOwn(NODE_EVENTS_CONSTANTS, key)) {
            const c = NODE_EVENTS_CONSTANTS[key];
            expr.builtin = { mod: "events", kind: "const", name: key, meta: c };
            return ctx.setNodeType(
                expr,
                c.type === "number" ? T_NUMBER : T_BOOLEAN,
            );
        }
    }
    return null;
}

export function tryAnalyzeNodeEventsConstMember(ctx, expr, objType) {
    if (objType !== null) return null;
    if (
        expr.object.type === "Identifier" &&
        expr.object.name === "__node_events" &&
        Object.hasOwn(NODE_EVENTS_CONSTANTS, expr.property)
    ) {
        const c = NODE_EVENTS_CONSTANTS[expr.property];
        expr.builtin = {
            mod: "events",
            kind: "const",
            name: expr.property,
            meta: c,
        };
        return ctx.setNodeType(
            expr,
            c.type === "number" ? T_NUMBER : T_BOOLEAN,
        );
    }
    return null;
}

export function tryAnalyzeNodeEventsNew(ctx, expr) {
    if (
        expr.className === "EventEmitter" ||
        expr.className === "__node_events__EventEmitter"
    ) {
        if (expr.args.length !== 0) {
            throw new SemanticError(
                `new EventEmitter() expects 0 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        expr.builtin = { mod: "events", kind: "new", name: "EventEmitter" };
        return ctx.setNodeType(
            expr,
            createEventEmitterType(ctx.freshTypeVar()),
        );
    }
    return null;
}

export function tryAnalyzeEventEmitterMethod(ctx, expr, objType, scope) {
    if (objType?.kind !== "Opaque" || objType.name !== "EventEmitter") {
        return null;
    }
    const payloadType = objType.typeArgs[0];
    const m = expr.callee.property;
    expr.builtin = { mod: "events", kind: "method", name: m };

    switch (m) {
        case "on":
        case "once":
        case "off":
        case "addListener":
        case "removeListener":
        case "prependListener":
        case "prependOnceListener": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `EventEmitter.${m}() expects 2 arguments, got ${expr.args.length}`,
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
            const expectedFn = {
                kind: "Fn",
                params: [payloadType],
                ret: T_VOID,
            };
            unify(expectedFn, cbType, expr.args[1]);
            return ctx.setNodeType(expr, objType);
        }
        case "emit": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `EventEmitter.emit() expects 2 arguments (event, payload), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            const pType = ctx.analyzeExpression(expr.args[1], scope);
            unify(payloadType, pType, expr.args[1]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        case "removeAllListeners":
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `EventEmitter.removeAllListeners() expects 0..1 arguments, got ${expr.args.length}`,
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
            return ctx.setNodeType(expr, objType);
        case "listenerCount":
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `EventEmitter.listenerCount() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_NUMBER);
        case "eventNames":
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `EventEmitter.eventNames() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        case "setMaxListeners":
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `EventEmitter.setMaxListeners() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, objType);
        case "getMaxListeners":
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `EventEmitter.getMaxListeners() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, T_NUMBER);
        default:
            throw new SemanticError(
                `Unsupported EventEmitter method '.${m}()'`,
                expr.line,
                expr.col,
            );
    }
}

export function tryAnalyzeNodeEventsCall(ctx, expr, scope) {
    const method = resolveNodeEventsCallTarget(expr.callee);
    if (method === null) return null;
    expr.builtin = { mod: "events", kind: "call", name: method };
    switch (method) {
        case "listenerCount": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `events.listenerCount() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const et = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (et.kind !== "Opaque" || et.name !== "EventEmitter") {
                throw new SemanticError(
                    "events.listenerCount() expects an EventEmitter",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            return ctx.setNodeType(expr, T_NUMBER);
        }
        case "getMaxListeners": {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `events.getMaxListeners() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const et = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (et.kind !== "Opaque" || et.name !== "EventEmitter") {
                throw new SemanticError(
                    "events.getMaxListeners() expects an EventEmitter",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            return ctx.setNodeType(expr, T_NUMBER);
        }
        case "setMaxListeners": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `events.setMaxListeners() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            const et = resolve(ctx.analyzeExpression(expr.args[1], scope));
            if (et.kind !== "Opaque" || et.name !== "EventEmitter") {
                throw new SemanticError(
                    "events.setMaxListeners() expects an EventEmitter",
                    expr.args[1].line,
                    expr.args[1].col,
                );
            }
            return ctx.setNodeType(expr, T_VOID);
        }
        case "once": {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `events.once() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const et = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (et.kind !== "Opaque" || et.name !== "EventEmitter") {
                throw new SemanticError(
                    "events.once() expects an EventEmitter",
                    expr.args[0].line,
                    expr.args[0].col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            const prom = { kind: "Promise", value: et.typeArgs[0] };
            ctx.trackedPromises.push(prom);
            return ctx.setNodeType(expr, prom);
        }
        case "init":
            return ctx.setNodeType(expr, T_VOID);
        default:
            throw new SemanticError(
                `Unsupported Node.js events method 'events.${method}()'`,
                expr.line,
                expr.col,
            );
    }
}
