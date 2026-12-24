import {
    MATH_UNARY_METHODS,
    PrimitiveType,
    SemanticError,
    T_BIGINT,
    T_BOOLEAN,
    T_NUMBER,
    T_REGEXP,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    createErrorType,
    isNullishType,
    resolve,
    unify,
} from "../types.js";
import { tryAnalyzeNodeFsCall } from "./node-fs.js";
import {
    resolveNodePathCallTarget,
    tryAnalyzeNodePathCall,
} from "./node-path.js";
import {
    resolveNodeOsCallTarget,
    tryAnalyzeNodeOsCall,
} from "./node-os.js";
import {
    resolveNodeUrlCallTarget,
    tryAnalyzeNodeUrlCall,
    tryAnalyzeNodeUrlNew,
} from "./node-url.js";
import {
    resolveNodeBufferCallTarget,
    tryAnalyzeNodeBufferCall,
    tryAnalyzeNodeBufferNew,
} from "./node-buffer.js";
import {
    resolveNodeEventsCallTarget,
    tryAnalyzeNodeEventsCall,
    tryAnalyzeNodeEventsNew,
} from "./node-events.js";
import {
    resolveNodeUtilCallTarget,
    tryAnalyzeNodeUtilCall,
    tryAnalyzeNodeUtilNew,
} from "./node-util.js";

