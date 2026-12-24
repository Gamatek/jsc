import {
    MATH_UNARY_METHODS,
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
    lookupClassField,
    lookupClassGetter,
    lookupClassMethod,
    resolve,
    unify,
} from "../types.js";
import {
    tryAnalyzeBuiltinMember,
    tryAnalyzeGlobalBuiltinCall,
    tryAnalyzeMemberMethodCall,
    tryAnalyzeStaticBuiltinCall,
} from "../builtins.js";
import { builtinRegistry } from "../../builtins/registry.js";

const BUILTIN_TYPEOF = new Map([
    ["Math", "object"],
    ["JSON", "object"],
    ["console", "object"],
    ["Object", "function"],
    ["Array", "function"],
    ["Number", "function"],
    ["BigInt", "function"],
    ["RegExp", "function"],
    ["String", "function"],
    ["Boolean", "function"],
    ["Function", "function"],
    ["Promise", "function"],
    ["Map", "function"],
    ["Set", "function"],
    ["Error", "function"],
    ["TypeError", "function"],
    ["ReferenceError", "function"],
    ["SyntaxError", "function"],
    ["RangeError", "function"],
    ["EvalError", "function"],
    ["URIError", "function"],
    ["parseInt", "function"],
    ["parseFloat", "function"],
    ["isNaN", "function"],
    ["isFinite", "function"],
    ["setTimeout", "function"],
    ["clearTimeout", "function"],
]);

const ERROR_NAMES = new Set([
    "Error",
    "TypeError",
    "ReferenceError",
    "SyntaxError",
    "RangeError",
    "EvalError",
    "URIError",
]);

