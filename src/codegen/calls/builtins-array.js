import { PrimitiveType } from "../../analyzer/types.js";
import { alignOf, sizeOf, toLlvmType } from "../layout.js";

const UNHANDLED = Symbol("unhandled");

export function emitBuiltinArrayCall(fn, expr, emitCallbackTarget) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        internString,
        ensureSortTrampoline,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlineAlloc,
        emitInlinePushSlot,
        emitExpression,
        values,
    } = fn;
    const { emitCoerceValue, emitEquals, emitToString } = values;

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
                emit(
                    `store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                );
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
                const coerced = emitCoerceValue(
                    vals[i],
                    expr.args[i].inferredType,
                    elemType,
                );
                emit(
                    `${slot} = call ptr @js_array_unshift_slot(ptr ${arrPtr})`,
                );
                emit(
                    `store ${elemLlvm} ${coerced}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                );
            }
            const lenI64 = emitLoadArrayLen(arrPtr);
            const newLen = freshTemp("len");
            emit(`${newLen} = sitofp i64 ${lenI64} to double`);
            return newLen;
        }

        if (method === "some" || method === "every") {
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[0]);
            const len = emitLoadArrayLen(arrPtr);
            const idxPtr = emitAlloca(
                freshName("se_idx"),
                PrimitiveType.STRING,
            );
            const resPtr = emitAlloca(
                freshName("se_res"),
                PrimitiveType.BOOLEAN,
            );
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(
                `store i1 ${method === "every" ? "true" : "false"}, ptr ${resPtr}, align 1`,
            );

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
            emit(
                `${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`,
            );
            const cbArgs = [`ptr ${envPtr}`, `${elemLlvm} ${itemVal}`];
            if (expr.callbackArity === 2) {
                const idxD = freshTemp("si_d");
                emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                cbArgs.push(`double ${idxD}`);
            }
            const pred = freshTemp("spred");
            emit(`${pred} = call i1 ${fnTarget}(${cbArgs.join(", ")})`);
            if (method === "some") {
                emit(
                    `br i1 ${pred}, label %${earlyLabel}, label %${nextLabel}`,
                );
            } else {
                emit(
                    `br i1 ${pred}, label %${nextLabel}, label %${earlyLabel}`,
                );
            }

            emitLabel(earlyLabel);
            emit(
                `store i1 ${method === "some" ? "true" : "false"}, ptr ${resPtr}, align 1`,
            );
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
            const idxPtr = emitAlloca(
                freshName("red_idx"),
                PrimitiveType.STRING,
            );
            const accPtr = emitAlloca(freshName("red_acc"), accType);
            emit(`store i64 0, ptr ${idxPtr}, align 8`);
            emit(
                `store ${accLlvm} ${initVal}, ptr ${accPtr}, align ${accAlign}`,
            );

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
            emit(
                `${curAcc} = load ${accLlvm}, ptr ${accPtr}, align ${accAlign}`,
            );
            emit(
                `${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`,
            );
            const cbArgs = [
                `ptr ${envPtr}`,
                `${accLlvm} ${curAcc}`,
                `${elemLlvm} ${itemVal}`,
            ];
            if (expr.callbackArity === 3) {
                const idxD = freshTemp("ri_d");
                emit(`${idxD} = sitofp i64 ${curIdx} to double`);
                cbArgs.push(`double ${idxD}`);
            }
            const nextAcc = freshTemp("rnext_acc");
            emit(
                `${nextAcc} = call ${accLlvm} ${fnTarget}(${cbArgs.join(", ")})`,
            );
            emit(
                `store ${accLlvm} ${nextAcc}, ptr ${accPtr}, align ${accAlign}`,
            );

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
            const tramp = ensureSortTrampoline(elemLlvm, elemAlign);
            const sbuf = emitInlineAlloc(16);
            const s0 = freshTemp("sf0");
            const s1 = freshTemp("sf1");
            emit(`${s0} = getelementptr inbounds ptr, ptr ${sbuf}, i64 0`);
            emit(`store ptr ${fnTarget}, ptr ${s0}, align 8`);
            emit(`${s1} = getelementptr inbounds ptr, ptr ${sbuf}, i64 1`);
            emit(`store ptr ${envPtr}, ptr ${s1}, align 8`);
            emit(
                `call void @js_array_sort(ptr ${arrPtr}, ptr ${tramp}, ptr ${sbuf})`,
            );
            return arrPtr;
        }

        if (method === "fill") {
            const rawVal = emitExpression(expr.args[0]);
            const fillVal = emitCoerceValue(
                rawVal,
                expr.args[0].inferredType,
                elemType,
            );
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const idxPtr = emitAlloca(
                freshName("fill_idx"),
                PrimitiveType.STRING,
            );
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
            emit(
                `store ${elemLlvm} ${fillVal}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
            );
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
            emit(
                `${res} = call ptr @js_array_concat(ptr ${arrPtr}, ptr ${otherPtr})`,
            );
            return res;
        }

        if (method === "reverse") {
            const res = freshTemp("rev");
            emit(`${res} = call ptr @js_array_reverse(ptr ${arrPtr})`);
            return res;
        }

        if (method === "slice") {
            const startVal =
                expr.args.length >= 1 ? emitExpression(expr.args[0]) : "0.0";
            const hasEnd = expr.args.length === 2 ? "true" : "false";
            const endVal =
                expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            const res = freshTemp("sliced");
            emit(
                `${res} = call ptr @js_array_slice(ptr ${arrPtr}, double ${startVal}, i1 ${hasEnd}, double ${endVal})`,
            );
            return res;
        }

        if (method === "indexOf" || method === "includes") {
            const rawNeedle = emitExpression(expr.args[0]);
            const needle = emitCoerceValue(
                rawNeedle,
                expr.args[0].inferredType,
                elemType,
            );
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const idxPtr = emitAlloca(
                freshName("find_idx"),
                PrimitiveType.STRING,
            );
            const resPtr = emitAlloca(
                freshName("find_res"),
                method === "includes"
                    ? PrimitiveType.BOOLEAN
                    : PrimitiveType.NUMBER,
            );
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
            emit(
                `${evalTmp} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`,
            );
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

        if (method === "join" || method === "toString") {
            const sepPtr =
                method === "join" && expr.args.length === 1
                    ? emitExpression(expr.args[0])
                    : internString(",");
            const len = emitLoadArrayLen(arrPtr);
            const dataPtr = emitLoadArrayData(arrPtr);
            const sb = freshTemp("jsb");
            emit(`${sb} = call ptr @js_sb_new(i64 64)`);
            const idxPtr = emitAlloca(
                freshName("join_idx"),
                PrimitiveType.STRING,
            );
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
            emit(
                `${evalTmp} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`,
            );
            if (elemType === PrimitiveType.NUMBER) {
                emit(
                    `call void @js_sb_append_number(ptr ${sb}, double ${evalTmp}, i1 false)`,
                );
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
                emit(
                    `${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${len})`,
                );
                outData = emitLoadArrayData(outArr);
            } else if (method === "filter") {
                const outElemType = expr.inferredType.elem;
                outArr = freshTemp("hof_out");
                emit(
                    `${outArr} = call ptr @js_array_new(i64 ${sizeOf(outElemType)}, i64 4)`,
                );
            }

            const idxPtr = emitAlloca(
                freshName("hof_idx"),
                PrimitiveType.STRING,
            );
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
            emit(
                `${itemVal} = load ${elemLlvm}, ptr ${eptr}, align ${elemAlign}, !tbaa !4`,
            );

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
                    emit(
                        `${ignored} = call ${cbRetLlvm} ${fnTarget}(${cbArgs.join(", ")})`,
                    );
                }
                emit(`br label %${nextLabel}`);
            } else if (method === "map") {
                const outElemType = expr.inferredType.elem;
                const outElemLlvm = toLlvmType(outElemType);
                const mapped = freshTemp("hmapped");
                const slot = emitUncheckedElemPtr(outData, curIdx, outElemType);
                emit(
                    `${mapped} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`,
                );
                emit(
                    `store ${outElemLlvm} ${mapped}, ptr ${slot}, align ${alignOf(outElemType)}, !tbaa !4`,
                );
                emit(`br label %${nextLabel}`);
            } else {
                const keep = freshTemp("hkeep");
                const keepLabel = freshLabel("hof_keep");
                emit(`${keep} = call i1 ${fnTarget}(${cbArgs.join(", ")})`);
                emit(`br i1 ${keep}, label %${keepLabel}, label %${nextLabel}`);

                emitLabel(keepLabel);
                const slot = emitInlinePushSlot(outArr, elemType);
                emit(
                    `store ${elemLlvm} ${itemVal}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                );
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

    return UNHANDLED;
}

export { UNHANDLED as ARRAY_UNHANDLED };
