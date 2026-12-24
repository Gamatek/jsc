import { evalConstPropertyKey } from "../../parser.js";
import {
    PrimitiveType,
    SemanticError,
    T_BIGINT,
    T_BOOLEAN,
    T_NULL,
    T_NUMBER,
    T_REGEXP,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    checkAssignable,
    findCommonSuperclass,
    formatType,
    isNullishType,
    isSubclassOf,
    lookupClassField,
    lookupClassGetter,
    lookupClassSetter,
    resolve,
    unify,
} from "../types.js";
import { tryAnalyzeBuiltinMember, tryAnalyzeBuiltinNew } from "../builtins.js";
import { registerClass } from "../hoist.js";
import { builtinRegistry } from "../../builtins/registry.js";

const UNHANDLED = Symbol("unhandled");

function requireTupleIndex(indexNode, length) {
    if (
        indexNode.type !== "NumberLiteral" ||
        !Number.isInteger(indexNode.value) ||
        indexNode.value < 0
    ) {
        throw new SemanticError(
            "Tuple index must be a constant non-negative integer",
            indexNode.line,
            indexNode.col,
        );
    }
    if (indexNode.value >= length) {
        throw new SemanticError(
            `Tuple index ${indexNode.value} out of bounds for tuple of length ${length}`,
            indexNode.line,
            indexNode.col,
        );
    }
    return indexNode.value;
}

function typesCompatibleForArray(a, b, visited = new Set()) {
    const t1 = resolve(a);
    const t2 = resolve(b);
    if (t1 === t2) return true;
    if (t1.kind === "TypeVar" || t2.kind === "TypeVar") return true;
    if (t1.kind === "Concrete" && t2.kind === "Concrete")
        return t1.name === t2.name;
    if (t1.kind === "Nullable") {
        return (
            isNullishType(t2) ||
            (t2.kind === "Nullable"
                ? typesCompatibleForArray(t1.inner, t2.inner, visited)
                : typesCompatibleForArray(t1.inner, t2, visited))
        );
    }
    if (t2.kind === "Nullable") {
        return (
            isNullishType(t1) || typesCompatibleForArray(t1, t2.inner, visited)
        );
    }
    if (t1.kind === "Array" && t2.kind === "Array") {
        return typesCompatibleForArray(t1.elem, t2.elem, visited);
    }
    if (t1.kind === "Tuple" && t2.kind === "Tuple") {
        return (
            t1.elems.length === t2.elems.length &&
            t1.elems.every((e, i) =>
                typesCompatibleForArray(e, t2.elems[i], visited),
            )
        );
    }
    if (t1.kind === "Class" && t2.kind === "Class") {
        return findCommonSuperclass(t1.classInfo, t2.classInfo) !== null;
    }
    if (t1.kind === "ClassCtor" && t2.kind === "ClassCtor")
        return t1.classInfo === t2.classInfo;
    if (t1.kind === "Map" && t2.kind === "Map") {
        return (
            typesCompatibleForArray(t1.key, t2.key, visited) &&
            typesCompatibleForArray(t1.val, t2.val, visited)
        );
    }
    if (t1.kind === "Set" && t2.kind === "Set")
        return typesCompatibleForArray(t1.elem, t2.elem, visited);
    if (t1.kind === "Promise" && t2.kind === "Promise")
        return typesCompatibleForArray(t1.value, t2.value, visited);
    if (t1.kind === "Opaque" && t2.kind === "Opaque") {
        if (t1.name !== t2.name) {
            return (
                (t1.name === "Blob" && t2.name === "File") ||
                (t1.name === "File" && t2.name === "Blob")
            );
        }
        const a1 = t1.typeArgs ?? [];
        const a2 = t2.typeArgs ?? [];
        return (
            a1.length === a2.length &&
            a1.every((x, i) => typesCompatibleForArray(x, a2[i], visited))
        );
    }
    if (t1.kind === "Object" && t2.kind === "Object") {
        if (t1.open || t2.open) return true;
        if (t1.fields.size !== t2.fields.size) return false;
        if (visited.has(t1) && visited.has(t2)) return true;
        visited.add(t1);
        visited.add(t2);
        let ok = true;
        for (const [k, v1] of t1.fields.entries()) {
            if (
                !t2.fields.has(k) ||
                !typesCompatibleForArray(v1, t2.fields.get(k), visited)
            ) {
                ok = false;
                break;
            }
        }
        visited.delete(t1);
        visited.delete(t2);
        return ok;
    }
    if (t1.kind === "Fn" && t2.kind === "Fn") {
        return (
            t1.params.length === t2.params.length &&
            t1.params.every((p, i) =>
                typesCompatibleForArray(p, t2.params[i], visited),
            ) &&
            typesCompatibleForArray(t1.ret, t2.ret, visited)
        );
    }
    return false;
}

