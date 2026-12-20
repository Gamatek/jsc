import {
    MATH_UNARY_METHODS,
    PrimitiveType,
    SemanticError,
    T_BOOLEAN,
    T_NULL,
    T_NUMBER,
    T_STRING,
    T_UNDEFINED,
    T_VOID,
    formatType,
    isNullishType,
    lookupClassField,
    lookupClassGetter,
    lookupClassSetter,
    resolve,
    unify,
} from "./types.js";
import {
    tryAnalyzeBuiltinMember,
    tryAnalyzeBuiltinNew,
    tryAnalyzeGlobalBuiltinCall,
    tryAnalyzeMemberMethodCall,
    tryAnalyzeStaticBuiltinCall,
} from "./builtins.js";
import { registerClass } from "./hoist.js";

export function createExpressionAnalyzer(ctx) {
    const { functions, classes, lambdas, trackedPromises, constraints } = ctx;

    function analyzeExpression(expr, scope) {
        switch (expr.type) {
            case "NumberLiteral":
                return ctx.setNodeType(expr, T_NUMBER);

            case "StringLiteral":
                return ctx.setNodeType(expr, T_STRING);

            case "TemplateLiteral": {
                for (const subExpr of expr.expressions) {
                    const subType = analyzeExpression(subExpr, scope);
                    constraints.push({ kind: "Printable", type: subType, node: subExpr });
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
                const elemType = ctx.freshTypeVar();
                for (const elem of expr.elements) {
                    if (elem === null) {
                        throw new SemanticError("Sparse array holes are not supported in array literals", expr.line, expr.col);
                    }
                    if (elem.type === "SpreadElement") {
                        const spreadType = analyzeExpression(elem.argument, scope);
                        unify(spreadType, { kind: "Array", elem: elemType }, elem.argument);
                    } else {
                        const t = analyzeExpression(elem, scope);
                        constraints.push({
                            kind: "NonVoid",
                            type: t,
                            message: "Array elements cannot have type 'void'",
                            node: elem,
                        });
                        unify(elemType, t, elem);
                    }
                }
                return ctx.setNodeType(expr, { kind: "Array", elem: elemType });
            }

            case "ObjectLiteral": {
                const fields = new Map();
                const getterKeys = new Set();
                for (const prop of expr.properties) {
                    if (prop.spread) {
                        const srcType = resolve(analyzeExpression(prop.argument, scope));
                        if (srcType.kind !== "Object") {
                            throw new SemanticError(
                                `Cannot spread non-object or unknown type '${formatType(srcType)}' into object literal`,
                                prop.line,
                                prop.col
                            );
                        }
                        for (const [k, v] of srcType.fields.entries()) {
                            fields.set(k, v);
                        }
                        if (srcType.getterKeys) {
                            for (const gk of srcType.getterKeys) getterKeys.add(gk);
                        }
                        continue;
                    }
                    if (prop.computedKey) {
                        throw new SemanticError("Dynamic computed property keys are not supported yet", prop.line, prop.col);
                    }
                    if (prop.kind === "get") {
                        const fnType = analyzeExpression(prop.value, scope);
                        fields.set(prop.key, fnType);
                        getterKeys.add(prop.key);
                        continue;
                    }
                    if (prop.kind === "set") {
                        analyzeExpression(prop.value, scope);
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
                    open: false,
                    redirect: null,
                });
            }

            case "MemberAssignExpr": {
                const staticAssignCls =
                    expr.object.type === "ThisExpr" && ctx.currentClass !== null && ctx.inStaticContext
                        ? ctx.currentClass
                        : expr.object.type === "Identifier"
                            ? (scope.lookup(expr.object.name)?.directClassInfo ??
                                (!scope.lookup(expr.object.name) ? classes.get(expr.object.name) : null))
                            : null;
                if (staticAssignCls) {
                    const clsInfo = staticAssignCls;
                    ctx.assertPrivateAccess(clsInfo, expr.property, expr);
                    const sSetter = clsInfo.staticSetters?.get(expr.property);
                    if (sSetter && (expr.operator ?? "=") === "=") {
                        const valueType = analyzeExpression(expr.value, scope);
                        unify(sSetter.rawParamTypes[0], valueType, expr.value);
                        expr.staticSetterInfo = sSetter;
                        return ctx.setNodeType(expr, valueType);
                    }
                    const sf = clsInfo.staticFields.get(expr.property);
                    if (!sf) {
                        throw new SemanticError(
                            `Static field '${expr.property}' does not exist on class '${clsInfo.displayName ?? clsInfo.name}'`,
                            expr.line,
                            expr.col
                        );
                    }
                    const valueType = analyzeExpression(expr.value, scope);
                    const op = expr.operator ?? "=";
                    if (op === "=") {
                        unify(sf.rawType, valueType, expr);
                    } else if (op === "+=") {
                        unify(sf.rawType, valueType, expr);
                        constraints.push({ kind: "Addable", type: sf.rawType, node: expr });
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
                        expr.col
                    );
                }
                let fieldType;

                if (resolvedObj.kind === "Class") {
                    ctx.assertPrivateAccess(resolvedObj.classInfo, expr.property, expr);
                    const setter = lookupClassSetter(resolvedObj.classInfo, expr.property);
                    if (setter && (expr.operator ?? "=") === "=") {
                        const valueType = analyzeExpression(expr.value, scope);
                        unify(setter.rawParamTypes[1], valueType, expr.value);
                        expr.setterMethodInfo = setter;
                        return ctx.setNodeType(expr, valueType);
                    }
                    fieldType = lookupClassField(resolvedObj.classInfo, expr.property);
                    if (fieldType === null) {
                        if (expr.object.type === "ThisExpr" && ctx.currentClass === resolvedObj.classInfo) {
                            fieldType = ctx.freshTypeVar();
                            resolvedObj.classInfo.ownFields.set(expr.property, fieldType);
                        } else {
                            throw new SemanticError(
                                `Property '${expr.property}' does not exist on class '${resolvedObj.classInfo.name}'`,
                                expr.line,
                                expr.col
                            );
                        }
                    }
                    const curResolved = resolve(fieldType);
                    if (curResolved.kind === "TypeVar" && expr.value.type === "NullLiteral") {
                        unify(fieldType, { kind: "Nullable", inner: ctx.freshTypeVar() }, expr);
                    } else if (curResolved.kind === "TypeVar" && expr.value.type === "Identifier" && expr.value.name === "undefined") {
                        unify(fieldType, { kind: "Nullable", inner: ctx.freshTypeVar() }, expr);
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

                const valueType = analyzeExpression(expr.value, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: valueType,
                    message: `Cannot assign 'void' to property '${expr.property}'`,
                    node: expr,
                });

                const op = expr.operator ?? "=";
                if (op === "=") {
                    unify(fieldType, valueType, expr);
                } else if (op === "+=") {
                    unify(fieldType, valueType, expr);
                    constraints.push({ kind: "Addable", type: fieldType, node: expr });
                } else if (op === "&&=" || op === "||=") {
                    unify(T_BOOLEAN, fieldType, expr);
                    unify(T_BOOLEAN, valueType, expr.value);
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
                        expr.col
                    );
                }
                let fieldType;

                if (resolvedObj.kind === "Class") {
                    fieldType = lookupClassField(resolvedObj.classInfo, expr.property);
                    if (fieldType === null) {
                        throw new SemanticError(
                            `Property '${expr.property}' does not exist on class '${resolvedObj.classInfo.name}'`,
                            expr.line,
                            expr.col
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
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);

                const resolvedObj = resolve(objType);
                if (resolvedObj.kind === "Concrete" && resolvedObj.name === PrimitiveType.STRING) {
                    expr.isStringIndex = true;
                    return ctx.setNodeType(expr, T_STRING);
                }

                const elemType = ctx.freshTypeVar();
                unify(objType, { kind: "Array", elem: elemType }, expr.object);
                return ctx.setNodeType(expr, elemType);
            }

            case "IndexAssignExpr": {
                const objType = analyzeExpression(expr.object, scope);
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);

                const elemType = ctx.freshTypeVar();
                unify(objType, { kind: "Array", elem: elemType }, expr.object);

                const valueType = analyzeExpression(expr.value, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: valueType,
                    message: "Cannot assign 'void' to array element",
                    node: expr,
                });

                const op = expr.operator ?? "=";
                if (op === "=") {
                    unify(elemType, valueType, expr);
                } else if (op === "+=") {
                    unify(elemType, valueType, expr);
                    constraints.push({ kind: "Addable", type: elemType, node: expr });
                } else if (op === "&&=" || op === "||=") {
                    unify(T_BOOLEAN, elemType, expr);
                    unify(T_BOOLEAN, valueType, expr.value);
                } else {
                    unify(T_NUMBER, elemType, expr);
                    unify(T_NUMBER, valueType, expr.value);
                }

                return ctx.setNodeType(expr, elemType);
            }

            case "IndexUpdateExpr": {
                const objType = analyzeExpression(expr.object, scope);
                const idxType = analyzeExpression(expr.index, scope);
                unify(T_NUMBER, idxType, expr.index);

                const elemType = ctx.freshTypeVar();
                unify(objType, { kind: "Array", elem: elemType }, expr.object);
                unify(T_NUMBER, elemType, expr);
                return ctx.setNodeType(expr, T_NUMBER);
            }

            case "ImportMetaExpr": {
                const fields = new Map([
                    ["dirname", T_STRING],
                    ["filename", T_STRING],
                    ["url", T_STRING],
                ]);
                return ctx.setNodeType(expr, { kind: "Object", fields, open: false, redirect: null });
            }

            case "ThisExpr": {
                if (ctx.currentClass === null) {
                    throw new SemanticError("'this' is only allowed inside a class", expr.line, expr.col);
                }
                if (ctx.inStaticContext) {
                    expr.isStaticThis = true;
                    expr.staticClassInfo = ctx.currentClass;
                    return ctx.setNodeType(expr, { kind: "ClassCtor", classInfo: ctx.currentClass });
                }
                const sym = scope.lookup("this");
                if (!sym) {
                    throw new SemanticError("'this' is not bound in this scope", expr.line, expr.col);
                }
                ctx.captureVariable(sym);
                expr.symbol = sym;
                return ctx.setNodeType(expr, ctx.currentClass.instanceType);
            }

            case "SuperExpr": {
                if (ctx.currentClass === null || ctx.currentClass.superClass === null) {
                    throw new SemanticError("'super' is only allowed inside a subclass", expr.line, expr.col);
                }
                const sym = scope.lookup("this");
                if (!sym) {
                    throw new SemanticError("'super' is not bound in this scope", expr.line, expr.col);
                }
                ctx.captureVariable(sym);
                expr.thisSymbol = sym;
                return ctx.setNodeType(expr, ctx.currentClass.superClass.instanceType);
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
                    classInfo = scope.lookup(expr.className)?.directClassInfo ??
                        (!scope.lookup(expr.className) ? classes.get(expr.className) : null);
                }
                if (!classInfo) {
                    throw new SemanticError(`Class '${expr.className}' is not declared`, expr.line, expr.col);
                }
                ctx.analyzeClass(classInfo);
                const ctor = classInfo.constructorInfo;
                const expectedMax = ctor.params.length - 1;

                if (expr.args.length > expectedMax) {
                    throw new SemanticError(
                        `Constructor '${classInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col
                    );
                }

                const defaultArgNodes = [];
                for (let i = expr.args.length; i < expectedMax; i++) {
                    const defNode = ctor.paramDefaults[i + 1];
                    if (defNode === null) {
                        throw new SemanticError(
                            `Constructor '${classInfo.name}' expects ${expectedMax} argument(s), got ${expr.args.length}`,
                            expr.line,
                            expr.col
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
                    unify(ctor.rawParamTypes[i + 1], argType, expr.args[i]);
                }

                expr.classInfo = classInfo;
                expr.defaultArgNodes = defaultArgNodes;
                return ctx.setNodeType(expr, classInfo.instanceType);
            }

            case "Identifier": {
                if (expr.symbol) {
                    return ctx.setNodeType(expr, expr.symbol.rawType);
                }
                const sym = scope.lookup(expr.name);
                if (sym) {
                    ctx.captureVariable(sym);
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
                    expr.col
                );
            }

            case "ClassExpr": {
                const internalName = `__cls_${ctx.nextClassExprId++}`;
                const classInfo = registerClass(ctx, expr, internalName, true);
                if (classInfo.superName !== null) {
                    const sup = scope.lookup(classInfo.superName)?.directClassInfo ??
                        (!scope.lookup(classInfo.superName) ? classes.get(classInfo.superName) : null);
                    if (!sup) {
                        throw new SemanticError(
                            `Superclass '${classInfo.superName}' is not declared`,
                            expr.line,
                            expr.col
                        );
                    }
                    classInfo.superClass = sup;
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
                const allDefaults = [...(expr.paramDefaults ?? expr.params.map(() => null))];
                for (const paramName of expr.params) {
                    if (seenParams.has(paramName)) {
                        throw new SemanticError(
                            `Duplicate parameter '${paramName}' in function expression`,
                            expr.line,
                            expr.col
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
                            expr.col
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
                const rawRet = isAsync ? { kind: "Promise", value: innerRet } : innerRet;
                if (isAsync) trackedPromises.push(rawRet);
                const fnInfo = {
                    name: expr.name ?? `<lambda#${lambdaId}>`,
                    llvmName: `js_lambda_${lambdaId}`,
                    params: allParamNames,
                    fixedParamCount: expr.params.length,
                    restParam: expr.restParam ?? null,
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

            case "DestructureAssignExpr": {
                const rhsType = analyzeExpression(expr.value, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: rhsType,
                    message: "Cannot destructure 'void'",
                    node: expr.value,
                });
                const tmpSym = ctx.createSymbol("__da", "const", rhsType, scope);
                const tmpIdent = {
                    type: "Identifier",
                    name: "__da",
                    symbol: tmpSym,
                    rawType: rhsType,
                    line: expr.line,
                    col: expr.col,
                };
                ctx.trackedNodes.push(tmpIdent);
                const steps = [];

                const applyTarget = (target, srcExpr) => {
                    if (target.type === "DefaultTarget") {
                        const srcType = analyzeExpression(srcExpr, scope);
                        const defSym = ctx.createSymbol("__da_def", "const", srcType, scope);
                        const defIdent = {
                            type: "Identifier",
                            name: "__da_def",
                            symbol: defSym,
                            rawType: srcType,
                            line: target.line,
                            col: target.col,
                        };
                        ctx.trackedNodes.push(defIdent);
                        steps.push({ type: "DestrTempBind", sym: defSym, init: srcExpr, line: target.line, col: target.col });
                        const fallbackExpr = {
                            type: "TernaryExpr",
                            test: {
                                type: "BinaryExpr",
                                operator: "===",
                                left: defIdent,
                                right: { type: "Identifier", name: "undefined", line: target.line, col: target.col },
                                line: target.line,
                                col: target.col,
                            },
                            consequent: target.defaultValue,
                            alternate: defIdent,
                            isDestrDefault: true,
                            line: target.line,
                            col: target.col,
                        };
                        applyTarget(target.target, fallbackExpr);
                        return;
                    }
                    if (target.type === "IdentTarget") {
                        const assign = {
                            type: "AssignExpr",
                            operator: "=",
                            name: target.name,
                            value: srcExpr,
                            line: target.line,
                            col: target.col,
                        };
                        analyzeExpression(assign, scope);
                        steps.push(assign);
                        return;
                    }
                    if (target.type === "MemberTarget") {
                        const assign = {
                            type: "MemberAssignExpr",
                            operator: "=",
                            object: target.object,
                            property: target.property,
                            value: srcExpr,
                            line: target.line,
                            col: target.col,
                        };
                        analyzeExpression(assign, scope);
                        steps.push(assign);
                        return;
                    }
                    if (target.type === "IndexTarget") {
                        const assign = {
                            type: "IndexAssignExpr",
                            operator: "=",
                            object: target.object,
                            index: target.index,
                            value: srcExpr,
                            line: target.line,
                            col: target.col,
                        };
                        analyzeExpression(assign, scope);
                        steps.push(assign);
                        return;
                    }

                    // Nested ArrayAssignPattern or ObjectAssignPattern
                    let baseIdent = srcExpr;
                    if (srcExpr !== tmpIdent) {
                        const subType = analyzeExpression(srcExpr, scope);
                        const subSym = ctx.createSymbol("__da_sub", "const", subType, scope);
                        baseIdent = {
                            type: "Identifier",
                            name: "__da_sub",
                            symbol: subSym,
                            rawType: subType,
                            line: target.line,
                            col: target.col,
                        };
                        ctx.trackedNodes.push(baseIdent);
                        steps.push({ type: "DestrTempBind", sym: subSym, init: srcExpr, line: target.line, col: target.col });
                    }

                    if (target.type === "ArrayAssignPattern") {
                        for (let i = 0; i < target.elements.length; i++) {
                            const el = target.elements[i];
                            if (el === null) continue;
                            if (el.type === "RestTarget") {
                                const sliceExpr = {
                                    type: "CallExpr",
                                    callee: { type: "MemberExpr", object: baseIdent, property: "slice", line: el.line, col: el.col },
                                    args: [{ type: "NumberLiteral", value: i, line: el.line, col: el.col }],
                                    line: el.line,
                                    col: el.col,
                                };
                                applyTarget(el.target, sliceExpr);
                            } else {
                                const idxExpr = {
                                    type: "IndexExpr",
                                    object: baseIdent,
                                    index: { type: "NumberLiteral", value: i, line: el.line, col: el.col },
                                    line: el.line,
                                    col: el.col,
                                };
                                applyTarget(el, idxExpr);
                            }
                        }
                        return;
                    }

                    if (target.type === "ObjectAssignPattern") {
                        for (const prop of target.properties) {
                            const memExpr = {
                                type: "MemberExpr",
                                object: baseIdent,
                                property: prop.key,
                                line: prop.line,
                                col: prop.col,
                            };
                            applyTarget(prop.target, memExpr);
                        }
                    }
                };

                applyTarget(expr.pattern, tmpIdent);
                expr.tmpSym = tmpSym;
                expr.steps = steps;
                return ctx.setNodeType(expr, rhsType);
            }

            case "AssignExpr": {
                const sym = scope.lookup(expr.name);
                if (!sym) {
                    throw new SemanticError(
                        `Variable '${expr.name}' is not declared`,
                        expr.line,
                        expr.col
                    );
                }
                ctx.captureVariable(sym);
                if (sym.kind === "const") {
                    throw new SemanticError(
                        `Cannot reassign constant variable '${expr.name}'`,
                        expr.line,
                        expr.col
                    );
                }
                const valueType = analyzeExpression(expr.value, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: valueType,
                    message: `Cannot assign 'void' to variable '${expr.name}'`,
                    node: expr,
                });

                const op = expr.operator ?? "=";
                if (op === "=") {
                    unify(sym.rawType, valueType, expr);
                } else if (op === "??=") {
                    const resolvedSym = resolve(sym.rawType);
                    if (resolvedSym.kind === "Nullable") {
                        unify(resolvedSym.inner, valueType, expr);
                    } else {
                        unify(sym.rawType, valueType, expr);
                    }
                } else if (op === "+=") {
                    unify(sym.rawType, valueType, expr);
                    constraints.push({ kind: "Addable", type: sym.rawType, node: expr });
                } else if (op === "&&=" || op === "||=") {
                    unify(T_BOOLEAN, sym.rawType, expr);
                    unify(T_BOOLEAN, valueType, expr.value);
                } else {
                    unify(T_NUMBER, sym.rawType, expr);
                    unify(T_NUMBER, valueType, expr.value);
                }

                expr.symbol = sym;
                return ctx.setNodeType(expr, sym.rawType);
            }

            case "AwaitExpr": {
                const argType = analyzeExpression(expr.argument, scope);
                const resolvedArg = resolve(argType);
                if (resolvedArg.kind === "Promise") {
                    expr.awaitsPromise = true;
                    return ctx.setNodeType(expr, resolvedArg.value);
                }
                if (resolvedArg.kind === "TypeVar") {
                    const inner = ctx.freshTypeVar();
                    const prom = { kind: "Promise", value: inner };
                    trackedPromises.push(prom);
                    unify(argType, prom, expr.argument);
                    expr.awaitsPromise = true;
                    return ctx.setNodeType(expr, inner);
                }
                expr.awaitsPromise = false;
                return ctx.setNodeType(expr, argType);
            }

            case "UnaryExpr": {
                if (expr.operator === "typeof") {
                    if (
                        expr.argument.type === "MemberExpr" &&
                        expr.argument.object.type === "Identifier" &&
                        expr.argument.object.name === "Math" &&
                        !scope.lookup("Math") &&
                        (MATH_UNARY_METHODS.has(expr.argument.property) ||
                            expr.argument.property === "pow" ||
                            expr.argument.property === "min" ||
                            expr.argument.property === "max" ||
                            expr.argument.property === "random")
                    ) {
                        expr.typeofUndeclared = true;
                        expr.typeofConst = "function";
                        return ctx.setNodeType(expr, T_STRING);
                    }
                    if (
                        expr.argument.type === "Identifier" &&
                        !scope.lookup(expr.argument.name) &&
                        !functions.has(expr.argument.name) &&
                        expr.argument.name !== "undefined" &&
                        expr.argument.name !== "NaN" &&
                        expr.argument.name !== "Infinity"
                    ) {
                        expr.typeofUndeclared = true;
                        return ctx.setNodeType(expr, T_STRING);
                    }
                    analyzeExpression(expr.argument, scope);
                    return ctx.setNodeType(expr, T_STRING);
                }
                const argType = analyzeExpression(expr.argument, scope);
                if (expr.operator === "-" || expr.operator === "+" || expr.operator === "~") {
                    unify(T_NUMBER, argType, expr.argument);
                    return ctx.setNodeType(expr, T_NUMBER);
                }
                if (expr.operator === "!") {
                    unify(T_BOOLEAN, argType, expr.argument);
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
                if (expr.operator === "void") {
                    return ctx.setNodeType(expr, T_UNDEFINED);
                }
                throw new SemanticError(
                    `Unsupported unary operator '${expr.operator}'`,
                    expr.line,
                    expr.col
                );
            }

            case "BinaryExpr": {
                const op = expr.operator;
                const leftType = analyzeExpression(expr.left, scope);
                if (op === "instanceof") {
                    const rhsSymCls = expr.right.type === "Identifier" ? scope.lookup(expr.right.name)?.directClassInfo ?? null : null;
                    if (expr.right.type !== "Identifier" || (!rhsSymCls && scope.lookup(expr.right.name))) {
                        throw new SemanticError(
                            "Right-hand side of 'instanceof' must be a class or built-in constructor",
                            expr.right.line,
                            expr.right.col
                        );
                    }
                    const rhsName = expr.right.name;
                    const ERROR_NAMES = new Set([
                        "Error", "TypeError", "ReferenceError", "SyntaxError",
                        "RangeError", "EvalError", "URIError",
                    ]);
                    const isBuiltinCtor =
                        rhsName === "Array" ||
                        rhsName === "Map" ||
                        rhsName === "Set" ||
                        rhsName === "Promise" ||
                        ERROR_NAMES.has(rhsName);
                    const targetCls = rhsSymCls ?? classes.get(rhsName) ?? null;
                    if (!targetCls && !isBuiltinCtor) {
                        throw new SemanticError(`Class '${rhsName}' is not declared`, expr.right.line, expr.right.col);
                    }
                    expr.instanceofTarget = rhsName;
                    expr.instanceofTargetClass = targetCls;
                    constraints.push({
                        kind: "InstanceOf",
                        type: leftType,
                        expr,
                        node: expr,
                    });
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
                const rightType = analyzeExpression(expr.right, scope);

                if (op === "+") {
                    unify(leftType, rightType, expr);
                    constraints.push({ kind: "Addable", type: leftType, node: expr });
                    return ctx.setNodeType(expr, leftType);
                }

                if (
                    op === "-" || op === "*" || op === "/" || op === "%" || op === "**" ||
                    op === "&" || op === "|" || op === "^" || op === "<<" || op === ">>" || op === ">>>"
                ) {
                    unify(T_NUMBER, leftType, expr.left);
                    unify(T_NUMBER, rightType, expr.right);
                    return ctx.setNodeType(expr, T_NUMBER);
                }

                if (op === "<" || op === "<=" || op === ">" || op === ">=") {
                    unify(T_NUMBER, leftType, expr.left);
                    unify(T_NUMBER, rightType, expr.right);
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }

                if (op === "??") {
                    const rl = resolve(leftType);
                    if (isNullishType(rl)) return ctx.setNodeType(expr, rightType);
                    if (rl.kind === "Nullable") {
                        unify(rl.inner, rightType, expr);
                        return ctx.setNodeType(expr, rl.inner);
                    }
                    unify(leftType, rightType, expr);
                    return ctx.setNodeType(expr, leftType);
                }

                if (op === "==" || op === "===" || op === "!=" || op === "!==") {
                    const rl = resolve(leftType);
                    const rr = resolve(rightType);
                    if (isNullishType(rl) || isNullishType(rr) || rl.kind === "Nullable" || rr.kind === "Nullable") {
                        expr.isNullishEq = true;
                        return ctx.setNodeType(expr, T_BOOLEAN);
                    }
                    unify(leftType, rightType, expr);
                    constraints.push({ kind: "RefEquatable", type: leftType, node: expr });
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }

                if (op === "&&" || op === "||") {
                    unify(T_BOOLEAN, leftType, expr.left);
                    unify(T_BOOLEAN, rightType, expr.right);
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }

                throw new SemanticError(`Unsupported binary operator '${op}'`, expr.line, expr.col);
            }

            case "CallExpr": {
                const staticBuiltin = tryAnalyzeStaticBuiltinCall(ctx, expr, scope);
                if (staticBuiltin !== null) return staticBuiltin;

                const memberCall = tryAnalyzeMemberMethodCall(ctx, expr, scope);
                if (memberCall !== null) return memberCall;

                const globalBuiltin = tryAnalyzeGlobalBuiltinCall(ctx, expr, scope);
                if (globalBuiltin !== null) return globalBuiltin;

                // Direct call to a top-level FunctionDecl
                if (expr.callee.type === "Identifier" && !expr.callee.symbol && !scope.lookup(expr.callee.name)) {
                    const fnName = expr.callee.name;
                    const fnInfo = functions.get(fnName);
                    if (!fnInfo) {
                        throw new SemanticError(`Function '${fnName}' is not declared`, expr.line, expr.col);
                    }

                    const fixedCount = fnInfo.fixedParamCount ?? fnInfo.params.length;
                    const hasRest = Boolean(fnInfo.restParam);

                    if (!hasRest && expr.args.length > fixedCount) {
                        throw new SemanticError(
                            `Function '${fnName}' expects ${fixedCount} argument(s), got ${expr.args.length}`,
                            expr.line,
                            expr.col
                        );
                    }

                    const defaultArgNodes = [];
                    for (let i = expr.args.length; i < fixedCount; i++) {
                        if (fnInfo.paramDefaults[i] === null) {
                            throw new SemanticError(
                                `Function '${fnName}' expects ${fixedCount} argument(s), got ${expr.args.length}`,
                                expr.line,
                                expr.col
                            );
                        }
                        defaultArgNodes.push(fnInfo.paramDefaults[i]);
                    }

                    const fixedProvided = Math.min(expr.args.length, fixedCount);
                    for (let i = 0; i < fixedProvided; i++) {
                        const argType = analyzeExpression(expr.args[i], scope);
                        constraints.push({
                            kind: "NonVoid",
                            type: argType,
                            message: `Cannot pass 'void' as argument ${i + 1} to '${fnName}'`,
                            node: expr.args[i],
                        });
                        unify(fnInfo.rawParamTypes[i], argType, expr.args[i]);
                    }

                    if (hasRest) {
                        for (let i = fixedCount; i < expr.args.length; i++) {
                            const argType = analyzeExpression(expr.args[i], scope);
                            constraints.push({
                                kind: "NonVoid",
                                type: argType,
                                message: `Cannot pass 'void' as rest argument to '${fnName}'`,
                                node: expr.args[i],
                            });
                            unify(fnInfo.restElemType, argType, expr.args[i]);
                        }
                        expr.packRestFromIndex = fixedCount;
                    }

                    expr.fnInfo = fnInfo;
                    expr.defaultArgNodes = defaultArgNodes;
                    return ctx.setNodeType(expr, fnInfo.rawReturnType);
                }

                // Indirect call (variable, callback parameter, arrow IIFE, object closure field, etc.)
                const calleeType = analyzeExpression(expr.callee, scope);
                const argTypes = [];
                for (let i = 0; i < expr.args.length; i++) {
                    const argType = analyzeExpression(expr.args[i], scope);
                    constraints.push({
                        kind: "NonVoid",
                        type: argType,
                        message: `Cannot pass 'void' as argument ${i + 1}`,
                        node: expr.args[i],
                    });
                    argTypes.push(argType);
                }

                const defaultArgNodes = [];
                const directFn =
                    expr.callee.type === "Identifier" && expr.callee.symbol?.directFnInfo
                        ? expr.callee.symbol.directFnInfo
                        : expr.callee.type === "FunctionExpr"
                            ? expr.callee.fnInfo
                            : null;
                if (directFn) {
                    const fixedCount = directFn.fixedParamCount ?? directFn.params.length;
                    if (directFn.restParam) {
                        const fixedTypes = argTypes.slice(0, Math.min(argTypes.length, fixedCount));
                        for (let i = fixedTypes.length; i < fixedCount; i++) {
                            if (directFn.paramDefaults[i] !== null) {
                                defaultArgNodes.push(directFn.paramDefaults[i]);
                                fixedTypes.push(directFn.rawParamTypes[i]);
                            }
                        }
                        for (let i = fixedCount; i < argTypes.length; i++) {
                            unify(directFn.restElemType, argTypes[i], expr.args[i]);
                        }
                        argTypes.length = 0;
                        argTypes.push(...fixedTypes, { kind: "Array", elem: directFn.restElemType });
                        expr.packRestFromIndex = fixedCount;
                    } else if (expr.args.length < fixedCount) {
                        for (let i = expr.args.length; i < fixedCount; i++) {
                            if (directFn.paramDefaults[i] !== null) {
                                defaultArgNodes.push(directFn.paramDefaults[i]);
                                argTypes.push(directFn.rawParamTypes[i]);
                            } else {
                                break;
                            }
                        }
                    }
                }

                const retType = ctx.freshTypeVar();
                const expectedFnType = { kind: "Fn", params: argTypes, ret: retType };
                const resolvedCallee = resolve(calleeType);
                if (resolvedCallee.kind === "Concrete") {
                    const label = expr.callee.type === "Identifier"
                        ? `'${expr.callee.name}'`
                        : `Value of type '${resolvedCallee.name}'`;
                    throw new SemanticError(`${label} is not a function`, expr.line, expr.col);
                }

                unify(calleeType, expectedFnType, expr);
                expr.isIndirectCall = true;
                expr.defaultArgNodes = defaultArgNodes;
                return ctx.setNodeType(expr, retType);
            }

            case "MemberExpr": {
                const builtinMember = tryAnalyzeBuiltinMember(ctx, expr, scope);
                if (builtinMember !== null) return builtinMember;

                const objType = analyzeExpression(expr.object, scope);
                const resolvedObj = resolve(objType);

                if (isNullishType(resolvedObj) || resolvedObj.kind === "Nullable") {
                    throw new SemanticError(
                        `Cannot read property '${expr.property}' of '${formatType(resolvedObj)}'`,
                        expr.line,
                        expr.col
                    );
                }

                if (expr.property === "size" && (resolvedObj.kind === "Map" || resolvedObj.kind === "Set")) {
                    expr.isCollectionSize = true;
                    return ctx.setNodeType(expr, T_NUMBER);
                }

                if (expr.property === "length" && resolvedObj.kind === "Concrete" && resolvedObj.name === PrimitiveType.STRING) {
                    expr.isStringLength = true;
                    return ctx.setNodeType(expr, T_NUMBER);
                }

                if (resolvedObj.kind === "Class") {
                    ctx.assertPrivateAccess(resolvedObj.classInfo, expr.property, expr);
                    const getter = lookupClassGetter(resolvedObj.classInfo, expr.property);
                    if (getter) {
                        expr.getterMethodInfo = getter;
                        return ctx.setNodeType(expr, getter.rawReturnType);
                    }
                    let fieldType = lookupClassField(resolvedObj.classInfo, expr.property);
                    if (fieldType === null) {
                        if (expr.object.type === "ThisExpr" && ctx.currentClass === resolvedObj.classInfo) {
                            fieldType = ctx.freshTypeVar();
                            resolvedObj.classInfo.ownFields.set(expr.property, fieldType);
                        } else {
                            throw new SemanticError(
                                `Property '${expr.property}' does not exist on class '${resolvedObj.classInfo.name}'`,
                                expr.line,
                                expr.col
                            );
                        }
                    }
                    expr.isObjectField = true;
                    return ctx.setNodeType(expr, fieldType);
                }

                if (expr.property === "length" && resolvedObj.kind === "Array") {
                    expr.isArrayLength = true;
                    return ctx.setNodeType(expr, T_NUMBER);
                }

                if (expr.property === "length" && resolvedObj.kind === "TypeVar") {
                    constraints.push({ kind: "HasLength", type: objType, expr, node: expr });
                    return ctx.setNodeType(expr, T_NUMBER);
                }

                if (resolvedObj.kind === "Object" && resolvedObj.getterKeys?.has(expr.property)) {
                    const fnType = resolvedObj.fields.get(expr.property);
                    expr.isObjectGetter = true;
                    return ctx.setNodeType(expr, fnType.ret);
                }

                const fieldType = ctx.freshTypeVar();
                const reqObj = {
                    kind: "Object",
                    fields: new Map([[expr.property, fieldType]]),
                    open: true,
                    redirect: null,
                };
                unify(objType, reqObj, expr.object);
                expr.isObjectField = true;
                return ctx.setNodeType(expr, fieldType);
            }

            case "UpdateExpr": {
                const sym = scope.lookup(expr.name);
                if (!sym) {
                    throw new SemanticError(`Variable '${expr.name}' is not declared`, expr.line, expr.col);
                }
                ctx.captureVariable(sym);
                if (sym.kind === "const") {
                    throw new SemanticError(`Cannot mutate constant variable '${expr.name}'`, expr.line, expr.col);
                }
                unify(T_NUMBER, sym.rawType, expr);
                expr.symbol = sym;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            case "OptionalChainExpr": {
                const baseType = analyzeExpression(expr.base, scope);
                const resolvedBase = resolve(baseType);
                if (isNullishType(resolvedBase)) {
                    expr.alwaysUndefined = true;
                    expr.ops = [];
                    return ctx.setNodeType(expr, T_UNDEFINED);
                }

                let curType = baseType;
                let mayShortCircuit = false;
                const ops = [];
                const steps = expr.steps;

                for (let i = 0; i < steps.length; i++) {
                    const st = steps[i];
                    const resolvedCur = resolve(curType);
                    const needsNullCheck =
                        st.optional && (resolvedCur.kind === "Nullable" || isNullishType(resolvedCur));

                    if (st.optional && isNullishType(resolvedCur)) {
                        expr.alwaysUndefined = true;
                        expr.ops = ops;
                        return ctx.setNodeType(expr, T_UNDEFINED);
                    }

                    let stepInputType = curType;
                    if (st.optional && resolvedCur.kind === "Nullable") {
                        mayShortCircuit = true;
                        stepInputType = resolvedCur.inner;
                    }

                    const recvSym = ctx.createSymbol("__opt_recv", "const", stepInputType, scope);
                    recvSym.isOptTemp = true;
                    const recvIdent = {
                        type: "Identifier",
                        name: "__opt_recv",
                        symbol: recvSym,
                        rawType: stepInputType,
                        line: st.line,
                        col: st.col,
                    };
                    ctx.trackedNodes.push(recvIdent);

                    let stepExpr;
                    if (
                        st.kind === "member" &&
                        i + 1 < steps.length &&
                        steps[i + 1].kind === "call" &&
                        !steps[i + 1].optional
                    ) {
                        const callStep = steps[i + 1];
                        stepExpr = {
                            type: "CallExpr",
                            callee: {
                                type: "MemberExpr",
                                object: recvIdent,
                                property: st.property,
                                line: st.line,
                                col: st.col,
                            },
                            args: callStep.args,
                            line: callStep.line,
                            col: callStep.col,
                        };
                        i++;
                    } else if (st.kind === "member") {
                        stepExpr = {
                            type: "MemberExpr",
                            object: recvIdent,
                            property: st.property,
                            line: st.line,
                            col: st.col,
                        };
                    } else if (st.kind === "index") {
                        stepExpr = {
                            type: "IndexExpr",
                            object: recvIdent,
                            index: st.index,
                            line: st.line,
                            col: st.col,
                        };
                    } else {
                        stepExpr = {
                            type: "CallExpr",
                            callee: recvIdent,
                            args: st.args,
                            line: st.line,
                            col: st.col,
                        };
                    }

                    const outType = analyzeExpression(stepExpr, scope);
                    ops.push({
                        recvSym,
                        stepExpr,
                        checkNull: needsNullCheck,
                        inputType: curType,
                    });
                    curType = outType;
                }

                expr.ops = ops;
                expr.mayShortCircuit = mayShortCircuit;

                if (!mayShortCircuit) {
                    return ctx.setNodeType(expr, curType);
                }

                const resolvedFinal = resolve(curType);
                if (resolvedFinal.kind === "Nullable") {
                    return ctx.setNodeType(expr, resolvedFinal);
                }
                if (isNullishType(resolvedFinal)) {
                    return ctx.setNodeType(expr, T_UNDEFINED);
                }
                if (resolvedFinal.kind === "Concrete" && resolvedFinal.name === PrimitiveType.VOID) {
                    return ctx.setNodeType(expr, { kind: "Nullable", inner: T_VOID });
                }
                return ctx.setNodeType(expr, { kind: "Nullable", inner: curType });
            }

            case "TernaryExpr": {
                const testType = analyzeExpression(expr.test, scope);
                unify(T_BOOLEAN, testType, expr.test);
                const consType = analyzeExpression(expr.consequent, scope);
                const altType = analyzeExpression(expr.alternate, scope);
                if (expr.isDestrDefault) {
                    const rAlt = resolve(altType);
                    if (rAlt.kind === "Concrete" && rAlt.name === PrimitiveType.UNDEFINED) {
                        expr.alwaysConsequent = true;
                        return ctx.setNodeType(expr, consType);
                    }
                    if (rAlt.kind === "Concrete" && rAlt.name === PrimitiveType.NULL) {
                        expr.alwaysAlternate = true;
                        return ctx.setNodeType(expr, altType);
                    }
                    if (rAlt.kind === "Nullable") {
                        unify(rAlt.inner, consType, expr);
                        return ctx.setNodeType(expr, altType);
                    }
                }
                unify(consType, altType, expr);
                return ctx.setNodeType(expr, consType);
            }

            default:
                throw new SemanticError(`Unsupported expression type '${expr.type}'`, expr.line, expr.col);
        }
    }

    return { analyzeExpression };
}
