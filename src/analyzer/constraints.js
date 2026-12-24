import {
    BUILTIN_ERROR_NAMES,
    PrimitiveType,
    SemanticError,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    analyzeFixedArgs,
    finalizeType,
    formatType,
    isNullishType,
    isSubclassOf,
    lookupClassField,
    lookupClassGetter,
    lookupClassMethod,
    resolve,
    unify,
} from "./types.js";

function isPrintableType(t) {
    const r = resolve(t);
    if (r.kind === "Concrete") return r.name !== PrimitiveType.VOID;
    if (r.kind === "Opaque") return true;
    if (r.kind === "Nullable") {
        const inner = resolve(r.inner);
        return (
            inner.kind === "TypeVar" ||
            (inner.kind === "Concrete" && inner.name === PrimitiveType.VOID) ||
            isPrintableType(inner)
        );
    }
    return false;
}

function isConsolePrintable(t, visited = new Set()) {
    const r = resolve(t);
    if (r.kind === "Concrete") return r.name !== PrimitiveType.VOID;
    if (r.kind === "Opaque") return true;
    if (visited.has(r)) return true;
    visited.add(r);
    let ok = false;
    if (r.kind === "Nullable") ok = isConsolePrintable(r.inner, visited);
    else if (r.kind === "Array") ok = isConsolePrintable(r.elem, visited);
    else if (r.kind === "Tuple")
        ok = r.elems.every((e) => isConsolePrintable(e, visited));
    else if (r.kind === "Object") {
        ok = true;
        for (const v of r.fields.values()) {
            if (!isConsolePrintable(v, visited)) {
                ok = false;
                break;
            }
        }
    } else if (r.kind === "Class") {
        ok = true;
        let cur = r.classInfo;
        while (cur !== null && ok) {
            for (const v of cur.ownFields.values()) {
                if (!isConsolePrintable(v, visited)) {
                    ok = false;
                    break;
                }
            }
            cur = cur.superClass;
        }
    }
    visited.delete(r);
    return ok;
}

const DEFERRED_KINDS = new Set([
    "DeferredMethodCall",
    "ObjectValues",
    "ObjectAssign",
    "ObjectRest",
    "DeferredArrayCtor",
]);

