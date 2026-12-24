import { PrimitiveType } from "../../analyzer.js";
import {
    alignOf,
    formatDouble,
    getClassLayout,
    getObjectLayout,
    getStructLayout,
    getTupleLayout,
    isClassType,
    isNullableType,
    isNullishType,
    isTupleType,
    mapKeyKind,
    sizeOf,
    toLlvmType,
    zeroValueOf,
} from "../layout.js";

import {
    emitBuiltinLegacyUrlNew,
    emitBuiltinUrlNew,
    emitBuiltinUrlPatNew,
    emitBuiltinUspNew,
} from "../calls/builtins-node-url.js";
import { emitBuiltinBlobNew } from "../calls/builtins-node-buffer.js";
import {
    emitBuiltinMimeTypeNew,
    emitBuiltinTextDecoderNew,
    emitBuiltinTextEncoderNew,
} from "../calls/builtins-node-util.js";

const UNHANDLED = Symbol("unhandled");

export function emitLiteralOrMemberExpr(ctx, expr) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        promises,
        ensureBoundMethodTrampoline,
        ensureMathMethodTrampoline,
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlineAlloc,
        emitInlinePushSlot,
        emitArrayElemPtrI64,
        emitArrayElemPtr,
        emitBuildClosureEnv,
        tryEmitExprAsI64,
        i32Symbols,
        i64Symbols,
        emitStatement,
        emitExpression,
        values,
    } = ctx;
    const { emitCoerceValue, emitToString, emitBitwiseBinary, emitExtractTag } =
        values;

    const emitNullishAssignSlot = (
        slotPtr,
        targetType,
        llvmType,
        align,
        cur,
        valueExpr,
    ) => {
        if (!isNullableType(targetType)) {
            if (isNullishType(targetType)) {
                const rhs = emitExpression(valueExpr);
                emit(
                    `store ${llvmType} ${rhs}, ptr ${slotPtr}, align ${align}`,
                );
                return rhs;
            }
            return cur;
        }
        const tag = emitExtractTag(cur, targetType);
        const isPresent = freshTemp("isp");
        const setLabel = freshLabel("ncassign_set");
        const keepLabel = freshLabel("ncassign_keep");
        emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
        emit(`br i1 ${isPresent}, label %${keepLabel}, label %${setLabel}`);

        emitLabel(setLabel);
        const rhsRaw = emitExpression(valueExpr);
        const rhsVal = emitCoerceValue(
            rhsRaw,
            valueExpr.inferredType,
            targetType,
        );
        emit(`store ${llvmType} ${rhsVal}, ptr ${slotPtr}, align ${align}`);
        emit(`br label %${keepLabel}`);

        emitLabel(keepLabel);
        const res = freshTemp("ncassign_res");
        emit(`${res} = load ${llvmType}, ptr ${slotPtr}, align ${align}`);
        return res;
    };

    switch (expr.type) {
        case "NumberLiteral":
            return formatDouble(expr.value);

        case "BigIntLiteral": {
            const strRef = internString(expr.value);
            const tmp = freshTemp("bi");
            emit(`${tmp} = call ptr @js_bigint_from_str(ptr ${strRef})`);
            return tmp;
        }

        case "RegExpLiteral": {
            const patRef = internString(expr.pattern);
            const flRef = internString(expr.flags);
            const tmp = freshTemp("re");
            emit(
                `${tmp} = call ptr @js_regexp_new(ptr ${patRef}, ptr ${flRef})`,
            );
            return tmp;
        }

        case "BooleanLiteral":
            return expr.value ? "true" : "false";

        case "NewTargetExpr":
            return expr.isNewTargetClass ? "null" : "2";

        case "NullLiteral":
            return "0";

        case "SequenceExpr": {
            let last = null;
            for (const sub of expr.expressions) {
                last = emitExpression(sub);
            }
            return last;
        }

        case "StringLiteral":
            return internString(expr.value);

        case "ArrayLiteral": {
            if (isTupleType(expr.inferredType)) {
                const layout = getTupleLayout(expr.inferredType);
                const tupPtr = emitInlineAlloc(layout.totalSize);
                for (let i = 0; i < expr.elements.length; i++) {
                    const elem = expr.elements[i];
                    const info = layout.fields[i];
                    const rawVal = emitExpression(elem);
                    const val = emitCoerceValue(
                        rawVal,
                        elem.inferredType,
                        info.type,
                    );
                    const fptr = freshTemp("tfptr");
                    emit(
                        `${fptr} = getelementptr inbounds i8, ptr ${tupPtr}, i64 ${info.offset}`,
                    );
                    emit(
                        `store ${info.llvmType} ${val}, ptr ${fptr}, align ${info.align}`,
                    );
                }
                return tupPtr;
            }
            const elemType = expr.inferredType.elem;
            const elemLlvm = toLlvmType(elemType);
            const elemAlign = alignOf(elemType);
            const initCap = Math.max(4, expr.elements.length);
            const arrPtr = freshTemp("arr");
            emit(
                `${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${initCap})`,
            );

            for (const elem of expr.elements) {
                if (elem === null) {
                    const slot = emitInlinePushSlot(arrPtr, elemType);
                    const holeVal = isNullableType(elemType)
                        ? `{ i8 2, ${toLlvmType(elemType.inner)} ${zeroValueOf(elemType.inner)} }`
                        : elemType === PrimitiveType.UNDEFINED
                          ? "2"
                          : zeroValueOf(elemType);
                    emit(
                        `store ${elemLlvm} ${holeVal}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                    );
                    continue;
                }
                if (elem.type === "SpreadElement") {
                    const srcArr = emitExpression(elem.argument);
                    const len = emitLoadArrayLen(srcArr);
                    const srcData = emitLoadArrayData(srcArr);
                    const idxPtr = emitAlloca(
                        freshName("sidx"),
                        PrimitiveType.STRING,
                    );
                    emit(`store i64 0, ptr ${idxPtr}, align 8`);

                    const condLabel = freshLabel("spread_cond");
                    const bodyLabel = freshLabel("spread_body");
                    const doneLabel = freshLabel("spread_done");

                    emit(`br label %${condLabel}`);
                    emitLabel(condLabel);
                    const curIdx = freshTemp("si");
                    const more = freshTemp("smore");
                    emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
                    emit(`${more} = icmp slt i64 ${curIdx}, ${len}`);
                    emit(
                        `br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`,
                    );

                    emitLabel(bodyLabel);
                    const srcSlot = emitUncheckedElemPtr(
                        srcData,
                        curIdx,
                        elemType,
                    );
                    const val = freshTemp("sval");
                    emit(
                        `${val} = load ${elemLlvm}, ptr ${srcSlot}, align ${elemAlign}, !tbaa !4`,
                    );
                    const dstSlot = emitInlinePushSlot(arrPtr, elemType);
                    emit(
                        `store ${elemLlvm} ${val}, ptr ${dstSlot}, align ${elemAlign}, !tbaa !4`,
                    );

                    const nextIdx = freshTemp("snext");
                    emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
                    emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                    emit(`br label %${condLabel}`);

                    emitLabel(doneLabel);
                    continue;
                }

                const rawVal = emitExpression(elem);
                const val = emitCoerceValue(
                    rawVal,
                    elem.inferredType,
                    elemType,
                );
                const slot = emitInlinePushSlot(arrPtr, elemType);
                emit(
                    `store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                );
            }
            return arrPtr;
        }

        case "IndexExpr": {
            if (expr.isBufferIndex) {
                const bufPtr = emitExpression(expr.object);
                const idxDouble = emitExpression(expr.index);
                const tmp = freshTemp("bbyte");
                emit(`${tmp} = call double @js_buffer_at(ptr ${bufPtr}, double ${idxDouble})`);
                return tmp;
            }
            if (expr.isStringIndex) {
                const strPtr = emitExpression(expr.object);
                const idxDouble = emitExpression(expr.index);
                const tmp = freshTemp("ch");
                emit(
                    `${tmp} = call ptr @js_string_at(ptr ${strPtr}, double ${idxDouble})`,
                );
                return tmp;
            }
            if (expr.tupleIndex !== undefined) {
                const tupPtr = emitExpression(expr.object);
                const layout = getTupleLayout(expr.object.inferredType);
                const info = layout.fields[expr.tupleIndex];
                const fptr = freshTemp("tfptr");
                const tmp = freshTemp("tfval");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${tupPtr}, i64 ${info.offset}`,
                );
                emit(
                    `${tmp} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
                return tmp;
            }
            const arrPtr = emitExpression(expr.object);
            const elemType = expr.inferredType;
            const idxI64 = tryEmitExprAsI64(expr.index, true);
            const elemPtr =
                idxI64 !== null
                    ? emitArrayElemPtrI64(arrPtr, idxI64, elemType)
                    : emitArrayElemPtr(
                          arrPtr,
                          emitExpression(expr.index),
                          elemType,
                      );
            const tmp = freshTemp();
            emit(
                `${tmp} = load ${toLlvmType(elemType)}, ptr ${elemPtr}, align ${alignOf(elemType)}, !tbaa !4`,
            );
            return tmp;
        }

        case "IndexAssignExpr": {
            if (expr.isBufferIndexAssign) {
                const bufPtr = emitExpression(expr.object);
                const idx = emitExpression(expr.index);
                const val = emitExpression(expr.value);
                emit(`call void @js_buffer_set(ptr ${bufPtr}, double ${idx}, double ${val})`);
                return val;
            }
            let elemPtr;
            if (expr.tupleIndex !== undefined) {
                const tupPtr = emitExpression(expr.object);
                const layout = getTupleLayout(expr.object.inferredType);
                const info = layout.fields[expr.tupleIndex];
                elemPtr = freshTemp("tfptr");
                emit(
                    `${elemPtr} = getelementptr inbounds i8, ptr ${tupPtr}, i64 ${info.offset}`,
                );
            } else {
                const arrPtr = emitExpression(expr.object);
                const idxI64 = tryEmitExprAsI64(expr.index, true);
                elemPtr =
                    idxI64 !== null
                        ? emitArrayElemPtrI64(arrPtr, idxI64, expr.inferredType)
                        : emitArrayElemPtr(
                              arrPtr,
                              emitExpression(expr.index),
                              expr.inferredType,
                          );
            }
            const elemType = expr.inferredType;
            const llvmType = toLlvmType(elemType);
            const align = alignOf(elemType);
            const op = expr.operator ?? "=";

            if (op === "=") {
                const rawVal = emitExpression(expr.value);
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    elemType,
                );
                emit(
                    `store ${llvmType} ${val}, ptr ${elemPtr}, align ${align}, !tbaa !4`,
                );
                return val;
            }

            const cur = freshTemp();
            emit(
                `${cur} = load ${llvmType}, ptr ${elemPtr}, align ${align}, !tbaa !4`,
            );

            if (op === "??=") {
                return emitNullishAssignSlot(
                    elemPtr,
                    elemType,
                    llvmType,
                    align,
                    cur,
                    expr.value,
                );
            }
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
                emit(`store i1 ${rhsVal}, ptr ${elemPtr}, align 1, !tbaa !4`);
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
                emit(
                    `store double ${bitVal}, ptr ${elemPtr}, align 8, !tbaa !4`,
                );
                return bitVal;
            }

            const next = freshTemp();
            if (op === "+=" && elemType === PrimitiveType.STRING)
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
            emit(
                `store ${llvmType} ${next}, ptr ${elemPtr}, align ${align}, !tbaa !4`,
            );
            return next;
        }

        case "IndexUpdateExpr": {
            let elemPtr;
            if (expr.tupleIndex !== undefined) {
                const tupPtr = emitExpression(expr.object);
                const layout = getTupleLayout(expr.object.inferredType);
                const info = layout.fields[expr.tupleIndex];
                elemPtr = freshTemp("tfptr");
                emit(
                    `${elemPtr} = getelementptr inbounds i8, ptr ${tupPtr}, i64 ${info.offset}`,
                );
            } else {
                const arrPtr = emitExpression(expr.object);
                const idxI64 = tryEmitExprAsI64(expr.index, true);
                elemPtr =
                    idxI64 !== null
                        ? emitArrayElemPtrI64(
                              arrPtr,
                              idxI64,
                              PrimitiveType.NUMBER,
                          )
                        : emitArrayElemPtr(
                              arrPtr,
                              emitExpression(expr.index),
                              PrimitiveType.NUMBER,
                          );
            }

            const oldVal = freshTemp();
            const newVal = freshTemp();
            emit(`${oldVal} = load double, ptr ${elemPtr}, align 8, !tbaa !4`);
            if (expr.operator === "++")
                emit(`${newVal} = fadd double ${oldVal}, 1.0`);
            else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
            emit(`store double ${newVal}, ptr ${elemPtr}, align 8, !tbaa !4`);
            return expr.prefix ? newVal : oldVal;
        }

        case "ObjectRestExpr": {
            const srcPtr = emitExpression(expr.object);
            const srcLayout = getObjectLayout(expr.object.inferredType);
            const dstLayout = getObjectLayout(expr.inferredType);
            const dstPtr = emitInlineAlloc(dstLayout.totalSize);
            for (const [key, dstInfo] of dstLayout.fieldMap.entries()) {
                const srcInfo = srcLayout.fieldMap.get(key);
                const sptr = freshTemp("or_sp");
                const sval = freshTemp("or_sv");
                const dptr = freshTemp("or_dp");
                emit(
                    `${sptr} = getelementptr inbounds i8, ptr ${srcPtr}, i64 ${srcInfo.offset}`,
                );
                emit(
                    `${sval} = load ${srcInfo.llvmType}, ptr ${sptr}, align ${srcInfo.align}`,
                );
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${dstPtr}, i64 ${dstInfo.offset}`,
                );
                emit(
                    `store ${dstInfo.llvmType} ${sval}, ptr ${dptr}, align ${dstInfo.align}`,
                );
            }
            return dstPtr;
        }

        case "ObjectLiteral": {
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);

            for (const prop of expr.properties) {
                if (prop.kind === "set") {
                    const rawVal = emitExpression(prop.value);
                    const sInfo = layout.setterMap.get(prop.key);
                    const fptr = freshTemp("sfptr");
                    emit(
                        `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${sInfo.offset}`,
                    );
                    emit(
                        `store ${sInfo.llvmType} ${rawVal}, ptr ${fptr}, align ${sInfo.align}`,
                    );
                    continue;
                }
                if (prop.spread) {
                    const srcPtr = emitExpression(prop.argument);
                    const srcLayout = getObjectLayout(
                        prop.argument.inferredType,
                    );
                    for (const [key, srcInfo] of srcLayout.fieldMap.entries()) {
                        const dstInfo = layout.fieldMap.get(key);
                        const sptr = freshTemp("sfptr");
                        const rawSval = freshTemp("sfval");
                        const dptr = freshTemp("dfptr");
                        emit(
                            `${sptr} = getelementptr inbounds i8, ptr ${srcPtr}, i64 ${srcInfo.offset}`,
                        );
                        emit(
                            `${rawSval} = load ${srcInfo.llvmType}, ptr ${sptr}, align ${srcInfo.align}`,
                        );
                        const sval = emitCoerceValue(
                            rawSval,
                            srcInfo.type,
                            dstInfo.type,
                        );
                        emit(
                            `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${dstInfo.offset}`,
                        );
                        emit(
                            `store ${dstInfo.llvmType} ${sval}, ptr ${dptr}, align ${dstInfo.align}`,
                        );
                    }
                    continue;
                }
                const rawVal = emitExpression(prop.value);
                const info = layout.fieldMap.get(prop.key);
                const val = emitCoerceValue(
                    rawVal,
                    prop.value.inferredType,
                    info.type,
                );
                const fptr = freshTemp("fptr");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(
                    `store ${info.llvmType} ${val}, ptr ${fptr}, align ${info.align}`,
                );
            }
            return objPtr;
        }

        case "MemberExpr": {
            if (expr.boundStaticMethodInfo) {
                return `{ ptr @${expr.boundStaticMethodInfo.llvmName}, ptr null }`;
            }
            if (expr.boundMethodInfo) {
                const recvVal = emitExpression(expr.object);
                const tramp = ensureBoundMethodTrampoline(expr.boundMethodInfo);
                const cls1 = freshTemp("bm");
                const cls2 = freshTemp("bm");
                emit(
                    `${cls1} = insertvalue { ptr, ptr } poison, ptr ${tramp}, 0`,
                );
                emit(
                    `${cls2} = insertvalue { ptr, ptr } ${cls1}, ptr ${recvVal}, 1`,
                );
                return cls2;
            }
            if (expr.staticGetterInfo) {
                const gInfo = expr.staticGetterInfo;
                const tmp = freshTemp("sget");
                emit(
                    `${tmp} = call ${toLlvmType(gInfo.returnType)} @${gInfo.llvmName}(ptr null)`,
                );
                return tmp;
            }
            if (expr.isStaticField) {
                const sf = expr.staticFieldInfo;
                const tmp = freshTemp("sfval");
                emit(
                    `${tmp} = load ${toLlvmType(sf.type)}, ptr @${sf.uniqueName}, align ${alignOf(sf.type)}`,
                );
                return tmp;
            }
            if (expr.getterMethodInfo) {
                const gInfo = expr.getterMethodInfo;
                const recvVal = emitExpression(expr.object);
                const tmp = freshTemp("get");
                emit(
                    `${tmp} = call ${toLlvmType(gInfo.returnType)} @${gInfo.llvmName}(ptr null, ptr ${recvVal})`,
                );
                return tmp;
            }
            if (expr.mathMethodRef) {
                const tramp = ensureMathMethodTrampoline(expr.mathMethodRef);
                return `{ ptr ${tramp}, ptr null }`;
            }
            if (expr.mathConstantValue !== undefined) {
                return formatDouble(expr.mathConstantValue);
            }
            if (expr.nodePathConst) {
                const { prop, mode } = expr.nodePathConst;
                const fnName = prop === "sep" ? "js_path_sep" : "js_path_delimiter";
                const tmp = freshTemp("pconst");
                emit(`${tmp} = call ptr @${fnName}(i8 ${mode})`);
                return tmp;
            }
            if (expr.nodeEventsConst) {
                const c = expr.nodeEventsConst;
                return c.type === "number"
                    ? formatDouble(c.value)
                    : c.value
                      ? "true"
                      : "false";
            }
            if (expr.nodeOsConst) {
                const fnName = expr.nodeOsConst === "EOL" ? "js_os_eol" : "js_os_dev_null";
                const tmp = freshTemp("osconst");
                emit(`${tmp} = call ptr @${fnName}()`);
                return tmp;
            }
            if (expr.blobProp) {
                const rawPtr = emitExpression(expr.object);
                const tmp = freshTemp("blp");
                if (expr.blobProp === "size") emit(`${tmp} = call double @js_blob_size(ptr ${rawPtr})`);
                else if (expr.blobProp === "type") emit(`${tmp} = call ptr @js_blob_type(ptr ${rawPtr})`);
                else emit(`${tmp} = call ptr @js_blob_name(ptr ${rawPtr})`);
                return tmp;
            }
            if (expr.isUspSize) {
                const rawPtr = emitExpression(expr.object);
                const tmp = freshTemp("uspsz");
                emit(`${tmp} = call double @js_usp_size(ptr ${rawPtr})`);
                return tmp;
            }
            if (expr.isCollectionSize) {
                const colPtr = emitExpression(expr.object);
                const tmp = freshTemp("size");
                emit(`${tmp} = call double @js_map_size(ptr ${colPtr})`);
                return tmp;
            }
            if (expr.regExpProp) {
                const rePtr = emitExpression(expr.object);
                const p = expr.regExpProp;
                const tmp = freshTemp("rep");
                if (p === "source")
                    emit(`${tmp} = call ptr @js_regexp_source(ptr ${rePtr})`);
                else if (p === "flags")
                    emit(`${tmp} = call ptr @js_regexp_flags(ptr ${rePtr})`);
                else if (p === "lastIndex")
                    emit(
                        `${tmp} = call double @js_regexp_get_last_index(ptr ${rePtr})`,
                    );
                else {
                    const bitMap = {
                        global: 1,
                        ignoreCase: 2,
                        multiline: 4,
                        dotAll: 8,
                        unicode: 16,
                        sticky: 32,
                        hasIndices: 64,
                    };
                    emit(
                        `${tmp} = call i1 @js_regexp_has_flag(ptr ${rePtr}, i8 ${bitMap[p]})`,
                    );
                }
                return tmp;
            }
            if (expr.isBufferLength) {
                const bufPtr = emitExpression(expr.object);
                const tmp = freshTemp("blen");
                emit(`${tmp} = call double @js_buffer_length(ptr ${bufPtr})`);
                return tmp;
            }
            if (expr.isStringLength) {
                const strPtr = emitExpression(expr.object);
                const tmp = freshTemp("slen");
                emit(`${tmp} = call double @js_string_length(ptr ${strPtr})`);
                return tmp;
            }
            if (expr.isArrayLength) {
                const arrPtr = emitExpression(expr.object);
                const lenI64 = emitLoadArrayLen(arrPtr);
                const tmp = freshTemp("len");
                emit(`${tmp} = sitofp i64 ${lenI64} to double`);
                return tmp;
            }
            if (expr.isTupleLength) {
                return formatDouble(expr.object.inferredType.elems.length);
            }
            if (expr.isObjectGetter) {
                const objPtr = emitExpression(expr.object);
                const layout = getObjectLayout(expr.object.inferredType);
                const info = layout.fieldMap.get(expr.property);
                const fptr = freshTemp("fptr");
                const clsVal = freshTemp("gcls");
                const fnPtr = freshTemp("gfn");
                const envPtr = freshTemp("genv");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`${clsVal} = load { ptr, ptr }, ptr ${fptr}, align 8`);
                emit(`${fnPtr} = extractvalue { ptr, ptr } ${clsVal}, 0`);
                emit(`${envPtr} = extractvalue { ptr, ptr } ${clsVal}, 1`);
                const retLlvm = toLlvmType(info.type.ret);
                if (info.type.ret === PrimitiveType.VOID) {
                    emit(`call void ${fnPtr}(ptr ${envPtr})`);
                    return null;
                }
                const tmp = freshTemp("gval");
                emit(`${tmp} = call ${retLlvm} ${fnPtr}(ptr ${envPtr})`);
                return tmp;
            }
            if (expr.isObjectField) {
                const objPtr = emitExpression(expr.object);
                const layout = getStructLayout(expr.object.inferredType);
                const info = layout.fieldMap.get(expr.property);
                const fptr = freshTemp("fptr");
                const tmp = freshTemp("fval");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(
                    `${tmp} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
                return tmp;
            }
            throw new Error(
                `Unsupported MemberExpr in codegen: .${expr.property}`,
            );
        }

        case "MemberAssignExpr": {
            if (expr.isRegExpLastIndexAssign) {
                const rePtr = emitExpression(expr.object);
                const val = emitExpression(expr.value);
                emit(
                    `call void @js_regexp_set_last_index(ptr ${rePtr}, double ${val})`,
                );
                return val;
            }
            if (expr.staticSetterInfo) {
                const sInfo = expr.staticSetterInfo;
                const rawVal = emitExpression(expr.value);
                const targetType = sInfo.paramTypes[0];
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    targetType,
                );
                emit(
                    `call void @${sInfo.llvmName}(ptr null, ${toLlvmType(targetType)} ${val})`,
                );
                return val;
            }
            if (expr.isStaticField) {
                const sf = expr.staticFieldInfo;
                const llvmType = toLlvmType(sf.type);
                const align = alignOf(sf.type);
                const op = expr.operator ?? "=";
                if (op === "=") {
                    const rawVal = emitExpression(expr.value);
                    const val = emitCoerceValue(
                        rawVal,
                        expr.value.inferredType,
                        sf.type,
                    );
                    emit(
                        `store ${llvmType} ${val}, ptr @${sf.uniqueName}, align ${align}`,
                    );
                    return val;
                }
                const cur = freshTemp();
                emit(
                    `${cur} = load ${llvmType}, ptr @${sf.uniqueName}, align ${align}`,
                );
                if (op === "??=") {
                    return emitNullishAssignSlot(
                        `@${sf.uniqueName}`,
                        sf.type,
                        llvmType,
                        align,
                        cur,
                        expr.value,
                    );
                }
                if (op === "&&=" || op === "||=") {
                    const rhsLabel = freshLabel("sla_rhs");
                    const doneLabel = freshLabel("sla_done");
                    const resPtr = emitAlloca(
                        freshName("sla_res"),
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
                    emit(`store i1 ${rhsVal}, ptr @${sf.uniqueName}, align 1`);
                    emit(`store i1 ${rhsVal}, ptr ${resPtr}, align 1`);
                    emit(`br label %${doneLabel}`);
                    emitLabel(doneLabel);
                    const out = freshTemp("sla_out");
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
                    emit(
                        `store double ${bitVal}, ptr @${sf.uniqueName}, align 8`,
                    );
                    return bitVal;
                }
                const next = freshTemp();
                if (op === "+=" && sf.type === PrimitiveType.STRING)
                    emit(
                        `${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`,
                    );
                else if (op === "+=")
                    emit(`${next} = fadd double ${cur}, ${rhs}`);
                else if (op === "-=")
                    emit(`${next} = fsub double ${cur}, ${rhs}`);
                else if (op === "*=")
                    emit(`${next} = fmul double ${cur}, ${rhs}`);
                else if (op === "/=")
                    emit(`${next} = fdiv double ${cur}, ${rhs}`);
                else if (op === "%=")
                    emit(`${next} = frem double ${cur}, ${rhs}`);
                else if (op === "**=")
                    emit(
                        `${next} = call double @js_pow(double ${cur}, double ${rhs})`,
                    );
                emit(
                    `store ${llvmType} ${next}, ptr @${sf.uniqueName}, align ${align}`,
                );
                return next;
            }
            if (expr.isObjectSetter) {
                const objPtr = emitExpression(expr.object);
                const layout = getObjectLayout(expr.object.inferredType);
                const sInfo = layout.setterMap.get(expr.property);
                const rawVal = emitExpression(expr.value);
                const targetType = sInfo.type.params[0];
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    targetType,
                );
                const fptr = freshTemp("sfptr");
                const clsVal = freshTemp("scls");
                const fnPtr = freshTemp("sfn");
                const envPtr = freshTemp("senv");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${sInfo.offset}`,
                );
                emit(`${clsVal} = load { ptr, ptr }, ptr ${fptr}, align 8`);
                emit(`${fnPtr} = extractvalue { ptr, ptr } ${clsVal}, 0`);
                emit(`${envPtr} = extractvalue { ptr, ptr } ${clsVal}, 1`);
                emit(
                    `call void ${fnPtr}(ptr ${envPtr}, ${toLlvmType(targetType)} ${val})`,
                );
                return val;
            }
            if (expr.setterMethodInfo) {
                const sInfo = expr.setterMethodInfo;
                const recvVal = emitExpression(expr.object);
                const rawVal = emitExpression(expr.value);
                const targetType = sInfo.paramTypes[1];
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    targetType,
                );
                emit(
                    `call void @${sInfo.llvmName}(ptr null, ptr ${recvVal}, ${toLlvmType(targetType)} ${val})`,
                );
                return val;
            }
            const objPtr = emitExpression(expr.object);
            const layout = getStructLayout(expr.object.inferredType);
            const info = layout.fieldMap.get(expr.property);
            const fptr = freshTemp("fptr");
            emit(
                `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
            );

            const op = expr.operator ?? "=";
            if (op === "=") {
                const rawVal = emitExpression(expr.value);
                const val = emitCoerceValue(
                    rawVal,
                    expr.value.inferredType,
                    info.type,
                );
                emit(
                    `store ${info.llvmType} ${val}, ptr ${fptr}, align ${info.align}`,
                );
                return val;
            }

            const cur = freshTemp();
            emit(
                `${cur} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
            );

            if (op === "??=") {
                return emitNullishAssignSlot(
                    fptr,
                    info.type,
                    info.llvmType,
                    info.align,
                    cur,
                    expr.value,
                );
            }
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
                emit(`store i1 ${rhsVal}, ptr ${fptr}, align 1`);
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
                emit(`store double ${bitVal}, ptr ${fptr}, align 8`);
                return bitVal;
            }

            const next = freshTemp();
            if (op === "+=" && info.type === PrimitiveType.STRING)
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
            emit(
                `store ${info.llvmType} ${next}, ptr ${fptr}, align ${info.align}`,
            );
            return next;
        }

        case "MemberUpdateExpr": {
            const objPtr = emitExpression(expr.object);
            const layout = getStructLayout(expr.object.inferredType);
            const info = layout.fieldMap.get(expr.property);
            const fptr = freshTemp("fptr");
            emit(
                `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
            );

            const oldVal = freshTemp();
            const newVal = freshTemp();
            emit(`${oldVal} = load double, ptr ${fptr}, align 8`);
            if (expr.operator === "++")
                emit(`${newVal} = fadd double ${oldVal}, 1.0`);
            else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
            emit(`store double ${newVal}, ptr ${fptr}, align 8`);
            return expr.prefix ? newVal : oldVal;
        }

        case "TemplateLiteral": {
            if (expr.expressions.length >= 2) {
                const sb = freshTemp("tsb");
                emit(`${sb} = call ptr @js_sb_new(i64 64)`);
                if (expr.quasis[0] !== "") {
                    emit(
                        `call void @js_sb_append(ptr ${sb}, ptr ${internString(expr.quasis[0])})`,
                    );
                }
                for (let i = 0; i < expr.expressions.length; i++) {
                    const subExpr = expr.expressions[i];
                    const val = emitExpression(subExpr);
                    if (subExpr.inferredType === PrimitiveType.NUMBER) {
                        emit(
                            `call void @js_sb_append_number(ptr ${sb}, double ${val}, i1 false)`,
                        );
                    } else {
                        const strVal = emitToString(val, subExpr.inferredType);
                        emit(
                            `call void @js_sb_append(ptr ${sb}, ptr ${strVal})`,
                        );
                    }
                    const tail = expr.quasis[i + 1];
                    if (tail !== "") {
                        emit(
                            `call void @js_sb_append(ptr ${sb}, ptr ${internString(tail)})`,
                        );
                    }
                }
                const res = freshTemp("tpl_out");
                emit(`${res} = call ptr @js_sb_finish(ptr ${sb})`);
                return res;
            }

            let acc = internString(expr.quasis[0]);
            for (let i = 0; i < expr.expressions.length; i++) {
                const subExpr = expr.expressions[i];
                const val = emitExpression(subExpr);
                const strVal = emitToString(val, subExpr.inferredType);

                if (i === 0 && expr.quasis[0] === "") {
                    acc = strVal;
                } else {
                    const nextAcc = freshTemp();
                    emit(
                        `${nextAcc} = call ptr @js_string_concat(ptr ${acc}, ptr ${strVal})`,
                    );
                    acc = nextAcc;
                }

                const tail = expr.quasis[i + 1];
                if (tail !== "") {
                    const tailPtr = internString(tail);
                    const nextAcc = freshTemp();
                    emit(
                        `${nextAcc} = call ptr @js_string_concat(ptr ${acc}, ptr ${tailPtr})`,
                    );
                    acc = nextAcc;
                }
            }
            return acc;
        }

        case "ImportMetaExpr": {
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);
            for (const key of ["dirname", "filename", "url"]) {
                const info = layout.fieldMap.get(key);
                const fptr = freshTemp("mfptr");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ptr ${internString("")}, ptr ${fptr}, align 8`);
            }
            return objPtr;
        }

        case "ThisExpr": {
            if (expr.isStaticThis) return "null";
            const ptr = emitSymPtr(expr.symbol);
            const tmp = freshTemp("this");
            emit(`${tmp} = load ptr, ptr ${ptr}, align 8`);
            return tmp;
        }

        case "SuperExpr": {
            const ptr = emitSymPtr(expr.thisSymbol);
            const tmp = freshTemp("super_this");
            emit(`${tmp} = load ptr, ptr ${ptr}, align 8`);
            return tmp;
        }

        case "NewExpr": {
            if (expr.isBuiltinArray) {
                const elemType = expr.inferredType.elem;
                const elemLlvm = toLlvmType(elemType);
                const elemAlign = alignOf(elemType);
                if (expr.arrayCtorMode === "sized") {
                    const lenD = emitExpression(expr.args[0]);
                    const lenI64 = freshTemp("alen");
                    const arrPtr = freshTemp("arr");
                    emit(`${lenI64} = call i64 @js_to_index(double ${lenD})`);
                    emit(
                        `${arrPtr} = call ptr @js_array_new_sized(i64 ${sizeOf(elemType)}, i64 ${lenI64})`,
                    );
                    return arrPtr;
                }
                const arrPtr = freshTemp("arr");
                emit(
                    `${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, expr.args.length)})`,
                );
                for (const arg of expr.args) {
                    const rawVal = emitExpression(arg);
                    const val = emitCoerceValue(
                        rawVal,
                        arg.inferredType,
                        elemType,
                    );
                    const slot = freshTemp("slot");
                    emit(
                        `${slot} = call ptr @js_array_push_slot(ptr ${arrPtr})`,
                    );
                    emit(
                        `store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}`,
                    );
                }
                return arrPtr;
            }
            if (expr.isBuiltinPromise) {
                const valType = expr.inferredType.value;
                const valBytes =
                    valType === PrimitiveType.VOID ? 0 : sizeOf(valType);
                const pPtr = freshTemp("prom");
                emit(`${pPtr} = call ptr @js_promise_new(i64 ${valBytes})`);

                const resFn = promises.emitResolveHelper(valType);
                const resCls1 = freshTemp("rcls");
                const resCls = freshTemp("rcls");
                emit(
                    `${resCls1} = insertvalue { ptr, ptr } poison, ptr ${resFn}, 0`,
                );
                emit(
                    `${resCls} = insertvalue { ptr, ptr } ${resCls1}, ptr ${pPtr}, 1`,
                );

                const execVal = emitExpression(expr.args[0]);
                const execFn = freshTemp("efn");
                const execEnv = freshTemp("eenv");
                emit(`${execFn} = extractvalue { ptr, ptr } ${execVal}, 0`);
                emit(`${execEnv} = extractvalue { ptr, ptr } ${execVal}, 1`);

                const execType = expr.args[0].inferredType;
                const execArgs = [`ptr ${execEnv}`, `{ ptr, ptr } ${resCls}`];
                if (expr.executorArity === 2) {
                    const rejFn = promises.ensureRejectTrampoline();
                    const rejCls1 = freshTemp("jcls");
                    const rejCls = freshTemp("jcls");
                    emit(
                        `${rejCls1} = insertvalue { ptr, ptr } poison, ptr ${rejFn}, 0`,
                    );
                    emit(
                        `${rejCls} = insertvalue { ptr, ptr } ${rejCls1}, ptr ${pPtr}, 1`,
                    );
                    execArgs.push(`{ ptr, ptr } ${rejCls}`);
                }

                if (execType.ret === PrimitiveType.VOID) {
                    emit(`call void ${execFn}(${execArgs.join(", ")})`);
                } else {
                    const ign = freshTemp("eign");
                    emit(
                        `${ign} = call ${toLlvmType(execType.ret)} ${execFn}(${execArgs.join(", ")})`,
                    );
                }
                return pPtr;
            }
            if (expr.isBuiltinError) {
                const msgVal =
                    expr.args.length === 1
                        ? emitExpression(expr.args[0])
                        : internString("");
                const tmp = freshTemp("err");
                if (
                    expr.builtinErrorName &&
                    expr.builtinErrorName !== "Error"
                ) {
                    const nameVal = internString(expr.builtinErrorName);
                    emit(
                        `${tmp} = call ptr @js_error_new_named(ptr ${nameVal}, ptr ${msgVal})`,
                    );
                } else {
                    emit(`${tmp} = call ptr @js_error_new(ptr ${msgVal})`);
                }
                return tmp;
            }
            if (expr.isBuiltinEventEmitterNew) {
                const tmp = freshTemp("ee");
                emit(`${tmp} = call ptr @js_ee_new()`);
                return tmp;
            }
            if (expr.isBuiltinTextEncoderNew) {
                return emitBuiltinTextEncoderNew({ emit, freshTemp, internString, emitInlineAlloc }, expr);
            }
            if (expr.isBuiltinTextDecoderNew) {
                return emitBuiltinTextDecoderNew({ emit, freshTemp, internString, emitInlineAlloc, emitExpression }, expr);
            }
            if (expr.isBuiltinMimeTypeNew) {
                return emitBuiltinMimeTypeNew({ emit, freshTemp, emitInlineAlloc, emitExpression }, expr);
            }
            if (expr.isBuiltinBlobNew) {
                return emitBuiltinBlobNew({ emit, freshTemp, internString, emitExpression }, expr, false);
            }
            if (expr.isBuiltinFileNew) {
                return emitBuiltinBlobNew({ emit, freshTemp, internString, emitExpression }, expr, true);
            }
            if (expr.isBuiltinLegacyUrlNew) {
                return emitBuiltinLegacyUrlNew({ emit, freshTemp, internString, emitInlineAlloc }, expr);
            }
            if (expr.isBuiltinUrlPatNew) {
                return emitBuiltinUrlPatNew({ emit, freshTemp, internString, emitExpression }, expr);
            }
            if (expr.isBuiltinUrlNew) {
                return emitBuiltinUrlNew({ emit, freshTemp, internString, emitInlineAlloc, emitExpression }, expr);
            }
            if (expr.isBuiltinUspNew) {
                return emitBuiltinUspNew({ emit, freshTemp, internString, emitInlineAlloc, emitExpression }, expr);
            }
            if (expr.isBuiltinMap) {
                const mapType = expr.inferredType;
                const tmp = freshTemp("map");
                emit(
                    `${tmp} = call ptr @js_map_new(i64 ${mapKeyKind(mapType.key)}, i64 ${sizeOf(mapType.val)})`,
                );
                return tmp;
            }
            if (expr.isBuiltinSet) {
                const setType = expr.inferredType;
                const tmp = freshTemp("set");
                emit(
                    `${tmp} = call ptr @js_map_new(i64 ${mapKeyKind(setType.elem)}, i64 0)`,
                );
                return tmp;
            }
            if (expr.isBuiltinRegExp) {
                const pat =
                    expr.args.length >= 1
                        ? emitExpression(expr.args[0])
                        : internString("");
                const fl =
                    expr.args.length === 2
                        ? emitExpression(expr.args[1])
                        : internString("");
                const tmp = freshTemp("re");
                emit(`${tmp} = call ptr @js_regexp_new(ptr ${pat}, ptr ${fl})`);
                return tmp;
            }

            const classInfo = expr.classInfo;
            const layout = getClassLayout(classInfo);
            const instPtr = emitInlineAlloc(layout.totalSize);
            emit(`store i64 ${classInfo.classId}, ptr ${instPtr}, align 8`);

            const ctor = classInfo.constructorInfo;
            const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
            const argParts = ["ptr null", `ptr ${instPtr}`];
            for (let i = 0; i < allArgs.length; i++) {
                const rawVal = emitExpression(allArgs[i]);
                const targetType = ctor.paramTypes[i + 1];
                const val = emitCoerceValue(
                    rawVal,
                    allArgs[i].inferredType,
                    targetType,
                );
                argParts.push(`${toLlvmType(targetType)} ${val}`);
            }
            emit(`call void @${ctor.llvmName}(${argParts.join(", ")})`);
            return instPtr;
        }

        case "Identifier": {
            if (expr.isUndefinedLiteral) return "2";
            if (expr.builtinNumberConst !== undefined)
                return formatDouble(expr.builtinNumberConst);
            if (expr.nodePathConst) {
                const { prop, mode } = expr.nodePathConst;
                const fnName = prop === "sep" ? "js_path_sep" : "js_path_delimiter";
                const tmp = freshTemp("pconst");
                emit(`${tmp} = call ptr @${fnName}(i8 ${mode})`);
                return tmp;
            }
            if (expr.nodeOsConst) {
                const fnName = expr.nodeOsConst === "EOL" ? "js_os_eol" : "js_os_dev_null";
                const tmp = freshTemp("osconst");
                emit(`${tmp} = call ptr @${fnName}()`);
                return tmp;
            }
            if (expr.nodeEventsConst) {
                const c = expr.nodeEventsConst;
                return c.type === "number"
                    ? formatDouble(c.value)
                    : c.value
                      ? "true"
                      : "false";
            }
            if (expr.fnRef) return `{ ptr @${expr.fnRef.llvmName}, ptr null }`;
            const sym = expr.symbol;
            const ptr = emitSymPtr(sym);
            if (i64Symbols.has(sym)) {
                const v64 = freshTemp("v64");
                const tmp = freshTemp();
                emit(`${v64} = load i64, ptr ${ptr}, align 8`);
                emit(`${tmp} = sitofp i64 ${v64} to double`);
                return tmp;
            }
            if (i32Symbols.has(sym)) {
                const v32 = freshTemp("v32");
                const tmp = freshTemp();
                emit(`${v32} = load i32, ptr ${ptr}, align 4`);
                emit(`${tmp} = sitofp i32 ${v32} to double`);
                return tmp;
            }
            const tmp = freshTemp();
            emit(
                `${tmp} = load ${toLlvmType(sym.type)}, ptr ${ptr}, align ${alignOf(sym.type)}`,
            );
            return tmp;
        }

        case "ClassExpr": {
            const classInfo = expr.classInfo;
            for (const sf of classInfo.staticFields.values()) {
                if (sf.initExpr) {
                    const rawVal = emitExpression(sf.initExpr);
                    const val = emitCoerceValue(
                        rawVal,
                        sf.initExpr.inferredType,
                        sf.type,
                    );
                    emit(
                        `store ${toLlvmType(sf.type)} ${val}, ptr @${sf.uniqueName}, align ${alignOf(sf.type)}`,
                    );
                }
            }
            for (const sb of classInfo.staticBlocks ?? []) {
                emitStatement(sb);
            }
            return "null";
        }

        case "FunctionExpr": {
            const fnInfo = expr.fnInfo;
            if (fnInfo.captures.length === 0) {
                return `{ ptr @${fnInfo.llvmName}, ptr null }`;
            }
            const envPtr = emitBuildClosureEnv(fnInfo);
            const cls1 = freshTemp("cls");
            const cls2 = freshTemp("cls");
            emit(
                `${cls1} = insertvalue { ptr, ptr } poison, ptr @${fnInfo.llvmName}, 0`,
            );
            emit(
                `${cls2} = insertvalue { ptr, ptr } ${cls1}, ptr ${envPtr}, 1`,
            );
            return cls2;
        }

        default:
            return UNHANDLED;
    }
}

export { UNHANDLED as LITERAL_EXPR_UNHANDLED };