export function tryAnalyzeBuiltinNew(ctx, expr, scope) {
    const { classes, constraints, trackedPromises } = ctx;

    const urlNew = tryAnalyzeNodeUrlNew(ctx, expr, scope);
    if (urlNew !== null) return urlNew;

    const bufNew = tryAnalyzeNodeBufferNew(ctx, expr, scope);
    if (bufNew !== null) return bufNew;

    const evNew = tryAnalyzeNodeEventsNew(ctx, expr);
    if (evNew !== null) return evNew;

    const utilNew = tryAnalyzeNodeUtilNew(ctx, expr, scope);
    if (utilNew !== null) return utilNew;

    if (expr.className === "Array" && !classes.has("Array")) {
        const elemType = ctx.freshTypeVar();
        expr.isBuiltinArray = true;
        if (expr.args.length === 1) {
            const argType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedArg = resolve(argType);
            if (
                resolvedArg.kind === "Concrete" &&
                resolvedArg.name === PrimitiveType.NUMBER
            ) {
                expr.arrayCtorMode = "sized";
                return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
            }
            if (resolvedArg.kind === "TypeVar") {
                expr.arrayCtorMode = "deferred";
                constraints.push({
                    kind: "DeferredArrayCtor",
                    argType,
                    elemType,
                    expr,
                    node: expr.args[0],
                });
                return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
            }
            unify(elemType, argType, expr.args[0]);
            expr.arrayCtorMode = "elements";
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }
        expr.arrayCtorMode = "elements";
        for (const arg of expr.args) {
            const t = ctx.analyzeExpression(arg, scope);
            constraints.push({
                kind: "NonVoid",
                type: t,
                message: "Array elements cannot be 'void'",
                node: arg,
            });
            unify(elemType, t, arg);
        }
        return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
    }

    if (expr.className === "Map" && !classes.has("Map")) {
        if (expr.args.length !== 0) {
            throw new SemanticError(
                `new Map() expects 0 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const keyType = ctx.freshTypeVar();
        const valType = ctx.freshTypeVar();
        constraints.push({ kind: "Equatable", type: keyType, node: expr });
        expr.isBuiltinMap = true;
        return ctx.setNodeType(expr, {
            kind: "Map",
            key: keyType,
            val: valType,
        });
    }

    if (expr.className === "Promise" && !classes.has("Promise")) {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `new Promise() expects 1 executor argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const execType = ctx.analyzeExpression(expr.args[0], scope);
        const resolvedExec = resolve(execType);
        const arity =
            resolvedExec.kind === "Fn" && resolvedExec.params.length === 1
                ? 1
                : 2;
        expr.executorArity = arity;

        const valType = ctx.freshTypeVar();
        const resolveFnType = { kind: "Fn", params: [valType], ret: T_VOID };
        const rejectFnType = {
            kind: "Fn",
            params: [createErrorType()],
            ret: T_VOID,
        };
        const execParams =
            arity === 1 ? [resolveFnType] : [resolveFnType, rejectFnType];
        const execRet = ctx.freshTypeVar();
        unify(
            execType,
            { kind: "Fn", params: execParams, ret: execRet },
            expr.args[0],
        );

        const promType = { kind: "Promise", value: valType };
        trackedPromises.push(promType);
        expr.isBuiltinPromise = true;
        return ctx.setNodeType(expr, promType);
    }

    if (
        (expr.className === "Error" ||
            expr.className === "TypeError" ||
            expr.className === "ReferenceError" ||
            expr.className === "SyntaxError" ||
            expr.className === "RangeError" ||
            expr.className === "EvalError" ||
            expr.className === "URIError") &&
        !classes.has(expr.className)
    ) {
        if (expr.args.length > 1) {
            throw new SemanticError(
                `new ${expr.className}() expects 0..1 argument, got ${expr.args.length}`,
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
        expr.isBuiltinError = true;
        expr.builtinErrorName = expr.className;
        return ctx.setNodeType(expr, createErrorType());
    }

    if (expr.className === "Set" && !classes.has("Set")) {
        if (expr.args.length !== 0) {
            throw new SemanticError(
                `new Set() expects 0 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const elemType = ctx.freshTypeVar();
        constraints.push({ kind: "Equatable", type: elemType, node: expr });
        expr.isBuiltinSet = true;
        return ctx.setNodeType(expr, { kind: "Set", elem: elemType });
    }

    if (expr.className === "RegExp" && !classes.has("RegExp")) {
        if (expr.args.length > 2) {
            throw new SemanticError(
                `new RegExp() expects 0..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        if (expr.args.length >= 1) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
        }
        if (expr.args.length === 2) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
        }
        expr.isBuiltinRegExp = true;
        return ctx.setNodeType(expr, T_REGEXP);
    }

    return null;
}

export function tryAnalyzeStaticBuiltinCall(ctx, expr, scope) {
    const { constraints, trackedPromises } = ctx;
    if (
        expr.callee.type === "Identifier" &&
        expr.callee.name.startsWith("__node_fs__")
    ) {
        return tryAnalyzeNodeFsCall(
            ctx,
            expr,
            expr.callee.name.slice("__node_fs__".length),
            scope,
        );
    }
    const pathTarget = resolveNodePathCallTarget(expr.callee);
    if (pathTarget !== null) {
        return tryAnalyzeNodePathCall(ctx, expr, pathTarget, scope);
    }
    const osMethod = resolveNodeOsCallTarget(expr.callee);
    if (osMethod !== null) {
        return tryAnalyzeNodeOsCall(ctx, expr, osMethod, scope);
    }
    const urlMethod = resolveNodeUrlCallTarget(expr.callee);
    if (urlMethod !== null) {
        return tryAnalyzeNodeUrlCall(ctx, expr, urlMethod, scope);
    }
    const bufTarget = resolveNodeBufferCallTarget(expr.callee);
    if (bufTarget !== null) {
        return tryAnalyzeNodeBufferCall(ctx, expr, bufTarget, scope);
    }
    const evMethod = resolveNodeEventsCallTarget(expr.callee);
    if (evMethod !== null) {
        return tryAnalyzeNodeEventsCall(ctx, expr, evMethod, scope);
    }
    const utilTarget = resolveNodeUtilCallTarget(expr.callee);
    if (utilTarget !== null) {
        return tryAnalyzeNodeUtilCall(ctx, expr, utilTarget, scope);
    }
    if (
        expr.callee.type !== "MemberExpr" ||
        expr.callee.object.type !== "Identifier"
    ) {
        return null;
    }

    const objName = expr.callee.object.name;
    const prop = expr.callee.property;

    if (objName === "__node_fs") {
        return tryAnalyzeNodeFsCall(ctx, expr, prop, scope);
    }

    if (
        objName === "console" &&
        (prop === "log" || prop === "error" || prop === "warn")
    ) {
        expr.isBuiltinConsoleLog = true;
        expr.consoleStderr = prop !== "log";
        for (const arg of expr.args) {
            const argType = ctx.analyzeExpression(arg, scope);
            constraints.push({
                kind: "ConsolePrintable",
                type: argType,
                node: arg,
            });
        }
        return ctx.setNodeType(expr, T_VOID);
    }

    if (objName === "Math" && !scope.lookup("Math")) {
        if (MATH_UNARY_METHODS.has(prop)) {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Math.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.mathMethod = prop;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "pow" || prop === "atan2" || prop === "imul") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `Math.${prop}() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            expr.mathMethod = prop;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "hypot") {
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            expr.mathMethod = "hypot";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "min" || prop === "max") {
            if (expr.args.length < 1) {
                throw new SemanticError(
                    `Math.${prop}() expects at least 1 argument`,
                    expr.line,
                    expr.col,
                );
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            expr.mathMethod = prop;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "random") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Math.random() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            expr.mathMethod = "random";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported Math method 'Math.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (objName === "Promise" && !scope.lookup("Promise")) {
        if (prop === "resolve") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `Promise.resolve() expects 0..1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const valType =
                expr.args.length === 1
                    ? ctx.analyzeExpression(expr.args[0], scope)
                    : T_VOID;
            const promType = { kind: "Promise", value: valType };
            trackedPromises.push(promType);
            expr.promiseStatic = "resolve";
            return ctx.setNodeType(expr, promType);
        }
        if (prop === "reject") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Promise.reject() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const errType = ctx.analyzeExpression(expr.args[0], scope);
            unify(createErrorType(true), errType, expr.args[0]);
            const valType = ctx.freshTypeVar();
            const promType = { kind: "Promise", value: valType };
            trackedPromises.push(promType);
            expr.promiseStatic = "reject";
            return ctx.setNodeType(expr, promType);
        }
        if (prop === "all") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Promise.all() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const arrType = ctx.analyzeExpression(expr.args[0], scope);
            const elemValType = ctx.freshTypeVar();
            unify(
                arrType,
                {
                    kind: "Array",
                    elem: { kind: "Promise", value: elemValType },
                },
                expr.args[0],
            );
            const promType = {
                kind: "Promise",
                value: { kind: "Array", elem: elemValType },
            };
            trackedPromises.push(promType);
            expr.promiseStatic = "all";
            return ctx.setNodeType(expr, promType);
        }
        if (prop === "race") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Promise.race() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const arrType = ctx.analyzeExpression(expr.args[0], scope);
            const elemValType = ctx.freshTypeVar();
            unify(
                arrType,
                {
                    kind: "Array",
                    elem: { kind: "Promise", value: elemValType },
                },
                expr.args[0],
            );
            const promType = { kind: "Promise", value: elemValType };
            trackedPromises.push(promType);
            expr.promiseStatic = "race";
            return ctx.setNodeType(expr, promType);
        }
        throw new SemanticError(
            `Unsupported Promise static method 'Promise.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (objName === "Object" && !scope.lookup("Object")) {
        if (prop === "is") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `Object.is() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const aType = ctx.analyzeExpression(expr.args[0], scope);
            const bType = ctx.analyzeExpression(expr.args[1], scope);
            const rA = resolve(aType);
            const rB = resolve(bType);
            expr.objectMethod = "is";
            if (
                isNullishType(rA) ||
                isNullishType(rB) ||
                rA.kind === "Nullable" ||
                rB.kind === "Nullable"
            ) {
                expr.objectIsNullish = true;
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            if (
                rA.kind === "Concrete" &&
                rB.kind === "Concrete" &&
                rA.name !== rB.name
            ) {
                expr.objectIsAlwaysFalse = true;
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            unify(aType, bType, expr);
            constraints.push({ kind: "RefEquatable", type: aType, node: expr });
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "keys" || prop === "getOwnPropertyNames") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Object.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            constraints.push({
                kind: "ObjectStruct",
                type: objType,
                node: expr.args[0],
            });
            expr.objectMethod = "keys";
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        }
        if (prop === "values") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Object.values() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            const elemType = ctx.freshTypeVar();
            constraints.push({
                kind: "ObjectValues",
                type: objType,
                elemType,
                node: expr,
            });
            expr.objectMethod = "values";
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }
        if (prop === "hasOwn") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `Object.hasOwn() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            constraints.push({
                kind: "ObjectStruct",
                type: objType,
                node: expr.args[0],
            });
            expr.objectMethod = "hasOwn";
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (
            prop === "freeze" ||
            prop === "seal" ||
            prop === "preventExtensions"
        ) {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Object.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            expr.objectMethod = "identity";
            return ctx.setNodeType(expr, objType);
        }
        if (prop === "assign") {
            if (expr.args.length < 1) {
                throw new SemanticError(
                    "Object.assign() expects at least 1 argument",
                    expr.line,
                    expr.col,
                );
            }
            const targetNode = expr.args[0];
            const targetType = ctx.analyzeExpression(targetNode, scope);
            const srcTypes = expr.args
                .slice(1)
                .map((a) => ctx.analyzeExpression(a, scope));
            if (
                targetNode.type === "ObjectLiteral" &&
                targetNode.properties.length === 0
            ) {
                const mergedFields = new Map();
                for (let i = 0; i < srcTypes.length; i++) {
                    const st = resolve(srcTypes[i]);
                    if (st.kind === "Object") {
                        for (const [k, v] of st.fields.entries())
                            mergedFields.set(k, v);
                    } else if (st.kind === "Class") {
                        let cur = st.classInfo;
                        while (cur !== null) {
                            for (const [k, v] of cur.ownFields.entries()) {
                                if (!k.startsWith("#") && !mergedFields.has(k))
                                    mergedFields.set(k, v);
                            }
                            cur = cur.superClass;
                        }
                    } else {
                        throw new SemanticError(
                            `Object.assign() source must be an object or class instance`,
                            expr.args[i + 1].line,
                            expr.args[i + 1].col,
                        );
                    }
                }
                expr.objectMethod = "assignClone";
                return ctx.setNodeType(expr, {
                    kind: "Object",
                    fields: mergedFields,
                    open: false,
                    redirect: null,
                });
            }
            for (let i = 0; i < srcTypes.length; i++) {
                constraints.push({
                    kind: "ObjectAssign",
                    type: srcTypes[i],
                    targetType,
                    node: expr.args[i + 1],
                });
            }
            expr.objectMethod = "assignMutate";
            return ctx.setNodeType(expr, targetType);
        }
        throw new SemanticError(
            `Unsupported Object method 'Object.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (objName === "JSON" && prop === "stringify" && !scope.lookup("JSON")) {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `JSON.stringify() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const argType = ctx.analyzeExpression(expr.args[0], scope);
        constraints.push({
            kind: "NonVoid",
            type: argType,
            message: "Cannot JSON.stringify 'void'",
            node: expr.args[0],
        });
        expr.isJsonStringify = true;
        return ctx.setNodeType(expr, T_STRING);
    }

    if (objName === "Number" && !scope.lookup("Number")) {
        if (prop === "isNaN" || prop === "isFinite" || prop === "isInteger") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Number.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtinGlobal =
                prop === "isInteger" ? "Number.isInteger" : prop;
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "parseInt") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `Number.parseInt() expects 1..2 arguments`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            if (expr.args.length === 2)
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            expr.builtinGlobal = "parseInt";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "parseFloat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Number.parseFloat() expects 1 argument`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtinGlobal = "parseFloat";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(
            `Unsupported Number method 'Number.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (objName === "Array" && !scope.lookup("Array")) {
        if (prop === "isArray") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.isArray() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const argType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            expr.isArrayIsArray = true;
            expr.isArrayResult =
                argType.kind === "Array" || argType.kind === "Tuple";
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "from") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `Array.from() expects 1..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const srcType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (srcType.kind === "Object" && srcType.fields.has("length")) {
                unify(T_NUMBER, srcType.fields.get("length"), expr.args[0]);
                expr.arrayFromMode = "arrayLike";
                if (expr.args.length === 2) {
                    const cbType = ctx.analyzeExpression(expr.args[1], scope);
                    const resolvedCb = resolve(cbType);
                    const arity =
                        resolvedCb.kind === "Fn" ? resolvedCb.params.length : 2;
                    expr.callbackArity = arity;
                    const outElem = ctx.freshTypeVar();
                    const cbParams =
                        arity === 0
                            ? []
                            : arity === 1
                              ? [T_UNDEFINED]
                              : [T_UNDEFINED, T_NUMBER];
                    unify(
                        cbType,
                        { kind: "Fn", params: cbParams, ret: outElem },
                        expr.args[1],
                    );
                    return ctx.setNodeType(expr, {
                        kind: "Array",
                        elem: outElem,
                    });
                }
                return ctx.setNodeType(expr, {
                    kind: "Array",
                    elem: T_UNDEFINED,
                });
            }
            const elemType = ctx.freshTypeVar();
            unify(srcType, { kind: "Array", elem: elemType }, expr.args[0]);
            expr.arrayFromMode = "array";
            if (expr.args.length === 2) {
                const cbType = ctx.analyzeExpression(expr.args[1], scope);
                const resolvedCb = resolve(cbType);
                const arity =
                    resolvedCb.kind === "Fn" ? resolvedCb.params.length : 1;
                expr.callbackArity = arity;
                const outElem = ctx.freshTypeVar();
                const cbParams =
                    arity === 0
                        ? []
                        : arity === 2
                          ? [elemType, T_NUMBER]
                          : [elemType];
                unify(
                    cbType,
                    { kind: "Fn", params: cbParams, ret: outElem },
                    expr.args[1],
                );
                return ctx.setNodeType(expr, { kind: "Array", elem: outElem });
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }
        throw new SemanticError(
            `Unsupported Array static method 'Array.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (
        objName === "String" &&
        prop === "fromCharCode" &&
        !scope.lookup("String")
    ) {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `String.fromCharCode() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_NUMBER,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtinGlobal = "String.fromCharCode";
        return ctx.setNodeType(expr, T_STRING);
    }

    return null;
}

