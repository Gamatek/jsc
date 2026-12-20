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
    T_NUMBER,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    createErrorType,
    isNullishType,
    lookupClassMethod,
    resolve,
    unify,
} from "./types.js";

export function tryAnalyzeBuiltinNew(ctx, expr, scope) {
    const { classes, constraints, trackedPromises } = ctx;

    if (expr.className === "Array" && !classes.has("Array")) {
        const elemType = ctx.freshTypeVar();
        expr.isBuiltinArray = true;
        if (expr.args.length === 1) {
            const argType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedArg = resolve(argType);
            if (resolvedArg.kind === "Concrete" && resolvedArg.name === PrimitiveType.NUMBER) {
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
            constraints.push({ kind: "NonVoid", type: t, message: "Array elements cannot be 'void'", node: arg });
            unify(elemType, t, arg);
        }
        return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
    }

    if (expr.className === "Map" && !classes.has("Map")) {
        if (expr.args.length !== 0) {
            throw new SemanticError(`new Map() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
        }
        const keyType = ctx.freshTypeVar();
        const valType = ctx.freshTypeVar();
        constraints.push({ kind: "Equatable", type: keyType, node: expr });
        expr.isBuiltinMap = true;
        return ctx.setNodeType(expr, { kind: "Map", key: keyType, val: valType });
    }

    if (expr.className === "Promise" && !classes.has("Promise")) {
        if (expr.args.length !== 1) {
            throw new SemanticError(`new Promise() expects 1 executor argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        const execType = ctx.analyzeExpression(expr.args[0], scope);
        const resolvedExec = resolve(execType);
        const arity = (resolvedExec.kind === "Fn" && resolvedExec.params.length === 1) ? 1 : 2;
        expr.executorArity = arity;

        const valType = ctx.freshTypeVar();
        const resolveFnType = { kind: "Fn", params: [valType], ret: T_VOID };
        const rejectFnType = { kind: "Fn", params: [createErrorType()], ret: T_VOID };
        const execParams = arity === 1 ? [resolveFnType] : [resolveFnType, rejectFnType];
        const execRet = ctx.freshTypeVar();
        unify(execType, { kind: "Fn", params: execParams, ret: execRet }, expr.args[0]);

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
            throw new SemanticError(`new ${expr.className}() expects 0..1 argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        if (expr.args.length === 1) {
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
        }
        expr.isBuiltinError = true;
        expr.builtinErrorName = expr.className;
        return ctx.setNodeType(expr, createErrorType());
    }

    if (expr.className === "Set" && !classes.has("Set")) {
        if (expr.args.length !== 0) {
            throw new SemanticError(`new Set() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
        }
        const elemType = ctx.freshTypeVar();
        constraints.push({ kind: "Equatable", type: elemType, node: expr });
        expr.isBuiltinSet = true;
        return ctx.setNodeType(expr, { kind: "Set", elem: elemType });
    }

    return null;
}

export function tryAnalyzeStaticBuiltinCall(ctx, expr, scope) {
    const { constraints, trackedPromises } = ctx;
    if (expr.callee.type !== "MemberExpr" || expr.callee.object.type !== "Identifier") {
        return null;
    }

    const objName = expr.callee.object.name;
    const prop = expr.callee.property;

    if (objName === "console" && (prop === "log" || prop === "error" || prop === "warn")) {
        expr.isBuiltinConsoleLog = true;
        expr.consoleStderr = prop !== "log";
        for (const arg of expr.args) {
            const argType = ctx.analyzeExpression(arg, scope);
            constraints.push({ kind: "ConsolePrintable", type: argType, node: arg });
        }
        return ctx.setNodeType(expr, T_VOID);
    }

    if (objName === "Math" && !scope.lookup("Math")) {
        if (MATH_UNARY_METHODS.has(prop)) {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Math.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            expr.mathMethod = prop;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "pow") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`Math.pow() expects 2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            expr.mathMethod = "pow";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "min" || prop === "max") {
            if (expr.args.length < 1) {
                throw new SemanticError(`Math.${prop}() expects at least 1 argument`, expr.line, expr.col);
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            expr.mathMethod = prop;
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "random") {
            if (expr.args.length !== 0) {
                throw new SemanticError(`Math.random() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            expr.mathMethod = "random";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(`Unsupported Math method 'Math.${prop}()'`, expr.line, expr.col);
    }

    if (objName === "Promise" && !scope.lookup("Promise")) {
        if (prop === "resolve") {
            if (expr.args.length > 1) {
                throw new SemanticError(`Promise.resolve() expects 0..1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const valType = expr.args.length === 1 ? ctx.analyzeExpression(expr.args[0], scope) : T_VOID;
            const promType = { kind: "Promise", value: valType };
            trackedPromises.push(promType);
            expr.promiseStatic = "resolve";
            return ctx.setNodeType(expr, promType);
        }
        if (prop === "reject") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Promise.reject() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const errType = ctx.analyzeExpression(expr.args[0], scope);
            unify(createErrorType(true), errType, expr.args[0]);
            const valType = ctx.freshTypeVar();
            const promType = { kind: "Promise", value: valType };
            trackedPromises.push(promType);
            expr.promiseStatic = "reject";
            return ctx.setNodeType(expr, promType);
        }
        throw new SemanticError(`Unsupported Promise static method 'Promise.${prop}()'`, expr.line, expr.col);
    }

    if (objName === "Object" && !scope.lookup("Object")) {
        if (prop === "is") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`Object.is() expects 2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            const aType = ctx.analyzeExpression(expr.args[0], scope);
            const bType = ctx.analyzeExpression(expr.args[1], scope);
            const rA = resolve(aType);
            const rB = resolve(bType);
            expr.objectMethod = "is";
            if (isNullishType(rA) || isNullishType(rB) || rA.kind === "Nullable" || rB.kind === "Nullable") {
                expr.objectIsNullish = true;
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            if (rA.kind === "Concrete" && rB.kind === "Concrete" && rA.name !== rB.name) {
                expr.objectIsAlwaysFalse = true;
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            unify(aType, bType, expr);
            constraints.push({ kind: "RefEquatable", type: aType, node: expr });
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "keys") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Object.keys() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            constraints.push({ kind: "ObjectStruct", type: objType, node: expr.args[0] });
            expr.objectMethod = "keys";
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        }
        if (prop === "values") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Object.values() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            const elemType = ctx.freshTypeVar();
            constraints.push({ kind: "ObjectValues", type: objType, elemType, node: expr });
            expr.objectMethod = "values";
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }
        if (prop === "hasOwn") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`Object.hasOwn() expects 2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            unify(T_STRING, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            constraints.push({ kind: "ObjectStruct", type: objType, node: expr.args[0] });
            expr.objectMethod = "hasOwn";
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "freeze" || prop === "seal" || prop === "preventExtensions") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Object.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const objType = ctx.analyzeExpression(expr.args[0], scope);
            expr.objectMethod = "identity";
            return ctx.setNodeType(expr, objType);
        }
        if (prop === "assign") {
            if (expr.args.length < 1) {
                throw new SemanticError("Object.assign() expects at least 1 argument", expr.line, expr.col);
            }
            const targetNode = expr.args[0];
            const targetType = ctx.analyzeExpression(targetNode, scope);
            const srcTypes = expr.args.slice(1).map((a) => ctx.analyzeExpression(a, scope));
            if (targetNode.type === "ObjectLiteral" && targetNode.properties.length === 0) {
                const mergedFields = new Map();
                for (let i = 0; i < srcTypes.length; i++) {
                    const st = resolve(srcTypes[i]);
                    if (st.kind === "Object") {
                        for (const [k, v] of st.fields.entries()) mergedFields.set(k, v);
                    } else if (st.kind === "Class") {
                        let cur = st.classInfo;
                        while (cur !== null) {
                            for (const [k, v] of cur.ownFields.entries()) {
                                if (!k.startsWith("#")) mergedFields.set(k, v);
                            }
                            cur = cur.superClass;
                        }
                    } else {
                        throw new SemanticError(
                            `Object.assign() source must be an object or class instance`,
                            expr.args[i + 1].line,
                            expr.args[i + 1].col
                        );
                    }
                }
                expr.objectMethod = "assignClone";
                return ctx.setNodeType(expr, { kind: "Object", fields: mergedFields, open: false, redirect: null });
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
        throw new SemanticError(`Unsupported Object method 'Object.${prop}()'`, expr.line, expr.col);
    }

    if (objName === "JSON" && prop === "stringify" && !scope.lookup("JSON")) {
        if (expr.args.length !== 1) {
            throw new SemanticError(`JSON.stringify() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        const argType = ctx.analyzeExpression(expr.args[0], scope);
        constraints.push({ kind: "NonVoid", type: argType, message: "Cannot JSON.stringify 'void'", node: expr.args[0] });
        expr.isJsonStringify = true;
        return ctx.setNodeType(expr, T_STRING);
    }

    if (objName === "Number" && !scope.lookup("Number")) {
        if (prop === "isNaN" || prop === "isFinite" || prop === "isInteger") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Number.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            expr.builtinGlobal = prop === "isInteger" ? "Number.isInteger" : prop;
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "parseInt") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(`Number.parseInt() expects 1..2 arguments`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            if (expr.args.length === 2) unify(T_NUMBER, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            expr.builtinGlobal = "parseInt";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (prop === "parseFloat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Number.parseFloat() expects 1 argument`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            expr.builtinGlobal = "parseFloat";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        throw new SemanticError(`Unsupported Number method 'Number.${prop}()'`, expr.line, expr.col);
    }

    if (objName === "Array" && !scope.lookup("Array")) {
        if (prop === "isArray") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.isArray() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const argType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            expr.isArrayIsArray = true;
            expr.isArrayResult = argType.kind === "Array";
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "from") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(`Array.from() expects 1..2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            const srcType = resolve(ctx.analyzeExpression(expr.args[0], scope));
            if (srcType.kind === "Object" && srcType.fields.has("length")) {
                unify(T_NUMBER, srcType.fields.get("length"), expr.args[0]);
                expr.arrayFromMode = "arrayLike";
                if (expr.args.length === 2) {
                    const cbType = ctx.analyzeExpression(expr.args[1], scope);
                    const resolvedCb = resolve(cbType);
                    const arity = resolvedCb.kind === "Fn" ? resolvedCb.params.length : 2;
                    expr.callbackArity = arity;
                    const outElem = ctx.freshTypeVar();
                    const cbParams = arity === 0 ? [] : arity === 1 ? [T_UNDEFINED] : [T_UNDEFINED, T_NUMBER];
                    unify(cbType, { kind: "Fn", params: cbParams, ret: outElem }, expr.args[1]);
                    return ctx.setNodeType(expr, { kind: "Array", elem: outElem });
                }
                return ctx.setNodeType(expr, { kind: "Array", elem: T_UNDEFINED });
            }
            const elemType = ctx.freshTypeVar();
            unify(srcType, { kind: "Array", elem: elemType }, expr.args[0]);
            expr.arrayFromMode = "array";
            if (expr.args.length === 2) {
                const cbType = ctx.analyzeExpression(expr.args[1], scope);
                const resolvedCb = resolve(cbType);
                const arity = resolvedCb.kind === "Fn" ? resolvedCb.params.length : 1;
                expr.callbackArity = arity;
                const outElem = ctx.freshTypeVar();
                const cbParams = arity === 0 ? [] : arity === 2 ? [elemType, T_NUMBER] : [elemType];
                unify(cbType, { kind: "Fn", params: cbParams, ret: outElem }, expr.args[1]);
                return ctx.setNodeType(expr, { kind: "Array", elem: outElem });
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }
        throw new SemanticError(`Unsupported Array static method 'Array.${prop}()'`, expr.line, expr.col);
    }

    if (objName === "String" && prop === "fromCharCode" && !scope.lookup("String")) {
        if (expr.args.length !== 1) {
            throw new SemanticError(`String.fromCharCode() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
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

    if (bname === "String" || bname === "Number" || bname === "Boolean") {
        if (expr.args.length !== 1) {
            throw new SemanticError(
                `Builtin '${bname}' expects 1 argument, got ${expr.args.length}`,
                expr.line,
                expr.col
            );
        }
        const argType = ctx.analyzeExpression(expr.args[0], scope);
        constraints.push({ kind: "Printable", type: argType, node: expr.args[0] });
        expr.builtinConversion = bname;
        if (bname === "String") return ctx.setNodeType(expr, T_STRING);
        if (bname === "Number") return ctx.setNodeType(expr, T_NUMBER);
        return ctx.setNodeType(expr, T_BOOLEAN);
    }

    if (bname === "setTimeout" || bname === "clearTimeout") {
        if (bname === "setTimeout") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(`setTimeout() expects 1..2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const cbRet = ctx.freshTypeVar();
            unify(cbType, { kind: "Fn", params: [], ret: cbRet }, expr.args[0]);
            if (expr.args.length === 2) {
                unify(T_NUMBER, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            }
            expr.builtinGlobal = "setTimeout";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (expr.args.length !== 1) {
            throw new SemanticError(`clearTimeout() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
        expr.builtinGlobal = "clearTimeout";
        return ctx.setNodeType(expr, T_VOID);
    }

    if (bname === "parseInt" || bname === "parseFloat" || bname === "isNaN" || bname === "isFinite") {
        if (bname === "parseInt") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(`parseInt() expects 1..2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            if (expr.args.length === 2) {
                unify(T_NUMBER, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            }
            expr.builtinGlobal = "parseInt";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (bname === "parseFloat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`parseFloat() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            expr.builtinGlobal = "parseFloat";
            return ctx.setNodeType(expr, T_NUMBER);
        }
        if (expr.args.length !== 1) {
            throw new SemanticError(`${bname}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
        }
        unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
        expr.builtinGlobal = bname;
        return ctx.setNodeType(expr, T_BOOLEAN);
    }

    return null;
}

export function tryAnalyzeMemberMethodCall(ctx, expr, scope) {
    const { classes, constraints, trackedPromises } = ctx;

    // super(...) constructor call
    if (expr.callee.type === "SuperExpr") {
        if (!ctx.inConstructor || ctx.currentClass === null || ctx.currentClass.superClass === null) {
            throw new SemanticError(
                "'super()' is only allowed inside a subclass constructor",
                expr.line,
                expr.col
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
                expr.col
            );
        }
        const defaultArgNodes = [];
        for (let i = expr.args.length; i < expectedMax; i++) {
            if (ctor.paramDefaults[i + 1] === null) {
                throw new SemanticError(
                    `Super constructor '${superCls.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col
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
            throw new SemanticError("'super' is only allowed inside a subclass", expr.line, expr.col);
        }
        ctx.analyzeExpression(expr.callee.object, scope);
        const methodName = expr.callee.property;
        const mInfo = lookupClassMethod(ctx.currentClass.superClass, methodName);
        if (!mInfo) {
            throw new SemanticError(
                `Method '${methodName}' does not exist on superclass '${ctx.currentClass.superClass.name}'`,
                expr.line,
                expr.col
            );
        }
        const expectedMax = mInfo.params.length - 1;
        if (expr.args.length > expectedMax) {
            throw new SemanticError(
                `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                expr.line,
                expr.col
            );
        }
        const defaultArgNodes = [];
        for (let i = expr.args.length; i < expectedMax; i++) {
            if (mInfo.paramDefaults[i + 1] === null) {
                throw new SemanticError(
                    `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col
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
        expr.callee.object.type === "ThisExpr" && ctx.currentClass !== null && ctx.inStaticContext
            ? ctx.currentClass
            : expr.callee.object.type === "Identifier"
                ? (scope.lookup(expr.callee.object.name)?.directClassInfo ??
                    (!scope.lookup(expr.callee.object.name) ? classes.get(expr.callee.object.name) : null))
                : null;
    if (staticCallCls) {
        const clsInfo = staticCallCls;
        const prop = expr.callee.property;
        ctx.assertPrivateAccess(clsInfo, prop, expr);
        const mInfo = clsInfo.staticMethods.get(prop);
        if (mInfo) {
            const expectedMax = mInfo.params.length;
            if (expr.args.length > expectedMax) {
                throw new SemanticError(`Static method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`, expr.line, expr.col);
            }
            const defaultArgNodes = [];
            for (let i = expr.args.length; i < expectedMax; i++) {
                if (mInfo.paramDefaults[i] === null) {
                    throw new SemanticError(`Static method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`, expr.line, expr.col);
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
                    expr.col
                );
            }
            const defaultArgNodes = [];
            for (let i = expr.args.length; i < expectedMax; i++) {
                if (mInfo.paramDefaults[i + 1] === null) {
                    throw new SemanticError(
                        `Method '${mInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col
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
                throw new SemanticError(`Promise.then() expects 1..2 callback arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity = (resolvedCb.kind === "Fn" && resolvedCb.params.length === 0) ? 0 : 1;
            expr.callbackArity = cbArity;

            const cbRet = ctx.freshTypeVar();
            const cbParams = cbArity === 0 ? [] : [promType.value];
            unify(cbType, { kind: "Fn", params: cbParams, ret: cbRet }, expr.args[0]);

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
                const rejArity = (resolvedRej.kind === "Fn" && resolvedRej.params.length === 0) ? 0 : 1;
                expr.rejectCallbackArity = rejArity;
                const rejParams = rejArity === 0 ? [] : [createErrorType()];
                unify(rejCbType, { kind: "Fn", params: rejParams, ret: outValType }, expr.args[1]);
            }

            const outProm = { kind: "Promise", value: outValType };
            trackedPromises.push(outProm);
            return ctx.setNodeType(expr, outProm);
        }

        if (prop === "catch") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Promise.catch() expects 1 callback argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity = (resolvedCb.kind === "Fn" && resolvedCb.params.length === 0) ? 0 : 1;
            expr.callbackArity = cbArity;

            const cbRet = ctx.freshTypeVar();
            const cbParams = cbArity === 0 ? [] : [createErrorType()];
            unify(cbType, { kind: "Fn", params: cbParams, ret: cbRet }, expr.args[0]);
            unify(promType.value, cbRet, expr.args[0]);

            const outProm = { kind: "Promise", value: promType.value };
            trackedPromises.push(outProm);
            return ctx.setNodeType(expr, outProm);
        }

        throw new SemanticError(`Unsupported Promise method '.${prop}()'`, expr.line, expr.col);
    }

    // Map instance methods
    if (resolvedObj.kind === "Map") {
        const mapType = resolvedObj;
        expr.mapMethod = prop;
        expr.mapObject = expr.callee.object;

        if (prop === "set") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`Map.set() expects 2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(mapType.key, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            const valType = ctx.analyzeExpression(expr.args[1], scope);
            constraints.push({ kind: "NonVoid", type: valType, message: "Map value cannot be 'void'", node: expr.args[1] });
            unify(mapType.val, valType, expr.args[1]);
            return ctx.setNodeType(expr, mapType);
        }
        if (prop === "get") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Map.get() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(mapType.key, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, mapType.val);
        }
        if (prop === "has" || prop === "delete") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Map.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(mapType.key, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "clear") {
            if (expr.args.length !== 0) {
                throw new SemanticError(`Map.clear() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            return ctx.setNodeType(expr, T_VOID);
        }
        throw new SemanticError(`Unsupported Map method '.${prop}()'`, expr.line, expr.col);
    }

    // Set instance methods
    if (resolvedObj.kind === "Set") {
        const setType = resolvedObj;
        expr.setMethod = prop;
        expr.setObject = expr.callee.object;

        if (prop === "add") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Set.add() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(setType.elem, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, setType);
        }
        if (prop === "has" || prop === "delete") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Set.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(setType.elem, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }
        if (prop === "clear") {
            if (expr.args.length !== 0) {
                throw new SemanticError(`Set.clear() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            return ctx.setNodeType(expr, T_VOID);
        }
        throw new SemanticError(`Unsupported Set method '.${prop}()'`, expr.line, expr.col);
    }

    // String instance methods
    if (
        (resolvedObj.kind === "Concrete" && resolvedObj.name === PrimitiveType.STRING) ||
        (resolvedObj.kind === "TypeVar" && STRING_ONLY_METHODS.has(prop))
    ) {
        unify(peekObjType, T_STRING, expr.callee.object);
        if (!STRING_METHODS.has(prop)) {
            throw new SemanticError(`Unsupported string method '.${prop}()'`, expr.line, expr.col);
        }
        expr.stringMethod = prop;
        expr.stringObject = expr.callee.object;

        if (prop === "trim" || prop === "toUpperCase" || prop === "toLowerCase") {
            if (expr.args.length !== 0) {
                throw new SemanticError(`String.${prop}() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "slice" || prop === "substring") {
            if (expr.args.length < 1 || expr.args.length > 2) {
                throw new SemanticError(`String.${prop}() expects 1..2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            return ctx.setNodeType(expr, T_STRING);
        }
        if (prop === "repeat" || prop === "charCodeAt") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`String.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_NUMBER, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, prop === "repeat" ? T_STRING : T_NUMBER);
        }
        if (prop === "indexOf" || prop === "includes" || prop === "startsWith" || prop === "endsWith") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`String.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, prop === "indexOf" ? T_NUMBER : T_BOOLEAN);
        }
        if (prop === "split") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`String.split() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            return ctx.setNodeType(expr, { kind: "Array", elem: T_STRING });
        }
        if (prop === "replace" || prop === "replaceAll") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`String.${prop}() expects 2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            unify(T_STRING, ctx.analyzeExpression(expr.args[1], scope), expr.args[1]);
            return ctx.setNodeType(expr, T_STRING);
        }
    }

    // Array instance methods
    const isArrayTarget =
        resolvedObj.kind === "Array" ||
        (resolvedObj.kind === "TypeVar" && ARRAY_METHODS.has(prop));

    if (isArrayTarget) {
        const elemType = ctx.freshTypeVar();
        unify(peekObjType, { kind: "Array", elem: elemType }, expr.callee.object);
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
                throw new SemanticError(`Array.${prop}() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            return ctx.setNodeType(expr, elemType);
        }

        if (prop === "some" || prop === "every") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.${prop}() expects 1 callback argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity = (resolvedCb.kind === "Fn" && resolvedCb.params.length === 2) ? 2 : 1;
            expr.callbackArity = cbArity;
            const cbParams = cbArity === 2 ? [elemType, T_NUMBER] : [elemType];
            unify(cbType, { kind: "Fn", params: cbParams, ret: T_BOOLEAN }, expr.args[0]);
            return ctx.setNodeType(expr, T_BOOLEAN);
        }

        if (prop === "reduce") {
            if (expr.args.length !== 2) {
                throw new SemanticError(`Array.reduce() expects 2 arguments (callback, initialValue), got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const initType = ctx.analyzeExpression(expr.args[1], scope);
            constraints.push({ kind: "NonVoid", type: initType, message: "Array.reduce() initialValue cannot be 'void'", node: expr.args[1] });
            const resolvedCb = resolve(cbType);
            const cbArity = (resolvedCb.kind === "Fn" && resolvedCb.params.length === 3) ? 3 : 2;
            expr.callbackArity = cbArity;
            const cbParams = cbArity === 3 ? [initType, elemType, T_NUMBER] : [initType, elemType];
            unify(cbType, { kind: "Fn", params: cbParams, ret: initType }, expr.args[0]);
            return ctx.setNodeType(expr, initType);
        }

        if (prop === "sort") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.sort() expects 1 comparator callback (a, b) => number, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            unify(cbType, { kind: "Fn", params: [elemType, elemType], ret: T_NUMBER }, expr.args[0]);
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "fill") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.fill() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const fillType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedFill = resolve(fillType);
            const resolvedElem = resolve(elemType);
            if (resolvedElem.kind === "TypeVar" && isNullishType(resolvedFill)) {
                unify(elemType, { kind: "Nullable", inner: ctx.freshTypeVar() }, expr.args[0]);
            } else {
                unify(elemType, fillType, expr.args[0]);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "concat") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.concat() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const otherType = ctx.analyzeExpression(expr.args[0], scope);
            unify(otherType, { kind: "Array", elem: elemType }, expr.args[0]);
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "reverse") {
            if (expr.args.length !== 0) {
                throw new SemanticError(`Array.reverse() expects 0 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "slice") {
            if (expr.args.length > 2) {
                throw new SemanticError(`Array.slice() expects 0..2 arguments, got ${expr.args.length}`, expr.line, expr.col);
            }
            for (const arg of expr.args) {
                unify(T_NUMBER, ctx.analyzeExpression(arg, scope), arg);
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        if (prop === "indexOf" || prop === "includes") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.${prop}() expects 1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const argType = ctx.analyzeExpression(expr.args[0], scope);
            unify(elemType, argType, expr.args[0]);
            constraints.push({ kind: "RefEquatable", type: elemType, node: expr });
            return ctx.setNodeType(expr, prop === "includes" ? T_BOOLEAN : T_NUMBER);
        }

        if (prop === "join") {
            if (expr.args.length > 1) {
                throw new SemanticError(`Array.join() expects 0..1 argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            if (expr.args.length === 1) {
                unify(T_STRING, ctx.analyzeExpression(expr.args[0], scope), expr.args[0]);
            }
            constraints.push({ kind: "Printable", type: elemType, node: expr });
            return ctx.setNodeType(expr, T_STRING);
        }

        if (prop === "forEach" || prop === "map" || prop === "filter") {
            if (expr.args.length !== 1) {
                throw new SemanticError(`Array.${prop}() expects 1 callback argument, got ${expr.args.length}`, expr.line, expr.col);
            }
            const cbType = ctx.analyzeExpression(expr.args[0], scope);
            const resolvedCb = resolve(cbType);
            const cbArity = (resolvedCb.kind === "Fn" && resolvedCb.params.length === 2) ? 2 : 1;
            expr.callbackArity = cbArity;

            const cbParams = cbArity === 2 ? [elemType, T_NUMBER] : [elemType];
            if (prop === "forEach") {
                const cbRet = ctx.freshTypeVar();
                unify(cbType, { kind: "Fn", params: cbParams, ret: cbRet }, expr.args[0]);
                return ctx.setNodeType(expr, T_VOID);
            }
            if (prop === "filter") {
                unify(cbType, { kind: "Fn", params: cbParams, ret: T_BOOLEAN }, expr.args[0]);
                return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
            }
            const mappedElem = ctx.freshTypeVar();
            unify(cbType, { kind: "Fn", params: cbParams, ret: mappedElem }, expr.args[0]);
            constraints.push({
                kind: "NonVoid",
                type: mappedElem,
                message: "Array.map() callback cannot return 'void'",
                node: expr.args[0],
            });
            return ctx.setNodeType(expr, { kind: "Array", elem: mappedElem });
        }

        throw new SemanticError(`Unsupported array method '.${prop}()'`, expr.line, expr.col);
    }

    // Defer method call on unconstrained TypeVar until Pass 3
    if (resolvedObj.kind === "TypeVar" && !STRING_ONLY_METHODS.has(prop)) {
        const argTypes = expr.args.map((arg) => ctx.analyzeExpression(arg, scope));
        const retType = ctx.freshTypeVar();
        constraints.push({
            kind: "DeferredMethodCall",
            type: peekObjType,
            prop,
            expr,
            argTypes,
            retType,
            node: expr,
        });
        return ctx.setNodeType(expr, retType);
    }

    return null;
}

export function tryAnalyzeBuiltinMember(ctx, expr, scope) {
    const { classes } = ctx;

    const resolveStaticMember = (clsInfo) => {
        ctx.assertPrivateAccess(clsInfo, expr.property, expr);
        const sg = clsInfo.staticGetters?.get(expr.property);
        if (sg) {
            expr.staticGetterInfo = sg;
            return ctx.setNodeType(expr, sg.rawReturnType);
        }
        const sf = clsInfo.staticFields.get(expr.property);
        if (!sf) {
            throw new SemanticError(
                `Static field '${expr.property}' does not exist on class '${clsInfo.displayName ?? clsInfo.name}'`,
                expr.line,
                expr.col
            );
        }
        expr.isStaticField = true;
        expr.staticFieldInfo = sf;
        return ctx.setNodeType(expr, sf.rawType);
    };

    if (expr.object.type === "ThisExpr" && ctx.currentClass !== null && ctx.inStaticContext) {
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
        if (!MATH_CONSTANTS.has(expr.property)) {
            throw new SemanticError(`Unsupported Math constant 'Math.${expr.property}'`, expr.line, expr.col);
        }
        expr.mathConstantValue = MATH_CONSTANTS.get(expr.property);
        return ctx.setNodeType(expr, T_NUMBER);
    }

    if (classes.has(objName)) {
        return resolveStaticMember(classes.get(objName));
    }

    if (objName === "Number") {
        if (!NUMBER_CONSTANTS.has(expr.property)) {
            throw new SemanticError(`Unsupported Number constant 'Number.${expr.property}'`, expr.line, expr.col);
        }
        expr.mathConstantValue = NUMBER_CONSTANTS.get(expr.property);
        return ctx.setNodeType(expr, T_NUMBER);
    }

    return null;
}