export function analyzeLiteralOrMemberExpr(
    ctx,
    expr,
    scope,
    analyzeExpression,
) {
    const { functions, classes, lambdas, trackedPromises, constraints } = ctx;

    switch (expr.type) {
        case "NumberLiteral":
            return ctx.setNodeType(expr, T_NUMBER);

        case "BigIntLiteral":
            return ctx.setNodeType(expr, T_BIGINT);

        case "RegExpLiteral":
            return ctx.setNodeType(expr, T_REGEXP);

        case "StringLiteral":
            return ctx.setNodeType(expr, T_STRING);

        case "TemplateLiteral": {
            for (const subExpr of expr.expressions) {
                const subType = analyzeExpression(subExpr, scope);
                constraints.push({
                    kind: "Printable",
                    type: subType,
                    node: subExpr,
                });
            }
            return ctx.setNodeType(expr, T_STRING);
        }

        case "BooleanLiteral":
            return ctx.setNodeType(expr, T_BOOLEAN);

        case "NullLiteral":
            return ctx.setNodeType(expr, T_NULL);

        case "SequenceExpr": {
            let lastType = T_VOID;
            for (const sub of expr.expressions) {
                lastType = analyzeExpression(sub, scope);
            }
            return ctx.setNodeType(expr, lastType);
        }

        case "ArrayLiteral": {
            const hasHole = expr.elements.some((e) => e === null);
            const elemType = ctx.freshTypeVar();
            let hasNonNullish = false;
            let hasSpread = false;
            const analyzed = [];
            for (const elem of expr.elements) {
                if (elem === null) {
                    analyzed.push(null);
                    continue;
                }
                if (elem.type === "SpreadElement") {
                    hasSpread = true;
                    const spreadType = analyzeExpression(elem.argument, scope);
                    unify(
                        spreadType,
                        { kind: "Array", elem: elemType },
                        elem.argument,
                    );
                    analyzed.push({ spread: true, elem, type: spreadType });
                } else {
                    const t = analyzeExpression(elem, scope);
                    constraints.push({
                        kind: "NonVoid",
                        type: t,
                        message: "Array elements cannot have type 'void'",
                        node: elem,
                    });
                    analyzed.push({ spread: false, elem, type: t });
                }
            }
            if (!hasHole && !hasSpread && analyzed.length >= 2) {
                const elemTypes = analyzed.map((a) => a.type);
                const hasTypeVar = elemTypes.some(
                    (t) => resolve(t).kind === "TypeVar",
                );
                if (!hasTypeVar) {
                    const first = elemTypes[0];
                    let homogeneous = true;
                    for (let i = 1; i < elemTypes.length; i++) {
                        if (!typesCompatibleForArray(first, elemTypes[i])) {
                            homogeneous = false;
                            break;
                        }
                    }
                    if (!homogeneous) {
                        return ctx.setNodeType(expr, {
                            kind: "Tuple",
                            elems: elemTypes,
                        });
                    }
                }
            }
            const classItems = analyzed.filter(
                (item) =>
                    item !== null &&
                    !item.spread &&
                    resolve(item.type).kind === "Class",
            );
            if (classItems.length >= 2) {
                let commonCls = resolve(classItems[0].type).classInfo;
                for (let i = 1; i < classItems.length && commonCls !== null; i++) {
                    commonCls = findCommonSuperclass(
                        commonCls,
                        resolve(classItems[i].type).classInfo,
                    );
                }
                if (commonCls !== null) {
                    unify(elemType, commonCls.instanceType, expr);
                }
            }
            const anyNullable = analyzed.some(
                (item) =>
                    item !== null &&
                    !item.spread &&
                    resolve(item.type).kind === "Nullable",
            );
            if (anyNullable) {
                unify(
                    elemType,
                    { kind: "Nullable", inner: ctx.freshTypeVar() },
                    expr,
                );
            }
            for (const item of analyzed) {
                if (item === null || item.spread) continue;
                if (hasHole && isNullishType(resolve(item.type))) {
                    continue;
                }
                hasNonNullish = true;
                checkAssignable(elemType, item.type, item.elem);
            }
            if (hasHole && !hasSpread) {
                if (!hasNonNullish) {
                    return ctx.setNodeType(expr, {
                        kind: "Array",
                        elem: T_UNDEFINED,
                    });
                }
                const resolvedElem = resolve(elemType);
                if (
                    resolvedElem.kind === "Nullable" ||
                    isNullishType(resolvedElem)
                ) {
                    return ctx.setNodeType(expr, {
                        kind: "Array",
                        elem: elemType,
                    });
                }
                return ctx.setNodeType(expr, {
                    kind: "Array",
                    elem: { kind: "Nullable", inner: elemType },
                });
            }
            return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
        }

        case "ObjectRestExpr": {
            const srcType = resolve(analyzeExpression(expr.object, scope));
            if (srcType.kind === "Object" && srcType.open) {
                const restType = {
                    kind: "Object",
                    fields: new Map(),
                    open: true,
                    redirect: null,
                };
                constraints.push({
                    kind: "ObjectRest",
                    srcType,
                    dstType: restType,
                    excludedKeys: expr.excludedKeys,
                    node: expr,
                });
                return ctx.setNodeType(expr, restType);
            }
            if (srcType.kind !== "Object") {
                throw new SemanticError(
                    `Cannot rest-destructure non-object or unknown type '${formatType(srcType)}'`,
                    expr.line,
                    expr.col,
                );
            }
            const excluded = new Set(expr.excludedKeys);
            const restFields = new Map();
            for (const [k, v] of srcType.fields.entries()) {
                if (!excluded.has(k)) {
                    restFields.set(k, v);
                }
            }
            return ctx.setNodeType(expr, {
                kind: "Object",
                fields: restFields,
                open: false,
                redirect: null,
            });
        }

        case "ObjectLiteral": {
            const fields = new Map();
            const getterKeys = new Set();
            const setters = new Map();
            for (const prop of expr.properties) {
                if (prop.spread) {
                    const srcType = resolve(
                        analyzeExpression(prop.argument, scope),
                    );
                    if (srcType.kind !== "Object") {
                        throw new SemanticError(
                            `Cannot spread non-object or unknown type '${formatType(srcType)}' into object literal`,
                            prop.line,
                            prop.col,
                        );
                    }
                    for (const [k, v] of srcType.fields.entries()) {
                        fields.set(k, v);
                    }
                    if (srcType.getterKeys) {
                        for (const gk of srcType.getterKeys) getterKeys.add(gk);
                    }
                    if (srcType.setters) {
                        for (const [sk, sv] of srcType.setters.entries())
                            setters.set(sk, sv);
                    }
                    continue;
                }
                if (prop.computedKey) {
                    throw new SemanticError(
                        "Dynamic computed property keys are not supported yet",
                        prop.line,
                        prop.col,
                    );
                }
                if (prop.kind === "get") {
                    const fnType = analyzeExpression(prop.value, scope);
                    fields.set(prop.key, fnType);
                    getterKeys.add(prop.key);
                    continue;
                }
                if (prop.kind === "set") {
                    const fnType = analyzeExpression(prop.value, scope);
                    const prev = setters.get(prop.key);
                    if (
                        prev &&
                        prev.kind === "Fn" &&
                        fnType.kind === "Fn" &&
                        prev.params.length === 1 &&
                        fnType.params.length === 1
                    ) {
                        unify(prev.params[0], fnType.params[0], prop.value);
                    }
                    setters.set(prop.key, fnType);
                    continue;
                }
                const valType = analyzeExpression(prop.value, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: valType,
                    message: `Object property '${prop.key}' cannot have type 'void'`,
                    node: prop.value,
                });
                fields.set(prop.key, valType);
            }
            return ctx.setNodeType(expr, {
                kind: "Object",
                fields,
                getterKeys,
                setters,
                open: false,
                redirect: null,
            });
        }

        case "MemberAssignExpr": {
            const staticAssignCls =
                expr.object.type === "ThisExpr" &&
                ctx.currentClass !== null &&
                ctx.inStaticContext
                    ? ctx.currentClass
                    : expr.object.type === "Identifier"
                      ? (scope.lookup(expr.object.name)?.directClassInfo ??
                        (!scope.lookup(expr.object.name)
                            ? classes.get(expr.object.name)
                            : null))
                      : null;
            if (staticAssignCls) {
                const clsInfo = staticAssignCls;
                ctx.assertPrivateAccess(clsInfo, expr.property, expr);
                const sSetter = clsInfo.staticSetters?.get(expr.property);
                if (sSetter && (expr.operator ?? "=") === "=") {
                    const valueType = analyzeExpression(expr.value, scope);
                    checkAssignable(sSetter.rawParamTypes[0], valueType, expr.value);
                    expr.staticSetterInfo = sSetter;
                    return ctx.setNodeType(expr, valueType);
                }
                const sf = clsInfo.staticFields.get(expr.property);
                if (!sf) {
                    throw new SemanticError(
                        `Static field '${expr.property}' does not exist on class '${clsInfo.displayName ?? clsInfo.name}'`,
                        expr.line,
                        expr.col,
                    );
                }
                const valueType = analyzeExpression(expr.value, scope);
                const op = expr.operator ?? "=";
                if (op === "=") {
                    checkAssignable(sf.rawType, valueType, expr);
                } else if (op === "+=") {
                    unify(sf.rawType, valueType, expr);
                    constraints.push({
                        kind: "Addable",
                        type: sf.rawType,
                        node: expr,
                    });
                } else if (op === "&&=" || op === "||=") {
                    unify(T_BOOLEAN, sf.rawType, expr);
                    unify(T_BOOLEAN, valueType, expr.value);
                } else if (op === "??=") {
                    const curR = resolve(sf.rawType);
                    if (curR.kind === "Nullable")
                        unify(curR.inner, valueType, expr.value);
                    else unify(sf.rawType, valueType, expr);
                } else {
                    unify(T_NUMBER, sf.rawType, expr);
                    unify(T_NUMBER, valueType, expr.value);
                }
                expr.isStaticField = true;
                expr.staticFieldInfo = sf;
                return ctx.setNodeType(expr, sf.rawType);
            }

            const objType = analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);
            if (isNullishType(resolvedObj) || resolvedObj.kind === "Nullable") {
                throw new SemanticError(
                    `Cannot set property '${expr.property}' on '${formatType(resolvedObj)}'`,
                    expr.line,
                    expr.col,
                );
            }
            if (
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.REGEXP &&
                expr.property === "lastIndex"
            ) {
                const valueType = analyzeExpression(expr.value, scope);
                unify(T_NUMBER, valueType, expr.value);
                if ((expr.operator ?? "=") !== "=") {
                    throw new SemanticError(
                        `Compound assignment '${expr.operator}' is not supported on RegExp.lastIndex`,
                        expr.line,
                        expr.col,
                    );
                }
                expr.isRegExpLastIndexAssign = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }
            let fieldType;

            if (resolvedObj.kind === "Class") {
                ctx.assertPrivateAccess(
                    resolvedObj.classInfo,
                    expr.property,
                    expr,
                );
                const setter = lookupClassSetter(
                    resolvedObj.classInfo,
                    expr.property,
                );
                if (setter && (expr.operator ?? "=") === "=") {
                    const valueType = analyzeExpression(expr.value, scope);
                    checkAssignable(setter.rawParamTypes[1], valueType, expr.value);
                    expr.setterMethodInfo = setter;
                    return ctx.setNodeType(expr, valueType);
                }
                fieldType = lookupClassField(
                    resolvedObj.classInfo,
                    expr.property,
                );
                if (fieldType === null) {
                    if (
                        expr.object.type === "ThisExpr" &&
                        ctx.currentClass === resolvedObj.classInfo
                    ) {
                        fieldType = ctx.freshTypeVar();
                        resolvedObj.classInfo.ownFields.set(
                            expr.property,
                            fieldType,
                        );
                    } else {
                        throw new SemanticError(
                            `Property '${expr.property}' does not exist on class '${resolvedObj.classInfo.name}'`,
                            expr.line,
                            expr.col,
                        );
                    }
                }
                const curResolved = resolve(fieldType);
                if (
                    curResolved.kind === "TypeVar" &&
                    expr.value.type === "NullLiteral"
                ) {
                    unify(
                        fieldType,
                        { kind: "Nullable", inner: ctx.freshTypeVar() },
                        expr,
                    );
                } else if (
                    curResolved.kind === "TypeVar" &&
                    expr.value.type === "Identifier" &&
                    expr.value.name === "undefined"
                ) {
                    unify(
                        fieldType,
                        { kind: "Nullable", inner: ctx.freshTypeVar() },
                        expr,
                    );
                }
            } else if (
                resolvedObj.kind === "Object" &&
                resolvedObj.setters?.has(expr.property) &&
                (expr.operator ?? "=") === "="
            ) {
                const setterFnType = resolvedObj.setters.get(expr.property);
                const valueType = analyzeExpression(expr.value, scope);
                if (
                    setterFnType.kind === "Fn" &&
                    setterFnType.params.length === 1
                ) {
                    checkAssignable(setterFnType.params[0], valueType, expr.value);
                }
                expr.isObjectSetter = true;
                return ctx.setNodeType(expr, valueType);
            } else {
                fieldType = ctx.freshTypeVar();
                const reqObj = {
                    kind: "Object",
                    fields: new Map([[expr.property, fieldType]]),
                    open: true,
                    redirect: null,
                };
                unify(objType, reqObj, expr.object);
            }

            const valueType = analyzeExpression(expr.value, scope);
            constraints.push({
                kind: "NonVoid",
                type: valueType,
                message: `Cannot assign 'void' to property '${expr.property}'`,
                node: expr,
            });

            const op = expr.operator ?? "=";
            if (op === "=") {
                checkAssignable(fieldType, valueType, expr);
            } else if (op === "+=") {
                unify(fieldType, valueType, expr);
                constraints.push({
                    kind: "Addable",
                    type: fieldType,
                    node: expr,
                });
            } else if (op === "&&=" || op === "||=") {
                unify(T_BOOLEAN, fieldType, expr);
                unify(T_BOOLEAN, valueType, expr.value);
            } else if (op === "??=") {
                const curR = resolve(fieldType);
                if (curR.kind === "Nullable")
                    unify(curR.inner, valueType, expr.value);
                else unify(fieldType, valueType, expr);
            } else {
                unify(T_NUMBER, fieldType, expr);
                unify(T_NUMBER, valueType, expr.value);
            }
            return ctx.setNodeType(expr, fieldType);
        }

        case "MemberUpdateExpr": {
            const objType = analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);
            if (isNullishType(resolvedObj) || resolvedObj.kind === "Nullable") {
                throw new SemanticError(
                    `Cannot update property '${expr.property}' on '${formatType(resolvedObj)}'`,
                    expr.line,
                    expr.col,
                );
            }
            let fieldType;

            if (resolvedObj.kind === "Class") {
                fieldType = lookupClassField(
                    resolvedObj.classInfo,
                    expr.property,
                );
                if (fieldType === null) {
                    throw new SemanticError(
                        `Property '${expr.property}' does not exist on class '${resolvedObj.classInfo.name}'`,
                        expr.line,
                        expr.col,
                    );
                }
            } else {
                fieldType = ctx.freshTypeVar();
                const reqObj = {
                    kind: "Object",
                    fields: new Map([[expr.property, fieldType]]),
                    open: true,
                    redirect: null,
                };
                unify(objType, reqObj, expr.object);
            }

            unify(T_NUMBER, fieldType, expr);
            return ctx.setNodeType(expr, T_NUMBER);
        }

        case "IndexExpr": {
            const objType = analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);
            if (resolvedObj.kind === "Object" || resolvedObj.kind === "Class") {
                const constKey = evalConstPropertyKey(expr.index);
                if (constKey !== null) {
                    expr.type = "MemberExpr";
                    expr.property = constKey;
                    delete expr.index;
                    return analyzeExpression(expr, scope);
                }
            }
            if (resolvedObj.kind === "Tuple") {
                const idx = requireTupleIndex(
                    expr.index,
                    resolvedObj.elems.length,
                );
                expr.tupleIndex = idx;
                return ctx.setNodeType(expr, resolvedObj.elems[idx]);
            }
            const idxType = analyzeExpression(expr.index, scope);
            unify(T_NUMBER, idxType, expr.index);

            if (
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.BUFFER
            ) {
                expr.isBufferIndex = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.STRING
            ) {
                expr.isStringIndex = true;
                return ctx.setNodeType(expr, T_STRING);
            }

            const elemType = ctx.freshTypeVar();
            unify(objType, { kind: "Array", elem: elemType }, expr.object);
            return ctx.setNodeType(expr, elemType);
        }

        case "IndexAssignExpr": {
            const objType = analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);
            if (resolvedObj.kind === "Concrete" && resolvedObj.name === PrimitiveType.BUFFER) {
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);
                const valType = analyzeExpression(expr.value, scope);
                unify(T_NUMBER, valType, expr.value);
                expr.isBufferIndexAssign = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }
            let elemType;
            if (resolvedObj.kind === "Tuple") {
                const idx = requireTupleIndex(
                    expr.index,
                    resolvedObj.elems.length,
                );
                expr.tupleIndex = idx;
                elemType = resolvedObj.elems[idx];
            } else {
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);
                elemType = ctx.freshTypeVar();
                unify(objType, { kind: "Array", elem: elemType }, expr.object);
            }

            const valueType = analyzeExpression(expr.value, scope);
            constraints.push({
                kind: "NonVoid",
                type: valueType,
                message: "Cannot assign 'void' to array element",
                node: expr,
            });

            const op = expr.operator ?? "=";
            if (op === "=") {
                checkAssignable(elemType, valueType, expr);
            } else if (op === "+=") {
                unify(elemType, valueType, expr);
                constraints.push({
                    kind: "Addable",
                    type: elemType,
                    node: expr,
                });
            } else if (op === "&&=" || op === "||=") {
                unify(T_BOOLEAN, elemType, expr);
                unify(T_BOOLEAN, valueType, expr.value);
            } else if (op === "??=") {
                const curR = resolve(elemType);
                if (curR.kind === "Nullable")
                    unify(curR.inner, valueType, expr.value);
                else unify(elemType, valueType, expr);
            } else {
                unify(T_NUMBER, elemType, expr);
                unify(T_NUMBER, valueType, expr.value);
            }

            return ctx.setNodeType(expr, elemType);
        }

        case "IndexUpdateExpr": {
            const objType = analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);
            let elemType;
            if (resolvedObj.kind === "Tuple") {
                const idx = requireTupleIndex(
                    expr.index,
                    resolvedObj.elems.length,
                );
                expr.tupleIndex = idx;
                elemType = resolvedObj.elems[idx];
            } else {
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);
                elemType = ctx.freshTypeVar();
                unify(objType, { kind: "Array", elem: elemType }, expr.object);
            }
            unify(T_NUMBER, elemType, expr);
            return ctx.setNodeType(expr, T_NUMBER);
        }

        case "NewTargetExpr": {
            if (ctx.currentFunction === null && !ctx.inConstructor) {
                throw new SemanticError(
                    "'new.target' is only allowed inside a function or constructor",
                    expr.line,
                    expr.col,
                );
            }
            if (ctx.inConstructor && ctx.currentClass !== null) {
                expr.isNewTargetClass = true;
                return ctx.setNodeType(expr, {
                    kind: "ClassCtor",
                    classInfo: ctx.currentClass,
                });
            }
            return ctx.setNodeType(expr, T_UNDEFINED);
        }

        case "ImportMetaExpr": {
            const fields = new Map([
                ["dirname", T_STRING],
                ["filename", T_STRING],
                ["url", T_STRING],
            ]);
            return ctx.setNodeType(expr, {
                kind: "Object",
                fields,
                open: false,
                redirect: null,
            });
        }

        case "ThisExpr": {
            if (ctx.currentClass === null) {
                throw new SemanticError(
                    "'this' is only allowed inside a class",
                    expr.line,
                    expr.col,
                );
            }
            if (ctx.inStaticContext) {
                expr.isStaticThis = true;
                expr.staticClassInfo = ctx.currentClass;
                return ctx.setNodeType(expr, {
                    kind: "ClassCtor",
                    classInfo: ctx.currentClass,
                });
            }
            const sym = scope.lookup("this");
            if (!sym) {
                throw new SemanticError(
                    "'this' is not bound in this scope",
                    expr.line,
                    expr.col,
                );
            }
            ctx.captureVariable(sym);
            expr.symbol = sym;
            return ctx.setNodeType(expr, ctx.currentClass.instanceType);
        }

        case "SuperExpr": {
            if (
                ctx.currentClass === null ||
                ctx.currentClass.superClass === null
            ) {
                throw new SemanticError(
                    "'super' is only allowed inside a subclass",
                    expr.line,
                    expr.col,
                );
            }
            const sym = scope.lookup("this");
            if (!sym) {
                throw new SemanticError(
                    "'super' is not bound in this scope",
                    expr.line,
                    expr.col,
                );
            }
            ctx.captureVariable(sym);
            expr.thisSymbol = sym;
            return ctx.setNodeType(
                expr,
                ctx.currentClass.superClass.instanceType,
            );
        }

        case "NewExpr": {
            if (!expr.classExpr) {
                const builtinRes = tryAnalyzeBuiltinNew(ctx, expr, scope);
                if (builtinRes !== null) return builtinRes;
            }

            let classInfo;
            if (expr.classExpr) {
                analyzeExpression(expr.classExpr, scope);
                classInfo = expr.classExpr.classInfo;
            } else {
                classInfo =
                    scope.lookup(expr.className)?.directClassInfo ??
                    (!scope.lookup(expr.className)
                        ? classes.get(expr.className)
                        : null);
            }
            if (!classInfo) {
                throw new SemanticError(
                    `Class '${expr.className}' is not declared`,
                    expr.line,
                    expr.col,
                );
            }
            ctx.analyzeClass(classInfo);
            const ctor = classInfo.constructorInfo;
            const spreadArg = expr.args.find((a) => a.type === "SpreadElement");
            if (spreadArg) {
                throw new SemanticError(
                    `Spread arguments are not supported in 'new ${classInfo.name}(...)' constructors yet`,
                    spreadArg.line,
                    spreadArg.col,
                );
            }
            const expectedMax = ctor.params.length - 1;

            if (expr.args.length > expectedMax) {
                throw new SemanticError(
                    `Constructor '${classInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                    expr.line,
                    expr.col,
                );
            }

            const defaultArgNodes = [];
            for (let i = expr.args.length; i < expectedMax; i++) {
                const defNode = ctor.paramDefaults[i + 1];
                if (defNode === null) {
                    throw new SemanticError(
                        `Constructor '${classInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col,
                    );
                }
                defaultArgNodes.push(defNode);
            }

            for (let i = 0; i < expr.args.length; i++) {
                const argType = analyzeExpression(expr.args[i], scope);
                constraints.push({
                    kind: "NonVoid",
                    type: argType,
                    message: `Cannot pass 'void' as argument ${i + 1} to 'new ${classInfo.name}'`,
                    node: expr.args[i],
                });
                checkAssignable(ctor.rawParamTypes[i + 1], argType, expr.args[i]);
            }

            expr.classInfo = classInfo;
            expr.defaultArgNodes = defaultArgNodes;
            return ctx.setNodeType(expr, classInfo.instanceType);
        }

        case "Identifier": {
            if (expr.symbol) {
                return ctx.setNodeType(expr, expr.symbol.rawType);
            }
            const builtinIdent = builtinRegistry.tryAnalyzeIdent(ctx, expr);
            if (builtinIdent !== null) return builtinIdent;
            const sym = scope.lookup(expr.name);
            if (sym) {
                ctx.captureVariable(sym);
                if (sym.isHoistedVar && sym.isUninitializedVarDecl) {
                    sym.readBeforeInit = true;
                }
                expr.symbol = sym;
                return ctx.setNodeType(expr, sym.rawType);
            }

            const fnInfo = functions.get(expr.name);
            if (fnInfo) {
                expr.fnRef = fnInfo;
                const fnType = {
                    kind: "Fn",
                    params: fnInfo.rawParamTypes,
                    ret: fnInfo.rawReturnType,
                };
                return ctx.setNodeType(expr, fnType);
            }

            if (expr.name === "NaN") {
                expr.builtinNumberConst = Number.NaN;
                return ctx.setNodeType(expr, T_NUMBER);
            }
            if (expr.name === "Infinity") {
                expr.builtinNumberConst = Number.POSITIVE_INFINITY;
                return ctx.setNodeType(expr, T_NUMBER);
            }
            if (expr.name === "undefined") {
                expr.isUndefinedLiteral = true;
                return ctx.setNodeType(expr, T_UNDEFINED);
            }

            throw new SemanticError(
                `Variable '${expr.name}' is not declared`,
                expr.line,
                expr.col,
            );
        }

        case "ClassExpr": {
            const internalName = `__cls_${ctx.nextClassExprId++}`;
            const classInfo = registerClass(ctx, expr, internalName, true);
            if (classInfo.superName !== null) {
                const sup =
                    scope.lookup(classInfo.superName)?.directClassInfo ??
                    (!scope.lookup(classInfo.superName)
                        ? classes.get(classInfo.superName)
                        : null);
                if (!sup) {
                    throw new SemanticError(
                        `Superclass '${classInfo.superName}' is not declared`,
                        expr.line,
                        expr.col,
                    );
                }
                classInfo.superClass = sup;
                sup.subClasses.push(classInfo);
            }
            if (expr.bindingSym) {
                expr.bindingSym.directClassInfo = classInfo;
            }
            ctx.analyzeClass(classInfo);
            return ctx.setNodeType(expr, { kind: "ClassCtor", classInfo });
        }

        case "FunctionExpr": {
            const seenParams = new Set();
            const paramTypes = [];
            const allParamNames = [...expr.params];
            const allDefaults = [
                ...(expr.paramDefaults ?? expr.params.map(() => null)),
            ];
            for (const paramName of expr.params) {
                if (seenParams.has(paramName)) {
                    throw new SemanticError(
                        `Duplicate parameter '${paramName}' in function expression`,
                        expr.line,
                        expr.col,
                    );
                }
                seenParams.add(paramName);
                paramTypes.push(ctx.freshTypeVar());
            }
            let restElemType = null;
            if (expr.restParam) {
                if (seenParams.has(expr.restParam)) {
                    throw new SemanticError(
                        `Duplicate parameter '${expr.restParam}' in function expression`,
                        expr.line,
                        expr.col,
                    );
                }
                restElemType = ctx.freshTypeVar();
                allParamNames.push(expr.restParam);
                allDefaults.push(null);
                paramTypes.push({ kind: "Array", elem: restElemType });
            }

            const lambdaId = ctx.nextLambdaId++;
            const innerRet = ctx.freshTypeVar();
            const isAsync = Boolean(expr.isAsync);
            const rawRet = isAsync
                ? { kind: "Promise", value: innerRet }
                : innerRet;
            if (isAsync) trackedPromises.push(rawRet);
            const fnInfo = {
                name: expr.name ?? `<lambda#${lambdaId}>`,
                llvmName: `js_lambda_${lambdaId}`,
                params: allParamNames,
                fixedParamCount: expr.params.length,
                restParam: expr.restParam ?? null,
                isSyntheticArgsRest: Boolean(expr.isSyntheticArgsRest),
                restElemType,
                paramDefaults: allDefaults,
                rawParamTypes: paramTypes,
                rawInnerReturnType: innerRet,
                rawReturnType: rawRet,
                isAsync,
                hasValueReturn: false,
                paramSymbols: [],
                captures: [],
                captureSet: new Set(),
                paramTypes: null,
                returnType: null,
                innerReturnType: null,
                node: expr,
            };

            lambdas.push(fnInfo);
            expr.fnInfo = fnInfo;
            ctx.analyzeFunctionBody(fnInfo, expr.body, scope);

            const fnType = {
                kind: "Fn",
                params: fnInfo.rawParamTypes,
                ret: fnInfo.rawReturnType,
            };
            return ctx.setNodeType(expr, fnType);
        }

        default:
            return UNHANDLED;
    }
}

export { UNHANDLED as LITERAL_MEMBER_UNHANDLED };
