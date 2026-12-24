import {
    ARRAY_METHODS,
    MATH_CONSTANTS,
    MATH_UNARY_METHODS,
    NUMBER_CONSTANTS,
    PrimitiveType,
    STRING_METHODS,
    STRING_ONLY_METHODS,
    SemanticError,
    T_BOOLEAN,
    T_BUFFER,
    T_NUMBER,
    T_REGEXP,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    createErrorType,
    isNullishType,
    lookupClassMethod,
    resolve,
    unify,
} from "../types.js";
import { tryAnalyzeNodeFsConstantsMember } from "./node-fs.js";
import { tryAnalyzeNodePathConstMember } from "./node-path.js";
import { tryAnalyzeNodeOsConstMember } from "./node-os.js";
import { tryAnalyzeUspMethodCall, tryAnalyzeUrlPatMethodCall } from "./node-url.js";
import {
    tryAnalyzeBlobMethodCall,
    tryAnalyzeNodeBufferConstMember,
} from "./node-buffer.js";
import {
    tryAnalyzeEventEmitterMethod,
    tryAnalyzeNodeEventsConstMember,
} from "./node-events.js";
import { tryAnalyzeTextCodecMethod } from "./node-util.js";

export function tryAnalyzeMemberMethodCall(ctx, expr, scope) {
    const { classes, constraints, trackedPromises } = ctx;

    // super(...) constructor call
    if (expr.callee.type === "SuperExpr") {
        if (
            !ctx.inConstructor ||
            ctx.currentClass === null ||
            ctx.currentClass.superClass === null
        ) {
            throw new SemanticError(
                "'super()' is only allowed inside a subclass constructor",
                expr.line,
                expr.col,
            );
        }
        ctx.analyzeExpression(expr.callee, scope);
        const superCls = ctx.currentClass.superClass;
        const ctor = superCls.constructorInfo;
        const expectedMax = ctor.params.length - 1;

        if (expr.args.length > expectedMax) {
            throw new SemanticError(
                `Super constructor '${superCls.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const defaultArgNodes = [];
        for (let i = expr.args.length; i < expectedMax; i++) {
            if (ctor.paramDefaults[i + 1] === null) {
                throw new SemanticError(
                    `Super constructor '${superCls.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            defaultArgNodes.push(ctor.paramDefaults[i + 1]);
        }
        for (let i = 0; i < expr.args.length; i++) {
            const argType = ctx.analyzeExpression(expr.args[i], scope);
            unify(ctor.rawParamTypes[i + 1], argType, expr.args[i]);
        }
        expr.isSuperCtorCall = true;
        expr.superClassInfo = superCls;
        expr.defaultArgNodes = defaultArgNodes;
        return ctx.setNodeType(expr, T_VOID);
    }

    if (expr.callee.type !== "MemberExpr") return null;

    // super.method(...) call
    if (expr.callee.object.type === "SuperExpr") {
        if (ctx.currentClass === null || ctx.currentClass.superClass === null) {
            throw new SemanticError(
                "'super' is only allowed inside a subclass",
                expr.line,
                expr.col,
            );
        }
        ctx.analyzeExpression(expr.callee.object, scope);
        const methodName = expr.callee.property;
        const mInfo = lookupClassMethod(
            ctx.currentClass.superClass,
            methodName,
        );
        if (!mInfo) {
            throw new SemanticError(
                `Method '${methodName}' does not exist on superclass '${ctx.currentClass.superClass.name}'`,
                expr.line,
                expr.col,
            );
        }
        const expectedMax = mInfo.params.length - 1;
        if (expr.args.length > expectedMax) {
            throw new SemanticError(
                `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col,
            );
        }
        const defaultArgNodes = [];
        for (let i = expr.args.length; i < expectedMax; i++) {
            if (mInfo.paramDefaults[i + 1] === null) {
                throw new SemanticError(
                    `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            defaultArgNodes.push(mInfo.paramDefaults[i + 1]);
        }
        for (let i = 0; i < expr.args.length; i++) {
            const argType = ctx.analyzeExpression(expr.args[i], scope);
            unify(mInfo.rawParamTypes[i + 1], argType, expr.args[i]);
        }
        expr.isSuperMethodCall = true;
        expr.classMethodInfo = mInfo;
        expr.superThisSymbol = expr.callee.object.thisSymbol;
        expr.defaultArgNodes = defaultArgNodes;
        return ctx.setNodeType(expr, mInfo.rawReturnType);
    }

    // Static class method calls: ClassName.method(...) or this.method(...) in static context
    const staticCallCls =
        expr.callee.object.type === "ThisExpr" &&
        ctx.currentClass !== null &&
        ctx.inStaticContext
            ? ctx.currentClass
            : expr.callee.object.type === "Identifier"
              ? (scope.lookup(expr.callee.object.name)?.directClassInfo ??
                (!scope.lookup(expr.callee.object.name)
                    ? classes.get(expr.callee.object.name)
                    : null))
              : null;
    const lookupStaticMethod = (clsInfo, name) => {
        let cur = clsInfo;
        while (cur !== null) {
            if (cur.staticMethods?.has(name))
                return cur.staticMethods.get(name);
            cur = cur.superClass;
        }
        return null;
    };

    if (staticCallCls) {
        const clsInfo = staticCallCls;
        const prop = expr.callee.property;
        ctx.assertPrivateAccess(clsInfo, prop, expr);
        const mInfo = lookupStaticMethod(clsInfo, prop);
        if (!mInfo) {
            // Static getter or callable static field returning a function: let CallExpr handle via tryAnalyzeBuiltinMember
            let cur = clsInfo;
            while (cur !== null) {
                if (
                    cur.staticGetters?.has(prop) ||
                    cur.staticFields?.has(prop)
                ) {
                    return null;
                }
                cur = cur.superClass;
            }
        }
        if (mInfo) {
            const expectedMax = mInfo.params.length;
            if (expr.args.length > expectedMax) {
                throw new SemanticError(
                    `Static method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const defaultArgNodes = [];
            for (let i = expr.args.length; i < expectedMax; i++) {
                if (mInfo.paramDefaults[i] === null) {
                    throw new SemanticError(
                        `Static method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col,
                    );
                }
                defaultArgNodes.push(mInfo.paramDefaults[i]);
            }
            for (let i = 0; i < expr.args.length; i++) {
                const argType = ctx.analyzeExpression(expr.args[i], scope);
                unify(mInfo.rawParamTypes[i], argType, expr.args[i]);
            }
            expr.isStaticMethodCall = true;
            expr.classMethodInfo = mInfo;
            expr.defaultArgNodes = defaultArgNodes;
            return ctx.setNodeType(expr, mInfo.rawReturnType);
        }
    }

    const prop = expr.callee.property;
    const peekObjType = ctx.analyzeExpression(expr.callee.object, scope);
    ctx.cachedMemberObj = { node: expr.callee.object, type: peekObjType };
    const resolvedObj = resolve(peekObjType);

    // Class instance methods
    if (resolvedObj.kind === "Class") {
        ctx.assertPrivateAccess(resolvedObj.classInfo, prop, expr);
        const mInfo = lookupClassMethod(resolvedObj.classInfo, prop);
        if (mInfo) {
            const expectedMax = mInfo.params.length - 1;
            if (expr.args.length > expectedMax) {
                throw new SemanticError(
                    `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const defaultArgNodes = [];
            for (let i = expr.args.length; i < expectedMax; i++) {
                if (mInfo.paramDefaults[i + 1] === null) {
                    throw new SemanticError(
                        `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col,
                    );
                }
                defaultArgNodes.push(mInfo.paramDefaults[i + 1]);
            }
            for (let i = 0; i < expr.args.length; i++) {
                const argType = ctx.analyzeExpression(expr.args[i], scope);
                constraints.push({
                    kind: "NonVoid",
                    type: argType,
                    message: `Cannot pass 'void' as argument ${i + 1} to '${mInfo.name}'`,
                    node: expr.args[i],
                });
                unify(mInfo.rawParamTypes[i + 1], argType, expr.args[i]);
            }
            expr.classMethodInfo = mInfo;
            expr.classReceiver = expr.callee.object;
            expr.defaultArgNodes = defaultArgNodes;
            return ctx.setNodeType(expr, mInfo.rawReturnType);
        }
    }

    // Promise instance methods: .then(cb) / .catch(cb)
    if (resolvedObj.kind === "Promise") {
        const promType = resolvedObj;
        expr.promiseMethod = prop;
        expr.promiseObject = expr.callee.object;

        if (prop === "then") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `Promise.then() expects 1..2 callback arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 0
                    ? 0
                    : 1;
            expr.callbackArity = cbArity;

            const cbRet = ctx.freshTypeVar();
            const cbParams = cbArity === 0 ? [] : [promType.value];
            unify(
                cbType,
                { kind: "Fn", params: cbParams, ret: cbRet },
                expr.args[0],
            );

            const resolvedRet = resolve(cbRet);
            let outValType;
            if (resolvedRet.kind === "Promise") {
                outValType = resolvedRet.value;
                expr.flattensPromise = true;
            } else {
                outValType = cbRet;
                expr.flattensPromise = false;
            }

            if (expr.args.length === 2) {
                const rejCbType = ctx.analyzeExpression(expr.args[1], scope);
                const resolvedRej = resolve(rejCbType);
                const rejArity =
                    resolvedRej.kind === "Fn" && resolvedRej.params.length === 0
                        ? 0
                        : 1;
                expr.rejectCallbackArity = rejArity;
                const rejParams = rejArity === 0 ? [] : [createErrorType()];
                unify(
                    rejCbType,
                    { kind: "Fn", params: rejParams, ret: outValType },
                    expr.args[1],
                );
            }

            const outProm = { kind: "Promise", value: outValType };
            trackedPromises.push(outProm);
            return ctx.setNodeType(expr, outProm);
        }

        if (prop === "catch") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Promise.catch() expects 1 callback argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 0
                    ? 0
                    : 1;
            expr.callbackArity = cbArity;

            const cbRet = ctx.freshTypeVar();
            const cbParams = cbArity === 0 ? [] : [createErrorType()];
            unify(
                cbType,
                { kind: "Fn", params: cbParams, ret: cbRet },
                expr.args[0],
            );
            unify(promType.value, cbRet, expr.args[0]);

            const outProm = { kind: "Promise", value: promType.value };
            trackedPromises.push(outProm);
            return ctx.setNodeType(expr, outProm);
        }

        throw new SemanticError(
            `Unsupported Promise method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    // Map instance methods
    const uspRes = tryAnalyzeUspMethodCall(ctx, expr, resolvedObj, scope);
    if (uspRes !== null) return uspRes;

    const upatRes = tryAnalyzeUrlPatMethodCall(ctx, expr, resolvedObj, scope);
    if (upatRes !== null) return upatRes;

    const blobRes = tryAnalyzeBlobMethodCall(ctx, expr, resolvedObj, scope);
    if (blobRes !== null) return blobRes;

    const eeRes = tryAnalyzeEventEmitterMethod(ctx, expr, resolvedObj, scope);
    if (eeRes !== null) return eeRes;

    const tcRes = tryAnalyzeTextCodecMethod(ctx, expr, resolvedObj, scope);
    if (tcRes !== null) return tcRes;

    if (
        resolvedObj.kind === "Concrete" &&
        resolvedObj.name === PrimitiveType.BUFFER
    ) {
        expr.bufferMethod = prop;
        if (prop === "toString") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `Buffer.toString() expects 0..1 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            if (expr.args.length === 1) {
                unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "equals") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Buffer.equals() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(T_BUFFER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "compare") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Buffer.compare() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_BUFFER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "subarray" || prop === "slice") {
            for (let i = 0; i < Math.min(2, expr.args.length); i++) {
                unify(T_NUMBER, ctx.analyzeExpression(expr.args[i], scope), expr.args[i]);
            }
            return ctx.setNodeType(expr, T_BUFFER);
        }
        if (prop === "copy") {
            unify(T_BUFFER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            for (let i = 1; i < Math.min(4, expr.args.length); i++) {
                unify(T_NUMBER, ctx.analyzeExpression(expr.args[i], scope), expr.args[i]);
            }
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "fill") {
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_BUFFER);
        }
        if (prop === "write") {
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            if (expr.args.length >= 2) unify(T_NUMBER, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            if (expr.args.length >= 3) unify(T_STRING, ctx.analyzeExpression(expr.args[2], scope), expr.args[2]);
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "indexOf") {
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "includes") {
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        throw new SemanticError(
            `Unsupported Buffer method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    if (resolvedObj.kind === "Map") {
        const mapType = resolvedObj;
        expr.mapMethod = prop;
        expr.mapObject = expr.callee.object;

        if (prop === "set") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `Map.set() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                mapType.key,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            const valType = ctx.analyzeExpression(expr.args[1], scope);
            constraints.push({
                kind: "NonVoid",
                type: valType,
                message: "Map value cannot be 'void'",
                node: expr.args[1],
            });
            unify(mapType.val, valType, expr.args[1]);
            return ctx.setNodeType(expr, mapType);
        }
        if (prop === "get") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Map.get() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                mapType.key,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, mapType.val);
        }
        if (prop === "has" || prop === "delete") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Map.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                mapType.key,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "clear") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Map.clear() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, T_VOID);
        }
        throw new SemanticError(
            `Unsupported Map method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    // Set instance methods
    if (resolvedObj.kind === "Set") {
        const setType = resolvedObj;
        expr.setMethod = prop;
        expr.setObject = expr.callee.object;

        if (prop === "add") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Set.add() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                setType.elem,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, setType);
        }
        if (prop === "has" || prop === "delete") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Set.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                setType.elem,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "clear") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Set.clear() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, T_VOID);
        }
        throw new SemanticError(
            `Unsupported Set method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    // String instance methods
    if (
        (resolvedObj.kind === "Concrete" &&
            resolvedObj.name === PrimitiveType.STRING) ||
        (resolvedObj.kind === "TypeVar" && STRING_ONLY_METHODS.has(prop))
    ) {
        unify(peekObjType, T_STRING, expr.callee.object);
        if (!STRING_METHODS.has(prop)) {
            throw new SemanticError(
                `Unsupported string method '.${prop}()'`,
                expr.line,
                expr.col,
            );
        }
        expr.stringMethod = prop;
        expr.stringObject = expr.callee.object;

        if (
            prop === "trim" ||
            prop === "toUpperCase" ||
            prop === "toLowerCase"
        ) {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `String.${prop}() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "slice" || prop === "substring") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(
                    `String.${prop}() expects 1..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "charAt") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `String.charAt() expects 0..1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            if (expr.args.length === 1) {
                unify(
                    T_NUMBER,
                    ctx.analyzeExpression(expr.args[0], scope),
                    expr.args[0],
                );
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "repeat" || prop === "charCodeAt") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `String.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_NUMBER,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(
                expr,
                prop === "repeat" ? T_STRING : T_NUMBER,
            );
        }
        if (
            prop === "indexOf" ||
            prop === "includes" ||
            prop === "startsWith" ||
            prop === "endsWith"
        ) {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `String.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(
                expr,
                prop === "indexOf" ? T_NUMBER : T_BOOLEAN,
            );
        }
        if (prop === "split") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `String.split() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const sepType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (
                sepType.kind === "Concrete" &&
                sepType.name === PrimitiveType.REGEXP
            ) {
                expr.stringRegexArg = true;
            } else {
                unify(T_STRING, sepType, expr.args[0]);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        }
        if (prop === "search") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `String.search() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_REGEXP,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.stringRegexArg = true;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "match") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `String.match() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_REGEXP,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            expr.stringRegexArg = true;
            return ctx.setNodeType(expr, {
                kind: "Nullable",
                inner: { kind: "Array", elem: T_STRING },
            });
        }
        if (prop === "replace" || prop === "replaceAll") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `String.${prop}() expects 2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const patType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (
                patType.kind === "Concrete" &&
                patType.name === PrimitiveType.REGEXP
            ) {
                expr.stringRegexArg = true;
            } else {
                unify(T_STRING, patType, expr.args[0]);
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[1], scope),
                expr.args[1],
            );
            return ctx.setNodeType(expr, T_STRING);
        }
    }

    // RegExp instance methods: test, exec
    if (
        resolvedObj.kind === "Concrete" &&
        resolvedObj.name === PrimitiveType.REGEXP
    ) {
        expr.regExpMethod = prop;
        expr.regExpObject = expr.callee.object;
        if (prop === "test") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `RegExp.test() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            unify(
                T_STRING,
                ctx.analyzeExpression(expr.args[0], scope),
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "exec") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `RegExp.exec() expects 1 argument, got ${expr.args.length}`,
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
                kind: "Nullable",
                inner: { kind: "Array", elem: T_STRING },
            });
        }
        throw new SemanticError(
            `Unsupported RegExp method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    // Array instance methods
    const isArrayTarget =
        resolvedObj.kind === "Array" ||
        (resolvedObj.kind === "TypeVar" && ARRAY_METHODS.has(prop));

    if (isArrayTarget) {
        const elemType = ctx.freshTypeVar();
        unify(
            peekObjType,
            { kind: "Array", elem: elemType },
            expr.callee.object,
        );
        expr.arrayMethod = prop;
        expr.arrayObject = expr.callee.object;

        if (prop === "push" || prop === "unshift") {
            for (const arg of expr.args) {
                const argType = ctx.analyzeExpression(arg, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: argType,
                    message: `Cannot ${prop} 'void' into array`,
                    node: arg,
                });
                unify(elemType, argType, arg);
            }
            return ctx.setNodeType(expr, T_NUMBER);
        }

        if (prop === "pop" || prop === "shift") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Array.${prop}() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, elemType);
        }

        if (prop === "some" || prop === "every") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.${prop}() expects 1 callback argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 2
                    ? 2
                    : 1;
            expr.callbackArity = cbArity;
            const cbParams = cbArity === 2 ? [elemType, T_NUMBER] : [elemType];
            unify(
                cbType,
                { kind: "Fn", params: cbParams, ret: T_BOOLEAN },
                expr.args[0],
            );
            return ctx.setNodeType(expr, T_BOOLEAN);
        }

        if (prop === "reduce") {
            if (expr.args.length !== 2) {
                throw new SemanticError(
                    `Array.reduce() expects 2 arguments (callback, initialValue), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const initType = ctx.analyzeExpression(expr.args[1], scope);
            constraints.push({
                kind: "NonVoid",
                type: initType,
                message: "Array.reduce() initialValue cannot be 'void'",
                node: expr.args[1],
            });
            const resolvedCb = resolve(cbType);
            const cbArity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 3
                    ? 3
                    : 2;
            expr.callbackArity = cbArity;
            const cbParams =
                cbArity === 3
                    ? [initType, elemType, T_NUMBER]
                    : [initType, elemType];
            unify(
                cbType,
                { kind: "Fn", params: cbParams, ret: initType },
                expr.args[0],
            );
            return ctx.setNodeType(expr, initType);
        }

        if (prop === "sort") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.sort() expects 1 comparator callback (a, b) => number, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            unify(
                cbType,
                { kind: "Fn", params: [elemType, elemType], ret: T_NUMBER },
                expr.args[0],
            );
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "fill") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.fill() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const fillType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedFill = resolve(fillType);
            const resolvedElem = resolve(elemType);
            if (
                resolvedElem.kind === "TypeVar" &&
                isNullishType(resolvedFill)
            ) {
                unify(
                    elemType,
                    { kind: "Nullable", inner: ctx.freshTypeVar() },
                    expr.args[0],
                );
            } else {
                unify(elemType, fillType, expr.args[0]);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "concat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.concat() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const otherType = ctx.analyzeExpression(expr.args[0], scope);
            unify(otherType, { kind: "Array", elem: elemType }, expr.args[0]);
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "reverse") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Array.reverse() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "slice") {
            if (expr.args.length > 2) {
                throw new SemanticError(
                    `Array.slice() expects 0..2 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "indexOf" || prop === "includes") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.${prop}() expects 1 argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const argType = ctx.analyzeExpression(expr.args[0], scope);
            unify(elemType, argType, expr.args[0]);
            constraints.push({
                kind: "RefEquatable",
                type: elemType,
                node: expr,
            });
            return ctx.setNodeType(
                expr,
                prop === "includes" ? T_BOOLEAN : T_NUMBER,
            );
        }

        if (prop === "toString") {
            if (expr.args.length !== 0) {
                throw new SemanticError(
                    `Array.toString() expects 0 arguments, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            constraints.push({ kind: "Printable", type: elemType, node: expr });
            return ctx.setNodeType(expr, T_STRING);
        }

        if (prop === "join") {
            if (expr.args.length > 1) {
                throw new SemanticError(
                    `Array.join() expects 0..1 argument, got ${expr.args.length}`,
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
            constraints.push({ kind: "Printable", type: elemType, node: expr });
            return ctx.setNodeType(expr, T_STRING);
        }

        if (prop === "forEach" || prop === "map" || prop === "filter") {
            if (expr.args.length !== 1) {
                throw new SemanticError(
                    `Array.${prop}() expects 1 callback argument, got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity =
                resolvedCb.kind === "Fn" && resolvedCb.params.length === 2
                    ? 2
                    : 1;
            expr.callbackArity = cbArity;

            const cbParams = cbArity === 2 ? [elemType, T_NUMBER] : [elemType];
            if (prop === "forEach") {
                const cbRet = ctx.freshTypeVar();
                unify(
                    cbType,
                    { kind: "Fn", params: cbParams, ret: cbRet },
                    expr.args[0],
                );
                return ctx.setNodeType(expr, T_VOID);
            }
            if (prop === "filter") {
                unify(
                    cbType,
                    { kind: "Fn", params: cbParams, ret: T_BOOLEAN },
                    expr.args[0],
                );
                return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
            }
            const mappedElem = ctx.freshTypeVar();
            unify(
                cbType,
                { kind: "Fn", params: cbParams, ret: mappedElem },
                expr.args[0],
            );
            constraints.push({
                kind: "NonVoid",
                type: mappedElem,
                message: "Array.map() callback cannot return 'void'",
                node: expr.args[0],
            });
            return ctx.setNodeType(expr, { kind: "Array", elem: mappedElem });
        }

        throw new SemanticError(
            `Unsupported array method '.${prop}()'`,
            expr.line,
            expr.col,
        );
    }

    // Defer method call on unconstrained TypeVar until Pass 3
    if (resolvedObj.kind === "TypeVar" && !STRING_ONLY_METHODS.has(prop)) {
        const argTypes = expr.args.map((arg) =>
            ctx.analyzeExpression(arg, scope),
        );
        const retType = ctx.freshTypeVar();
        constraints.push({
            kind: "DeferredMethodCall",
            type: peekObjType,
            prop,
            expr,
            argTypes,
            retType,
            enclosingClass: ctx.currentClass,
            node: expr,
        });
        return ctx.setNodeType(expr, retType);
    }

    return null;
}

export function tryAnalyzeBuiltinMember(ctx, expr, scope) {
    const { classes } = ctx;
    const fsConst = tryAnalyzeNodeFsConstantsMember(ctx, expr);
    if (fsConst !== null) return fsConst;
    const pathConst = tryAnalyzeNodePathConstMember(ctx, expr);
    if (pathConst !== null) return pathConst;
    const osConst = tryAnalyzeNodeOsConstMember(ctx, expr);
    if (osConst !== null) return osConst;
    const bufConst = tryAnalyzeNodeBufferConstMember(ctx, expr);
    if (bufConst !== null) return bufConst;
    const evConst = tryAnalyzeNodeEventsConstMember(ctx, expr);
    if (evConst !== null) return evConst;

    const resolveStaticMember = (clsInfo) => {
        ctx.assertPrivateAccess(clsInfo, expr.property, expr);
        let cur = clsInfo;
        while (cur !== null) {
            const sg = cur.staticGetters?.get(expr.property);
            if (sg) {
                expr.staticGetterInfo = sg;
                return ctx.setNodeType(expr, sg.rawReturnType);
            }
            const sf = cur.staticFields.get(expr.property);
            if (sf) {
                expr.isStaticField = true;
                expr.staticFieldInfo = sf;
                return ctx.setNodeType(expr, sf.rawType);
            }
            const sm = cur.staticMethods?.get(expr.property);
            if (sm) {
                expr.boundStaticMethodInfo = sm;
                return ctx.setNodeType(expr, {
                    kind: "Fn",
                    params: sm.rawParamTypes,
                    ret: sm.rawReturnType,
                });
            }
            cur = cur.superClass;
        }
        throw new SemanticError(
            `Static field '${expr.property}' does not exist on class '${clsInfo.displayName ?? clsInfo.name}'`,
            expr.line,
            expr.col,
        );
    };

    if (
        expr.object.type === "ThisExpr" &&
        ctx.currentClass !== null &&
        ctx.inStaticContext
    ) {
        return resolveStaticMember(ctx.currentClass);
    }

    if (expr.object.type !== "Identifier") {
        return null;
    }

    const boundCls = scope.lookup(expr.object.name)?.directClassInfo ?? null;
    if (boundCls) {
        return resolveStaticMember(boundCls);
    }

    if (scope.lookup(expr.object.name)) {
        return null;
    }

    const objName = expr.object.name;
    if (objName === "Math") {
        if (MATH_CONSTANTS.has(expr.property)) {
            expr.mathConstantValue = MATH_CONSTANTS.get(expr.property);
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (MATH_UNARY_METHODS.has(expr.property)) {
            expr.mathMethodRef = expr.property;
            return ctx.setNodeType(expr, {
                kind: "Fn",
                params: [T_NUMBER],
                ret: T_NUMBER,
            });
        }
        if (expr.property === "pow") {
            expr.mathMethodRef = "pow";
            return ctx.setNodeType(expr, {
                kind: "Fn",
                params: [T_NUMBER, T_NUMBER],
                ret: T_NUMBER,
            });
        }
        if (expr.property === "random") {
            expr.mathMethodRef = "random";
            return ctx.setNodeType(expr, {
                kind: "Fn",
                params: [],
                ret: T_NUMBER,
            });
        }
        throw new SemanticError(
            `Unsupported Math constant 'Math.${expr.property}'`,
            expr.line,
            expr.col,
        );
    }

    if (classes.has(objName)) {
        return resolveStaticMember(classes.get(objName));
    }

    if (objName === "Number") {
        if (!NUMBER_CONSTANTS.has(expr.property)) {
            throw new SemanticError(
                `Unsupported Number constant 'Number.${expr.property}'`,
                expr.line,
                expr.col,
            );
        }
        expr.mathConstantValue = NUMBER_CONSTANTS.get(expr.property);
        return ctx.setNodeType(expr, T_NUMBER);
    }

    return null;
}
