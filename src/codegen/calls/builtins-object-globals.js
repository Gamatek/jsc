import { PrimitiveType } from "../../analyzer/types.js";
import {
    alignOf,
    getObjectLayout,
    getStructLayout,
    isClassType,
    isNullableType,
    isNullishType,
    sizeOf,
    toLlvmType,
} from "../layout.js";

const UNHANDLED = Symbol("unhandled");

export function emitBuiltinObjectGlobals(fn, expr, emitCallbackTarget) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        internString,
        emitInlineAlloc,
        emitInlinePushSlot,
        emitExpression,
        values,
    } = fn;
    const {
        emitCoerceValue,
        emitExtractTag,
        emitEquals,
        emitKeyToBits,
        emitJsonStringify,
        emitToString,
    } = values;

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
                const resPtr = emitAlloca(
                    freshName("ois_r"),
                    PrimitiveType.BOOLEAN,
                );
                const tagsEq = freshTemp("teq");
                const bothPresent = freshTemp("bp");
                const isOne = freshTemp("isone");
                const cmpInner = freshLabel("ois_inner");
                const doneLabel = freshLabel("ois_done");
                emit(`${tagsEq} = icmp eq i8 ${aTag}, ${bTag}`);
                emit(`store i1 ${tagsEq}, ptr ${resPtr}, align 1`);
                emit(`${isOne} = icmp eq i8 ${aTag}, 1`);
                emit(`${bothPresent} = and i1 ${tagsEq}, ${isOne}`);
                emit(
                    `br i1 ${bothPresent}, label %${cmpInner}, label %${doneLabel}`,
                );

                emitLabel(cmpInner);
                const av = isNullableType(aType)
                    ? (() => {
                          const t = freshTemp("oa");
                          emit(
                              `${t} = extractvalue ${toLlvmType(aType)} ${aVal}, 1`,
                          );
                          return t;
                      })()
                    : aVal;
                const bv = isNullableType(bType)
                    ? (() => {
                          const t = freshTemp("ob");
                          emit(
                              `${t} = extractvalue ${toLlvmType(bType)} ${bVal}, 1`,
                          );
                          return t;
                      })()
                    : bVal;
                const innerT = isNullableType(aType)
                    ? aType.inner
                    : bType.inner;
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
            emit(
                `${arrPtr} = call ptr @js_array_new(i64 8, i64 ${Math.max(4, keys.length)})`,
            );
            for (const k of keys) {
                const slot = emitInlinePushSlot(arrPtr, PrimitiveType.STRING);
                emit(
                    `store ptr ${internString(k)}, ptr ${slot}, align 8, !tbaa !4`,
                );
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
            emit(
                `${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, keys.length)})`,
            );
            for (const k of keys) {
                const info = layout.fieldMap.get(k);
                const fptr = freshTemp("ofp");
                const rawVal = freshTemp("ofv");
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(
                    `${rawVal} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`,
                );
                const val = emitCoerceValue(rawVal, info.type, elemType);
                const slot = emitInlinePushSlot(arrPtr, elemType);
                emit(
                    `store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                );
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
            emit(
                `${acc} = call i1 @js_string_eq(ptr ${needle}, ptr ${internString(keys[0])})`,
            );
            for (let i = 1; i < keys.length; i++) {
                const eq = freshTemp("ho");
                const next = freshTemp("ho");
                emit(
                    `${eq} = call i1 @js_string_eq(ptr ${needle}, ptr ${internString(keys[i])})`,
                );
                emit(`${next} = or i1 ${acc}, ${eq}`);
                acc = next;
            }
            return acc;
        }

        if (m === "assignClone" || m === "assignMutate") {
            const dstLayout = getStructLayout(expr.inferredType);
            const dstPtr =
                m === "assignClone"
                    ? emitInlineAlloc(dstLayout.totalSize)
                    : emitExpression(expr.args[0]);
            for (let i = 1; i < expr.args.length; i++) {
                const srcPtr = emitExpression(expr.args[i]);
                const srcType = expr.args[i].inferredType;
                const srcLayout = getStructLayout(srcType);
                const srcKeys = isClassType(srcType)
                    ? srcLayout.insertionOrderKeys.filter(
                          (k) => !k.startsWith("#"),
                      )
                    : [...srcType.fields.keys()];
                for (const k of srcKeys) {
                    const sInfo = srcLayout.fieldMap.get(k);
                    const dInfo = dstLayout.fieldMap.get(k);
                    const sptr = freshTemp("as_sp");
                    const sval = freshTemp("as_sv");
                    const dptr = freshTemp("as_dp");
                    emit(
                        `${sptr} = getelementptr inbounds i8, ptr ${srcPtr}, i64 ${sInfo.offset}`,
                    );
                    emit(
                        `${sval} = load ${sInfo.llvmType}, ptr ${sptr}, align ${sInfo.align}`,
                    );
                    const cval = emitCoerceValue(sval, sInfo.type, dInfo.type);
                    emit(
                        `${dptr} = getelementptr inbounds i8, ptr ${dstPtr}, i64 ${dInfo.offset}`,
                    );
                    emit(
                        `store ${dInfo.llvmType} ${cval}, ptr ${dptr}, align ${dInfo.align}`,
                    );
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
            emit(
                `${tmp} = call i1 @js_map_delete(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            return tmp;
        }
        if (m === "get") {
            const slot = freshTemp("mslot");
            const tmp = freshTemp("mval");
            emit(
                `${slot} = call ptr @js_map_get_slot(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            emit(
                `${tmp} = load ${toLlvmType(mapType.val)}, ptr ${slot}, align ${alignOf(mapType.val)}`,
            );
            return tmp;
        }
        if (m === "set") {
            const val = emitExpression(expr.args[1]);
            const slot = freshTemp("mslot");
            emit(
                `${slot} = call ptr @js_map_set_slot(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            emit(
                `store ${toLlvmType(mapType.val)} ${val}, ptr ${slot}, align ${alignOf(mapType.val)}`,
            );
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
            emit(
                `${ignored} = call ptr @js_map_set_slot(ptr ${setPtr}, i64 ${keyBits})`,
            );
            return setPtr;
        }
        if (m === "has") {
            const tmp = freshTemp("shas");
            emit(`${tmp} = call i1 @js_map_has(ptr ${setPtr}, i64 ${keyBits})`);
            return tmp;
        }
        if (m === "delete") {
            const tmp = freshTemp("sdel");
            emit(
                `${tmp} = call i1 @js_map_delete(ptr ${setPtr}, i64 ${keyBits})`,
            );
            return tmp;
        }
    }

    if (expr.builtinGlobal) {
        const b = expr.builtinGlobal;
        if (b === "setTimeout") {
            const cbVal = emitExpression(expr.args[0]);
            const delay =
                expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const fnPtr = freshTemp("tfn");
            const envPtr = freshTemp("tenv");
            const idTmp = freshTemp("tid");
            emit(`${fnPtr} = extractvalue { ptr, ptr } ${cbVal}, 0`);
            emit(`${envPtr} = extractvalue { ptr, ptr } ${cbVal}, 1`);
            emit(
                `${idTmp} = call double @js_set_timeout(ptr ${fnPtr}, ptr ${envPtr}, double ${delay})`,
            );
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
            const radix =
                expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const tmp = freshTemp("pi");
            emit(
                `${tmp} = call double @js_parse_int(ptr ${s}, i1 ${hasRadix}, double ${radix})`,
            );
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

    return UNHANDLED;
}

export { UNHANDLED as OBJECT_GLOBALS_UNHANDLED };
