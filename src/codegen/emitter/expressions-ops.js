import { PrimitiveType } from "../../analyzer.js";
import {
    alignOf,
    formatDouble,
    getStructLayout,
    isArrayType,
    isClassType,
    isMapType,
    isNullableType,
    isNullishType,
    isObjectType,
    isOpaqueType,
    isPromiseType,
    isSetType,
    sizeOf,
    toLlvmType,
    typeofName,
    zeroValueOf,
} from "../layout.js";
import { emitCallExpr } from "../calls.js";

export function emitOperatorExpr(ctx, expr) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        emitAllocaI64,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        canEmitExprAsI64,
        tryEmitExprAsI64,
        i32Symbols,
        i64Symbols,
        isInt64Fn,
        emitExpression,
        fnCtx,
        values,
    } = ctx;
    const { emitCoerceValue, emitExtractTag, emitToString, emitBitwiseBinary } =
        values;

    switch (expr.type) {
        case "DestructureAssignExpr": {
            const rhsVal = emitExpression(expr.value);
            const tmpSym = expr.tmpSym;
            const tmpPtr = emitAlloca(tmpSym.uniqueName, tmpSym.type);
            emit(
                `store ${toLlvmType(tmpSym.type)} ${rhsVal}, ptr ${tmpPtr}, align ${alignOf(tmpSym.type)}`,
            );

            for (const st of expr.steps) {
                if (st.type === "DestrTempBind") {
                    const subVal = emitExpression(st.init);
                    const subPtr = emitAlloca(st.sym.uniqueName, st.sym.type);
                    emit(
                        `store ${toLlvmType(st.sym.type)} ${subVal}, ptr ${subPtr}, align ${alignOf(st.sym.type)}`,
                    );
                } else {
                    emitExpression(st);
                }
            }
            return rhsVal;
        }

        case "AssignExpr": {
            const sym = expr.symbol;
            const llvmType = toLlvmType(sym.type);
            const align = alignOf(sym.type);
            const op = expr.operator ?? "=";

            if (i64Symbols.has(sym)) {
                const ptr = emitSymPtr(sym);
                let res64;
                if (op === "=") {
                    res64 = tryEmitExprAsI64(expr.value, true);
                } else {
                    const cur = freshTemp("v64");
                    const rhs = tryEmitExprAsI64(expr.value, true);
                    res64 = freshTemp("n64");
                    emit(`${cur} = load i64, ptr ${ptr}, align 8`);
                    if (op === "+=") emit(`${res64} = add i64 ${cur}, ${rhs}`);
                    else if (op === "-=")
                        emit(`${res64} = sub i64 ${cur}, ${rhs}`);
                    else if (op === "*=")
                        emit(`${res64} = mul i64 ${cur}, ${rhs}`);
                }
                emit(`store i64 ${res64}, ptr ${ptr}, align 8`);
                const asD = freshTemp();
                emit(`${asD} = sitofp i64 ${res64} to double`);
                return asD;
            }

            if (i32Symbols.has(sym)) {
                const ptr = emitSymPtr(sym);
                let res32;
                if (op === "=") {
                    res32 = values.emitExprAsInt32(expr.value);
                } else {
                    const cur = freshTemp("v32");
                    emit(`${cur} = load i32, ptr ${ptr}, align 4`);
                    const rhs = values.emitExprAsInt32(expr.value);
                    res32 = values.emitBitwiseBinaryI32(
                        op.slice(0, -1),
                        cur,
                        rhs,
                    );
                }
                emit(`store i32 ${res32}, ptr ${ptr}, align 4`);
                const asD = freshTemp();
                emit(`${asD} = sitofp i32 ${res32} to double`);
                return asD;
            }

            if (op === "=") {
                const rawVal = emitExpression(expr.value);
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    sym.type,
                );
                const ptr = emitSymPtr(sym);
                emit(`store ${llvmType} ${val}, ptr ${ptr}, align ${align}`);
                return val;
            }

            if (op === "??=") {
                const ptr = emitSymPtr(sym);
                const cur = freshTemp();
                emit(`${cur} = load ${llvmType}, ptr ${ptr}, align ${align}`);
                if (!isNullableType(sym.type)) {
                    if (isNullishType(sym.type)) {
                        const rhs = emitExpression(expr.value);
                        emit(
                            `store ${llvmType} ${rhs}, ptr ${ptr}, align ${align}`,
                        );
                        return rhs;
                    }
                    return cur;
                }
                const tag = emitExtractTag(cur, sym.type);
                const isPresent = freshTemp("isp");
                const setLabel = freshLabel("ncassign_set");
                const keepLabel = freshLabel("ncassign_keep");
                emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                emit(
                    `br i1 ${isPresent}, label %${keepLabel}, label %${setLabel}`,
                );

                emitLabel(setLabel);
                const rhsRaw = emitExpression(expr.value);
                const rhsVal = emitCoerceValue(
                    rhsRaw,
                    expr.value.inferredType,
                    sym.type,
                );
                emit(`store ${llvmType} ${rhsVal}, ptr ${ptr}, align ${align}`);
                emit(`br label %${keepLabel}`);

                emitLabel(keepLabel);
                const res = freshTemp("ncassign_res");
                emit(`${res} = load ${llvmType}, ptr ${ptr}, align ${align}`);
                return res;
            }

            const ptr = emitSymPtr(sym);
            const cur = freshTemp();
            emit(`${cur} = load ${llvmType}, ptr ${ptr}, align ${align}`);

            if (op === "&&=" || op === "||=") {
                const rhsLabel = freshLabel("la_rhs");
                const doneLabel = freshLabel("la_done");
                const resPtr = emitAlloca(
                    freshName("la_res"),
                    PrimitiveType.BOOLEAN,
                );
                emit(`store i1 ${cur}, ptr ${resPtr}, align 1`);
                if (op === "&&=")
                    emit(
                        `br i1 ${cur}, label %${rhsLabel}, label %${doneLabel}`,
                    );
                else
                    emit(
                        `br i1 ${cur}, label %${doneLabel}, label %${rhsLabel}`,
                    );

                emitLabel(rhsLabel);
                const rhsVal = emitExpression(expr.value);
                emit(`store i1 ${rhsVal}, ptr ${ptr}, align 1`);
                emit(`store i1 ${rhsVal}, ptr ${resPtr}, align 1`);
                emit(`br label %${doneLabel}`);

                emitLabel(doneLabel);
                const out = freshTemp("la_out");
                emit(`${out} = load i1, ptr ${resPtr}, align 1`);
                return out;
            }

            const rhs = emitExpression(expr.value);

            if (
                op === "&=" ||
                op === "|=" ||
                op === "^=" ||
                op === "<<=" ||
                op === ">>=" ||
                op === ">>>="
            ) {
                const bitVal = emitBitwiseBinary(op.slice(0, -1), cur, rhs);
                emit(`store double ${bitVal}, ptr ${ptr}, align 8`);
                return bitVal;
            }

            const next = freshTemp();
            if (op === "+=" && sym.type === PrimitiveType.STRING)
                emit(
                    `${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`,
                );
            else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
            else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
            else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
            else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
            else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
            else if (op === "**=")
                emit(
                    `${next} = call double @js_pow(double ${cur}, double ${rhs})`,
                );

            emit(`store ${llvmType} ${next}, ptr ${ptr}, align ${align}`);
            return next;
        }

        case "AwaitExpr": {
            const val = emitExpression(expr.argument);
            if (!expr.awaitsPromise) return val;
            const vptr = freshTemp("aw_ptr");
            emit(`${vptr} = call ptr @js_promise_await(ptr ${val})`);
            if (expr.inferredType === PrimitiveType.VOID) return null;
            const tmp = freshTemp("aw_val");
            emit(
                `${tmp} = load ${toLlvmType(expr.inferredType)}, ptr ${vptr}, align ${alignOf(expr.inferredType)}`,
            );
            return tmp;
        }

        case "UnaryExpr": {
            if (expr.operator === "typeof") {
                if (expr.typeofConst) return internString(expr.typeofConst);
                if (expr.typeofUndeclared) return internString("undefined");
                const argVal = emitExpression(expr.argument);
                const argType = expr.argument.inferredType;
                if (isNullableType(argType)) {
                    const tag = emitExtractTag(argVal, argType);
                    const isUndef = freshTemp("tu");
                    const isNull = freshTemp("tn");
                    const s1 = freshTemp("ts1");
                    const s2 = freshTemp("ts2");
                    emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
                    emit(`${isNull} = icmp eq i8 ${tag}, 0`);
                    const innerStr =
                        argType.inner === PrimitiveType.VOID
                            ? "undefined"
                            : typeofName(argType.inner);
                    emit(
                        `${s1} = select i1 ${isNull}, ptr ${internString("object")}, ptr ${internString(innerStr)}`,
                    );
                    emit(
                        `${s2} = select i1 ${isUndef}, ptr ${internString("undefined")}, ptr ${s1}`,
                    );
                    return s2;
                }
                return internString(typeofName(argType));
            }
            if (expr.operator === "void") {
                emitExpression(expr.argument);
                return "2";
            }
            if (expr.operator === "~") {
                if (expr.argument.inferredType === PrimitiveType.BIGINT) {
                    const arg = emitExpression(expr.argument);
                    const tmp = freshTemp("binot");
                    emit(`${tmp} = call ptr @js_bigint_not(ptr ${arg})`);
                    return tmp;
                }
                const i32Val = values.emitExprAsInt32(expr.argument);
                const notVal = freshTemp();
                const f64Val = freshTemp();
                emit(`${notVal} = xor i32 ${i32Val}, -1`);
                emit(`${f64Val} = sitofp i32 ${notVal} to double`);
                return f64Val;
            }
            const arg = emitExpression(expr.argument);
            if (expr.operator === "+") return arg;
            if (expr.operator === "-") {
                if (expr.argument.inferredType === PrimitiveType.BIGINT) {
                    const tmp = freshTemp("bineg");
                    emit(`${tmp} = call ptr @js_bigint_neg(ptr ${arg})`);
                    return tmp;
                }
                const tmp = freshTemp();
                emit(`${tmp} = fneg double ${arg}`);
                return tmp;
            }
            if (expr.operator === "!") {
                if (expr.isNotNewTarget) {
                    return expr.argument.isNewTargetClass ? "false" : "true";
                }
                const tmp = freshTemp();
                emit(`${tmp} = xor i1 ${arg}, true`);
                return tmp;
            }
            throw new Error(
                `Unsupported unary operator in codegen: ${expr.operator}`,
            );
        }

        case "BinaryExpr": {
            const op = expr.operator;

            if (op === "&&") {
                const resPtr = emitAlloca(
                    freshName("and_res"),
                    PrimitiveType.BOOLEAN,
                );
                const rhsLabel = freshLabel("and_rhs");
                const endLabel = freshLabel("and_end");

                const lhs = emitExpression(expr.left);
                emit(`store i1 false, ptr ${resPtr}, align 1`);
                emit(`br i1 ${lhs}, label %${rhsLabel}, label %${endLabel}`);

                emitLabel(rhsLabel);
                const rhs = emitExpression(expr.right);
                emit(`store i1 ${rhs}, ptr ${resPtr}, align 1`);
                emit(`br label %${endLabel}`);

                emitLabel(endLabel);
                const tmp = freshTemp();
                emit(`${tmp} = load i1, ptr ${resPtr}, align 1`);
                return tmp;
            }

            if (op === "||") {
                const resPtr = emitAlloca(
                    freshName("or_res"),
                    PrimitiveType.BOOLEAN,
                );
                const rhsLabel = freshLabel("or_rhs");
                const endLabel = freshLabel("or_end");

                const lhs = emitExpression(expr.left);
                emit(`store i1 true, ptr ${resPtr}, align 1`);
                emit(`br i1 ${lhs}, label %${endLabel}, label %${rhsLabel}`);

                emitLabel(rhsLabel);
                const rhs = emitExpression(expr.right);
                emit(`store i1 ${rhs}, ptr ${resPtr}, align 1`);
                emit(`br label %${endLabel}`);

                emitLabel(endLabel);
                const tmp = freshTemp();
                emit(`${tmp} = load i1, ptr ${resPtr}, align 1`);
                return tmp;
            }

            if (op === "??") {
                const lt = expr.left.inferredType;
                if (isNullishType(lt)) {
                    emitExpression(expr.left);
                    return emitExpression(expr.right);
                }
                if (!isNullableType(lt)) {
                    return emitExpression(expr.left);
                }
                const lhsVal = emitExpression(expr.left);
                const resType = expr.inferredType;
                const resPtr = emitAlloca(freshName("nc_res"), resType);
                const llvmRes = toLlvmType(resType);
                const alignRes = alignOf(resType);
                const tag = emitExtractTag(lhsVal, lt);
                const isPresent = freshTemp("ncp");
                const someLabel = freshLabel("nc_some");
                const fallbackLabel = freshLabel("nc_fallback");
                const endLabel = freshLabel("nc_end");

                emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                emit(
                    `br i1 ${isPresent}, label %${someLabel}, label %${fallbackLabel}`,
                );

                emitLabel(someLabel);
                const innerVal = freshTemp("ncv");
                emit(
                    `${innerVal} = extractvalue ${toLlvmType(lt)} ${lhsVal}, 1`,
                );
                emit(
                    `store ${llvmRes} ${innerVal}, ptr ${resPtr}, align ${alignRes}`,
                );
                emit(`br label %${endLabel}`);

                emitLabel(fallbackLabel);
                const rhsVal = emitExpression(expr.right);
                emit(
                    `store ${llvmRes} ${rhsVal}, ptr ${resPtr}, align ${alignRes}`,
                );
                emit(`br label %${endLabel}`);

                emitLabel(endLabel);
                const out = freshTemp("nc_out");
                emit(
                    `${out} = load ${llvmRes}, ptr ${resPtr}, align ${alignRes}`,
                );
                return out;
            }

            if (op === "in") {
                if (expr.inConst !== undefined) {
                    emitExpression(expr.left);
                    emitExpression(expr.right);
                    return expr.inConst ? "true" : "false";
                }
                if (expr.inArrayLenCheck) {
                    const idxD = emitExpression(expr.left);
                    const arrPtr = emitExpression(expr.right);
                    const lenD = freshTemp("in_len");
                    const ge0 = freshTemp("in_ge");
                    const ltL = freshTemp("in_lt");
                    const res = freshTemp("in_res");
                    emit(`${lenD} = call double @js_array_length(ptr ${arrPtr})`);
                    emit(`${ge0} = fcmp oge double ${idxD}, 0.0`);
                    emit(`${ltL} = fcmp olt double ${idxD}, ${lenD}`);
                    emit(`${res} = and i1 ${ge0}, ${ltL}`);
                    return res;
                }
                if (expr.inTupleLen !== undefined) {
                    const idxD = emitExpression(expr.left);
                    emitExpression(expr.right);
                    const ge0 = freshTemp("in_ge");
                    const ltL = freshTemp("in_lt");
                    const res = freshTemp("in_res");
                    emit(`${ge0} = fcmp oge double ${idxD}, 0.0`);
                    emit(`${ltL} = fcmp olt double ${idxD}, ${expr.inTupleLen}.0`);
                    emit(`${res} = and i1 ${ge0}, ${ltL}`);
                    return res;
                }
                if (expr.inRuntimeKeys) {
                    const keyStr = emitExpression(expr.left);
                    emitExpression(expr.right);
                    if (expr.inRuntimeKeys.length === 0) return "false";
                    let acc = "false";
                    for (const k of expr.inRuntimeKeys) {
                        const eq = freshTemp("in_eq");
                        emit(
                            `${eq} = call i1 @js_string_eq(ptr ${keyStr}, ptr ${internString(k)})`,
                        );
                        if (acc === "false") {
                            acc = eq;
                        } else {
                            const next = freshTemp("in_or");
                            emit(`${next} = or i1 ${acc}, ${eq}`);
                            acc = next;
                        }
                    }
                    return acc;
                }
                return "false";
            }

            if (op === "instanceof") {
                const lhsVal = emitExpression(expr.left);
                const lhsType = expr.left.inferredType;

                const emitInnerCheck = (val, innerType) => {
                    if (expr.instanceofConst !== undefined) {
                        return expr.instanceofConst ? "true" : "false";
                    }
                    if (expr.instanceofClassIds) {
                        const vt = freshTemp("vt");
                        const cid = freshTemp("cid");
                        emit(`${vt} = load ptr, ptr ${val}, align 8`);
                        emit(`${cid} = load i64, ptr ${vt}, align 8`);
                        const ids = expr.instanceofClassIds;
                        let acc = freshTemp("iof");
                        emit(`${acc} = icmp eq i64 ${cid}, ${ids[0]}`);
                        for (let i = 1; i < ids.length; i++) {
                            const eq = freshTemp("iof");
                            const next = freshTemp("iof");
                            emit(`${eq} = icmp eq i64 ${cid}, ${ids[i]}`);
                            emit(`${next} = or i1 ${acc}, ${eq}`);
                            acc = next;
                        }
                        return acc;
                    }
                    if (expr.instanceofErrorKind) {
                        const layout = getStructLayout(innerType);
                        const nameInfo = layout.fieldMap.get("name");
                        const namePtr = freshTemp("enp");
                        const nameStr = freshTemp("ens");
                        const res = freshTemp("eiof");
                        emit(
                            `${namePtr} = getelementptr inbounds i8, ptr ${val}, i64 ${nameInfo.offset}`,
                        );
                        emit(`${nameStr} = load ptr, ptr ${namePtr}, align 8`);
                        if (expr.instanceofErrorKind === "any") {
                            emit(
                                `${res} = call i1 @js_string_ends_with(ptr ${nameStr}, ptr ${internString("Error")})`,
                            );
                        } else {
                            emit(
                                `${res} = call i1 @js_string_eq(ptr ${nameStr}, ptr ${internString(expr.instanceofErrorKind)})`,
                            );
                        }
                        return res;
                    }
                    return "false";
                };

                if (expr.instanceofNullable && isNullableType(lhsType)) {
                    if (expr.instanceofConst === false) {
                        return "false";
                    }
                    const tag = emitExtractTag(lhsVal, lhsType);
                    const isPresent = freshTemp("iof_p");
                    const resPtr = emitAlloca(
                        freshName("iof_res"),
                        PrimitiveType.BOOLEAN,
                    );
                    const someLabel = freshLabel("iof_some");
                    const doneLabel = freshLabel("iof_done");
                    emit(`store i1 false, ptr ${resPtr}, align 1`);
                    emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                    emit(
                        `br i1 ${isPresent}, label %${someLabel}, label %${doneLabel}`,
                    );

                    emitLabel(someLabel);
                    const iv = freshTemp("iof_iv");
                    emit(
                        `${iv} = extractvalue ${toLlvmType(lhsType)} ${lhsVal}, 1`,
                    );
                    const innerRes = emitInnerCheck(iv, lhsType.inner);
                    emit(`store i1 ${innerRes}, ptr ${resPtr}, align 1`);
                    emit(`br label %${doneLabel}`);

                    emitLabel(doneLabel);
                    const out = freshTemp("iof_out");
                    emit(`${out} = load i1, ptr ${resPtr}, align 1`);
                    return out;
                }

                return emitInnerCheck(lhsVal, lhsType);
            }

            if (
                !expr.isNullishEq &&
                expr.left.inferredType === PrimitiveType.BIGINT &&
                expr.right.inferredType === PrimitiveType.BIGINT
            ) {
                const lhsBi = emitExpression(expr.left);
                const rhsBi = emitExpression(expr.right);
                const biBin = {
                    "+": "js_bigint_add",
                    "-": "js_bigint_sub",
                    "*": "js_bigint_mul",
                    "/": "js_bigint_div",
                    "%": "js_bigint_mod",
                    "**": "js_bigint_pow",
                    "&": "js_bigint_and",
                    "|": "js_bigint_or",
                    "^": "js_bigint_xor",
                    "<<": "js_bigint_shl",
                    ">>": "js_bigint_shr",
                };
                if (biBin[op]) {
                    const tmp = freshTemp("bi");
                    emit(
                        `${tmp} = call ptr @${biBin[op]}(ptr ${lhsBi}, ptr ${rhsBi})`,
                    );
                    return tmp;
                }
                if (op === "==" || op === "===") {
                    const tmp = freshTemp("bieq");
                    emit(
                        `${tmp} = call i1 @js_bigint_eq(ptr ${lhsBi}, ptr ${rhsBi})`,
                    );
                    return tmp;
                }
                if (op === "!=" || op === "!==") {
                    const eq = freshTemp("bieq");
                    const ne = freshTemp("bine");
                    emit(
                        `${eq} = call i1 @js_bigint_eq(ptr ${lhsBi}, ptr ${rhsBi})`,
                    );
                    emit(`${ne} = xor i1 ${eq}, true`);
                    return ne;
                }
                if (op === "<" || op === "<=" || op === ">" || op === ">=") {
                    const c = freshTemp("bicmp");
                    const res = freshTemp("bicres");
                    emit(
                        `${c} = call i32 @js_bigint_cmp(ptr ${lhsBi}, ptr ${rhsBi})`,
                    );
                    const pred =
                        op === "<"
                            ? "slt"
                            : op === "<="
                              ? "sle"
                              : op === ">"
                                ? "sgt"
                                : "sge";
                    emit(`${res} = icmp ${pred} i32 ${c}, 0`);
                    return res;
                }
            }

            if (
                op === "&" ||
                op === "|" ||
                op === "^" ||
                op === "<<" ||
                op === ">>" ||
                op === ">>>"
            ) {
                const li = values.emitExprAsInt32(expr.left);
                const ri = values.emitExprAsInt32(expr.right);
                const resI32 = values.emitBitwiseBinaryI32(op, li, ri);
                const resF64 = freshTemp();
                if (op === ">>>")
                    emit(`${resF64} = uitofp i32 ${resI32} to double`);
                else emit(`${resF64} = sitofp i32 ${resI32} to double`);
                return resF64;
            }

            if (
                !expr.isNullishEq &&
                expr.left.inferredType === PrimitiveType.NUMBER &&
                expr.right.inferredType === PrimitiveType.NUMBER &&
                (op === "<" ||
                    op === "<=" ||
                    op === ">" ||
                    op === ">=" ||
                    op === "==" ||
                    op === "===" ||
                    op === "!=" ||
                    op === "!==") &&
                !(
                    expr.left.type === "NumberLiteral" &&
                    expr.right.type === "NumberLiteral"
                ) &&
                canEmitExprAsI64(expr.left, isInt64Fn) &&
                canEmitExprAsI64(expr.right, isInt64Fn)
            ) {
                const l64 = tryEmitExprAsI64(expr.left, isInt64Fn);
                const r64 = tryEmitExprAsI64(expr.right, isInt64Fn);
                const pred =
                    op === "<"
                        ? "slt"
                        : op === "<="
                          ? "sle"
                          : op === ">"
                            ? "sgt"
                            : op === ">="
                              ? "sge"
                              : op === "==" || op === "==="
                                ? "eq"
                                : "ne";
                const cmp = freshTemp();
                emit(`${cmp} = icmp ${pred} i64 ${l64}, ${r64}`);
                return cmp;
            }

            const lhs = emitExpression(expr.left);
            const rhs = emitExpression(expr.right);
            const operandType = expr.left.inferredType;

            if (expr.isNullishEq) {
                const lt = expr.left.inferredType;
                const rt = expr.right.inferredType;
                const ltag = emitExtractTag(lhs, lt);
                const rtag = emitExtractTag(rhs, rt);
                const isLoose = op === "==" || op === "!=";
                const isNeg = op === "!=" || op === "!==";

                let eqVal;
                if (isNullableType(lt) && isNullableType(rt)) {
                    const tagsEq = freshTemp("teq");
                    emit(`${tagsEq} = icmp eq i8 ${ltag}, ${rtag}`);
                    if (isLoose) {
                        const lNullish = freshTemp("ln");
                        const rNullish = freshTemp("rn");
                        const bothNullish = freshTemp("bn");
                        emit(`${lNullish} = icmp ne i8 ${ltag}, 1`);
                        emit(`${rNullish} = icmp ne i8 ${rtag}, 1`);
                        emit(
                            `${bothNullish} = and i1 ${lNullish}, ${rNullish}`,
                        );
                        eqVal = freshTemp("neq");
                        emit(`${eqVal} = or i1 ${tagsEq}, ${bothNullish}`);
                    } else {
                        eqVal = tagsEq;
                    }
                } else if (
                    isLoose &&
                    (isNullishType(lt) || isNullableType(lt)) &&
                    (isNullishType(rt) || isNullableType(rt))
                ) {
                    const lNullish = freshTemp("ln");
                    const rNullish = freshTemp("rn");
                    emit(`${lNullish} = icmp ne i8 ${ltag}, 1`);
                    emit(`${rNullish} = icmp ne i8 ${rtag}, 1`);
                    eqVal = freshTemp("neq");
                    emit(`${eqVal} = and i1 ${lNullish}, ${rNullish}`);
                } else {
                    eqVal = freshTemp("neq");
                    emit(`${eqVal} = icmp eq i8 ${ltag}, ${rtag}`);
                }

                if (isNeg) {
                    const neg = freshTemp("nne");
                    emit(`${neg} = xor i1 ${eqVal}, true`);
                    return neg;
                }
                return eqVal;
            }

            if (operandType === PrimitiveType.STRING) {
                if (op === "+") {
                    const tmp = freshTemp();
                    emit(
                        `${tmp} = call ptr @js_string_concat(ptr ${lhs}, ptr ${rhs})`,
                    );
                    return tmp;
                }
                if (op === "==" || op === "===") {
                    const tmp = freshTemp();
                    emit(
                        `${tmp} = call i1 @js_string_eq(ptr ${lhs}, ptr ${rhs})`,
                    );
                    return tmp;
                }
                if (op === "!=" || op === "!==") {
                    const eqTmp = freshTemp();
                    const tmp = freshTemp();
                    emit(
                        `${eqTmp} = call i1 @js_string_eq(ptr ${lhs}, ptr ${rhs})`,
                    );
                    emit(`${tmp} = xor i1 ${eqTmp}, true`);
                    return tmp;
                }
            }

            if (operandType === PrimitiveType.BOOLEAN) {
                const tmp = freshTemp();
                if (op === "==" || op === "===") {
                    emit(`${tmp} = icmp eq i1 ${lhs}, ${rhs}`);
                    return tmp;
                }
                if (op === "!=" || op === "!==") {
                    emit(`${tmp} = icmp ne i1 ${lhs}, ${rhs}`);
                    return tmp;
                }
            }

            if (
                isArrayType(operandType) ||
                isObjectType(operandType) ||
                isClassType(operandType) ||
                isMapType(operandType) ||
                isSetType(operandType) ||
                isPromiseType(operandType) ||
                isOpaqueType(operandType)
            ) {
                const tmp = freshTemp();
                if (op === "==" || op === "===") {
                    emit(`${tmp} = icmp eq ptr ${lhs}, ${rhs}`);
                    return tmp;
                }
                if (op === "!=" || op === "!==") {
                    emit(`${tmp} = icmp ne ptr ${lhs}, ${rhs}`);
                    return tmp;
                }
            }

            if (
                op === "&" ||
                op === "|" ||
                op === "^" ||
                op === "<<" ||
                op === ">>" ||
                op === ">>>"
            ) {
                return emitBitwiseBinary(op, lhs, rhs);
            }

            const tmp = freshTemp();
            switch (op) {
                case "+":
                    emit(`${tmp} = fadd double ${lhs}, ${rhs}`);
                    return tmp;
                case "-":
                    emit(`${tmp} = fsub double ${lhs}, ${rhs}`);
                    return tmp;
                case "*":
                    emit(`${tmp} = fmul double ${lhs}, ${rhs}`);
                    return tmp;
                case "/":
                    emit(`${tmp} = fdiv double ${lhs}, ${rhs}`);
                    return tmp;
                case "%": {
                    if (
                        expr.right.type === "NumberLiteral" &&
                        Number.isInteger(expr.right.value) &&
                        expr.right.value > 0 &&
                        expr.right.value <= 2147483647
                    ) {
                        const k = expr.right.value;
                        const bits = freshTemp("mbits");
                        const nonNeg = freshTemp("mnneg");
                        const leMax = freshTemp("mle");
                        const rangeOk = freshTemp("mrok");
                        const chkIntLabel = freshLabel("mod_chk");
                        const fastLabel = freshLabel("mod_fast");
                        const slowLabel = freshLabel("mod_slow");
                        const doneLabel = freshLabel("mod_done");

                        emit(`${bits} = bitcast double ${lhs} to i64`);
                        emit(`${nonNeg} = icmp sge i64 ${bits}, 0`);
                        emit(
                            `${leMax} = fcmp ole double ${lhs}, 4503599627370496.0`,
                        );
                        emit(`${rangeOk} = and i1 ${nonNeg}, ${leMax}`);
                        emit(
                            `br i1 ${rangeOk}, label %${chkIntLabel}, label %${slowLabel}`,
                        );

                        emitLabel(chkIntLabel);
                        const lhsI64 = freshTemp("mi64");
                        const backD = freshTemp("mbk");
                        const isInt = freshTemp("misint");
                        emit(`${lhsI64} = fptosi double ${lhs} to i64`);
                        emit(`${backD} = sitofp i64 ${lhsI64} to double`);
                        emit(`${isInt} = fcmp oeq double ${backD}, ${lhs}`);
                        emit(
                            `br i1 ${isInt}, label %${fastLabel}, label %${slowLabel}`,
                        );

                        emitLabel(fastLabel);
                        const remI64 = freshTemp("mrem");
                        const fastRes = freshTemp("mfd");
                        emit(`${remI64} = urem i64 ${lhsI64}, ${k}`);
                        emit(`${fastRes} = uitofp i64 ${remI64} to double`);
                        emit(`br label %${doneLabel}`);

                        emitLabel(slowLabel);
                        const slowRes = freshTemp("msd");
                        emit(`${slowRes} = frem double ${lhs}, ${rhs}`);
                        emit(`br label %${doneLabel}`);

                        emitLabel(doneLabel);
                        emit(
                            `${tmp} = phi double [ ${fastRes}, %${fastLabel} ], [ ${slowRes}, %${slowLabel} ]`,
                        );
                        return tmp;
                    }
                    emit(`${tmp} = frem double ${lhs}, ${rhs}`);
                    return tmp;
                }
                case "**": {
                    if (expr.right.type === "NumberLiteral") {
                        if (expr.right.value === 0) return "1.0";
                        if (expr.right.value === 1) return lhs;
                        if (expr.right.value === 2) {
                            emit(`${tmp} = fmul double ${lhs}, ${lhs}`);
                            return tmp;
                        }
                        if (expr.right.value === 3) {
                            const sq = freshTemp();
                            emit(`${sq} = fmul double ${lhs}, ${lhs}`);
                            emit(`${tmp} = fmul double ${sq}, ${lhs}`);
                            return tmp;
                        }
                    }
                    emit(
                        `${tmp} = call double @js_pow(double ${lhs}, double ${rhs})`,
                    );
                    return tmp;
                }
                case "<":
                    emit(`${tmp} = fcmp olt double ${lhs}, ${rhs}`);
                    return tmp;
                case "<=":
                    emit(`${tmp} = fcmp ole double ${lhs}, ${rhs}`);
                    return tmp;
                case ">":
                    emit(`${tmp} = fcmp ogt double ${lhs}, ${rhs}`);
                    return tmp;
                case ">=":
                    emit(`${tmp} = fcmp oge double ${lhs}, ${rhs}`);
                    return tmp;
                case "==":
                case "===":
                    emit(`${tmp} = fcmp oeq double ${lhs}, ${rhs}`);
                    return tmp;
                case "!=":
                case "!==":
                    emit(`${tmp} = fcmp one double ${lhs}, ${rhs}`);
                    return tmp;
                default:
                    throw new Error(
                        `Unsupported binary operator in codegen: ${op}`,
                    );
            }
        }

        case "CallExpr":
            return emitCallExpr(fnCtx, expr);

        case "UpdateExpr": {
            const ptr = emitSymPtr(expr.symbol);
            if (i64Symbols.has(expr.symbol)) {
                const oldVal = freshTemp();
                const newVal = freshTemp();
                const asD = freshTemp();
                emit(`${oldVal} = load i64, ptr ${ptr}, align 8`);
                if (expr.operator === "++")
                    emit(`${newVal} = add i64 ${oldVal}, 1`);
                else emit(`${newVal} = sub i64 ${oldVal}, 1`);
                emit(`store i64 ${newVal}, ptr ${ptr}, align 8`);
                emit(
                    `${asD} = sitofp i64 ${expr.prefix ? newVal : oldVal} to double`,
                );
                return asD;
            }
            const oldVal = freshTemp();
            const newVal = freshTemp();
            emit(`${oldVal} = load double, ptr ${ptr}, align 8`);
            if (expr.operator === "++")
                emit(`${newVal} = fadd double ${oldVal}, 1.0`);
            else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
            emit(`store double ${newVal}, ptr ${ptr}, align 8`);
            return expr.prefix ? newVal : oldVal;
        }

        case "OptionalChainExpr": {
            if (expr.alwaysUndefined) {
                return "2";
            }
            const ops = expr.ops ?? [];
            const resType = expr.inferredType;
            const isVoidRes = resType === PrimitiveType.VOID;
            const needsResultSlot = expr.mayShortCircuit;
            const resPtr = needsResultSlot
                ? emitAlloca(freshName("opt_res"), resType)
                : null;
            const nullLabel = needsResultSlot ? freshLabel("opt_short") : null;
            const doneLabel = needsResultSlot ? freshLabel("opt_done") : null;

            let curVal = emitExpression(expr.base);
            let curType = expr.base.inferredType;

            for (const op of ops) {
                const sym = op.recvSym;
                const symPtr = emitAlloca(sym.uniqueName, sym.type);

                if (op.checkNull && isNullableType(curType)) {
                    const tag = emitExtractTag(curVal, curType);
                    const isPresent = freshTemp("opt_ok");
                    const contLabel = freshLabel("opt_cont");
                    emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                    emit(
                        `br i1 ${isPresent}, label %${contLabel}, label %${nullLabel}`,
                    );
                    emitLabel(contLabel);
                    if (sym.type !== PrimitiveType.VOID) {
                        const innerVal = freshTemp("opt_iv");
                        emit(
                            `${innerVal} = extractvalue ${toLlvmType(curType)} ${curVal}, 1`,
                        );
                        emit(
                            `store ${toLlvmType(sym.type)} ${innerVal}, ptr ${symPtr}, align ${alignOf(sym.type)}`,
                        );
                    }
                } else if (sym.type !== PrimitiveType.VOID) {
                    emit(
                        `store ${toLlvmType(sym.type)} ${curVal}, ptr ${symPtr}, align ${alignOf(sym.type)}`,
                    );
                }

                curVal = emitExpression(op.stepExpr);
                curType = op.stepExpr.inferredType;
            }

            if (!needsResultSlot) {
                return isVoidRes ? null : curVal;
            }

            const coerced = emitCoerceValue(curVal, curType, resType);
            emit(
                `store ${toLlvmType(resType)} ${coerced}, ptr ${resPtr}, align ${alignOf(resType)}`,
            );
            emit(`br label %${doneLabel}`);

            emitLabel(nullLabel);
            const undefVal =
                resType === PrimitiveType.UNDEFINED
                    ? "2"
                    : isNullableType(resType)
                      ? emitCoerceValue("2", PrimitiveType.UNDEFINED, resType)
                      : zeroValueOf(resType);
            emit(
                `store ${toLlvmType(resType)} ${undefVal}, ptr ${resPtr}, align ${alignOf(resType)}`,
            );
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("opt_out");
            emit(
                `${out} = load ${toLlvmType(resType)}, ptr ${resPtr}, align ${alignOf(resType)}`,
            );
            return out;
        }

        case "TernaryExpr": {
            if (expr.alwaysConsequent) return emitExpression(expr.consequent);
            if (expr.alwaysAlternate) return emitExpression(expr.alternate);

            const isVoid = expr.inferredType === PrimitiveType.VOID;
            const resPtr = isVoid
                ? null
                : emitAlloca(freshName("tern_res"), expr.inferredType);
            const llvmType = isVoid ? null : toLlvmType(expr.inferredType);
            const align = isVoid ? 0 : alignOf(expr.inferredType);

            const thenLabel = freshLabel("tern_then");
            const elseLabel = freshLabel("tern_else");
            const endLabel = freshLabel("tern_end");

            const cond = emitExpression(expr.test);
            emit(`br i1 ${cond}, label %${thenLabel}, label %${elseLabel}`);

            emitLabel(thenLabel);
            const rawThen = emitExpression(expr.consequent);
            const thenVal = isVoid
                ? null
                : emitCoerceValue(
                      rawThen,
                      expr.consequent.inferredType,
                      expr.inferredType,
                  );
            if (!isVoid)
                emit(
                    `store ${llvmType} ${thenVal}, ptr ${resPtr}, align ${align}`,
                );
            emit(`br label %${endLabel}`);

            emitLabel(elseLabel);
            const rawElse = emitExpression(expr.alternate);
            const elseVal = isVoid
                ? null
                : emitCoerceValue(
                      rawElse,
                      expr.alternate.inferredType,
                      expr.inferredType,
                  );
            if (!isVoid)
                emit(
                    `store ${llvmType} ${elseVal}, ptr ${resPtr}, align ${align}`,
                );
            emit(`br label %${endLabel}`);

            emitLabel(endLabel);
            if (isVoid) return null;

            const tmp = freshTemp();
            emit(`${tmp} = load ${llvmType}, ptr ${resPtr}, align ${align}`);
            return tmp;
        }

        default:
            throw new Error(`Unsupported expression in codegen: ${expr.type}`);
    }
}