export function tryAnalyzeGlobalBuiltinCall(ctx, expr, scope) {
    const { functions, constraints } = ctx;
    if (expr.callee.type !== "Identifier") return null;
    const bname = expr.callee.name;
    if (functions.has(bname) || scope.lookup(bname)) return null;

    if (bname === "RegExp") {
        if (expr.args.length > 2) {
            throw new SemanticError(
                `RegExp() expects 0..2 arguments, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        if (expr.args.length >= 1) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
        }
        if (expr.args.length === 2) {
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
        }
        expr.isBuiltinRegExp = true;
        return ctx.setNodeType(expr, T_REGEXP);
    }

    if (
        bname === "String" ||
        bname === "Number" ||
        bname === "Boolean" ||
        bname === "BigInt"
    ) {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `Builtin '${bname}' expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const argType = ctx.analyzeExpression(expr.args[0], scope);
        constraints.push({
            kind: "Printable",
            type: argType,
            node: expr.args[0],
        });
        expr.builtinConversion = bname;
        if (bname === "String") return ctx.setNodeType(expr, T_STRING);
        if (bname === "Number") return ctx.setNodeType(expr, T_NUMBER);
        if (bname === "BigInt") return ctx.setNodeType(expr, T_BIGINT);
        return ctx.setNodeType(expr, T_BOOLEAN);
    }

    if (bname === "setTimeout" || bname === "clearTimeout") {
        if (bname === "setTimeout") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `setTimeout() expects 1..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const cbRet = ctx.freshTypeVar();
            unify(cbType, { kind: "Fn", params: [], ret: cbRet }, expr.args[0]);
            if (expr.args.length === 2) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            }
            expr.builtinGlobal = "setTimeout";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `clearTimeout() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_NUMBER,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtinGlobal = "clearTimeout";
        return ctx.setNodeType(expr, T_VOID);
    }

    if (
        bname === "parseInt" ||
        bname === "parseFloat" ||
        bname === "isNaN" ||
        bname === "isFinite"
    ) {
        if (bname === "parseInt") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `parseInt() expects 1..2 arguments, got ${expr.args.length}`,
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
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[1], scope),
                    expr.args[1],
                );
            }
            expr.builtinGlobal = "parseInt";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (bname === "parseFloat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `parseFloat() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.builtinGlobal = "parseFloat";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `${bname}() expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        unify(
            T_NUMBER,
            ctx.analyzeExpression(expr.args[0], scope),
            expr.args[0],
        );
        expr.builtinGlobal = bname;
        return ctx.setNodeType(expr, T_BOOLEAN);
    }

    return null;
}