function trySolveDeferredConstraint(ctx, c, allowOpenObjects) {
    if (c.kind === "DeferredMethodCall") {
        const resolved = resolve(c.type);
        if (resolved.kind === "TypeVar") return false;
        const { expr, prop, argTypes, retType, enclosingClass = null } = c;

        if (
            resolved.kind === "Concrete" &&
            resolved.name === PrimitiveType.BUFFER &&
            prop === "toString"
        ) {
            if (argTypes.length > 1) {
                throw new SemanticError(
                    `Buffer.toString() expects 0..1 arguments, got ${argTypes.length}`,
                    expr.line,
                    expr.col,
                );
            }
            if (argTypes.length === 1) {
                unify(T_STRING, argTypes[0], expr.args[0]);
            }
            unify(T_STRING, retType, expr);
            expr.bufferMethod = "toString";
            return true;
        }

        if (resolved.kind === "Array" && prop === "toString") {
            if (argTypes.length !== 0) {
                throw new SemanticError(
                    `Array.toString() expects 0 arguments, got ${argTypes.length}`,
                    expr.line,
                    expr.col,
                );
            }
            ctx.constraints.push({
                kind: "Printable",
                type: resolved.elem,
                node: expr,
            });
            unify(T_STRING, retType, expr);
            expr.arrayMethod = "toString";
            expr.arrayObject = expr.callee.object;
            return true;
        }

        if (resolved.kind === "Class") {
            if (prop.startsWith("#") && enclosingClass !== resolved.classInfo) {
                throw new SemanticError(
                    `Private field or method '${prop}' is not accessible outside class '${resolved.classInfo.name}'`,
                    expr.line,
                    expr.col,
                );
            }
            const mInfo = lookupClassMethod(resolved.classInfo, prop);
            if (!mInfo) {
                const fieldType = lookupClassField(resolved.classInfo, prop);
                if (fieldType) {
                    unify(
                        fieldType,
                        { kind: "Fn", params: argTypes, ret: retType },
                        expr,
                    );
                    expr.callee.isObjectField = true;
                    ctx.setNodeType(expr.callee, fieldType);
                    expr.isIndirectCall = true;
                    expr.defaultArgNodes = [];
                    return true;
                }
                throw new SemanticError(
                    `Method '${prop}' does not exist on class '${resolved.classInfo.name}'`,
                    expr.line,
                    expr.col,
                );
            }
            const defaultArgNodes = analyzeFixedArgs(
                ctx,
                `Method '${mInfo.name}'`,
                mInfo.rawParamTypes,
                mInfo.paramDefaults,
                expr.args,
                1,
                null,
                expr,
                { argTypes, checkNonVoid: true, nonVoidLabel: mInfo.name },
            );
            unify(mInfo.rawReturnType, retType, expr);
            expr.classMethodInfo = mInfo;
            expr.classReceiver = expr.callee.object;
            expr.defaultArgNodes = defaultArgNodes;
            return true;
        }

        if (resolved.kind === "Object") {
            if (!resolved.fields.has(prop)) {
                if (resolved.open && !allowOpenObjects) return false;
                throw new SemanticError(
                    `Property '${prop}' does not exist on object type '${formatType(resolved)}'`,
                    expr.line,
                    expr.col,
                );
            }
            const fieldFnType = resolved.fields.get(prop);
            unify(
                fieldFnType,
                { kind: "Fn", params: argTypes, ret: retType },
                expr,
            );
            expr.callee.isObjectField = true;
            ctx.setNodeType(expr.callee, fieldFnType);
            expr.isIndirectCall = true;
            expr.defaultArgNodes = [];
            return true;
        }

        throw new SemanticError(
            `Cannot call method '.${prop}()' on type '${formatType(resolved)}'`,
            expr.line,
            expr.col,
        );
    }

    if (c.kind === "ObjectValues") {
        const resolved = resolve(c.type);
        if (resolved.kind === "TypeVar") return false;
        if (resolved.kind === "Object") {
            if (resolved.open && !allowOpenObjects) return false;
            for (const v of resolved.fields.values()) {
                unify(c.elemType, v, c.node);
            }
            return true;
        }
        if (resolved.kind === "Class") {
            const seen = new Set();
            let cur = resolved.classInfo;
            while (cur !== null) {
                for (const [k, v] of cur.ownFields.entries()) {
                    if (!k.startsWith("#") && !seen.has(k)) {
                        seen.add(k);
                        unify(c.elemType, v, c.node);
                    }
                }
                cur = cur.superClass;
            }
            return true;
        }
        throw new SemanticError(
            `Object.values() expects an object or class instance, got '${formatType(resolved)}'`,
            c.node.line,
            c.node.col,
        );
    }

    if (c.kind === "ObjectAssign") {
        const src = resolve(c.type);
        const dst = resolve(c.targetType);
        if (src.kind === "TypeVar" || dst.kind === "TypeVar") return false;
        if (
            !allowOpenObjects &&
            ((src.kind === "Object" && src.open) ||
                (dst.kind === "Object" && dst.open))
        ) {
            return false;
        }
        const srcFields = new Map();
        if (src.kind === "Object") {
            for (const [k, v] of src.fields.entries()) srcFields.set(k, v);
        } else if (src.kind === "Class") {
            let cur = src.classInfo;
            while (cur !== null) {
                for (const [k, v] of cur.ownFields.entries()) {
                    if (!k.startsWith("#") && !srcFields.has(k))
                        srcFields.set(k, v);
                }
                cur = cur.superClass;
            }
        } else {
            throw new SemanticError(
                `Object.assign() source must be an object or class instance, got '${formatType(src)}'`,
                c.node.line,
                c.node.col,
            );
        }
        for (const [k, v] of srcFields.entries()) {
            if (dst.kind === "Object") {
                if (!dst.fields.has(k)) {
                    throw new SemanticError(
                        `Property '${k}' does not exist on target object type '${formatType(dst)}'`,
                        c.node.line,
                        c.node.col,
                    );
                }
                unify(dst.fields.get(k), v, c.node);
            } else if (dst.kind === "Class") {
                const found = lookupClassField(dst.classInfo, k);
                if (!found) {
                    throw new SemanticError(
                        `Property '${k}' does not exist on class '${dst.classInfo.name}'`,
                        c.node.line,
                        c.node.col,
                    );
                }
                unify(found, v, c.node);
            } else {
                throw new SemanticError(
                    `Object.assign() target must be an object or class instance, got '${formatType(dst)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        }
        return true;
    }

    if (c.kind === "ObjectRest") {
        const src = resolve(c.srcType);
        const dst = resolve(c.dstType);
        if (src.kind === "TypeVar") return false;
        if (src.kind === "Object" && src.open && !allowOpenObjects)
            return false;
        if (src.kind === "Object" && dst.kind === "Object") {
            const excluded = new Set(c.excludedKeys);
            for (const [k, v] of src.fields.entries()) {
                if (excluded.has(k)) continue;
                if (dst.fields.has(k)) {
                    unify(dst.fields.get(k), v, c.node);
                } else {
                    dst.fields.set(k, v);
                }
            }
            dst.open = false;
        }
        return true;
    }

    if (c.kind === "DeferredArrayCtor") {
        const resolvedArg = resolve(c.argType);
        if (resolvedArg.kind === "TypeVar") return false;
        if (
            resolvedArg.kind === "Concrete" &&
            resolvedArg.name === PrimitiveType.NUMBER
        ) {
            c.expr.arrayCtorMode = "sized";
        } else {
            c.expr.arrayCtorMode = "elements";
            unify(c.elemType, c.argType, c.node);
        }
        return true;
    }

    return false;
}

function failUnresolvedDeferredConstraint(c) {
    if (c.kind === "DeferredMethodCall") {
        const resolved = resolve(c.type);
        throw new SemanticError(
            `Cannot call method '.${c.prop}()' on type '${formatType(resolved)}'`,
            c.expr.line,
            c.expr.col,
        );
    }
    if (c.kind === "ObjectValues") {
        const resolved = resolve(c.type);
        throw new SemanticError(
            `Object.values() expects an object or class instance, got '${formatType(resolved)}'`,
            c.node.line,
            c.node.col,
        );
    }
    if (c.kind === "ObjectAssign") {
        const src = resolve(c.type);
        throw new SemanticError(
            `Object.assign() expects an object or class instance, got '${formatType(src)}'`,
            c.node.line,
            c.node.col,
        );
    }
    if (c.kind === "DeferredArrayCtor") {
        c.expr.arrayCtorMode = "elements";
        unify(c.elemType, c.argType, c.node);
        return;
    }
    throw new SemanticError(
        "Cannot infer concrete type for expression",
        c.node.line,
        c.node.col,
    );
}

export function finalizeAnalysis(ctx) {
    const {
        functions,
        classes,
        classMethods,
        lambdas,
        trackedPromises,
        constraints,
        trackedSymbols,
        trackedNodes,
    } = ctx;

    const allFunctions = [...functions.values(), ...classMethods, ...lambdas];

    // 1. Solve deferred constraints to a fixpoint before applying defaults
    const pending = constraints.filter((c) => DEFERRED_KINDS.has(c.kind));
    const runFixpoint = (allowOpenObjects) => {
        let progress = true;
        while (progress && pending.length > 0) {
            progress = false;
            for (let i = 0; i < pending.length; ) {
                if (
                    trySolveDeferredConstraint(
                        ctx,
                        pending[i],
                        allowOpenObjects,
                    )
                ) {
                    pending.splice(i, 1);
                    progress = true;
                } else {
                    i++;
                }
            }
        }
    };

    runFixpoint(false);

    // 2. Default unconstrained function return types to void (only when no value is returned)
    for (const fnInfo of allFunctions) {
        if (!fnInfo.hasValueReturn) {
            const raw = fnInfo.isAsync
                ? fnInfo.rawInnerReturnType
                : fnInfo.rawReturnType;
            const ret = resolve(raw);
            if (ret.kind === "TypeVar") {
                ret.instance = T_VOID;
            }
        }
    }

    // 3. Default unconstrained Promise value types (e.g. Promise.reject().catch(() => {})) to void
    for (const prom of trackedPromises) {
        const inner = resolve(prom.value);
        if (inner.kind === "TypeVar") {
            inner.instance = T_VOID;
        }
    }

    // 4. Default uninitialized let/var bindings with no inferred value type to undefined
    for (const sym of trackedSymbols) {
        if (sym.isUninitializedVarDecl) {
            const r = resolve(sym.rawType);
            if (r.kind === "TypeVar") {
                r.instance = T_UNDEFINED;
            }
        }
    }

    // 5. Default unconstrained synthetic arguments rest-element types to undefined
    for (const fnInfo of allFunctions) {
        if (fnInfo.isSyntheticArgsRest && fnInfo.restElemType) {
            const r = resolve(fnInfo.restElemType);
            if (r.kind === "TypeVar") {
                r.instance = T_UNDEFINED;
            }
        }
    }

    // 6. Final fixpoint pass after defaults (allowing settled open objects), then reject unresolved
    runFixpoint(true);
    for (const c of pending) {
        failUnresolvedDeferredConstraint(c);
    }

    // Validate deferred constraints
    for (const c of constraints) {
        if (DEFERRED_KINDS.has(c.kind)) continue;
        const resolved = resolve(c.type);

        if (c.kind === "NonVoid") {
            if (
                resolved.kind === "Concrete" &&
                resolved.name === PrimitiveType.VOID
            ) {
                throw new SemanticError(c.message, c.node.line, c.node.col);
            }
            continue;
        }

        if (resolved.kind === "TypeVar") {
            throw new SemanticError(
                "Cannot infer concrete type for expression",
                c.node.line,
                c.node.col,
            );
        }

        if (c.kind === "InOperator") {
            const { expr, leftNode } = c;
            const resolvedLeft = resolve(c.leftType);
            const isConstStr = leftNode.type === "StringLiteral";
            const isConstNum =
                leftNode.type === "NumberLiteral" &&
                Number.isInteger(leftNode.value) &&
                leftNode.value >= 0;
            const constKey = isConstStr
                ? leftNode.value
                : isConstNum
                  ? String(leftNode.value)
                  : null;

            if (resolved.kind === "Object") {
                if (constKey !== null) {
                    expr.inConst =
                        resolved.fields.has(constKey) ||
                        Boolean(resolved.setters?.has(constKey));
                } else {
                    expr.inRuntimeKeys = [...resolved.fields.keys()];
                }
                continue;
            }
            if (resolved.kind === "Class") {
                if (constKey !== null) {
                    expr.inConst =
                        lookupClassField(resolved.classInfo, constKey) !==
                            null ||
                        lookupClassMethod(resolved.classInfo, constKey) !==
                            null ||
                        lookupClassGetter(resolved.classInfo, constKey) !==
                            null;
                } else {
                    expr.inRuntimeKeys = [
                        ...resolved.classInfo.ownFields.keys(),
                    ];
                }
                continue;
            }
            if (resolved.kind === "Tuple") {
                if (isConstNum) {
                    expr.inConst =
                        leftNode.value >= 0 &&
                        leftNode.value < resolved.elems.length;
                } else {
                    expr.inTupleLen = resolved.elems.length;
                }
                continue;
            }
            if (resolved.kind === "Array") {
                if (resolvedLeft.name === PrimitiveType.NUMBER) {
                    expr.inArrayLenCheck = true;
                } else if (constKey === "length") {
                    expr.inConst = true;
                } else {
                    expr.inConst = false;
                }
                continue;
            }
            throw new SemanticError(
                `Cannot use 'in' operator to search on type '${formatType(resolved)}'`,
                c.node.line,
                c.node.col,
            );
        }

        if (c.kind === "InstanceOf") {
            const { expr } = c;
            const targetName = expr.instanceofTarget;
            const targetCls = expr.instanceofTargetClass;

            const isNullable = resolved.kind === "Nullable";
            const inner = isNullable ? resolve(resolved.inner) : resolved;
            expr.instanceofNullable = isNullable;

            if (
                resolved.kind === "Concrete" &&
                (resolved.name === PrimitiveType.NULL ||
                    resolved.name === PrimitiveType.UNDEFINED)
            ) {
                expr.instanceofConst = false;
                continue;
            }
            if (
                isNullable &&
                inner.kind === "Concrete" &&
                inner.name === PrimitiveType.VOID
            ) {
                expr.instanceofConst = false;
                continue;
            }

            if (targetCls !== null) {
                if (inner.kind === "Class") {
                    if (isSubclassOf(inner.classInfo, targetCls)) {
                        expr.instanceofConst = true;
                    } else if (isSubclassOf(targetCls, inner.classInfo)) {
                        const validIds = [];
                        for (const cls of classes.values()) {
                            if (isSubclassOf(cls, targetCls))
                                validIds.push(cls.classId);
                        }
                        expr.instanceofClassIds = validIds;
                    } else {
                        expr.instanceofConst = false;
                    }
                } else {
                    expr.instanceofConst = false;
                }
                continue;
            }

            if (
                targetName === "Array" ||
                targetName === "Map" ||
                targetName === "Set" ||
                targetName === "Promise"
            ) {
                expr.instanceofConst = inner.kind === targetName;
                continue;
            }
            if (targetName === "Function") {
                expr.instanceofConst =
                    inner.kind === "Fn" || inner.kind === "ClassCtor";
                continue;
            }
            if (targetName === "RegExp") {
                expr.instanceofConst =
                    inner.kind === "Concrete" &&
                    inner.name === PrimitiveType.REGEXP;
                continue;
            }

            if (BUILTIN_ERROR_NAMES.has(targetName)) {
                if (inner.kind === "Object" && inner.fields.has("name")) {
                    const nameType = resolve(inner.fields.get("name"));
                    if (
                        nameType.kind === "Concrete" &&
                        nameType.name === PrimitiveType.STRING
                    ) {
                        expr.instanceofErrorKind =
                            targetName === "Error" ? "any" : targetName;
                        continue;
                    }
                }
                expr.instanceofConst = false;
                continue;
            }

            expr.instanceofConst = false;
            continue;
        }

        if (c.kind === "ObjectStruct") {
            if (resolved.kind !== "Object" && resolved.kind !== "Class") {
                throw new SemanticError(
                    `Expected an object or class instance, got '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
            continue;
        }

        if (c.kind === "HasLength") {
            if (
                resolved.kind === "Concrete" &&
                resolved.name === PrimitiveType.STRING
            ) {
                c.expr.isStringLength = true;
            } else if (resolved.kind === "Array") {
                c.expr.isArrayLength = true;
            } else if (resolved.kind === "Tuple") {
                c.expr.isTupleLength = true;
            } else {
                throw new SemanticError(
                    `Property 'length' is not supported on type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
            continue;
        }

        if (c.kind === "Addable") {
            if (
                resolved.kind !== "Concrete" ||
                (resolved.name !== PrimitiveType.NUMBER &&
                    resolved.name !== PrimitiveType.STRING &&
                    resolved.name !== PrimitiveType.BIGINT)
            ) {
                throw new SemanticError(
                    `Operator '+' cannot be applied to type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        } else if (c.kind === "Equatable") {
            if (
                resolved.kind !== "Concrete" ||
                resolved.name === PrimitiveType.VOID
            ) {
                throw new SemanticError(
                    `Operator '${c.node.operator ?? "=="}' cannot be applied to type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        } else if (c.kind === "RefEquatable") {
            if (resolved.kind === "Nullable" || isNullishType(resolved)) {
                c.node.isNullishEq = true;
                continue;
            }
            const isRef =
                resolved.kind === "Array" ||
                resolved.kind === "Tuple" ||
                resolved.kind === "Object" ||
                resolved.kind === "Class" ||
                resolved.kind === "Map" ||
                resolved.kind === "Set" ||
                resolved.kind === "Promise" ||
                resolved.kind === "Opaque";
            if (
                !isRef &&
                (resolved.kind !== "Concrete" ||
                    resolved.name === PrimitiveType.VOID)
            ) {
                throw new SemanticError(
                    `Operator '${c.node.operator ?? "=="}' cannot be applied to type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        } else if (c.kind === "Printable") {
            if (!isPrintableType(resolved)) {
                throw new SemanticError(
                    `Cannot print or convert type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        } else if (c.kind === "ConsolePrintable") {
            if (!isConsolePrintable(resolved)) {
                throw new SemanticError(
                    `Cannot print type '${formatType(resolved)}'`,
                    c.node.line,
                    c.node.col,
                );
            }
        }
    }

    // Resolve all function & lambda signatures
    for (const fnInfo of allFunctions) {
        fnInfo.paramTypes = fnInfo.rawParamTypes.map((raw, i) =>
            finalizeType(
                raw,
                fnInfo.node,
                `Cannot infer type for parameter '${fnInfo.params[i]}' of function '${fnInfo.name}'`,
            ),
        );
        fnInfo.returnType = finalizeType(
            fnInfo.rawReturnType,
            fnInfo.node,
            `Cannot infer return type of function '${fnInfo.name}'`,
        );
        if (fnInfo.isAsync) {
            fnInfo.innerReturnType = finalizeType(
                fnInfo.rawInnerReturnType,
                fnInfo.node,
                `Cannot infer return type of async function '${fnInfo.name}'`,
            );
        }
    }

    // Resolve all class field & static field types
    for (const classInfo of classes.values()) {
        classInfo.resolvedOwnFields = new Map();
        for (const [fieldName, rawType] of classInfo.ownFields.entries()) {
            classInfo.resolvedOwnFields.set(
                fieldName,
                finalizeType(
                    rawType,
                    classInfo.node,
                    `Cannot infer type for field '${fieldName}' of class '${classInfo.name}'`,
                ),
            );
        }
        classInfo.resolvedStaticFields = new Map();
        for (const [fieldName, sf] of classInfo.staticFields.entries()) {
            sf.type = finalizeType(
                sf.rawType,
                classInfo.node,
                `Cannot infer type for static field '${fieldName}' of class '${classInfo.name}'`,
            );
            classInfo.resolvedStaticFields.set(fieldName, sf.type);
        }
    }

    // Resolve all symbols
    for (const sym of trackedSymbols) {
        sym.type = finalizeType(
            sym.rawType,
            null,
            `Cannot infer type for variable '${sym.name}'`,
        );
    }

    // Resolve all AST node types
    for (const node of trackedNodes) {
        node.inferredType = finalizeType(
            node.rawType,
            node,
            "Cannot infer type for expression",
        );
    }

    // Keep IndexExpr / IndexAssignExpr types strictly in sync with their finalized array element type
    // and redirect deferred object-field reads on class instances to getters when applicable
    for (const node of trackedNodes) {
        if (
            (node.type === "IndexExpr" || node.type === "IndexAssignExpr") &&
            !node.isStringIndex &&
            node.object.inferredType &&
            node.object.inferredType.kind === "Array"
        ) {
            node.inferredType = node.object.inferredType.elem;
        }
        if (
            node.type === "MemberExpr" &&
            node.isObjectField &&
            node.object.inferredType &&
            node.object.inferredType.kind === "Class"
        ) {
            const getter = lookupClassGetter(
                node.object.inferredType.classInfo,
                node.property,
            );
            if (getter) {
                node.getterMethodInfo = getter;
                node.isObjectField = false;
            }
        }
    }
}
