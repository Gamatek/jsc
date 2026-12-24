import { PrimitiveType } from "../analyzer/types.js";
import {
    alignOf,
    getClassLayout,
    getObjectLayout,
    getStructLayout,
    getTupleLayout,
    isArrayType,
    isClassType,
    isFnType,
    isMapType,
    isNullableType,
    isObjectType,
    isOpaqueType,
    isPromiseType,
    isSetType,
    isTupleType,
    toLlvmType,
} from "./layout.js";

export function createValueHelpers(fn) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        internString,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
    } = fn;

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
        emit(
            `${t2} = insertvalue ${llvmType} ${t1}, ${toLlvmType(fromType)} ${val}, 1`,
        );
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
            emit(
                `call void @js_print_string(ptr ${internString("undefined")})`,
            );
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
            emit(
                `br i1 ${isNull}, label %${nullLabel}, label %${notNullLabel}`,
            );

            emitLabel(nullLabel);
            emit(`call void @js_print_string(ptr ${internString("null")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(notNullLabel);
            emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
            emit(`br i1 ${isUndef}, label %${undefLabel}, label %${someLabel}`);

            emitLabel(undefLabel);
            emit(
                `call void @js_print_string(ptr ${internString("undefined")})`,
            );
            emit(`br label %${doneLabel}`);

            emitLabel(someLabel);
            if (type.inner !== PrimitiveType.VOID) {
                const innerVal = freshTemp("opt_val");
                emit(
                    `${innerVal} = extractvalue ${toLlvmType(type)} ${val}, 1`,
                );
                emitPrintValue(innerVal, type.inner, inArray);
            }
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            return;
        }
        if (isOpaqueType(type)) {
            emit(
                `call void @js_print_string(ptr ${internString(`[object ${type.name}]`)})`,
            );
            return;
        }
        if (isClassType(type)) {
            const layout = getClassLayout(type.classInfo);
            const keys = layout.insertionOrderKeys.filter(
                (k) => !k.startsWith("#"),
            );
            const clsLabel = type.classInfo.displayName ?? type.classInfo.name;
            emit(
                `call void @js_print_string(ptr ${internString(`${clsLabel} `)})`,
            );
            if (keys.length === 0) {
                emit(`call void @js_print_string(ptr ${internString("{}")})`);
                return;
            }
            emit(`call void @js_print_string(ptr ${internString("{ ")})`);
            for (let i = 0; i < keys.length; i++) {
                if (i > 0) {
                    emit(
                        `call void @js_print_string(ptr ${internString(", ")})`,
                    );
                }
                const key = keys[i];
                const info = layout.fieldMap.get(key);
                emit(
                    `call void @js_print_string(ptr ${internString(`${key}: `)})`,
                );
                const fptr = freshTemp("cfptr");
                const fval = freshTemp("cfval");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`,
                );
                emit(
                    `${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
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
                    emit(
                        `call void @js_print_string(ptr ${internString(", ")})`,
                    );
                }
                const key = keys[i];
                const info = layout.fieldMap.get(key);
                emit(
                    `call void @js_print_string(ptr ${internString(`${key}: `)})`,
                );
                const fptr = freshTemp("ofptr");
                const fval = freshTemp("ofval");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`,
                );
                emit(
                    `${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
                emitPrintValue(fval, info.type, true);
            }
            emit(`call void @js_print_string(ptr ${internString(" }")})`);
            return;
        }

        if (isTupleType(type)) {
            const layout = getTupleLayout(type);
            if (layout.fields.length === 0) {
                emit(`call void @js_print_string(ptr ${internString("[]")})`);
                return;
            }
            emit(`call void @js_print_string(ptr ${internString("[ ")})`);
            for (let i = 0; i < layout.fields.length; i++) {
                if (i > 0)
                    emit(
                        `call void @js_print_string(ptr ${internString(", ")})`,
                    );
                const info = layout.fields[i];
                const eptr = freshTemp("tfptr");
                const evalTmp = freshTemp("tfval");
                emit(
                    `${eptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`,
                );
                emit(
                    `${evalTmp} = load ${info.llvmType}, ptr ${eptr}, align ${info.align}`,
                );
                emitPrintValue(evalTmp, info.type, true);
            }
            emit(`call void @js_print_string(ptr ${internString(" ]")})`);
            return;
        }

        if (isArrayType(type)) {
            const len = emitLoadArrayLen(val);
            const isEmpty = freshTemp("arr_empty");
            emit(`${isEmpty} = icmp eq i64 ${len}, 0`);

            const emptyLabel = freshLabel("arr_print_empty");
            const nonEmptyLabel = freshLabel("arr_print_nonempty");
            const loopCond = freshLabel("arr_print_cond");
            const loopBody = freshLabel("arr_print_body");
            const sepLabel = freshLabel("arr_print_sep");
            const itemLabel = freshLabel("arr_print_item");
            const doneLabel = freshLabel("arr_print_done");

            emit(
                `br i1 ${isEmpty}, label %${emptyLabel}, label %${nonEmptyLabel}`,
            );

            emitLabel(emptyLabel);
            emit(`call void @js_print_string(ptr ${internString("[]")})`);
            emit(`br label %${doneLabel}`);

            emitLabel(nonEmptyLabel);
            emit(`call void @js_print_string(ptr ${internString("[ ")})`);
            const dataPtr = emitLoadArrayData(val);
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
            const elemPtr = emitUncheckedElemPtr(dataPtr, curIdx, type.elem);
            const elemVal = freshTemp("peval");
            const elemLlvm = toLlvmType(type.elem);
            emit(
                `${elemVal} = load ${elemLlvm}, ptr ${elemPtr}, align ${alignOf(type.elem)}, !tbaa !4`,
            );
            emitPrintValue(elemVal, type.elem, true);

            const nextIdx = freshTemp("pnext");
            emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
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
            case PrimitiveType.BIGINT:
                emit(`call void @js_print_bigint(ptr ${val})`);
                break;
            case PrimitiveType.REGEXP:
                emit(`call void @js_print_regexp(ptr ${val})`);
                break;
            case PrimitiveType.BUFFER:
                emit(`call void @js_print_buffer(ptr ${val})`);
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
        if (type === PrimitiveType.BIGINT) {
            const tmp = freshTemp();
            emit(`${tmp} = call i1 @js_bigint_eq(ptr ${lhs}, ptr ${rhs})`);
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
        if (type === PrimitiveType.NULL || type === PrimitiveType.UNDEFINED) {
            const tmp = freshTemp();
            emit(`${tmp} = icmp eq i8 ${lhs}, ${rhs}`);
            return tmp;
        }
        if (isNullableType(type)) {
            const ltag = emitExtractTag(lhs, type);
            const rtag = emitExtractTag(rhs, type);
            const sameTag = freshTemp("nteq");
            const isPresent = freshTemp("npres");
            const checkValLabel = freshLabel("neq_val");
            const doneLabel = freshLabel("neq_done");
            const resPtr = emitAlloca(
                freshName("neq_res"),
                PrimitiveType.BOOLEAN,
            );
            emit(`${sameTag} = icmp eq i8 ${ltag}, ${rtag}`);
            emit(`store i1 ${sameTag}, ptr ${resPtr}, align 1`);
            emit(`${isPresent} = icmp eq i8 ${ltag}, 1`);
            const bothPresent = freshTemp("nbp");
            emit(`${bothPresent} = and i1 ${sameTag}, ${isPresent}`);
            emit(
                `br i1 ${bothPresent}, label %${checkValLabel}, label %${doneLabel}`,
            );
            emitLabel(checkValLabel);
            const lval = freshTemp("nlv");
            const rval = freshTemp("nrv");
            emit(`${lval} = extractvalue ${toLlvmType(type)} ${lhs}, 1`);
            emit(`${rval} = extractvalue ${toLlvmType(type)} ${rhs}, 1`);
            const innerEq = emitEquals(lval, rval, type.inner);
            emit(`store i1 ${innerEq}, ptr ${resPtr}, align 1`);
            emit(`br label %${doneLabel}`);
            emitLabel(doneLabel);
            const out = freshTemp("neq_out");
            emit(`${out} = load i1, ptr ${resPtr}, align 1`);
            return out;
        }
        if (
            type === PrimitiveType.REGEXP ||
            type === PrimitiveType.BUFFER ||
            isArrayType(type) ||
            isTupleType(type) ||
            isObjectType(type) ||
            isClassType(type) ||
            isMapType(type) ||
            isSetType(type) ||
            isPromiseType(type) ||
            isOpaqueType(type)
        ) {
            const tmp = freshTemp();
            emit(`${tmp} = icmp eq ptr ${lhs}, ${rhs}`);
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
        if (isNullableType(type)) {
            const tag = emitExtractTag(val, type);
            const resPtr = emitAlloca(
                freshName("jopt_res"),
                PrimitiveType.STRING,
            );
            const presentLabel = freshLabel("jopt_some");
            const nullLabel = freshLabel("jopt_null");
            const doneLabel = freshLabel("jopt_done");
            const isPresent = freshTemp("jopt_p");
            emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
            emit(
                `br i1 ${isPresent}, label %${presentLabel}, label %${nullLabel}`,
            );

            emitLabel(nullLabel);
            emit(`store ptr ${internString("null")}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneLabel}`);

            emitLabel(presentLabel);
            if (type.inner !== PrimitiveType.VOID) {
                const innerVal = freshTemp("jopt_v");
                emit(
                    `${innerVal} = extractvalue ${toLlvmType(type)} ${val}, 1`,
                );
                const innerStr = emitJsonStringify(innerVal, type.inner);
                emit(`store ptr ${innerStr}, ptr ${resPtr}, align 8`);
            } else {
                emit(
                    `store ptr ${internString("null")}, ptr ${resPtr}, align 8`,
                );
            }
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("jopt_out");
            emit(`${out} = load ptr, ptr ${resPtr}, align 8`);
            return out;
        }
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
        if (isTupleType(type)) {
            const layout = getTupleLayout(type);
            const sb = freshTemp("jsb");
            emit(`${sb} = call ptr @js_sb_new(i64 64)`);
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("[")})`,
            );
            for (let i = 0; i < layout.fields.length; i++) {
                if (i > 0)
                    emit(
                        `call void @js_sb_append(ptr ${sb}, ptr ${internString(",")})`,
                    );
                const info = layout.fields[i];
                const eptr = freshTemp("jtfptr");
                const evalTmp = freshTemp("jtfval");
                emit(
                    `${eptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`,
                );
                emit(
                    `${evalTmp} = load ${info.llvmType}, ptr ${eptr}, align ${info.align}`,
                );
                if (info.type === PrimitiveType.NUMBER) {
                    emit(
                        `call void @js_sb_append_number(ptr ${sb}, double ${evalTmp}, i1 true)`,
                    );
                } else {
                    const itemJson = emitJsonStringify(evalTmp, info.type);
                    emit(`call void @js_sb_append(ptr ${sb}, ptr ${itemJson})`);
                }
            }
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("]")})`,
            );
            const res = freshTemp("jtup_out");
            emit(`${res} = call ptr @js_sb_finish(ptr ${sb})`);
            return res;
        }
        if (isArrayType(type)) {
            const len = emitLoadArrayLen(val);
            const dataPtr = emitLoadArrayData(val);
            const sb = freshTemp("jsb");
            emit(`${sb} = call ptr @js_sb_new(i64 64)`);
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("[")})`,
            );
            const idxPtr = emitAlloca(freshName("jidx"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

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
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString(",")})`,
            );
            emit(`br label %${itemLabel}`);

            emitLabel(itemLabel);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, type.elem);
            const evalTmp = freshTemp("jeval");
            emit(
                `${evalTmp} = load ${toLlvmType(type.elem)}, ptr ${eptr}, align ${alignOf(type.elem)}, !tbaa !4`,
            );
            if (type.elem === PrimitiveType.NUMBER) {
                emit(
                    `call void @js_sb_append_number(ptr ${sb}, double ${evalTmp}, i1 true)`,
                );
            } else {
                const itemJson = emitJsonStringify(evalTmp, type.elem);
                emit(`call void @js_sb_append(ptr ${sb}, ptr ${itemJson})`);
            }

            const nextIdx = freshTemp("jnext");
            emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("]")})`,
            );
            const res = freshTemp("jarr_out");
            emit(`${res} = call ptr @js_sb_finish(ptr ${sb})`);
            return res;
        }
        if (isOpaqueType(type)) {
            return internString("{}");
        }
        if (isObjectType(type) || isClassType(type)) {
            const layout = getStructLayout(type);
            const keys = isClassType(type)
                ? layout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                : [...type.fields.keys()];
            const sb = freshTemp("jsb");
            emit(`${sb} = call ptr @js_sb_new(i64 64)`);
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("{")})`,
            );
            let emitted = 0;
            for (const key of keys) {
                const info = layout.fieldMap.get(key);
                if (isFnType(info.type)) continue;
                const prefix =
                    emitted > 0
                        ? `,${JSON.stringify(key)}:`
                        : `${JSON.stringify(key)}:`;
                emit(
                    `call void @js_sb_append(ptr ${sb}, ptr ${internString(prefix)})`,
                );
                const fptr = freshTemp("jfptr");
                const fval = freshTemp("jfval");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${val}, i64 ${info.offset}`,
                );
                emit(
                    `${fval} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
                if (info.type === PrimitiveType.NUMBER) {
                    emit(
                        `call void @js_sb_append_number(ptr ${sb}, double ${fval}, i1 true)`,
                    );
                } else {
                    const valJson = emitJsonStringify(fval, info.type);
                    emit(`call void @js_sb_append(ptr ${sb}, ptr ${valJson})`);
                }
                emitted++;
            }
            emit(
                `call void @js_sb_append(ptr ${sb}, ptr ${internString("}")})`,
            );
            const out = freshTemp("jobj_out");
            emit(`${out} = call ptr @js_sb_finish(ptr ${sb})`);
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
            emit(
                `br i1 ${isNull}, label %${nullLabel}, label %${notNullLabel}`,
            );

            emitLabel(nullLabel);
            emit(`store ptr ${internString("null")}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneLabel}`);

            emitLabel(notNullLabel);
            emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
            emit(`br i1 ${isUndef}, label %${undefLabel}, label %${someLabel}`);

            emitLabel(undefLabel);
            emit(
                `store ptr ${internString("undefined")}, ptr ${resPtr}, align 8`,
            );
            emit(`br label %${doneLabel}`);

            emitLabel(someLabel);
            if (type.inner !== PrimitiveType.VOID) {
                const innerVal = freshTemp("tostr_iv");
                emit(
                    `${innerVal} = extractvalue ${toLlvmType(type)} ${val}, 1`,
                );
                const innerStr = emitToString(innerVal, type.inner);
                emit(`store ptr ${innerStr}, ptr ${resPtr}, align 8`);
            } else {
                emit(
                    `store ptr ${internString("undefined")}, ptr ${resPtr}, align 8`,
                );
            }
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("tostr_out");
            emit(`${out} = load ptr, ptr ${resPtr}, align 8`);
            return out;
        }
        if (isOpaqueType(type)) {
            if (type.name === "URLSearchParams") {
                const tmp = freshTemp("usp_str");
                emit(`${tmp} = call ptr @js_usp_to_string(ptr ${val})`);
                return tmp;
            }
            return internString(`[object ${type.name}]`);
        }
        const tmp = freshTemp();
        if (type === PrimitiveType.NUMBER) {
            emit(`${tmp} = call ptr @js_number_to_string(double ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.BIGINT) {
            emit(`${tmp} = call ptr @js_bigint_to_string(ptr ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.REGEXP) {
            emit(`${tmp} = call ptr @js_regexp_to_string(ptr ${val})`);
            return tmp;
        }
        if (type === PrimitiveType.BUFFER) {
            emit(
                `${tmp} = call ptr @js_buffer_to_string(ptr ${val}, ptr ${internString("utf8")})`,
            );
            return tmp;
        }
        if (type === PrimitiveType.BOOLEAN) {
            emit(`${tmp} = call ptr @js_bool_to_string(i1 ${val})`);
            return tmp;
        }
        throw new Error(
            `Cannot convert type '${JSON.stringify(type)}' to string`,
        );
    }

    function emitToInt32(val) {
        const lo = freshTemp("i32lo");
        const hi = freshTemp("i32hi");
        const inRange = freshTemp("i32ok");
        const fastLabel = freshLabel("i32_fast");
        const slowLabel = freshLabel("i32_slow");
        const doneLabel = freshLabel("i32_done");

        emit(`${lo} = fcmp oge double ${val}, -4611686018427387904.0`);
        emit(`${hi} = fcmp ole double ${val}, 4611686018427387904.0`);
        emit(`${inRange} = and i1 ${lo}, ${hi}`);
        emit(`br i1 ${inRange}, label %${fastLabel}, label %${slowLabel}`);

        emitLabel(fastLabel);
        const fast64 = freshTemp("i64f");
        const fastVal = freshTemp("i32f");
        emit(`${fast64} = fptosi double ${val} to i64`);
        emit(`${fastVal} = trunc i64 ${fast64} to i32`);
        emit(`br label %${doneLabel}`);

        emitLabel(slowLabel);
        const slowVal = freshTemp("i32s");
        emit(`${slowVal} = call i32 @js_to_int32(double ${val})`);
        emit(`br label %${doneLabel}`);

        emitLabel(doneLabel);
        const out = freshTemp("i32");
        emit(
            `${out} = phi i32 [ ${fastVal}, %${fastLabel} ], [ ${slowVal}, %${slowLabel} ]`,
        );
        return out;
    }

    function emitBitwiseBinaryI32(op, li, ri) {
        if (op === "&") {
            const res = freshTemp();
            emit(`${res} = and i32 ${li}, ${ri}`);
            return res;
        }
        if (op === "|") {
            const res = freshTemp();
            emit(`${res} = or i32 ${li}, ${ri}`);
            return res;
        }
        if (op === "^") {
            const res = freshTemp();
            emit(`${res} = xor i32 ${li}, ${ri}`);
            return res;
        }
        const shiftAmt = freshTemp();
        const res = freshTemp();
        emit(`${shiftAmt} = and i32 ${ri}, 31`);
        if (op === "<<") {
            emit(`${res} = shl i32 ${li}, ${shiftAmt}`);
            return res;
        }
        if (op === ">>") {
            emit(`${res} = ashr i32 ${li}, ${shiftAmt}`);
            return res;
        }
        if (op === ">>>") {
            emit(`${res} = lshr i32 ${li}, ${shiftAmt}`);
            return res;
        }
        throw new Error(`Unsupported bitwise operator: ${op}`);
    }

    function emitExprAsInt32(expr) {
        if (expr.type === "NumberLiteral") {
            return String(expr.value | 0);
        }
        if (expr.type === "Identifier" && expr.symbol) {
            if (fn.i32Symbols?.has(expr.symbol)) {
                const ptr = fn.emitSymPtr(expr.symbol);
                const tmp = freshTemp("v32");
                emit(`${tmp} = load i32, ptr ${ptr}, align 4`);
                return tmp;
            }
            if (fn.i64Symbols?.has(expr.symbol)) {
                const ptr = fn.emitSymPtr(expr.symbol);
                const v64 = freshTemp("v64");
                const v32 = freshTemp("v32");
                emit(`${v64} = load i64, ptr ${ptr}, align 8`);
                emit(`${v32} = trunc i64 ${v64} to i32`);
                return v32;
            }
        }
        if (expr.type === "UnaryExpr" && expr.operator === "~") {
            const a = emitExprAsInt32(expr.argument);
            const tmp = freshTemp("bnot");
            emit(`${tmp} = xor i32 ${a}, -1`);
            return tmp;
        }
        if (
            expr.type === "UnaryExpr" &&
            expr.operator === "-" &&
            expr.argument.type === "NumberLiteral"
        ) {
            return String(-expr.argument.value | 0);
        }
        if (expr.type === "BinaryExpr") {
            const op = expr.operator;
            if (
                op === "|" &&
                expr.right.type === "NumberLiteral" &&
                (expr.right.value | 0) === 0
            ) {
                return emitExprAsInt32(expr.left);
            }
            if (
                op === "|" &&
                expr.left.type === "NumberLiteral" &&
                (expr.left.value | 0) === 0
            ) {
                return emitExprAsInt32(expr.right);
            }
            if (
                op === "&" ||
                op === "|" ||
                op === "^" ||
                op === "<<" ||
                op === ">>" ||
                op === ">>>"
            ) {
                const li = emitExprAsInt32(expr.left);
                const ri = emitExprAsInt32(expr.right);
                return emitBitwiseBinaryI32(op, li, ri);
            }
        }
        return emitToInt32(fn.emitExpression(expr));
    }

    function emitBitwiseBinary(op, lhs, rhs) {
        const li = emitToInt32(lhs);
        const ri = emitToInt32(rhs);
        const resI32 = emitBitwiseBinaryI32(op, li, ri);
        const resF64 = freshTemp();
        if (op === ">>>") {
            emit(`${resF64} = uitofp i32 ${resI32} to double`);
        } else {
            emit(`${resF64} = sitofp i32 ${resI32} to double`);
        }
        return resF64;
    }

    return {
        emitCoerceValue,
        emitExtractTag,
        emitPrintValue,
        emitEquals,
        emitKeyToBits,
        emitJsonStringify,
        emitToString,
        emitToInt32,
        emitExprAsInt32,
        emitBitwiseBinaryI32,
        emitBitwiseBinary,
    };
}
