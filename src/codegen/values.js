import { PrimitiveType } from "../analyzer.js";
import {
    alignOf,
    getClassLayout,
    getObjectLayout,
    getStructLayout,
    isArrayType,
    isClassType,
    isFnType,
    isNullableType,
    isObjectType,
    toLlvmType,
} from "./layout.js";

export function createValueHelpers(fn) {
    const { emit, emitLabel, emitAlloca, freshTemp, freshLabel, freshName, internString } = fn;

    function emitCoerceValue(val, fromType, toType) {
        if (!isNullableType(toType)) return val;
        if (isNullableType(fromType)) return val;
        if (toType.inner === PrimitiveType.VOID) {
            if (fromType === PrimitiveType.UNDEFINED) return "2";
            return "0";
        }
        const llvmType = toLlvmType(toType);
        if (fromType === PrimitiveType.NULL) {
            const t1 = freshTemp("opt");
            emit(`${t1} = insertvalue ${llvmType} zeroinitializer, i8 0, 0`);
            return t1;
        }
        if (fromType === PrimitiveType.UNDEFINED) {
            const t1 = freshTemp("opt");
            emit(`${t1} = insertvalue ${llvmType} zeroinitializer, i8 2, 0`);
            return t1;
        }
        const t1 = freshTemp("opt");
        const t2 = freshTemp("opt");
        emit(`${t1} = insertvalue ${llvmType} zeroinitializer, i8 1, 0`);
        emit(`${t2} = insertvalue ${llvmType} ${t1}, ${toLlvmType(fromType)} ${val}, 1`);
        return t2;
    }

    function emitExtractTag(val, type) {
        if (type === PrimitiveType.NULL) return "0";
        if (type === PrimitiveType.UNDEFINED) return "2";
        if (isNullableType(type)) {
            if (type.inner === PrimitiveType.VOID) return val;
            const tag = freshTemp("tag");
            emit(`${tag} = extractvalue ${toLlvmType(type)} ${val}, 0`);
            return tag;
        }
        return "1";
    }

    function emitPrintValue(val, type, inArray = false) {
        if (type === PrimitiveType.NULL) {
            emit(`call void @js_print_string(ptr ${internString("null")})`);
            return;
        }
        if (type === PrimitiveType.UNDEFINED) {
            emit(`call void @js_print_string(ptr ${internString("undefined")})`);
            return;
        }
        if (isNullableType(type)) {
            const tag = emitExtractTag(val, type);
            const isNull = freshTemp("isn");
            const isUndef = freshTemp("isu");
            const nullLabel = freshLabel("opt_null");
            const notNullLabel = freshLabel("opt_not_null");
            const undefLabel = freshLabel("opt_undef");
            const someLabel = freshLabel("opt_some");
            const doneLabel = freshLabel("opt_done");

            emit(`${isNull} = icmp eq i8 ${tag}, 0`);
            emit(`br i1 ${isNull}, label %${nullLabel}, label %${notNullLabel}`);

            emitLabel(nullLabel);
            emit(`call void @js_print_string(ptr ${internString("null")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(notNullLabel);
            emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
            emit(`br i1 ${isUndef}, label %${undefLabel}, label %${someLabel}`);

            emitLabel(undefLabel);
            emit(`call void @js_print_string(ptr ${internString("undefined")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(someLabel);
            if (type.inner !== PrimitiveType.VOID) {
                const innerVal = freshTemp("opt_val");
                emit(`${innerVal} = extractvalue ${toLlvmType(type)} ${val}, 1`);
                emitPrintValue(innerVal, type.inner, inArray);
            }
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            return;
        }
        if (isClassType(type)) {
            const layout = getClassLayout(type.classInfo);
            const keys = layout.insertionOrderKeys.filter((k) => !k.startsWith("#"));
            const clsLabel = type.classInfo.displayName ?? type.classInfo.name;
            emit(`call void @js_print_string(ptr ${internString(`${clsLabel} `)})`);
            if (keys.length === 0) {
                emit(`call void @js_print_string(ptr ${internString("{}")})`);
                return;
            }
            emit(`call void @js_print_string(ptr ${internString("{ ")})`);
            for (let i = 0; i < keys.length; i++) {
                if (i > 0) {
                    emit(`call void @js_print_string(ptr ${internString(", ")})`);
                }
                const key = keys[i];
                const info = layout.fieldMap.get(key);
                emit(`call void @js_print_string(ptr ${internString(`${key}: `)})`);
                const fptr = freshTemp("cfptr");
                const fval = freshTemp("cfval");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`);
                emit(`${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);
                emitPrintValue(fval, info.type, true);
            }
            emit(`call void @js_print_string(ptr ${internString(" }")})`);
            return;
        }

        if (isObjectType(type)) {
            const keys = [...type.fields.keys()];
            if (keys.length === 0) {
                emit(`call void @js_print_string(ptr ${internString("{}")})`);
                return;
            }
            const layout = getObjectLayout(type);
            emit(`call void @js_print_string(ptr ${internString("{ ")})`);
            for (let i = 0; i < keys.length; i++) {
                if (i > 0) {
                    emit(`call void @js_print_string(ptr ${internString(", ")})`);
                }
                const key = keys[i];
                const info = layout.fieldMap.get(key);
                emit(`call void @js_print_string(ptr ${internString(`${key}: `)})`);
                const fptr = freshTemp("ofptr");
                const fval = freshTemp("ofval");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`);
                emit(`${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);
                emitPrintValue(fval, info.type, true);
            }
            emit(`call void @js_print_string(ptr ${internString(" }")})`);
            return;
        }

        if (isArrayType(type)) {
            const len = freshTemp("arr_len");
            emit(`${len} = call i64 @js_array_length_i64(ptr ${val})`);
            const isEmpty = freshTemp("arr_empty");
            emit(`${isEmpty} = icmp eq i64 ${len}, 0`);

            const emptyLabel = freshLabel("arr_print_empty");
            const nonEmptyLabel = freshLabel("arr_print_nonempty");
            const loopCond = freshLabel("arr_print_cond");
            const loopBody = freshLabel("arr_print_body");
            const sepLabel = freshLabel("arr_print_sep");
            const itemLabel = freshLabel("arr_print_item");
            const doneLabel = freshLabel("arr_print_done");

            emit(`br i1 ${isEmpty}, label %${emptyLabel}, label %${nonEmptyLabel}`);

            emitLabel(emptyLabel);
            emit(`call void @js_print_string(ptr ${internString("[]")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(nonEmptyLabel);
            emit(`call void @js_print_string(ptr ${internString("[ ")})`);
            const idxPtr = emitAlloca(freshName("pidx"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(`br label %${loopCond}`);

            emitLabel(loopCond);
            const curIdx = freshTemp("pi");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            const hasMore = freshTemp("pmore");
            emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${hasMore}, label %${loopBody}, label %${doneLabel}`);

            emitLabel(loopBody);
            const needSep = freshTemp("psep");
            emit(`${needSep} = icmp sgt i64 ${curIdx}, 0`);
            emit(`br i1 ${needSep}, label %${sepLabel}, label %${itemLabel}`);

            emitLabel(sepLabel);
            emit(`call void @js_print_string(ptr ${internString(", ")})`);
            emit(`br label %${itemLabel}`);

            emitLabel(itemLabel);
            const elemPtr = freshTemp("peptr");
            emit(`${elemPtr} = call ptr @js_array_elem_ptr(ptr ${val}, i64 ${curIdx})`);
            const elemVal = freshTemp("peval");
            const elemLlvm = toLlvmType(type.elem);
            emit(`${elemVal} = load ${elemLlvm}, ptr ${elemPtr}, align ${alignOf(type.elem)}`);
            emitPrintValue(elemVal, type.elem, true);

            const nextIdx = freshTemp("pnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            const atEnd = freshTemp("patend");
            emit(`${atEnd} = icmp eq i64 ${nextIdx}, ${len}`);
            const closeLabel = freshLabel("arr_print_close");
            emit(`br i1 ${atEnd}, label %${closeLabel}, label %${loopCond}`);

            emitLabel(closeLabel);
            emit(`call void @js_print_string(ptr ${internString(" ]")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            return;
        }

        switch (type) {
            case PrimitiveType.NUMBER:
                emit(`call void @js_print_number(double ${val})`);
                break;
            case PrimitiveType.BOOLEAN:
                emit(`call void @js_print_bool(i1 ${val})`);
                break;
            case PrimitiveType.STRING:
                if (inArray) {
                    emit(`call void @js_print_quoted_string(ptr ${val})`);
                } else {
                    emit(`call void @js_print_string(ptr ${val})`);
                }
                break;
        }
    }

    function emitEquals(lhs, rhs, type) {
        if (type === PrimitiveType.NUMBER) {
            const tmp = freshTemp();
            emit(`${tmp} = fcmp oeq double ${lhs}, ${rhs}`);
            return tmp;
        }
        if (type === PrimitiveType.BOOLEAN) {
            const tmp = freshTemp();
            emit(`${tmp} = icmp eq i1 ${lhs}, ${rhs}`);
            return tmp;
        }
        if (type === PrimitiveType.STRING) {
            const tmp = freshTemp();
            emit(`${tmp} = call i1 @js_string_eq(ptr ${lhs}, ptr ${rhs})`);
            return tmp;
        }
        throw new Error(`Unsupported equality type: ${JSON.stringify(type)}`);
    }

    function emitKeyToBits(val, keyType) {
        const bits = freshTemp("kbits");
        if (keyType === PrimitiveType.NUMBER) {
            emit(`${bits} = bitcast double ${val} to i64`);
            return bits;
        }
        if (keyType === PrimitiveType.STRING) {
            emit(`${bits} = ptrtoint ptr ${val} to i64`);
            return bits;
        }
        if (keyType === PrimitiveType.BOOLEAN) {
            emit(`${bits} = zext i1 ${val} to i64`);
            return bits;
        }
        throw new Error(`Unsupported key type: ${JSON.stringify(keyType)}`);
    }

    function emitJsonStringify(val, type) {
        if (type === PrimitiveType.NUMBER) {
            const tmp = freshTemp("jnum");
            emit(`${tmp} = call ptr @js_json_number(double ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.BOOLEAN) {
            const tmp = freshTemp("jbool");
            emit(`${tmp} = call ptr @js_bool_to_string(i1 ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.STRING) {
            const tmp = freshTemp("jstr");
            emit(`${tmp} = call ptr @js_json_escape_string(ptr ${val})`);
            return tmp;
        }
        if (isArrayType(type)) {
            const len = freshTemp("jlen");
            emit(`${len} = call i64 @js_array_length_i64(ptr ${val})`);
            const idxPtr = emitAlloca(freshName("jidx"), PrimitiveType.STRING);
            const accPtr = emitAlloca(freshName("jacc"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(`store ptr ${internString("[")}, ptr ${accPtr}, align 8`);

            const condLabel = freshLabel("jarr_cond");
            const bodyLabel = freshLabel("jarr_body");
            const sepLabel = freshLabel("jarr_sep");
            const itemLabel = freshLabel("jarr_item");
            const doneLabel = freshLabel("jarr_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("ji");
            const more = freshTemp("jmore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const needSep = freshTemp("jsep");
            emit(`${needSep} = icmp sgt i64 ${curIdx}, 0`);
            emit(`br i1 ${needSep}, label %${sepLabel}, label %${itemLabel}`);

            emitLabel(sepLabel);
            const a1 = freshTemp("ja1");
            const a2 = freshTemp("ja2");
            emit(`${a1} = load ptr, ptr ${accPtr}, align 8`);
            emit(`${a2} = call ptr @js_string_concat(ptr ${a1}, ptr ${internString(",")})`);
            emit(`store ptr ${a2}, ptr ${accPtr}, align 8`);
            emit(`br label %${itemLabel}`);

            emitLabel(itemLabel);
            const eptr = freshTemp("jeptr");
            const evalTmp = freshTemp("jeval");
            emit(`${eptr} = call ptr @js_array_elem_ptr(ptr ${val}, i64 ${curIdx})`);
            emit(`${evalTmp} = load ${toLlvmType(type.elem)}, ptr ${eptr}, align ${alignOf(type.elem)}`);
            const itemJson = emitJsonStringify(evalTmp, type.elem);
            const a3 = freshTemp("ja3");
            const a4 = freshTemp("ja4");
            emit(`${a3} = load ptr, ptr ${accPtr}, align 8`);
            emit(`${a4} = call ptr @js_string_concat(ptr ${a3}, ptr ${itemJson})`);
            emit(`store ptr ${a4}, ptr ${accPtr}, align 8`);

            const nextIdx = freshTemp("jnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            const a5 = freshTemp("ja5");
            const res = freshTemp("jarr_out");
            emit(`${a5} = load ptr, ptr ${accPtr}, align 8`);
            emit(`${res} = call ptr @js_string_concat(ptr ${a5}, ptr ${internString("]")})`);
            return res;
        }
        if (isObjectType(type) || isClassType(type)) {
            const layout = getStructLayout(type);
            const keys = isClassType(type)
                ? layout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                : [...type.fields.keys()];
            let acc = internString("{");
            let emitted = 0;
            for (const key of keys) {
                const info = layout.fieldMap.get(key);
                if (isFnType(info.type)) continue;
                const prefix = emitted > 0 ? `,${JSON.stringify(key)}:` : `${JSON.stringify(key)}:`;
                const acc1 = freshTemp("jo1");
                emit(`${acc1} = call ptr @js_string_concat(ptr ${acc}, ptr ${internString(prefix)})`);
                const fptr = freshTemp("jfptr");
                const fval = freshTemp("jfval");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`);
                emit(`${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);
                const valJson = emitJsonStringify(fval, info.type);
                const acc2 = freshTemp("jo2");
                emit(`${acc2} = call ptr @js_string_concat(ptr ${acc1}, ptr ${valJson})`);
                acc = acc2;
                emitted++;
            }
            const out = freshTemp("jobj_out");
            emit(`${out} = call ptr @js_string_concat(ptr ${acc}, ptr ${internString("}")})`);
            return out;
        }
        return internString("null");
    }

    function emitToString(val, type) {
        if (type === PrimitiveType.STRING) return val;
        if (type === PrimitiveType.NULL) return internString("null");
        if (type === PrimitiveType.UNDEFINED) return internString("undefined");
        if (isNullableType(type)) {
            const resPtr = emitAlloca(freshName("tostr"), PrimitiveType.STRING);
            const tag = emitExtractTag(val, type);
            const isNull = freshTemp("sn");
            const isUndef = freshTemp("su");
            const nullLabel = freshLabel("tostr_null");
            const notNullLabel = freshLabel("tostr_notnull");
            const undefLabel = freshLabel("tostr_undef");
            const someLabel = freshLabel("tostr_some");
            const doneLabel = freshLabel("tostr_done");

            emit(`${isNull} = icmp eq i8 ${tag}, 0`);
            emit(`br i1 ${isNull}, label %${nullLabel}, label %${notNullLabel}`);

            emitLabel(nullLabel);
            emit(`store ptr ${internString("null")}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneLabel}`);

            emitLabel(notNullLabel);
            emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
            emit(`br i1 ${isUndef}, label %${undefLabel}, label %${someLabel}`);

            emitLabel(undefLabel);
            emit(`store ptr ${internString("undefined")}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneLabel}`);

            emitLabel(someLabel);
            if (type.inner !== PrimitiveType.VOID) {
                const innerVal = freshTemp("tostr_iv");
                emit(`${innerVal} = extractvalue ${toLlvmType(type)} ${val}, 1`);
                const innerStr = emitToString(innerVal, type.inner);
                emit(`store ptr ${innerStr}, ptr ${resPtr}, align 8`);
            } else {
                emit(`store ptr ${internString("undefined")}, ptr ${resPtr}, align 8`);
            }
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("tostr_out");
            emit(`${out} = load ptr, ptr ${resPtr}, align 8`);
            return out;
        }
        const tmp = freshTemp();
        if (type === PrimitiveType.NUMBER) {
            emit(`${tmp} = call ptr @js_number_to_string(double ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.BOOLEAN) {
            emit(`${tmp} = call ptr @js_bool_to_string(i1 ${val})`);
            return tmp;
        }
        throw new Error(`Cannot convert type '${JSON.stringify(type)}' to string`);
    }

    function emitBitwiseBinary(op, lhs, rhs) {
        const li = freshTemp();
        const ri = freshTemp();
        emit(`${li} = call i32 @js_to_int32(double ${lhs})`);
        emit(`${ri} = call i32 @js_to_int32(double ${rhs})`);

        const resI32 = freshTemp();
        const resF64 = freshTemp();

        if (op === "&") {
            emit(`${resI32} = and i32 ${li}, ${ri}`);
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
            return resF64;
        }
        if (op === "|") {
            emit(`${resI32} = or i32 ${li}, ${ri}`);
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
            return resF64;
        }
        if (op === "^") {
            emit(`${resI32} = xor i32 ${li}, ${ri}`);
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
            return resF64;
        }

        const shiftAmt = freshTemp();
        emit(`${shiftAmt} = and i32 ${ri}, 31`);

        if (op === "<<") {
            emit(`${resI32} = shl i32 ${li}, ${shiftAmt}`);
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
            return resF64;
        }
        if (op === ">>") {
            emit(`${resI32} = ashr i32 ${li}, ${shiftAmt}`);
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
            return resF64;
        }
        if (op === ">>>") {
            emit(`${resI32} = lshr i32 ${li}, ${shiftAmt}`);
            emit(`${resF64} = uitofp i32 ${resI32} to double`);
            return resF64;
        }
        throw new Error(`Unsupported bitwise operator: ${op}`);
    }

    return {
        emitCoerceValue,
        emitExtractTag,
        emitPrintValue,
        emitEquals,
        emitKeyToBits,
        emitJsonStringify,
        emitToString,
        emitBitwiseBinary,
    };
}
