import { PrimitiveType } from "../analyzer.js";
import {
    alignOf,
    getObjectLayout,
    getStructLayout,
    isClassType,
    isNullableType,
    isNullishType,
    sizeOf,
    toLlvmType,
} from "./layout.js";

export function emitCallExpr(fn, expr) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        internString,
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlineAlloc,
        emitInlinePushSlot,
        tryEmitExprAsI64,
        int64Fns,
        emitExpression,
        promises,
        values,
    } = fn;
    const { emitCoerceValue, emitExtractTag, emitPrintValue, emitEquals, emitKeyToBits, emitJsonStringify, emitToString } = values;

    function emitCallbackTarget(cbNode) {
        if (cbNode.type === "FunctionExpr" && cbNode.fnInfo) {
            if (cbNode.fnInfo.captures.length === 0) {
                return { fnTarget: `@${cbNode.fnInfo.llvmName}`, envPtr: "null" };
            }
            const cbVal = emitExpression(cbNode);
            const envPtr = freshTemp("cb_env");
            emit(`${envPtr} = extractvalue { ptr, ptr } ${cbVal}, 1`);
            return { fnTarget: `@${cbNode.fnInfo.llvmName}`, envPtr };
        }
        if (cbNode.type === "Identifier" && cbNode.fnRef) {
            return { fnTarget: `@${cbNode.fnRef.llvmName}`, envPtr: "null" };
        }
        if (cbNode.type === "Identifier" && cbNode.symbol?.directFnInfo) {
            const directFn = cbNode.symbol.directFnInfo;
            if (directFn.captures.length === 0) {
                return { fnTarget: `@${directFn.llvmName}`, envPtr: "null" };
            }
            const cbVal = emitExpression(cbNode);
            const envPtr = freshTemp("cb_env");
            emit(`${envPtr} = extractvalue { ptr, ptr } ${cbVal}, 1`);
            return { fnTarget: `@${directFn.llvmName}`, envPtr };
        }
        const cbVal = emitExpression(cbNode);
        const fnPtr = freshTemp("cb_fn");
        const envPtr = freshTemp("cb_env");
        emit(`${fnPtr} = extractvalue { ptr, ptr } ${cbVal}, 0`);
        emit(`${envPtr} = extractvalue { ptr, ptr } ${cbVal}, 1`);
        return { fnTarget: fnPtr, envPtr };
    }

    if (expr.isBuiltinConsoleLog) {
        const evaluated = expr.args.map((arg) => ({
            val: emitExpression(arg),
            type: arg.inferredType,
        }));
        if (expr.consoleStderr) {
            emit("call void @js_set_stderr(i1 true)");
        }
        for (let i = 0; i < evaluated.length; i++) {
            if (i > 0) emit("call void @js_print_space()");
            emitPrintValue(evaluated[i].val, evaluated[i].type, false);
        }
        emit("call void @js_print_newline()");
        if (expr.consoleStderr) {
            emit("call void @js_set_stderr(i1 false)");
        }
        return null;
    }

    if (expr.mathMethod) {
        const m = expr.mathMethod;
        if (m === "random") {
            const tmp = freshTemp("rnd");
            emit(`${tmp} = call double @js_math_random()`);
            return tmp;
        }
        if (m === "pow") {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            const tmp = freshTemp("pow");
            emit(`${tmp} = call double @js_pow(double ${a}, double ${b})`);
            return tmp;
        }
        if (m === "min" || m === "max") {
            let acc = emitExpression(expr.args[0]);
            for (let i = 1; i < expr.args.length; i++) {
                const rhs = emitExpression(expr.args[i]);
                const next = freshTemp(m);
                emit(`${next} = call double @js_math_${m}(double ${acc}, double ${rhs})`);
                acc = next;
            }
            return acc;
        }
        const argVal = emitExpression(expr.args[0]);
        const tmp = freshTemp(m);
        const intrinsic =
            m === "sqrt" ? "@llvm.sqrt.f64"
                : m === "abs" ? "@llvm.fabs.f64"
                    : m === "floor" ? "@llvm.floor.f64"
                        : m === "ceil" ? "@llvm.ceil.f64"
                            : m === "trunc" ? "@llvm.trunc.f64"
                                : null;
        if (intrinsic) {
            emit(`${tmp} = call double ${intrinsic}(double ${argVal})`);
        } else {
            emit(`${tmp} = call double @js_math_${m}(double ${argVal})`);
        }
        return tmp;
    }

    if (expr.promiseStatic === "resolve") {
        const valType = expr.inferredType.value;
        const valBytes = valType === PrimitiveType.VOID ? 0 : sizeOf(valType);
        const pPtr = freshTemp("prom");
        emit(`${pPtr} = call ptr @js_promise_new(i64 ${valBytes})`);
        if (valType !== PrimitiveType.VOID) {
            const val = emitExpression(expr.args[0]);
            const slot = freshTemp("pslot");
            emit(`${slot} = call ptr @js_promise_fulfill_slot(ptr ${pPtr})`);
            emit(`store ${toLlvmType(valType)} ${val}, ptr ${slot}, align ${alignOf(valType)}`);
        }
        emit(`call void @js_promise_notify_fulfilled(ptr ${pPtr})`);
        return pPtr;
    }

    if (expr.promiseStatic === "reject") {
        const valType = expr.inferredType.value;
        const valBytes = valType === PrimitiveType.VOID ? 0 : sizeOf(valType);
        const pPtr = freshTemp("prom");
        const errVal = emitExpression(expr.args[0]);
        emit(`${pPtr} = call ptr @js_promise_new(i64 ${valBytes})`);
        emit(`call void @js_promise_reject(ptr ${pPtr}, ptr ${errVal})`);
        return pPtr;
    }

    if (expr.promiseMethod) {
        const pPtr = emitExpression(expr.promiseObject);
        const cbVal = emitExpression(expr.args[0]);
        const inValType = expr.promiseObject.inferredType.value;
        const outValType = expr.inferredType.value;
        const outBytes = outValType === PrimitiveType.VOID ? 0 : sizeOf(outValType);

        const nextP = freshTemp("nprom");
        emit(`${nextP} = call ptr @js_promise_new(i64 ${outBytes})`);

        const hasRejectCb = expr.promiseMethod === "then" && expr.args.length === 2;
        const tenvSize = hasRejectCb ? 48 : 32;
        const tenv = freshTemp("tenv");
        emit(`${tenv} = call ptr @js_alloc(i64 ${tenvSize})`);
        const s0 = freshTemp("ts0");
        const s1 = freshTemp("ts1");
        const s2 = freshTemp("ts2");
        emit(`${s0} = getelementptr inbounds i8, ptr ${tenv}, i64 0`);
        emit(`store ptr ${pPtr}, ptr ${s0}, align 8`);
        emit(`${s1} = getelementptr inbounds i8, ptr ${tenv}, i64 8`);
        emit(`store ptr ${nextP}, ptr ${s1}, align 8`);
        emit(`${s2} = getelementptr inbounds i8, ptr ${tenv}, i64 16`);
        emit(`store { ptr, ptr } ${cbVal}, ptr ${s2}, align 8`);
        if (hasRejectCb) {
            const rejCbVal = emitExpression(expr.args[1]);
            const s3 = freshTemp("ts3");
            emit(`${s3} = getelementptr inbounds i8, ptr ${tenv}, i64 32`);
            emit(`store { ptr, ptr } ${rejCbVal}, ptr ${s3}, align 8`);
        }

        const helperName = expr.promiseMethod === "then"
            ? promises.emitThenHelper(inValType, expr.args[0].inferredType.ret, expr.callbackArity, outValType, expr.flattensPromise, hasRejectCb, expr.rejectCallbackArity ?? 1)
            : promises.emitCatchHelper(outValType, expr.callbackArity);

        emit(`call void @js_promise_add_reaction(ptr ${pPtr}, ptr ${helperName}, ptr ${tenv}, ptr ${nextP})`);
        return nextP;
    }

    if (expr.isArrayIsArray) {
        emitExpression(expr.args[0]);
        return expr.isArrayResult ? "true" : "false";
    }

    if (expr.arrayFromMode) {
        const outElemType = expr.inferredType.elem;
        const outElemLlvm = toLlvmType(outElemType);
        const outElemAlign = alignOf(outElemType);
        const outArr = freshTemp("afrom");

        if (expr.arrayFromMode === "arrayLike") {
            const srcObj = emitExpression(expr.args[0]);
            const srcLayout = getStructLayout(expr.args[0].inferredType);
            const lenInfo = srcLayout.fieldMap.get("length");
            const lenPtr = freshTemp("lfptr");
            const lenD = freshTemp("lend");
            const lenI64 = freshTemp("leni");
            emit(`${lenPtr} = getelementptr inbounds i8, ptr ${srcObj}, i64 ${lenInfo.offset}`);
            emit(`${lenD} = load double, ptr ${lenPtr}, align 8`);
            emit(`${lenI64} = call i64 @js_to_index(double ${lenD})`);
            emit(`${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${lenI64})`);

            if (expr.args.length === 2) {
                const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);
                const outData = emitLoadArrayData(outArr);

                const idxPtr = emitAlloca(freshName("af_idx"), PrimitiveType.STRING);
                emit(`store i64 0, ptr ${idxPtr}, align 8`);
                const condLabel = freshLabel("af_cond");
                const bodyLabel = freshLabel("af_body");
                const doneLabel = freshLabel("af_done");

                emit(`br label %${condLabel}`);
                emitLabel(condLabel);
                const curIdx = freshTemp("afi");
                const more = freshTemp("afm");
                emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
                emit(`${more} = icmp slt i64 ${curIdx}, ${lenI64}`);
                emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

                emitLabel(bodyLabel);
                const cbArgs = [`ptr ${envPtr}`];
                if (expr.callbackArity >= 1) cbArgs.push("i8 2");
                if (expr.callbackArity >= 2) {
                    const idxD = freshTemp("afi_d");
                    emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                    cbArgs.push(`double ${idxD}`);
                }
                const itemVal = freshTemp("af_val");
                const slot = emitUncheckedElemPtr(outData, curIdx, outElemType);
                emit(`${itemVal} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`);
                emit(`store ${outElemLlvm} ${itemVal}, ptr ${slot}, align ${outElemAlign}, !tbaa !4`);

                const nextIdx = freshTemp("af_next");
                emit(`${nextIdx} = add i64 ${curIdx}, 1`);
                emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                emit(`br label %${condLabel}`);
                emitLabel(doneLabel);
            }
            return outArr;
        }

        const srcArr = emitExpression(expr.args[0]);
        const lenI64 = emitLoadArrayLen(srcArr);
        if (expr.args.length === 1) {
            emit(`${outArr} = call ptr @js_array_slice(ptr ${srcArr}, double 0.0, i1 false, double 0.0)`);
            return outArr;
        }

        const srcElemType = expr.args[0].inferredType.elem;
        const srcElemLlvm = toLlvmType(srcElemType);
        const srcElemAlign = alignOf(srcElemType);
        emit(`${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${lenI64})`);
        const srcData = emitLoadArrayData(srcArr);
        const outData = emitLoadArrayData(outArr);
        const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);

        const idxPtr = emitAlloca(freshName("af_idx"), PrimitiveType.STRING);
        emit(`store i64 0, ptr ${idxPtr}, align 8`);
        const condLabel = freshLabel("af_cond");
        const bodyLabel = freshLabel("af_body");
        const doneLabel = freshLabel("af_done");

        emit(`br label %${condLabel}`);
        emitLabel(condLabel);
        const curIdx = freshTemp("afi");
        const more = freshTemp("afm");
        emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
        emit(`${more} = icmp slt i64 ${curIdx}, ${lenI64}`);
        emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

        emitLabel(bodyLabel);
        const cbArgs = [`ptr ${envPtr}`];
        if (expr.callbackArity >= 1) {
            const sptr = emitUncheckedElemPtr(srcData, curIdx, srcElemType);
            const sval = freshTemp("afsval");
            emit(`${sval} = load ${srcElemLlvm}, ptr ${sptr}, align ${srcElemAlign}, !tbaa !4`);
            cbArgs.push(`${srcElemLlvm} ${sval}`);
        }
        if (expr.callbackArity >= 2) {
            const idxD = freshTemp("afi_d");
            emit(`${idxD} = sitofp i64 ${curIdx} to double`);
            cbArgs.push(`double ${idxD}`);
        }
        const itemVal = freshTemp("af_val");
        const slot = emitUncheckedElemPtr(outData, curIdx, outElemType);
        emit(`${itemVal} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`);
        emit(`store ${outElemLlvm} ${itemVal}, ptr ${slot}, align ${outElemAlign}, !tbaa !4`);

        const nextIdx = freshTemp("af_next");
        emit(`${nextIdx} = add i64 ${curIdx}, 1`);
        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
        emit(`br label %${condLabel}`);
        emitLabel(doneLabel);
        return outArr;
    }

    if (expr.objectMethod) {
        const m = expr.objectMethod;
        if (m === "identity") {
            return emitExpression(expr.args[0]);
        }
        if (m === "is") {
            const aVal = emitExpression(expr.args[0]);
            const bVal = emitExpression(expr.args[1]);
            if (expr.objectIsAlwaysFalse) return "false";
            const aType = expr.args[0].inferredType;
            const bType = expr.args[1].inferredType;

            const emitSameValue = (av, bv, t) => {
                if (t === PrimitiveType.NUMBER) {
                    const aNan = freshTemp("anan");
                    const bNan = freshTemp("bnan");
                    const bothNan = freshTemp("bnans");
                    const ab = freshTemp("ab");
                    const bb = freshTemp("bb");
                    const bitsEq = freshTemp("beq");
                    const res = freshTemp("ois");
                    emit(`${aNan} = fcmp uno double ${av}, ${av}`);
                    emit(`${bNan} = fcmp uno double ${bv}, ${bv}`);
                    emit(`${bothNan} = and i1 ${aNan}, ${bNan}`);
                    emit(`${ab} = bitcast double ${av} to i64`);
                    emit(`${bb} = bitcast double ${bv} to i64`);
                    emit(`${bitsEq} = icmp eq i64 ${ab}, ${bb}`);
                    emit(`${res} = or i1 ${bothNan}, ${bitsEq}`);
                    return res;
                }
                return emitEquals(av, bv, t);
            };

            if (expr.objectIsNullish) {
                const aTag = emitExtractTag(aVal, aType);
                const bTag = emitExtractTag(bVal, bType);
                if (isNullishType(aType) || isNullishType(bType)) {
                    const res = freshTemp("ois");
                    emit(`${res} = icmp eq i8 ${aTag}, ${bTag}`);
                    return res;
                }
                const resPtr = emitAlloca(freshName("ois_r"), PrimitiveType.BOOLEAN);
                const tagsEq = freshTemp("teq");
                const bothPresent = freshTemp("bp");
                const isOne = freshTemp("isone");
                const cmpInner = freshLabel("ois_inner");
                const doneLabel = freshLabel("ois_done");
                emit(`${tagsEq} = icmp eq i8 ${aTag}, ${bTag}`);
                emit(`store i1 ${tagsEq}, ptr ${resPtr}, align 1`);
                emit(`${isOne} = icmp eq i8 ${aTag}, 1`);
                emit(`${bothPresent} = and i1 ${tagsEq}, ${isOne}`);
                emit(`br i1 ${bothPresent}, label %${cmpInner}, label %${doneLabel}`);

                emitLabel(cmpInner);
                const av = isNullableType(aType) ? (() => { const t = freshTemp("oa"); emit(`${t} = extractvalue ${toLlvmType(aType)} ${aVal}, 1`); return t; })() : aVal;
                const bv = isNullableType(bType) ? (() => { const t = freshTemp("ob"); emit(`${t} = extractvalue ${toLlvmType(bType)} ${bVal}, 1`); return t; })() : bVal;
                const innerT = isNullableType(aType) ? aType.inner : bType.inner;
                if (innerT !== PrimitiveType.VOID) {
                    const innerEq = emitSameValue(av, bv, innerT);
                    emit(`store i1 ${innerEq}, ptr ${resPtr}, align 1`);
                }
                emit(`br label %${doneLabel}`);

                emitLabel(doneLabel);
                const out = freshTemp("ois_out");
                emit(`${out} = load i1, ptr ${resPtr}, align 1`);
                return out;
            }
            return emitSameValue(aVal, bVal, aType);
        }

        if (m === "keys") {
            emitExpression(expr.args[0]);
            const objType = expr.args[0].inferredType;
            const layout = getStructLayout(objType);
            const keys = isClassType(objType)
                ? layout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                : [...objType.fields.keys()];
            const arrPtr = freshTemp("okeys");
            emit(`${arrPtr} = call ptr @js_array_new(i64 8, i64 ${Math.max(4, keys.length)})`);
            for (const k of keys) {
                const slot = emitInlinePushSlot(arrPtr, PrimitiveType.STRING);
                emit(`store ptr ${internString(k)}, ptr ${slot}, align 8, !tbaa !4`);
            }
            return arrPtr;
        }

        if (m === "values") {
            const objPtr = emitExpression(expr.args[0]);
            const objType = expr.args[0].inferredType;
            const layout = getStructLayout(objType);
            const keys = isClassType(objType)
                ? layout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                : [...objType.fields.keys()];
            const elemType = expr.inferredType.elem;
            const elemLlvm = toLlvmType(elemType);
            const elemAlign = alignOf(elemType);
            const arrPtr = freshTemp("ovals");
            emit(`${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, keys.length)})`);
            for (const k of keys) {
                const info = layout.fieldMap.get(k);
                const fptr = freshTemp("ofp");
                const rawVal = freshTemp("ofv");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
                emit(`${rawVal} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);
                const val = emitCoerceValue(rawVal, info.type, elemType);
                const slot = emitInlinePushSlot(arrPtr, elemType);
                emit(`store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`);
            }
            return arrPtr;
        }

        if (m === "hasOwn") {
            emitExpression(expr.args[0]);
            const objType = expr.args[0].inferredType;
            const layout = getStructLayout(objType);
            const keys = isClassType(objType)
                ? layout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                : [...objType.fields.keys()];
            if (expr.args[1].type === "StringLiteral") {
                return keys.includes(expr.args[1].value) ? "true" : "false";
            }
            const needle = emitExpression(expr.args[1]);
            if (keys.length === 0) return "false";
            let acc = freshTemp("ho");
            emit(`${acc} = call i1 @js_string_eq(ptr ${needle}, ptr ${internString(keys[0])})`);
            for (let i = 1; i < keys.length; i++) {
                const eq = freshTemp("ho");
                const next = freshTemp("ho");
                emit(`${eq} = call i1 @js_string_eq(ptr ${needle}, ptr ${internString(keys[i])})`);
                emit(`${next} = or i1 ${acc}, ${eq}`);
                acc = next;
            }
            return acc;
        }

        if (m === "assignClone" || m === "assignMutate") {
            const dstLayout = getStructLayout(expr.inferredType);
            const dstPtr = m === "assignClone"
                ? emitInlineAlloc(dstLayout.totalSize)
                : emitExpression(expr.args[0]);
            for (let i = 1; i < expr.args.length; i++) {
                const srcPtr = emitExpression(expr.args[i]);
                const srcType = expr.args[i].inferredType;
                const srcLayout = getStructLayout(srcType);
                const srcKeys = isClassType(srcType)
                    ? srcLayout.insertionOrderKeys.filter((k) => !k.startsWith("#"))
                    : [...srcType.fields.keys()];
                for (const k of srcKeys) {
                    const sInfo = srcLayout.fieldMap.get(k);
                    const dInfo = dstLayout.fieldMap.get(k);
                    const sptr = freshTemp("as_sp");
                    const sval = freshTemp("as_sv");
                    const dptr = freshTemp("as_dp");
                    emit(`${sptr} = getelementptr inbounds i8, ptr ${srcPtr}, i64 ${sInfo.offset}`);
                    emit(`${sval} = load ${sInfo.llvmType}, ptr ${sptr}, align ${sInfo.align}`);
                    const cval = emitCoerceValue(sval, sInfo.type, dInfo.type);
                    emit(`${dptr} = getelementptr inbounds i8, ptr ${dstPtr}, i64 ${dInfo.offset}`);
                    emit(`store ${dInfo.llvmType} ${cval}, ptr ${dptr}, align ${dInfo.align}`);
                }
            }
            return dstPtr;
        }
    }

    if (expr.isJsonStringify) {
        const arg = expr.args[0];
        const val = emitExpression(arg);
        return emitJsonStringify(val, arg.inferredType);
    }

    if (expr.mapMethod) {
        const mapPtr = emitExpression(expr.mapObject);
        const mapType = expr.mapObject.inferredType;
        const m = expr.mapMethod;

        if (m === "clear") {
            emit(`call void @js_map_clear(ptr ${mapPtr})`);
            return null;
        }
        const keyVal = emitExpression(expr.args[0]);
        const keyBits = emitKeyToBits(keyVal, mapType.key);

        if (m === "has") {
            const tmp = freshTemp("mhas");
            emit(`${tmp} = call i1 @js_map_has(ptr ${mapPtr}, i64 ${keyBits})`);
            return tmp;
        }
        if (m === "delete") {
            const tmp = freshTemp("mdel");
            emit(`${tmp} = call i1 @js_map_delete(ptr ${mapPtr}, i64 ${keyBits})`);
            return tmp;
        }
        if (m === "get") {
            const slot = freshTemp("mslot");
            const tmp = freshTemp("mval");
            emit(`${slot} = call ptr @js_map_get_slot(ptr ${mapPtr}, i64 ${keyBits})`);
            emit(`${tmp} = load ${toLlvmType(mapType.val)}, ptr ${slot}, align ${alignOf(mapType.val)}`);
            return tmp;
        }
        if (m === "set") {
            const val = emitExpression(expr.args[1]);
            const slot = freshTemp("mslot");
            emit(`${slot} = call ptr @js_map_set_slot(ptr ${mapPtr}, i64 ${keyBits})`);
            emit(`store ${toLlvmType(mapType.val)} ${val}, ptr ${slot}, align ${alignOf(mapType.val)}`);
            return mapPtr;
        }
    }

    if (expr.setMethod) {
        const setPtr = emitExpression(expr.setObject);
        const setType = expr.setObject.inferredType;
        const m = expr.setMethod;

        if (m === "clear") {
            emit(`call void @js_map_clear(ptr ${setPtr})`);
            return null;
        }
        const elemVal = emitExpression(expr.args[0]);
        const keyBits = emitKeyToBits(elemVal, setType.elem);

        if (m === "add") {
            const ignored = freshTemp("sadd");
            emit(`${ignored} = call ptr @js_map_set_slot(ptr ${setPtr}, i64 ${keyBits})`);
            return setPtr;
        }
        if (m === "has") {
            const tmp = freshTemp("shas");
            emit(`${tmp} = call i1 @js_map_has(ptr ${setPtr}, i64 ${keyBits})`);
            return tmp;
        }
        if (m === "delete") {
            const tmp = freshTemp("sdel");
            emit(`${tmp} = call i1 @js_map_delete(ptr ${setPtr}, i64 ${keyBits})`);
            return tmp;
        }
    }

    if (expr.builtinGlobal) {
        const b = expr.builtinGlobal;
        if (b === "setTimeout") {
            const cbVal = emitExpression(expr.args[0]);
            const delay = expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const fnPtr = freshTemp("tfn");
            const envPtr = freshTemp("tenv");
            const idTmp = freshTemp("tid");
            emit(`${fnPtr} = extractvalue { ptr, ptr } ${cbVal}, 0`);
            emit(`${envPtr} = extractvalue { ptr, ptr } ${cbVal}, 1`);
            emit(`${idTmp} = call double @js_set_timeout(ptr ${fnPtr}, ptr ${envPtr}, double ${delay})`);
            return idTmp;
        }
        if (b === "clearTimeout") {
            const idVal = emitExpression(expr.args[0]);
            emit(`call void @js_clear_timeout(double ${idVal})`);
            return null;
        }
        if (b === "String.fromCharCode") {
            const code = emitExpression(expr.args[0]);
            const tmp = freshTemp("chr");
            emit(`${tmp} = call ptr @js_string_from_char_code(double ${code})`);
            return tmp;
        }
        if (b === "parseInt") {
            const s = emitExpression(expr.args[0]);
            const hasRadix = expr.args.length === 2 ? "true" : "false";
            const radix = expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const tmp = freshTemp("pi");
            emit(`${tmp} = call double @js_parse_int(ptr ${s}, i1 ${hasRadix}, double ${radix})`);
            return tmp;
        }
        if (b === "parseFloat") {
            const s = emitExpression(expr.args[0]);
            const tmp = freshTemp("pf");
            emit(`${tmp} = call double @js_parse_float(ptr ${s})`);
            return tmp;
        }
        if (b === "isNaN") {
            const v = emitExpression(expr.args[0]);
            const tmp = freshTemp("nan");
            emit(`${tmp} = call i1 @js_is_nan(double ${v})`);
            return tmp;
        }
        if (b === "isFinite") {
            const v = emitExpression(expr.args[0]);
            const tmp = freshTemp("fin");
            emit(`${tmp} = call i1 @js_is_finite(double ${v})`);
            return tmp;
        }
        if (b === "Number.isInteger") {
            const v = emitExpression(expr.args[0]);
            const tmp = freshTemp("isint");
            emit(`${tmp} = call i1 @js_is_integer(double ${v})`);
            return tmp;
        }
    }

    if (expr.stringMethod) {
        const s = emitExpression(expr.stringObject);
        const m = expr.stringMethod;
        const tmp = freshTemp("str");

        if (m === "trim") {
            emit(`${tmp} = call ptr @js_string_trim(ptr ${s})`);
            return tmp;
        }
        if (m === "toUpperCase") {
            emit(`${tmp} = call ptr @js_string_to_upper(ptr ${s})`);
            return tmp;
        }
        if (m === "toLowerCase") {
            emit(`${tmp} = call ptr @js_string_to_lower(ptr ${s})`);
            return tmp;
        }
        if (m === "slice" || m === "substring") {
            const start = emitExpression(expr.args[0]);
            const hasEnd = expr.args.length === 2 ? "true" : "false";
            const end = expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            emit(`${tmp} = call ptr @js_string_${m}(ptr ${s}, double ${start}, i1 ${hasEnd}, double ${end})`);
            return tmp;
        }
        if (m === "repeat") {
            const count = emitExpression(expr.args[0]);
            emit(`${tmp} = call ptr @js_string_repeat(ptr ${s}, double ${count})`);
            return tmp;
        }
        if (m === "charCodeAt") {
            const idx = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_string_char_code_at(ptr ${s}, double ${idx})`);
            return tmp;
        }
        if (m === "indexOf") {
            const needle = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_string_index_of(ptr ${s}, ptr ${needle})`);
            return tmp;
        }
        if (m === "includes") {
            const needle = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_includes(ptr ${s}, ptr ${needle})`);
            return tmp;
        }
        if (m === "startsWith") {
            const prefix = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_starts_with(ptr ${s}, ptr ${prefix})`);
            return tmp;
        }
        if (m === "endsWith") {
            const suffix = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_ends_with(ptr ${s}, ptr ${suffix})`);
            return tmp;
        }
        if (m === "split") {
            const sep = emitExpression(expr.args[0]);
            emit(`${tmp} = call ptr @js_string_split(ptr ${s}, ptr ${sep})`);
            return tmp;
        }
        if (m === "replace" || m === "replaceAll") {
            const search = emitExpression(expr.args[0]);
            const rep = emitExpression(expr.args[1]);
            const allFlag = m === "replaceAll" ? "true" : "false";
            emit(`${tmp} = call ptr @js_string_replace(ptr ${s}, ptr ${search}, ptr ${rep}, i1 ${allFlag})`);
            return tmp;
        }
    }

    if (expr.arrayMethod) {
        const arrPtr = emitExpression(expr.arrayObject);
        const arrType = expr.arrayObject.inferredType;
        const elemType = arrType.elem;
        const elemLlvm = toLlvmType(elemType);
        const elemAlign = alignOf(elemType);
        const method = expr.arrayMethod;

        if (method === "push") {
            for (const arg of expr.args) {
                const rawVal = emitExpression(arg);
                const val = emitCoerceValue(rawVal, arg.inferredType, elemType);
                const slot = emitInlinePushSlot(arrPtr, elemType);
                emit(`store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`);
            }
            const newLenI64 = emitLoadArrayLen(arrPtr);
            const newLen = freshTemp("len");
            emit(`${newLen} = sitofp i64 ${newLenI64} to double`);
            return newLen;
        }

        if (method === "pop") {
            const slot = freshTemp("slot");
            const val = freshTemp("popped");
            emit(`${slot} = call ptr @js_array_pop_slot(ptr ${arrPtr})`);
            emit(`${val} = load ${elemLlvm}, ptr ${slot}, align ${elemAlign}`);
            return val;
        }

        if (method === "shift") {
            const slot = freshTemp("slot");
            const val = freshTemp("shifted");
            emit(`${slot} = call ptr @js_array_shift_slot(ptr ${arrPtr})`);
            emit(`${val} = load ${elemLlvm}, ptr ${slot}, align ${elemAlign}`);
            return val;
        }

        if (method === "unshift") {
            const vals = expr.args.map((arg) => emitExpression(arg));
            for (let i = vals.length - 1; i >= 0; i--) {
                const slot = freshTemp("slot");
                emit(`${slot} = call ptr @js_array_unshift_slot(ptr ${arrPtr})`);
                emit(`store ${elemLlvm} ${vals[i]}, ptr ${slot}, align ${elemAlign}`);
            }
            const newLen = freshTemp("len");
            emit(`${newLen} = call double @js_array_length(ptr ${arrPtr})`);
            return newLen;
        }

        if (method === "some" || method === "every") {
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[0]);
            const len = emitLoadArrayLen(arrPtr);
            const idxPtr = emitAlloca(freshName("se_idx"), PrimitiveType.STRING);
            const resPtr = emitAlloca(freshName("se_res"), PrimitiveType.BOOLEAN);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(`store i1 ${method === "every" ? "true" : "false"}, ptr ${resPtr}, align 1`);

            const condLabel = freshLabel("se_cond");
            const bodyLabel = freshLabel("se_body");
            const earlyLabel = freshLabel("se_early");
            const nextLabel = freshLabel("se_next");
            const doneLabel = freshLabel("se_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("si");
            const more = freshTemp("smore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const dataPtr = emitLoadArrayData(arrPtr);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            const itemVal = freshTemp("sitem");
            emit(`${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`);
            const cbArgs = [`ptr ${envPtr}`, `${elemLlvm} ${itemVal}`];
            if (expr.callbackArity === 2) {
                const idxD = freshTemp("si_d");
                emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                cbArgs.push(`double ${idxD}`);
            }
            const pred = freshTemp("spred");
            emit(`${pred} = call i1 ${fnTarget}(${cbArgs.join(", ")})`);
            if (method === "some") {
                emit(`br i1 ${pred}, label %${earlyLabel}, label %${nextLabel}`);
            } else {
                emit(`br i1 ${pred}, label %${nextLabel}, label %${earlyLabel}`);
            }

            emitLabel(earlyLabel);
            emit(`store i1 ${method === "some" ? "true" : "false"}, ptr ${resPtr}, align 1`);
            emit(`br label %${doneLabel}`);

            emitLabel(nextLabel);
            const nextIdx = freshTemp("snext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("se_out");
            emit(`${out} = load i1, ptr ${resPtr}, align 1`);
            return out;
        }

        if (method === "reduce") {
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[0]);
            const initVal = emitExpression(expr.args[1]);
            const accType = expr.inferredType;
            const accLlvm = toLlvmType(accType);
            const accAlign = alignOf(accType);

            const len = emitLoadArrayLen(arrPtr);
            const idxPtr = emitAlloca(freshName("red_idx"), PrimitiveType.STRING);
            const accPtr = emitAlloca(freshName("red_acc"), accType);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(`store ${accLlvm} ${initVal}, ptr ${accPtr}, align ${accAlign}`);

            const condLabel = freshLabel("red_cond");
            const bodyLabel = freshLabel("red_body");
            const doneLabel = freshLabel("red_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("ri");
            const more = freshTemp("rmore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const curAcc = freshTemp("racc");
            const dataPtr = emitLoadArrayData(arrPtr);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            const itemVal = freshTemp("ritem");
            emit(`${curAcc} = load ${accLlvm}, ptr ${accPtr}, align ${accAlign}`);
            emit(`${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`);
            const cbArgs = [`ptr ${envPtr}`, `${accLlvm} ${curAcc}`, `${elemLlvm} ${itemVal}`];
            if (expr.callbackArity === 3) {
                const idxD = freshTemp("ri_d");
                emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                cbArgs.push(`double ${idxD}`);
            }
            const nextAcc = freshTemp("rnext_acc");
            emit(`${nextAcc} = call ${accLlvm} ${fnTarget}(${cbArgs.join(", ")})`);
            emit(`store ${accLlvm} ${nextAcc}, ptr ${accPtr}, align ${accAlign}`);

            const nextIdx = freshTemp("rnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("red_out");
            emit(`${out} = load ${accLlvm}, ptr ${accPtr}, align ${accAlign}`);
            return out;
        }

        if (method === "sort") {
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[0]);
            const len = emitLoadArrayLen(arrPtr);
            const sortDone = freshLabel("sort_done");
            const sortStart = freshLabel("sort_start");
            const needSort = freshTemp("sneed");
            emit(`${needSort} = icmp sgt i64 ${len}, 1`);
            emit(`br i1 ${needSort}, label %${sortStart}, label %${sortDone}`);

            emitLabel(sortStart);
            const elemSize = sizeOf(elemType);
            const totalBytes = freshTemp("sbytes");
            const origData = emitLoadArrayData(arrPtr);
            const tmpBuf = freshTemp("stmp");
            emit(`${totalBytes} = mul i64 ${len}, ${elemSize}`);
            emit(`${tmpBuf} = call ptr @malloc(i64 ${totalBytes})`);

            const srcBufPtr = emitAlloca(freshName("ssrc"), PrimitiveType.STRING);
            const dstBufPtr = emitAlloca(freshName("sdst"), PrimitiveType.STRING);
            const widthPtr = emitAlloca(freshName("sw"), PrimitiveType.STRING);
            const leftPtr = emitAlloca(freshName("sl"), PrimitiveType.STRING);
            const iPtr = emitAlloca(freshName("si"), PrimitiveType.STRING);
            const jPtr = emitAlloca(freshName("sj"), PrimitiveType.STRING);
            const kPtr = emitAlloca(freshName("sk"), PrimitiveType.STRING);

            emit(`store ptr ${origData}, ptr ${srcBufPtr}, align 8`);
            emit(`store ptr ${tmpBuf}, ptr ${dstBufPtr}, align 8`);
            emit(`store i64 1, ptr ${widthPtr}, align 8`);

            const wCond = freshLabel("sort_w_cond");
            const wBody = freshLabel("sort_w_body");
            const lCond = freshLabel("sort_l_cond");
            const lBody = freshLabel("sort_l_body");
            const mCond = freshLabel("sort_m_cond");
            const mCheck = freshLabel("sort_m_check");
            const mOneSide = freshLabel("sort_one_side");
            const mBoth = freshLabel("sort_m_both");
            const mTakeI = freshLabel("sort_take_i");
            const mTakeJ = freshLabel("sort_take_j");
            const mStep = freshLabel("sort_m_step");
            const lNext = freshLabel("sort_l_next");
            const wNext = freshLabel("sort_w_next");
            const copyBack = freshLabel("sort_copy");
            const doCopy = freshLabel("sort_docpy");
            const freeTmp = freshLabel("sort_free");

            emit(`br label %${wCond}`);
            emitLabel(wCond);
            const width = freshTemp("w");
            const wMore = freshTemp("wmore");
            emit(`${width} = load i64, ptr ${widthPtr}, align 8`);
            emit(`${wMore} = icmp slt i64 ${width}, ${len}`);
            emit(`br i1 ${wMore}, label %${wBody}, label %${copyBack}`);

            emitLabel(wBody);
            const curSrc = freshTemp("csrc");
            const curDst = freshTemp("cdst");
            const twoW = freshTemp("twow");
            emit(`${curSrc} = load ptr, ptr ${srcBufPtr}, align 8`);
            emit(`${curDst} = load ptr, ptr ${dstBufPtr}, align 8`);
            emit(`${twoW} = shl i64 ${width}, 1`);
            emit(`store i64 0, ptr ${leftPtr}, align 8`);
            emit(`br label %${lCond}`);

            emitLabel(lCond);
            const left = freshTemp("left");
            const lMore = freshTemp("lmore");
            emit(`${left} = load i64, ptr ${leftPtr}, align 8`);
            emit(`${lMore} = icmp slt i64 ${left}, ${len}`);
            emit(`br i1 ${lMore}, label %${lBody}, label %${wNext}`);

            emitLabel(lBody);
            const midRaw = freshTemp("midr");
            const midLt = freshTemp("midlt");
            const mid = freshTemp("mid");
            const rightRaw = freshTemp("rraw");
            const rightLt = freshTemp("rlt");
            const right = freshTemp("right");
            emit(`${midRaw} = add i64 ${left}, ${width}`);
            emit(`${midLt} = icmp slt i64 ${midRaw}, ${len}`);
            emit(`${mid} = select i1 ${midLt}, i64 ${midRaw}, i64 ${len}`);
            emit(`${rightRaw} = add i64 ${left}, ${twoW}`);
            emit(`${rightLt} = icmp slt i64 ${rightRaw}, ${len}`);
            emit(`${right} = select i1 ${rightLt}, i64 ${rightRaw}, i64 ${len}`);
            emit(`store i64 ${left}, ptr ${iPtr}, align 8`);
            emit(`store i64 ${mid}, ptr ${jPtr}, align 8`);
            emit(`store i64 ${left}, ptr ${kPtr}, align 8`);
            emit(`br label %${mCond}`);

            emitLabel(mCond);
            const curK = freshTemp("ck");
            const kMore = freshTemp("kmore");
            emit(`${curK} = load i64, ptr ${kPtr}, align 8`);
            emit(`${kMore} = icmp slt i64 ${curK}, ${right}`);
            emit(`br i1 ${kMore}, label %${mCheck}, label %${lNext}`);

            emitLabel(mCheck);
            const curI = freshTemp("ci");
            const curJ = freshTemp("cj");
            const hasI = freshTemp("hasi");
            const hasJ = freshTemp("hasj");
            const hasBoth = freshTemp("hboth");
            emit(`${curI} = load i64, ptr ${iPtr}, align 8`);
            emit(`${curJ} = load i64, ptr ${jPtr}, align 8`);
            emit(`${hasI} = icmp slt i64 ${curI}, ${mid}`);
            emit(`${hasJ} = icmp slt i64 ${curJ}, ${right}`);
            emit(`${hasBoth} = and i1 ${hasI}, ${hasJ}`);
            emit(`br i1 ${hasBoth}, label %${mBoth}, label %${mOneSide}`);

            emitLabel(mOneSide);
            emit(`br i1 ${hasI}, label %${mTakeI}, label %${mTakeJ}`);

            emitLabel(mBoth);
            const pI = emitUncheckedElemPtr(curSrc, curI, elemType);
            const pJ = emitUncheckedElemPtr(curSrc, curJ, elemType);
            const vI = freshTemp("vi");
            const vJ = freshTemp("vj");
            const cmpRes = freshTemp("cmp");
            const takeRight = freshTemp("tr");
            emit(`${vI} = load ${elemLlvm}, ptr ${pI}, align ${elemAlign}, !tbaa !4`);
            emit(`${vJ} = load ${elemLlvm}, ptr ${pJ}, align ${elemAlign}, !tbaa !4`);
            emit(`${cmpRes} = call double ${fnTarget}(ptr ${envPtr}, ${elemLlvm} ${vI}, ${elemLlvm} ${vJ})`);
            emit(`${takeRight} = fcmp ogt double ${cmpRes}, 0.0`);
            emit(`br i1 ${takeRight}, label %${mTakeJ}, label %${mTakeI}`);

            emitLabel(mTakeI);
            const srcIPtr = emitUncheckedElemPtr(curSrc, curI, elemType);
            const dstIPtr = emitUncheckedElemPtr(curDst, curK, elemType);
            const valI = freshTemp("tvi");
            const nextI = freshTemp("ni");
            emit(`${valI} = load ${elemLlvm}, ptr ${srcIPtr}, align ${elemAlign}, !tbaa !4`);
            emit(`store ${elemLlvm} ${valI}, ptr ${dstIPtr}, align ${elemAlign}, !tbaa !4`);
            emit(`${nextI} = add i64 ${curI}, 1`);
            emit(`store i64 ${nextI}, ptr ${iPtr}, align 8`);
            emit(`br label %${mStep}`);

            emitLabel(mTakeJ);
            const srcJPtr = emitUncheckedElemPtr(curSrc, curJ, elemType);
            const dstJPtr = emitUncheckedElemPtr(curDst, curK, elemType);
            const valJ = freshTemp("tvj");
            const nextJ = freshTemp("nj");
            emit(`${valJ} = load ${elemLlvm}, ptr ${srcJPtr}, align ${elemAlign}, !tbaa !4`);
            emit(`store ${elemLlvm} ${valJ}, ptr ${dstJPtr}, align ${elemAlign}, !tbaa !4`);
            emit(`${nextJ} = add i64 ${curJ}, 1`);
            emit(`store i64 ${nextJ}, ptr ${jPtr}, align 8`);
            emit(`br label %${mStep}`);

            emitLabel(mStep);
            const nextK = freshTemp("nk");
            emit(`${nextK} = add i64 ${curK}, 1`);
            emit(`store i64 ${nextK}, ptr ${kPtr}, align 8`);
            emit(`br label %${mCond}`);

            emitLabel(lNext);
            const nextLeft = freshTemp("nl");
            emit(`${nextLeft} = add i64 ${left}, ${twoW}`);
            emit(`store i64 ${nextLeft}, ptr ${leftPtr}, align 8`);
            emit(`br label %${lCond}`);

            emitLabel(wNext);
            emit(`store ptr ${curDst}, ptr ${srcBufPtr}, align 8`);
            emit(`store ptr ${curSrc}, ptr ${dstBufPtr}, align 8`);
            emit(`store i64 ${twoW}, ptr ${widthPtr}, align 8`);
            emit(`br label %${wCond}`);

            emitLabel(copyBack);
            const finalSrc = freshTemp("fsrc");
            const needCopy = freshTemp("ncpy");
            emit(`${finalSrc} = load ptr, ptr ${srcBufPtr}, align 8`);
            emit(`${needCopy} = icmp ne ptr ${finalSrc}, ${origData}`);
            emit(`br i1 ${needCopy}, label %${doCopy}, label %${freeTmp}`);

            emitLabel(doCopy);
            emit(`call void @llvm.memcpy.p0.p0.i64(ptr ${origData}, ptr ${finalSrc}, i64 ${totalBytes}, i1 false)`);
            emit(`br label %${freeTmp}`);

            emitLabel(freeTmp);
            emit(`call void @free(ptr ${tmpBuf})`);
            emit(`br label %${sortDone}`);

            emitLabel(sortDone);
            return arrPtr;
        }

        if (method === "fill") {
            const rawVal = emitExpression(expr.args[0]);
            const fillVal = emitCoerceValue(rawVal, expr.args[0].inferredType, elemType);
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const idxPtr = emitAlloca(freshName("fill_idx"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

            const condLabel = freshLabel("fill_cond");
            const bodyLabel = freshLabel("fill_body");
            const doneLabel = freshLabel("fill_done");
            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("fi");
            const more = freshTemp("fm");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const slot = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            emit(`store ${elemLlvm} ${fillVal}, ptr ${slot}, align ${elemAlign}, !tbaa !4`);
            const nextIdx = freshTemp("fnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);
            emitLabel(doneLabel);
            return arrPtr;
        }

        if (method === "concat") {
            const otherPtr = emitExpression(expr.args[0]);
            const res = freshTemp("concat");
            emit(`${res} = call ptr @js_array_concat(ptr ${arrPtr}, ptr ${otherPtr})`);
            return res;
        }

        if (method === "reverse") {
            const res = freshTemp("rev");
            emit(`${res} = call ptr @js_array_reverse(ptr ${arrPtr})`);
            return res;
        }

        if (method === "slice") {
            const startVal = expr.args.length >= 1 ? emitExpression(expr.args[0]) : "0.0";
            const hasEnd = expr.args.length === 2 ? "true" : "false";
            const endVal = expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const res = freshTemp("sliced");
            emit(`${res} = call ptr @js_array_slice(ptr ${arrPtr}, double ${startVal}, i1 ${hasEnd}, double ${endVal})`);
            return res;
        }

        if (method === "indexOf" || method === "includes") {
            const needle = emitExpression(expr.args[0]);
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const idxPtr = emitAlloca(freshName("find_idx"), PrimitiveType.STRING);
            const resPtr = emitAlloca(freshName("find_res"), method === "includes" ? PrimitiveType.BOOLEAN : PrimitiveType.NUMBER);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            if (method === "includes") {
                emit(`store i1 false, ptr ${resPtr}, align 1`);
            } else {
                emit(`store double -1.0, ptr ${resPtr}, align 8`);
            }

            const condLabel = freshLabel("find_cond");
            const bodyLabel = freshLabel("find_body");
            const hitLabel = freshLabel("find_hit");
            const missLabel = freshLabel("find_miss");
            const doneLabel = freshLabel("find_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("fi");
            const hasMore = freshTemp("fmore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            const evalTmp = freshTemp("feval");
            emit(`${evalTmp} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`);
            const eq = emitEquals(evalTmp, needle, elemType);
            emit(`br i1 ${eq}, label %${hitLabel}, label %${missLabel}`);

            emitLabel(hitLabel);
            if (method === "includes") {
                emit(`store i1 true, ptr ${resPtr}, align 1`);
            } else {
                const idxF64 = freshTemp("fidx_d");
                emit(`${idxF64} = sitofp i64 ${curIdx} to double`);
                emit(`store double ${idxF64}, ptr ${resPtr}, align 8`);
            }
            emit(`br label %${doneLabel}`);

            emitLabel(missLabel);
            const nextIdx = freshTemp("fnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("find_out");
            if (method === "includes") {
                emit(`${out} = load i1, ptr ${resPtr}, align 1`);
            } else {
                emit(`${out} = load double, ptr ${resPtr}, align 8`);
            }
            return out;
        }

        if (method === "join") {
            const sepPtr = expr.args.length === 1 ? emitExpression(expr.args[0]) : internString(",");
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const sb = freshTemp("jsb");
            emit(`${sb} = call ptr @js_sb_new(i64 64)`);
            const idxPtr = emitAlloca(freshName("join_idx"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

            const condLabel = freshLabel("join_cond");
            const bodyLabel = freshLabel("join_body");
            const sepLabel = freshLabel("join_sep");
            const appendLabel = freshLabel("join_append");
            const doneLabel = freshLabel("join_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("ji");
            const hasMore = freshTemp("jmore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const needSep = freshTemp("jsep");
            emit(`${needSep} = icmp sgt i64 ${curIdx}, 0`);
            emit(`br i1 ${needSep}, label %${sepLabel}, label %${appendLabel}`);

            emitLabel(sepLabel);
            emit(`call void @js_sb_append(ptr ${sb}, ptr ${sepPtr})`);
            emit(`br label %${appendLabel}`);

            emitLabel(appendLabel);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            const evalTmp = freshTemp("jeval");
            emit(`${evalTmp} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`);
            if (elemType === PrimitiveType.NUMBER) {
                emit(`call void @js_sb_append_number(ptr ${sb}, double ${evalTmp}, i1 false)`);
            } else {
                const strVal = emitToString(evalTmp, elemType);
                emit(`call void @js_sb_append(ptr ${sb}, ptr ${strVal})`);
            }

            const nextIdx = freshTemp("jnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            const res = freshTemp("join_out");
            emit(`${res} = call ptr @js_sb_finish(ptr ${sb})`);
            return res;
        }

        if (method === "forEach" || method === "map" || method === "filter") {
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[0]);
            const cbType = expr.args[0].inferredType;

            const len = emitLoadArrayLen(arrPtr);
            let outArr = null;
            let outData = null;
            if (method === "map") {
                const outElemType = expr.inferredType.elem;
                outArr = freshTemp("hof_out");
                emit(`${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${len})`);
                outData = emitLoadArrayData(outArr);
            } else if (method === "filter") {
                const outElemType = expr.inferredType.elem;
                outArr = freshTemp("hof_out");
                emit(`${outArr} = call ptr @js_array_new(i64 ${sizeOf(outElemType)}, i64 4)`);
            }

            const idxPtr = emitAlloca(freshName("hof_idx"), PrimitiveType.STRING);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

            const condLabel = freshLabel("hof_cond");
            const bodyLabel = freshLabel("hof_body");
            const nextLabel = freshLabel("hof_next");
            const doneLabel = freshLabel("hof_done");

            emit(`br label %${condLabel}`);
            emitLabel(condLabel);
            const curIdx = freshTemp("hi");
            const hasMore = freshTemp("hmore");
            emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
            emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${doneLabel}`);

            emitLabel(bodyLabel);
            const dataPtr = emitLoadArrayData(arrPtr);
            const eptr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
            const itemVal = freshTemp("hitem");
            emit(`${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`);

            const cbArgs = [`ptr ${envPtr}`, `${elemLlvm} ${itemVal}`];
            if (expr.callbackArity === 2) {
                const idxD = freshTemp("hi_d");
                emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                cbArgs.push(`double ${idxD}`);
            }

            if (method === "forEach") {
                const cbRetLlvm = toLlvmType(cbType.ret);
                if (cbType.ret === PrimitiveType.VOID) {
                    emit(`call void ${fnTarget}(${cbArgs.join(", ")})`);
                } else {
                    const ignored = freshTemp("hign");
                    emit(`${ignored} = call ${cbRetLlvm} ${fnTarget}(${cbArgs.join(", ")})`);
                }
                emit(`br label %${nextLabel}`);
            } else if (method === "map") {
                const outElemType = expr.inferredType.elem;
                const outElemLlvm = toLlvmType(outElemType);
                const mapped = freshTemp("hmapped");
                const slot = emitUncheckedElemPtr(outData, curIdx, outElemType);
                emit(`${mapped} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`);
                emit(`store ${outElemLlvm} ${mapped}, ptr ${slot}, align ${alignOf(outElemType)}, !tbaa !4`);
                emit(`br label %${nextLabel}`);
            } else {
                const keep = freshTemp("hkeep");
                const keepLabel = freshLabel("hof_keep");
                emit(`${keep} = call i1 ${fnTarget}(${cbArgs.join(", ")})`);
                emit(`br i1 ${keep}, label %${keepLabel}, label %${nextLabel}`);

                emitLabel(keepLabel);
                const slot = emitInlinePushSlot(outArr, elemType);
                emit(`store ${elemLlvm} ${itemVal}, ptr ${slot}, align ${elemAlign}, !tbaa !4`);
                emit(`br label %${nextLabel}`);
            }

            emitLabel(nextLabel);
            const nextIdx = freshTemp("hnext");
            emit(`${nextIdx} = add i64 ${curIdx}, 1`);
            emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condLabel}`);

            emitLabel(doneLabel);
            return outArr;
        }
    }

    if (expr.isSuperCtorCall) {
        const ctor = expr.superClassInfo.constructorInfo;
        const thisPtr = emitSymPtr(expr.callee.thisSymbol);
        const thisVal = freshTemp("this");
        emit(`${thisVal} = load ptr, ptr ${thisPtr}, align 8`);

        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = ["ptr null", `ptr ${thisVal}`];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = ctor.paramTypes[i + 1];
            const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        emit(`call void @${ctor.llvmName}(${argParts.join(", ")})`);
        return null;
    }

    if (expr.isSuperMethodCall) {
        const mInfo = expr.classMethodInfo;
        const thisPtr = emitSymPtr(expr.superThisSymbol);
        const thisVal = freshTemp("this");
        emit(`${thisVal} = load ptr, ptr ${thisPtr}, align 8`);

        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = ["ptr null", `ptr ${thisVal}`];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = mInfo.paramTypes[i + 1];
            const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(`${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`);
        return tmp;
    }

    if (expr.isStaticMethodCall) {
        const mInfo = expr.classMethodInfo;
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = ["ptr null"];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = mInfo.paramTypes[i];
            const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(`${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`);
        return tmp;
    }

    if (expr.classMethodInfo) {
        const mInfo = expr.classMethodInfo;
        const recvVal = emitExpression(expr.classReceiver);
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = ["ptr null", `ptr ${recvVal}`];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = mInfo.paramTypes[i + 1];
            const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(`${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`);
        return tmp;
    }

    if (expr.builtinConversion) {
        const arg = expr.args[0];
        const val = emitExpression(arg);
        const fromType = arg.inferredType;

        if (expr.builtinConversion === "String") {
            return emitToString(val, fromType);
        }
        if (expr.builtinConversion === "Number") {
            if (fromType === PrimitiveType.NUMBER) return val;
            const tmp = freshTemp();
            if (fromType === PrimitiveType.BOOLEAN) {
                emit(`${tmp} = uitofp i1 ${val} to double`);
                return tmp;
            }
            emit(`${tmp} = call double @js_string_to_number(ptr ${val})`);
            return tmp;
        }
        if (expr.builtinConversion === "Boolean") {
            if (fromType === PrimitiveType.BOOLEAN) return val;
            const tmp = freshTemp();
            if (fromType === PrimitiveType.NUMBER) {
                emit(`${tmp} = fcmp one double ${val}, 0.0`);
                return tmp;
            }
            emit(`${tmp} = call i1 @js_string_to_bool(ptr ${val})`);
            return tmp;
        }
    }

    function emitPackedArgs(paramTypes, initialParts) {
        const argParts = [...initialParts];
        if (expr.packRestFromIndex !== undefined) {
            const fixedCount = expr.packRestFromIndex;
            const fixedNodes = [...expr.args.slice(0, Math.min(expr.args.length, fixedCount)), ...(expr.defaultArgNodes ?? [])];
            for (let i = 0; i < fixedNodes.length; i++) {
                const val = emitExpression(fixedNodes[i]);
                argParts.push(`${toLlvmType(paramTypes[i])} ${val}`);
            }
            const restNodes = expr.args.slice(fixedCount);
            const restArrType = paramTypes[fixedCount];
            const elemType = restArrType.elem;
            const elemLlvm = toLlvmType(elemType);
            const elemAlign = alignOf(elemType);
            const restArr = freshTemp("rest_arr");
            emit(`${restArr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, restNodes.length)})`);
            for (const rn of restNodes) {
                const rv = emitExpression(rn);
                const slot = freshTemp("rslot");
                emit(`${slot} = call ptr @js_array_push_slot(ptr ${restArr})`);
                emit(`store ${elemLlvm} ${rv}, ptr ${slot}, align ${elemAlign}`);
            }
            argParts.push(`ptr ${restArr}`);
            return argParts;
        }
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = paramTypes[i];
            const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        return argParts;
    }

    if (expr.isIndirectCall) {
        const { fnTarget, envPtr } = emitCallbackTarget(expr.callee);
        const fnType = expr.callee.inferredType;
        const argParts = emitPackedArgs(fnType.params, [`ptr ${envPtr}`]);

        const retLlvmType = toLlvmType(fnType.ret);
        if (fnType.ret === PrimitiveType.VOID) {
            emit(`call void ${fnTarget}(${argParts.join(", ")})`);
            return null;
        }

        const tmp = freshTemp();
        emit(`${tmp} = call ${retLlvmType} ${fnTarget}(${argParts.join(", ")})`);
        return tmp;
    }

    const fnInfo = expr.fnInfo;
    if (int64Fns?.has(fnInfo)) {
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const i64Args = allArgs.map((arg) => {
            const v64 = tryEmitExprAsI64(arg, true);
            if (v64 !== null) return `i64 ${v64}`;
            const vd = emitExpression(arg);
            const conv = freshTemp("argi64");
            emit(`${conv} = fptosi double ${vd} to i64`);
            return `i64 ${conv}`;
        });
        const rawI64 = freshTemp();
        const asDouble = freshTemp();
        emit(`${rawI64} = call fastcc i64 @${fnInfo.llvmName}(${i64Args.join(", ")})`);
        emit(`${asDouble} = sitofp i64 ${rawI64} to double`);
        return asDouble;
    }

    const argParts = emitPackedArgs(fnInfo.paramTypes, ["ptr null"]);

    const retLlvmType = toLlvmType(fnInfo.returnType);
    const target = `@${fnInfo.llvmName}`;
    if (fnInfo.returnType === PrimitiveType.VOID) {
        emit(`call void ${target}(${argParts.join(", ")})`);
        return null;
    }

    const tmp = freshTemp();
    emit(`${tmp} = call ${retLlvmType} ${target}(${argParts.join(", ")})`);
    return tmp;
}
