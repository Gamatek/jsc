import { PrimitiveType } from "../../analyzer.js";
import { alignOf, getObjectLayout, toLlvmType } from "../layout.js";

export const NODE_UTIL_UNHANDLED = Symbol("node_util_unhandled");

export function emitBuiltinTextEncoderNew(fn, expr) {
    const { emit, freshTemp, internString, emitInlineAlloc } = fn;
    const layout = getObjectLayout(expr.inferredType);
    const objPtr = emitInlineAlloc(layout.totalSize);
    const info = layout.fieldMap.get("encoding");
    const dp = freshTemp("te_enc");
    emit(`${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
    emit(`store ptr ${internString("utf-8")}, ptr ${dp}, align 8`);
    return objPtr;
}

export function emitBuiltinTextDecoderNew(fn, expr) {
    const { emit, freshTemp, internString, emitInlineAlloc, emitExpression } = fn;
    const enc =
        expr.args.length === 1
            ? emitExpression(expr.args[0])
            : internString("utf-8");
    const layout = getObjectLayout(expr.inferredType);
    const objPtr = emitInlineAlloc(layout.totalSize);
    const info = layout.fieldMap.get("encoding");
    const dp = freshTemp("td_enc");
    emit(`${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
    emit(`store ptr ${enc}, ptr ${dp}, align 8`);
    return objPtr;
}

export function emitBuiltinMimeTypeNew(fn, expr) {
    const { emit, freshTemp, emitInlineAlloc, emitExpression } = fn;
    const s = emitExpression(expr.args[0]);
    const raw = freshTemp("mime_raw");
    emit(`${raw} = call ptr @js_util_mime_parse(ptr ${s})`);
    const layout = getObjectLayout(expr.inferredType);
    const objPtr = emitInlineAlloc(layout.totalSize);
    for (const [key, getter] of [
        ["type", "js_util_mime_type"],
        ["subtype", "js_util_mime_subtype"],
        ["essence", "js_util_mime_essence"],
    ]) {
        const info = layout.fieldMap.get(key);
        const val = freshTemp(`mt_${key}`);
        const dp = freshTemp(`mtd_${key}`);
        emit(`${val} = call ptr @${getter}(ptr ${raw})`);
        emit(`${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
        emit(`store ptr ${val}, ptr ${dp}, align 8`);
    }
    return objPtr;
}

export function emitBuiltinNodeUtil(fn, expr) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlinePushSlot,
        emitExpression,
        values,
    } = fn;
    const { emitToString, emitEquals } = values;

    if (expr.nodeUtilTypesConst !== undefined) {
        emitExpression(expr.args[0]);
        return expr.nodeUtilTypesConst ? "true" : "false";
    }

    if (expr.textCodecMethod === "encode") {
        emitExpression(expr.callee.object);
        const s = emitExpression(expr.args[0]);
        const tmp = freshTemp("te_out");
        emit(`${tmp} = call ptr @js_buffer_from_utf8(ptr ${s})`);
        return tmp;
    }
    if (expr.textCodecMethod === "decode") {
        emitExpression(expr.callee.object);
        const b = emitExpression(expr.args[0]);
        const tmp = freshTemp("td_out");
        emit(`${tmp} = call ptr @js_buffer_to_string(ptr ${b}, ptr ${internString("utf8")})`);
        return tmp;
    }

    if (!expr.nodeUtilMethod) return NODE_UTIL_UNHANDLED;
    const m = expr.nodeUtilMethod;

    switch (m) {
        case "format": {
            const firstVal = emitExpression(expr.args[0]);
            const fmtStr = emitToString(firstVal, expr.args[0].inferredType);
            const arr = freshTemp("uf_arr");
            const restArgs = expr.args.slice(1);
            const hasSpread = restArgs.some((a) => a.type === "SpreadElement");
            if (hasSpread) {
                emit(
                    `${arr} = call ptr @js_array_new(i64 8, i64 ${Math.max(4, restArgs.length)})`,
                );
                for (const arg of restArgs) {
                    if (arg.type === "SpreadElement") {
                        const srcArr = emitExpression(arg.argument);
                        const elemType = arg.argument.inferredType.elem;
                        const elemLlvm = toLlvmType(elemType);
                        const elemAlign = alignOf(elemType);
                        const len = emitLoadArrayLen(srcArr);
                        const srcData = emitLoadArrayData(srcArr);
                        const idxPtr = emitAlloca(
                            freshName("ufidx"),
                            PrimitiveType.STRING,
                        );
                        emit(`store i64 0, ptr ${idxPtr}, align 8`);

                        const condLabel = freshLabel("ufsp_cond");
                        const bodyLabel = freshLabel("ufsp_body");
                        const doneLabel = freshLabel("ufsp_done");

                        emit(`br label %${condLabel}`);
                        emitLabel(condLabel);
                        const curIdx = freshTemp("ufsi");
                        const more = freshTemp("ufsmore");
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
                        const rawVal = freshTemp("ufsval");
                        emit(
                            `${rawVal} = load ${elemLlvm}, ptr ${srcSlot}, align ${elemAlign}, !tbaa !4`,
                        );
                        const s = emitToString(rawVal, elemType);
                        const dstSlot = emitInlinePushSlot(
                            arr,
                            PrimitiveType.STRING,
                        );
                        emit(`store ptr ${s}, ptr ${dstSlot}, align 8`);

                        const nextIdx = freshTemp("ufsnext");
                        emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
                        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                        emit(`br label %${condLabel}`);

                        emitLabel(doneLabel);
                        continue;
                    }
                    const val = emitExpression(arg);
                    const s = emitToString(val, arg.inferredType);
                    const slot = emitInlinePushSlot(arr, PrimitiveType.STRING);
                    emit(`store ptr ${s}, ptr ${slot}, align 8`);
                }
            } else {
                const restCount = restArgs.length;
                emit(
                    `${arr} = call ptr @js_array_new_sized(i64 8, i64 ${restCount})`,
                );
                if (restCount > 0) {
                    const dp = freshTemp("uf_dp");
                    emit(`${dp} = load ptr, ptr ${arr}, align 8`);
                    for (let i = 0; i < restCount; i++) {
                        const arg = restArgs[i];
                        const val = emitExpression(arg);
                        const s = emitToString(val, arg.inferredType);
                        const slot = freshTemp("uf_sl");
                        emit(
                            `${slot} = getelementptr inbounds ptr, ptr ${dp}, i64 ${i}`,
                        );
                        emit(`store ptr ${s}, ptr ${slot}, align 8`);
                    }
                }
            }
            const tmp = freshTemp("ufmt");
            emit(`${tmp} = call ptr @js_util_format_args(ptr ${fmtStr}, ptr ${arr})`);
            return tmp;
        }
        case "inspect": {
            const arg = expr.args[0];
            const val = emitExpression(arg);
            return emitToString(val, arg.inferredType);
        }
        case "isArray":
            emitExpression(expr.args[0]);
            return expr.isArrayResult ? "true" : "false";
        case "isDeepStrictEqual": {
            const av = emitExpression(expr.args[0]);
            const bv = emitExpression(expr.args[1]);
            const t = expr.args[0].inferredType;
            if (t === PrimitiveType.BUFFER) {
                const tmp = freshTemp("dseq");
                emit(`${tmp} = call i1 @js_buffer_equals(ptr ${av}, ptr ${bv})`);
                return tmp;
            }
            if (t === PrimitiveType.NUMBER) {
                const an = freshTemp("an");
                const bn = freshTemp("bn");
                const both = freshTemp("bn2");
                const ab = freshTemp("ab");
                const bb = freshTemp("bb");
                const beq = freshTemp("beq");
                const res = freshTemp("dseq");
                emit(`${an} = fcmp uno double ${av}, ${av}`);
                emit(`${bn} = fcmp uno double ${bv}, ${bv}`);
                emit(`${both} = and i1 ${an}, ${bn}`);
                emit(`${ab} = bitcast double ${av} to i64`);
                emit(`${bb} = bitcast double ${bv} to i64`);
                emit(`${beq} = icmp eq i64 ${ab}, ${bb}`);
                emit(`${res} = or i1 ${both}, ${beq}`);
                return res;
            }
            return emitEquals(av, bv, t);
        }
        case "stripVTControlCharacters": {
            const s = emitExpression(expr.args[0]);
            const tmp = freshTemp("svt");
            emit(`${tmp} = call ptr @js_util_strip_vt(ptr ${s})`);
            return tmp;
        }
        case "toUSVString":
            return emitExpression(expr.args[0]);
        case "styleText": {
            const st = emitExpression(expr.args[0]);
            const tx = emitExpression(expr.args[1]);
            const tmp = freshTemp("ust");
            emit(`${tmp} = call ptr @js_util_style_text(ptr ${st}, ptr ${tx})`);
            return tmp;
        }
        case "getSystemErrorName": {
            const d = emitExpression(expr.args[0]);
            const i32 = freshTemp("errn");
            const tmp = freshTemp("errns");
            emit(`${i32} = fptosi double ${d} to i32`);
            emit(`${tmp} = call ptr @js_util_sys_err_name(i32 ${i32})`);
            return tmp;
        }
        case "getSystemErrorMessage": {
            const d = emitExpression(expr.args[0]);
            const i32 = freshTemp("errm");
            const tmp = freshTemp("errms");
            emit(`${i32} = fptosi double ${d} to i32`);
            emit(`${tmp} = call ptr @js_util_sys_err_message(i32 ${i32})`);
            return tmp;
        }
        case "parseEnv": {
            const s = emitExpression(expr.args[0]);
            const tmp = freshTemp("penv");
            emit(`${tmp} = call ptr @js_util_parse_env(ptr ${s})`);
            return tmp;
        }
        case "inherits":
        case "setTraceSigInt":
            return null;
        default:
            return NODE_UTIL_UNHANDLED;
    }
}
