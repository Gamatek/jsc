import { PrimitiveType } from "../../analyzer/types.js";
import { alignOf, getStructLayout, sizeOf, toLlvmType } from "../layout.js";

const UNHANDLED = Symbol("unhandled");

export function emitBuiltinMathAsync(fn, expr, emitCallbackTarget) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitExpression,
        promises,
        values,
    } = fn;
    const { emitPrintValue } = values;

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
        if (m === "pow" || m === "atan2" || m === "imul") {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            const tmp = freshTemp(m);
            const target = m === "pow" ? "@js_pow" : `@js_math_${m}`;
            emit(`${tmp} = call double ${target}(double ${a}, double ${b})`);
            return tmp;
        }
        if (m === "hypot") {
            if (expr.args.length === 0) return "0.0";
            let acc = emitExpression(expr.args[0]);
            if (expr.args.length === 1) {
                const tmp = freshTemp("hyp");
                emit(`${tmp} = call double @llvm.fabs.f64(double ${acc})`);
                return tmp;
            }
            for (let i = 1; i < expr.args.length; i++) {
                const rhs = emitExpression(expr.args[i]);
                const next = freshTemp("hyp");
                emit(
                    `${next} = call double @js_math_hypot(double ${acc}, double ${rhs})`,
                );
                acc = next;
            }
            return acc;
        }
        if (m === "min" || m === "max") {
            let acc = emitExpression(expr.args[0]);
            for (let i = 1; i < expr.args.length; i++) {
                const rhs = emitExpression(expr.args[i]);
                const next = freshTemp(m);
                emit(
                    `${next} = call double @js_math_${m}(double ${acc}, double ${rhs})`,
                );
                acc = next;
            }
            return acc;
        }
        const argVal = emitExpression(expr.args[0]);
        const tmp = freshTemp(m);
        const intrinsic =
            m === "sqrt"
                ? "@llvm.sqrt.f64"
                : m === "abs"
                  ? "@llvm.fabs.f64"
                  : m === "floor"
                    ? "@llvm.floor.f64"
                    : m === "ceil"
                      ? "@llvm.ceil.f64"
                      : m === "trunc"
                        ? "@llvm.trunc.f64"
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
            emit(
                `store ${toLlvmType(valType)} ${val}, ptr ${slot}, align ${alignOf(valType)}`,
            );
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

    if (expr.promiseStatic === "all") {
        const arrPtr = emitExpression(expr.args[0]);
        const elemValType = expr.inferredType.value.elem;
        const elemBytes =
            elemValType === PrimitiveType.VOID ? 0 : sizeOf(elemValType);
        const len = emitLoadArrayLen(arrPtr);
        const outArr = freshTemp("pall_arr");
        const outProm = freshTemp("pall_prom");
        emit(
            `${outArr} = call ptr @js_array_new_sized(i64 ${elemBytes}, i64 ${len})`,
        );
        emit(`${outProm} = call ptr @js_promise_new(i64 8)`);

        const emptyLabel = freshLabel("pall_empty");
        const nonEmptyLabel = freshLabel("pall_init");
        const condLabel = freshLabel("pall_cond");
        const bodyLabel = freshLabel("pall_body");
        const doneLabel = freshLabel("pall_done");

        const isEmpty = freshTemp("pall_z");
        emit(`${isEmpty} = icmp eq i64 ${len}, 0`);
        emit(`br i1 ${isEmpty}, label %${emptyLabel}, label %${nonEmptyLabel}`);

        emitLabel(emptyLabel);
        const eslot = freshTemp("pall_eslot");
        emit(`${eslot} = call ptr @js_promise_fulfill_slot(ptr ${outProm})`);
        emit(`store ptr ${outArr}, ptr ${eslot}, align 8`);
        emit(`call void @js_promise_notify_fulfilled(ptr ${outProm})`);
        emit(`br label %${doneLabel}`);

        emitLabel(nonEmptyLabel);
        const remPtr = freshTemp("pall_rem");
        emit(`${remPtr} = call ptr @js_alloc(i64 8)`);
        emit(`store i64 ${len}, ptr ${remPtr}, align 8`);
        const srcData = emitLoadArrayData(arrPtr);
        const idxPtr = emitAlloca(freshName("pall_idx"), PrimitiveType.STRING);
        emit(`store i64 0, ptr ${idxPtr}, align 8`);
        const helperRef = promises.emitAllHelper(elemValType, elemBytes);
        emit(`br label %${condLabel}`);

        emitLabel(condLabel);
        const curIdx = freshTemp("pi");
        const hasMore = freshTemp("pmore");
        emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
        emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
        emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${doneLabel}`);

        emitLabel(bodyLabel);
        const srcElemPtr = emitUncheckedElemPtr(
            srcData,
            curIdx,
            expr.args[0].inferredType.elem,
        );
        const srcProm = freshTemp("psrc");
        emit(`${srcProm} = load ptr, ptr ${srcElemPtr}, align 8`);
        const env = freshTemp("penv");
        emit(`${env} = call ptr @js_alloc(i64 40)`);
        const s0 = freshTemp("pe0");
        const s1 = freshTemp("pe1");
        const s2 = freshTemp("pe2");
        const s3 = freshTemp("pe3");
        const s4 = freshTemp("pe4");
        emit(`${s0} = getelementptr inbounds ptr, ptr ${env}, i64 0`);
        emit(`store ptr ${srcProm}, ptr ${s0}, align 8`);
        emit(`${s1} = getelementptr inbounds ptr, ptr ${env}, i64 1`);
        emit(`store ptr ${outProm}, ptr ${s1}, align 8`);
        emit(`${s2} = getelementptr inbounds ptr, ptr ${env}, i64 2`);
        emit(`store ptr ${outArr}, ptr ${s2}, align 8`);
        emit(`${s3} = getelementptr inbounds ptr, ptr ${env}, i64 3`);
        emit(`store ptr ${remPtr}, ptr ${s3}, align 8`);
        emit(`${s4} = getelementptr inbounds i8, ptr ${env}, i64 32`);
        emit(`store i64 ${curIdx}, ptr ${s4}, align 8`);
        emit(
            `call void @js_promise_add_reaction(ptr ${srcProm}, ptr ${helperRef}, ptr ${env}, ptr ${outProm})`,
        );
        const nextIdx = freshTemp("pnext");
        emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
        emit(`br label %${condLabel}`);

        emitLabel(doneLabel);
        return outProm;
    }

    if (expr.promiseStatic === "race") {
        const arrPtr = emitExpression(expr.args[0]);
        const valType = expr.inferredType.value;
        const valBytes = valType === PrimitiveType.VOID ? 0 : sizeOf(valType);
        const len = emitLoadArrayLen(arrPtr);
        const outProm = freshTemp("prace_prom");
        emit(`${outProm} = call ptr @js_promise_new(i64 ${valBytes})`);
        const srcData = emitLoadArrayData(arrPtr);
        const idxPtr = emitAlloca(freshName("prace_idx"), PrimitiveType.STRING);
        emit(`store i64 0, ptr ${idxPtr}, align 8`);
        const helperRef = promises.emitForwardHelper(valType);

        const condLabel = freshLabel("prace_cond");
        const bodyLabel = freshLabel("prace_body");
        const doneLabel = freshLabel("prace_done");

        emit(`br label %${condLabel}`);
        emitLabel(condLabel);
        const curIdx = freshTemp("ri");
        const hasMore = freshTemp("rmore");
        emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
        emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
        emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${doneLabel}`);

        emitLabel(bodyLabel);
        const srcElemPtr = emitUncheckedElemPtr(
            srcData,
            curIdx,
            expr.args[0].inferredType.elem,
        );
        const srcProm = freshTemp("rsrc");
        emit(`${srcProm} = load ptr, ptr ${srcElemPtr}, align 8`);
        const env = freshTemp("renv");
        emit(`${env} = call ptr @js_alloc(i64 16)`);
        const s0 = freshTemp("re0");
        const s1 = freshTemp("re1");
        emit(`${s0} = getelementptr inbounds ptr, ptr ${env}, i64 0`);
        emit(`store ptr ${srcProm}, ptr ${s0}, align 8`);
        emit(`${s1} = getelementptr inbounds ptr, ptr ${env}, i64 1`);
        emit(`store ptr ${outProm}, ptr ${s1}, align 8`);
        emit(
            `call void @js_promise_add_reaction(ptr ${srcProm}, ptr ${helperRef}, ptr ${env}, ptr ${outProm})`,
        );
        const nextIdx = freshTemp("rnext");
        emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
        emit(`br label %${condLabel}`);

        emitLabel(doneLabel);
        return outProm;
    }

    if (expr.promiseMethod) {
        const pPtr = emitExpression(expr.promiseObject);
        const cbVal = emitExpression(expr.args[0]);
        const hasRejectCb =
            expr.promiseMethod === "then" && expr.args.length === 2;
        const rejCbVal = hasRejectCb ? emitExpression(expr.args[1]) : null;
        const inValType = expr.promiseObject.inferredType.value;
        const outValType = expr.inferredType.value;
        const outBytes =
            outValType === PrimitiveType.VOID ? 0 : sizeOf(outValType);

        const nextP = freshTemp("nprom");
        emit(`${nextP} = call ptr @js_promise_new(i64 ${outBytes})`);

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
            const s3 = freshTemp("ts3");
            emit(`${s3} = getelementptr inbounds i8, ptr ${tenv}, i64 32`);
            emit(`store { ptr, ptr } ${rejCbVal}, ptr ${s3}, align 8`);
        }

        const helperName =
            expr.promiseMethod === "then"
                ? promises.emitThenHelper(
                      inValType,
                      expr.args[0].inferredType.ret,
                      expr.callbackArity,
                      outValType,
                      expr.flattensPromise,
                      hasRejectCb,
                      expr.rejectCallbackArity ?? 1,
                  )
                : promises.emitCatchHelper(outValType, expr.callbackArity);

        emit(
            `call void @js_promise_add_reaction(ptr ${pPtr}, ptr ${helperName}, ptr ${tenv}, ptr ${nextP})`,
        );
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
            emit(
                `${lenPtr} = getelementptr inbounds i8, ptr ${srcObj}, i64 ${lenInfo.offset}`,
            );
            emit(`${lenD} = load double, ptr ${lenPtr}, align 8`);
            emit(`${lenI64} = call i64 @js_to_index(double ${lenD})`);
            emit(
                `${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${lenI64})`,
            );

            if (expr.args.length === 2) {
                const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);
                const outData = emitLoadArrayData(outArr);

                const idxPtr = emitAlloca(
                    freshName("af_idx"),
                    PrimitiveType.STRING,
                );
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
                emit(
                    `${itemVal} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`,
                );
                emit(
                    `store ${outElemLlvm} ${itemVal}, ptr ${slot}, align ${outElemAlign}, !tbaa !4`,
                );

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
            emit(
                `${outArr} = call ptr @js_array_slice(ptr ${srcArr}, double 0.0, i1 false, double 0.0)`,
            );
            return outArr;
        }

        const srcElemType = expr.args[0].inferredType.elem;
        const srcElemLlvm = toLlvmType(srcElemType);
        const srcElemAlign = alignOf(srcElemType);
        emit(
            `${outArr} = call ptr @js_array_new_sized(i64 ${sizeOf(outElemType)}, i64 ${lenI64})`,
        );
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
            emit(
                `${sval} = load ${srcElemLlvm}, ptr ${sptr}, align ${srcElemAlign}, !tbaa !4`,
            );
            cbArgs.push(`${srcElemLlvm} ${sval}`);
        }
        if (expr.callbackArity >= 2) {
            const idxD = freshTemp("afi_d");
            emit(`${idxD} = sitofp i64 ${curIdx} to double`);
            cbArgs.push(`double ${idxD}`);
        }
        const itemVal = freshTemp("af_val");
        const slot = emitUncheckedElemPtr(outData, curIdx, outElemType);
        emit(
            `${itemVal} = call ${outElemLlvm} ${fnTarget}(${cbArgs.join(", ")})`,
        );
        emit(
            `store ${outElemLlvm} ${itemVal}, ptr ${slot}, align ${outElemAlign}, !tbaa !4`,
        );

        const nextIdx = freshTemp("af_next");
        emit(`${nextIdx} = add i64 ${curIdx}, 1`);
        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
        emit(`br label %${condLabel}`);
        emitLabel(doneLabel);
        return outArr;
    }

    return UNHANDLED;
}

export { UNHANDLED as MATH_ASYNC_UNHANDLED };