export function analyzeOperatorExpr(ctx, expr, scope, analyzeExpression) {
    const { functions, classes, trackedPromises, constraints } = ctx;

    switch (expr.type) {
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
                    const defSym = ctx.createSymbol(
                        "__da_def",
                        "const",
                        srcType,
                        scope,
                    );
                    const defIdent = {
                        type: "Identifier",
                        name: "__da_def",
                        symbol: defSym,
                        rawType: srcType,
                        line: target.line,
                        col: target.col,
                    };
                    ctx.trackedNodes.push(defIdent);
                    steps.push({
                        type: "DestrTempBind",
                        sym: defSym,
                        init: srcExpr,
                        line: target.line,
                        col: target.col,
                    });
                    const fallbackExpr = {
                        type: "TernaryExpr",
                        test: {
                            type: "BinaryExpr",
                            operator: "===",
                            left: defIdent,
                            right: {
                                type: "Identifier",
                                name: "undefined",
                                line: target.line,
                                col: target.col,
                            },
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
                    const subSym = ctx.createSymbol(
                        "__da_sub",
                        "const",
                        subType,
                        scope,
                    );
                    baseIdent = {
                        type: "Identifier",
                        name: "__da_sub",
                        symbol: subSym,
                        rawType: subType,
                        line: target.line,
                        col: target.col,
                    };
                    ctx.trackedNodes.push(baseIdent);
                    steps.push({
                        type: "DestrTempBind",
                        sym: subSym,
                        init: srcExpr,
                        line: target.line,
                        col: target.col,
                    });
                }

                if (target.type === "ArrayAssignPattern") {
                    for (let i = 0; i < target.elements.length; i++) {
                        const el = target.elements[i];
                        if (el === null) continue;
                        if (el.type === "RestTarget") {
                            const sliceExpr = {
                                type: "CallExpr",
                                callee: {
                                    type: "MemberExpr",
                                    object: baseIdent,
                                    property: "slice",
                                    line: el.line,
                                    col: el.col,
                                },
                                args: [
                                    {
                                        type: "NumberLiteral",
                                        value: i,
                                        line: el.line,
                                        col: el.col,
                                    },
                                ],
                                line: el.line,
                                col: el.col,
                            };
                            applyTarget(el.target, sliceExpr);
                        } else {
                            const idxExpr = {
                                type: "IndexExpr",
                                object: baseIdent,
                                index: {
                                    type: "NumberLiteral",
                                    value: i,
                                    line: el.line,
                                    col: el.col,
                                },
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
                    expr.col,
                );
            }
            ctx.captureVariable(sym);
            if (sym.kind === "const") {
                throw new SemanticError(
                    `Cannot reassign constant variable '${expr.name}'`,
                    expr.line,
                    expr.col,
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
                checkAssignable(sym.rawType, valueType, expr);
            } else if (op === "??=") {
                const resolvedSym = resolve(sym.rawType);
                if (resolvedSym.kind === "Nullable") {
                    unify(resolvedSym.inner, valueType, expr);
                } else {
                    unify(sym.rawType, valueType, expr);
                }
            } else if (op === "+=") {
                unify(sym.rawType, valueType, expr);
                constraints.push({
                    kind: "Addable",
                    type: sym.rawType,
                    node: expr,
                });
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
                    if (classes.has(expr.argument.name)) {
                        expr.typeofConst = "function";
                    } else if (BUILTIN_TYPEOF.has(expr.argument.name)) {
                        expr.typeofConst = BUILTIN_TYPEOF.get(
                            expr.argument.name,
                        );
                    }
                    expr.typeofUndeclared = true;
                    return ctx.setNodeType(expr, T_STRING);
                }
                analyzeExpression(expr.argument, scope);
                return ctx.setNodeType(expr, T_STRING);
            }
            const argType = analyzeExpression(expr.argument, scope);
            if (
                expr.operator === "-" ||
                expr.operator === "+" ||
                expr.operator === "~"
            ) {
                const ra = resolve(argType);
                if (
                    ra.kind === "Concrete" &&
                    ra.name === PrimitiveType.BIGINT
                ) {
                    if (expr.operator === "+") {
                        throw new SemanticError(
                            "Cannot convert a BigInt value to a number with unary '+'",
                            expr.line,
                            expr.col,
                        );
                    }
                    return ctx.setNodeType(expr, T_BIGINT);
                }
                unify(T_NUMBER, argType, expr.argument);
                return ctx.setNodeType(expr, T_NUMBER);
            }
            if (expr.operator === "!") {
                if (expr.argument.type === "NewTargetExpr") {
                    expr.isNotNewTarget = true;
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
                unify(T_BOOLEAN, argType, expr.argument);
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            if (expr.operator === "void") {
                return ctx.setNodeType(expr, T_UNDEFINED);
            }
            throw new SemanticError(
                `Unsupported unary operator '${expr.operator}'`,
                expr.line,
                expr.col,
            );
        }

        case "BinaryExpr": {
            const op = expr.operator;
            const leftType = analyzeExpression(expr.left, scope);
            if (op === "in") {
                const rightType = analyzeExpression(expr.right, scope);
                const resolvedLeft = resolve(leftType);
                if (
                    resolvedLeft.kind === "Concrete" &&
                    resolvedLeft.name !== PrimitiveType.STRING &&
                    resolvedLeft.name !== PrimitiveType.NUMBER
                ) {
                    throw new SemanticError(
                        `Operator 'in' key must be a string or number, got '${formatType(resolvedLeft)}'`,
                        expr.left.line,
                        expr.left.col,
                    );
                }
                constraints.push({
                    kind: "InOperator",
                    type: rightType,
                    leftType,
                    leftNode: expr.left,
                    expr,
                    node: expr,
                });
                return ctx.setNodeType(expr, T_BOOLEAN);
            }
            if (op === "instanceof") {
                const rhsSymCls =
                    expr.right.type === "Identifier"
                        ? (scope.lookup(expr.right.name)?.directClassInfo ??
                          null)
                        : null;
                if (
                    expr.right.type !== "Identifier" ||
                    (!rhsSymCls && scope.lookup(expr.right.name))
                ) {
                    throw new SemanticError(
                        "Right-hand side of 'instanceof' must be a class or built-in constructor",
                        expr.right.line,
                        expr.right.col,
                    );
                }
                const rhsName = expr.right.name;
                const isBuiltinCtor =
                    rhsName === "Array" ||
                    rhsName === "Map" ||
                    rhsName === "Set" ||
                    rhsName === "Promise" ||
                    rhsName === "Function" ||
                    rhsName === "RegExp" ||
                    ERROR_NAMES.has(rhsName);
                const targetCls = rhsSymCls ?? classes.get(rhsName) ?? null;
                if (!targetCls && !isBuiltinCtor) {
                    throw new SemanticError(
                        `Class '${rhsName}' is not declared`,
                        expr.right.line,
                        expr.right.col,
                    );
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
                constraints.push({
                    kind: "Addable",
                    type: leftType,
                    node: expr,
                });
                return ctx.setNodeType(expr, leftType);
            }

            if (
                op === "-" ||
                op === "*" ||
                op === "/" ||
                op === "%" ||
                op === "**" ||
                op === "&" ||
                op === "|" ||
                op === "^" ||
                op === "<<" ||
                op === ">>" ||
                op === ">>>"
            ) {
                const rl = resolve(leftType);
                const rr = resolve(rightType);
                if (
                    (rl.kind === "Concrete" &&
                        rl.name === PrimitiveType.BIGINT) ||
                    (rr.kind === "Concrete" && rr.name === PrimitiveType.BIGINT)
                ) {
                    if (op === ">>>") {
                        throw new SemanticError(
                            "BigInts have no unsigned right shift, use >> instead",
                            expr.line,
                            expr.col,
                        );
                    }
                    unify(T_BIGINT, leftType, expr.left);
                    unify(T_BIGINT, rightType, expr.right);
                    return ctx.setNodeType(expr, T_BIGINT);
                }
                unify(T_NUMBER, leftType, expr.left);
                unify(T_NUMBER, rightType, expr.right);
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (op === "<" || op === "<=" || op === ">" || op === ">=") {
                const rl = resolve(leftType);
                const rr = resolve(rightType);
                if (
                    (rl.kind === "Concrete" &&
                        rl.name === PrimitiveType.BIGINT) ||
                    (rr.kind === "Concrete" && rr.name === PrimitiveType.BIGINT)
                ) {
                    unify(T_BIGINT, leftType, expr.left);
                    unify(T_BIGINT, rightType, expr.right);
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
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
                if (
                    isNullishType(rl) ||
                    isNullishType(rr) ||
                    rl.kind === "Nullable" ||
                    rr.kind === "Nullable"
                ) {
                    expr.isNullishEq = true;
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
                unify(leftType, rightType, expr);
                constraints.push({
                    kind: "RefEquatable",
                    type: leftType,
                    node: expr,
                });
                return ctx.setNodeType(expr, T_BOOLEAN);
            }

            if (op === "&&" || op === "||") {
                unify(T_BOOLEAN, leftType, expr.left);
                unify(T_BOOLEAN, rightType, expr.right);
                return ctx.setNodeType(expr, T_BOOLEAN);
            }

            throw new SemanticError(
                `Unsupported binary operator '${op}'`,
                expr.line,
                expr.col,
            );
        }

        case "CallExpr": {
            const staticBuiltin = tryAnalyzeStaticBuiltinCall(ctx, expr, scope);
            if (staticBuiltin !== null) return staticBuiltin;

            const memberCall = tryAnalyzeMemberMethodCall(ctx, expr, scope);
            if (memberCall !== null) {
                ctx.cachedMemberObj = null;
                return memberCall;
            }

            const globalBuiltin = tryAnalyzeGlobalBuiltinCall(ctx, expr, scope);
            if (globalBuiltin !== null) return globalBuiltin;

            // Direct call to a top-level FunctionDecl
            if (
                expr.callee.type === "Identifier" &&
                !expr.callee.symbol &&
                !scope.lookup(expr.callee.name)
            ) {
                const fnName = expr.callee.name;
                const fnInfo = functions.get(fnName);
                if (!fnInfo) {
                    throw new SemanticError(
                        `Function '${fnName}' is not declared`,
                        expr.line,
                        expr.col,
                    );
                }

                const fixedCount =
                    fnInfo.fixedParamCount ?? fnInfo.params.length;
                const hasRest = Boolean(fnInfo.restParam);
                const firstSpreadIdx = expr.args.findIndex(
                    (a) => a.type === "SpreadElement",
                );

                if (firstSpreadIdx !== -1) {
                    if (!hasRest) {
                        const sp = expr.args[firstSpreadIdx];
                        throw new SemanticError(
                            `Spread arguments are only supported for rest parameters`,
                            sp.line,
                            sp.col,
                        );
                    }
                    if (firstSpreadIdx < fixedCount) {
                        const sp = expr.args[firstSpreadIdx];
                        throw new SemanticError(
                            `Spread argument before fixed parameter is not supported`,
                            sp.line,
                            sp.col,
                        );
                    }
                }

                if (!hasRest && expr.args.length > fixedCount) {
                    throw new SemanticError(
                        `Function '${fnName}' expects ${fixedCount} argument(s), got ${expr.args.length}`,
                        expr.line,
                        expr.col,
                    );
                }

                const defaultArgNodes = [];
                for (let i = expr.args.length; i < fixedCount; i++) {
                    if (fnInfo.paramDefaults[i] === null) {
                        throw new SemanticError(
                            `Function '${fnName}' expects ${fixedCount} argument(s), got ${expr.args.length}`,
                            expr.line,
                            expr.col,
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
                    checkAssignable(fnInfo.rawParamTypes[i], argType, expr.args[i]);
                }

                if (hasRest) {
                    for (let i = fixedCount; i < expr.args.length; i++) {
                        const arg = expr.args[i];
                        if (arg.type === "SpreadElement") {
                            const spreadType = analyzeExpression(
                                arg.argument,
                                scope,
                            );
                            unify(
                                spreadType,
                                { kind: "Array", elem: fnInfo.restElemType },
                                arg.argument,
                            );
                        } else {
                            const argType = analyzeExpression(arg, scope);
                            constraints.push({
                                kind: "NonVoid",
                                type: argType,
                                message: `Cannot pass 'void' as rest argument to '${fnName}'`,
                                node: arg,
                            });
                            checkAssignable(fnInfo.restElemType, argType, arg);
                        }
                    }
                    expr.packRestFromIndex = fixedCount;
                }

                expr.fnInfo = fnInfo;
                expr.defaultArgNodes = defaultArgNodes;
                return ctx.setNodeType(expr, fnInfo.rawReturnType);
            }

            // Indirect call (variable, callback parameter, arrow IIFE, object closure field, etc.)
            const calleeType = analyzeExpression(expr.callee, scope);
            const firstSpreadIdx = expr.args.findIndex(
                (a) => a.type === "SpreadElement",
            );
            const directFn =
                expr.callee.type === "Identifier" &&
                expr.callee.symbol?.directFnInfo
                    ? expr.callee.symbol.directFnInfo
                    : expr.callee.type === "FunctionExpr"
                      ? expr.callee.fnInfo
                      : null;
            if (firstSpreadIdx !== -1) {
                const sp = expr.args[firstSpreadIdx];
                if (!directFn?.restParam) {
                    throw new SemanticError(
                        `Spread arguments are only supported for rest parameters`,
                        sp.line,
                        sp.col,
                    );
                }
                const fixedCount =
                    directFn.fixedParamCount ?? directFn.params.length;
                if (firstSpreadIdx < fixedCount) {
                    throw new SemanticError(
                        `Spread argument before fixed parameter is not supported`,
                        sp.line,
                        sp.col,
                    );
                }
            }

            const argTypes = [];
            for (let i = 0; i < expr.args.length; i++) {
                const arg = expr.args[i];
                if (arg.type === "SpreadElement") {
                    const spreadType = analyzeExpression(arg.argument, scope);
                    unify(
                        spreadType,
                        { kind: "Array", elem: directFn.restElemType },
                        arg.argument,
                    );
                    argTypes.push(spreadType);
                    continue;
                }
                const argType = analyzeExpression(arg, scope);
                constraints.push({
                    kind: "NonVoid",
                    type: argType,
                    message: `Cannot pass 'void' as argument ${i + 1}`,
                    node: arg,
                });
                argTypes.push(argType);
            }

            const defaultArgNodes = [];
            if (directFn) {
                const fixedCount =
                    directFn.fixedParamCount ?? directFn.params.length;
                if (directFn.restParam) {
                    const fixedTypes = argTypes.slice(
                        0,
                        Math.min(argTypes.length, fixedCount),
                    );
                    for (let i = fixedTypes.length; i < fixedCount; i++) {
                        if (directFn.paramDefaults[i] !== null) {
                            defaultArgNodes.push(directFn.paramDefaults[i]);
                            fixedTypes.push(directFn.rawParamTypes[i]);
                        }
                    }
                    for (let i = fixedCount; i < expr.args.length; i++) {
                        if (expr.args[i].type !== "SpreadElement") {
                            checkAssignable(
                                directFn.restElemType,
                                argTypes[i],
                                expr.args[i],
                            );
                        }
                    }
                    argTypes.length = 0;
                    argTypes.push(...fixedTypes, {
                        kind: "Array",
                        elem: directFn.restElemType,
                    });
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
            const expectedFnType = {
                kind: "Fn",
                params: argTypes,
                ret: retType,
            };
            const resolvedCallee = resolve(calleeType);
            if (resolvedCallee.kind === "Concrete") {
                const label =
                    expr.callee.type === "Identifier"
                        ? `'${expr.callee.name}'`
                        : `Value of type '${resolvedCallee.name}'`;
                throw new SemanticError(
                    `${label} is not a function`,
                    expr.line,
                    expr.col,
                );
            }

            if (resolvedCallee.kind === "Fn") {
                if (resolvedCallee.params.length !== argTypes.length) {
                    throw new SemanticError(
                        `Function arity mismatch: expected ${resolvedCallee.params.length} parameter(s), got ${argTypes.length}`,
                        expr.line,
                        expr.col,
                    );
                }
                for (let i = 0; i < argTypes.length; i++) {
                    checkAssignable(
                        resolvedCallee.params[i],
                        argTypes[i],
                        expr.args[i] ?? expr,
                    );
                }
                unify(resolvedCallee.ret, retType, expr);
            } else {
                unify(calleeType, expectedFnType, expr);
            }
            expr.isIndirectCall = true;
            expr.defaultArgNodes = defaultArgNodes;
            return ctx.setNodeType(expr, retType);
        }

        case "MemberExpr": {
            const builtinMember = tryAnalyzeBuiltinMember(ctx, expr, scope);
            if (builtinMember !== null) return builtinMember;

            const objType =
                ctx.cachedMemberObj && ctx.cachedMemberObj.node === expr.object
                    ? (() => {
                          const t = ctx.cachedMemberObj.type;
                          ctx.cachedMemberObj = null;
                          return t;
                      })()
                    : analyzeExpression(expr.object, scope);
            const resolvedObj = resolve(objType);

            if (isNullishType(resolvedObj) || resolvedObj.kind === "Nullable") {
                throw new SemanticError(
                    `Cannot read property '${expr.property}' of '${formatType(resolvedObj)}'`,
                    expr.line,
                    expr.col,
                );
            }

            if (resolvedObj.kind === "Opaque") {
                const opaqueProp = builtinRegistry.tryAnalyzeMember(
                    ctx,
                    expr,
                    resolvedObj,
                );
                if (opaqueProp !== null) return opaqueProp;
                throw new SemanticError(
                    `Property '${expr.property}' does not exist on '${formatType(resolvedObj)}'`,
                    expr.line,
                    expr.col,
                );
            }

            if (
                expr.property === "size" &&
                (resolvedObj.kind === "Map" || resolvedObj.kind === "Set")
            ) {
                expr.isCollectionSize = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.REGEXP
            ) {
                const prop = expr.property;
                if (prop === "source" || prop === "flags") {
                    expr.regExpProp = prop;
                    return ctx.setNodeType(expr, T_STRING);
                }
                if (
                    prop === "global" ||
                    prop === "ignoreCase" ||
                    prop === "multiline" ||
                    prop === "dotAll" ||
                    prop === "unicode" ||
                    prop === "sticky" ||
                    prop === "hasIndices"
                ) {
                    expr.regExpProp = prop;
                    return ctx.setNodeType(expr, T_BOOLEAN);
                }
                if (prop === "lastIndex") {
                    expr.regExpProp = "lastIndex";
                    return ctx.setNodeType(expr, T_NUMBER);
                }
            }

            if (
                expr.property === "length" &&
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.BUFFER
            ) {
                expr.isBufferLength = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (
                expr.property === "length" &&
                resolvedObj.kind === "Concrete" &&
                resolvedObj.name === PrimitiveType.STRING
            ) {
                expr.isStringLength = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (resolvedObj.kind === "Class") {
                ctx.assertPrivateAccess(
                    resolvedObj.classInfo,
                    expr.property,
                    expr,
                );
                const getter = lookupClassGetter(
                    resolvedObj.classInfo,
                    expr.property,
                );
                if (getter) {
                    expr.getterMethodInfo = getter;
                    return ctx.setNodeType(expr, getter.rawReturnType);
                }
                let fieldType = lookupClassField(
                    resolvedObj.classInfo,
                    expr.property,
                );
                if (fieldType === null) {
                    const mInfo = lookupClassMethod(
                        resolvedObj.classInfo,
                        expr.property,
                    );
                    if (mInfo) {
                        expr.boundMethodInfo = mInfo;
                        return ctx.setNodeType(expr, {
                            kind: "Fn",
                            params: mInfo.rawParamTypes.slice(1),
                            ret: mInfo.rawReturnType,
                        });
                    }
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
                expr.isObjectField = true;
                return ctx.setNodeType(expr, fieldType);
            }

            if (expr.property === "length" && resolvedObj.kind === "Array") {
                expr.isArrayLength = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (expr.property === "length" && resolvedObj.kind === "Tuple") {
                expr.isTupleLength = true;
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (expr.property === "length" && resolvedObj.kind === "TypeVar") {
                constraints.push({
                    kind: "HasLength",
                    type: objType,
                    expr,
                    node: expr,
                });
                return ctx.setNodeType(expr, T_NUMBER);
            }

            if (
                resolvedObj.kind === "Object" &&
                resolvedObj.getterKeys?.has(expr.property)
            ) {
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
                throw new SemanticError(
                    `Variable '${expr.name}' is not declared`,
                    expr.line,
                    expr.col,
                );
            }
            ctx.captureVariable(sym);
            if (sym.kind === "const") {
                throw new SemanticError(
                    `Cannot mutate constant variable '${expr.name}'`,
                    expr.line,
                    expr.col,
                );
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
                    st.optional &&
                    (resolvedCur.kind === "Nullable" ||
                        isNullishType(resolvedCur));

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

                const recvSym = ctx.createSymbol(
                    "__opt_recv",
                    "const",
                    stepInputType,
                    scope,
                );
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
            if (
                resolvedFinal.kind === "Concrete" &&
                resolvedFinal.name === PrimitiveType.VOID
            ) {
                return ctx.setNodeType(expr, {
                    kind: "Nullable",
                    inner: T_VOID,
                });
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
                if (
                    rAlt.kind === "Concrete" &&
                    rAlt.name === PrimitiveType.UNDEFINED
                ) {
                    expr.alwaysConsequent = true;
                    return ctx.setNodeType(expr, consType);
                }
                if (
                    rAlt.kind === "Concrete" &&
                    rAlt.name === PrimitiveType.NULL
                ) {
                    expr.alwaysAlternate = true;
                    return ctx.setNodeType(expr, altType);
                }
                if (rAlt.kind === "Nullable") {
                    unify(rAlt.inner, consType, expr);
                    return ctx.setNodeType(expr, altType);
                }
            }
            const rc = resolve(consType);
            const ra = resolve(altType);
            if (rc.kind === "Nullable" && isNullishType(ra)) {
                return ctx.setNodeType(expr, rc);
            }
            if (ra.kind === "Nullable" && isNullishType(rc)) {
                return ctx.setNodeType(expr, ra);
            }
            if (
                rc.kind === "Nullable" &&
                ra.kind !== "Nullable" &&
                ra.kind !== "TypeVar"
            ) {
                unify(rc.inner, ra, expr);
                return ctx.setNodeType(expr, rc);
            }
            if (
                ra.kind === "Nullable" &&
                rc.kind !== "Nullable" &&
                rc.kind !== "TypeVar"
            ) {
                unify(ra.inner, rc, expr);
                return ctx.setNodeType(expr, ra);
            }
            if (
                isNullishType(rc) &&
                !isNullishType(ra) &&
                ra.kind !== "TypeVar"
            ) {
                return ctx.setNodeType(expr, { kind: "Nullable", inner: ra });
            }
            if (
                isNullishType(ra) &&
                !isNullishType(rc) &&
                rc.kind !== "TypeVar"
            ) {
                return ctx.setNodeType(expr, { kind: "Nullable", inner: rc });
            }
            if (
                rc.kind === "Class" &&
                ra.kind === "Class" &&
                rc.classInfo !== ra.classInfo
            ) {
                const common = findCommonSuperclass(
                    rc.classInfo,
                    ra.classInfo,
                );
                if (common !== null) {
                    return ctx.setNodeType(expr, common.instanceType);
                }
            }
            unify(consType, altType, expr);
            return ctx.setNodeType(expr, consType);
        }

        default:
            throw new SemanticError(
                `Unsupported expression type '${expr.type}'`,
                expr.line,
                expr.col,
            );
    }
}
