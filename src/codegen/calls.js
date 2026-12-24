import { PrimitiveType } from "../analyzer.js";
import { alignOf, sizeOf, toLlvmType } from "./layout.js";
import {
    emitBuiltinMathAsync,
    MATH_ASYNC_UNHANDLED,
} from "./calls/builtins-math-async.js";
import {
    emitBuiltinObjectGlobals,
    OBJECT_GLOBALS_UNHANDLED,
} from "./calls/builtins-object-globals.js";
import { emitBuiltinStringCall } from "./calls/builtins-string.js";
import {
    emitBuiltinArrayCall,
    ARRAY_UNHANDLED,
} from "./calls/builtins-array.js";
import {
    emitBuiltinNodeFs,
    NODE_FS_UNHANDLED,
} from "./calls/builtins-node-fs.js";
import {
    emitBuiltinNodePath,
    NODE_PATH_UNHANDLED,
} from "./calls/builtins-node-path.js";
import {
    emitBuiltinNodeOs,
    NODE_OS_UNHANDLED,
} from "./calls/builtins-node-os.js";
import {
    emitBuiltinNodeUrl,
    NODE_URL_UNHANDLED,
} from "./calls/builtins-node-url.js";
import {
    emitBuiltinNodeBuffer,
    NODE_BUFFER_UNHANDLED,
} from "./calls/builtins-node-buffer.js";
import {
    emitBuiltinNodeEvents,
    NODE_EVENTS_UNHANDLED,
} from "./calls/builtins-node-events.js";
import {
    emitBuiltinNodeUtil,
    NODE_UTIL_UNHANDLED,
} from "./calls/builtins-node-util.js";

export function emitCallExpr(fn, expr) {
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlinePushSlot,
        canEmitExprAsI64,
        tryEmitExprAsI64,
        int64Fns,
        emitExpression,
        values,
    } = fn;
    const { emitCoerceValue, emitToString } = values;

    function emitCallbackTarget(cbNode) {
        if (cbNode.type === "FunctionExpr" && cbNode.fnInfo) {
            if (cbNode.fnInfo.captures.length === 0) {
                return {
                    fnTarget: `@${cbNode.fnInfo.llvmName}`,
                    envPtr: "null",
                };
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

    const mathAsyncRes = emitBuiltinMathAsync(fn, expr, emitCallbackTarget);
    if (mathAsyncRes !== MATH_ASYNC_UNHANDLED) return mathAsyncRes;

    const objGlobalRes = emitBuiltinObjectGlobals(fn, expr, emitCallbackTarget);
    if (objGlobalRes !== OBJECT_GLOBALS_UNHANDLED) return objGlobalRes;

    const fsRes = emitBuiltinNodeFs(fn, expr);
    if (fsRes !== NODE_FS_UNHANDLED) return fsRes;

    const pathRes = emitBuiltinNodePath(fn, expr);
    if (pathRes !== NODE_PATH_UNHANDLED) return pathRes;

    const osRes = emitBuiltinNodeOs(fn, expr);
    if (osRes !== NODE_OS_UNHANDLED) return osRes;

    const urlRes = emitBuiltinNodeUrl(fn, expr);
    if (urlRes !== NODE_URL_UNHANDLED) return urlRes;

    const bufNodeRes = emitBuiltinNodeBuffer(fn, expr);
    if (bufNodeRes !== NODE_BUFFER_UNHANDLED) return bufNodeRes;

    const evRes = emitBuiltinNodeEvents(fn, expr, emitCallbackTarget);
    if (evRes !== NODE_EVENTS_UNHANDLED) return evRes;

    const utilRes = emitBuiltinNodeUtil(fn, expr);
    if (utilRes !== NODE_UTIL_UNHANDLED) return utilRes;

    if (expr.bufferMethod) {
        const recv = emitExpression(expr.callee.object);
        const tmp = freshTemp("bufm");
        const bm = expr.bufferMethod;
        if (bm === "toString") {
            const enc =
                expr.args.length === 1
                    ? emitExpression(expr.args[0])
                    : internString("utf8");
            emit(`${tmp} = call ptr @js_buffer_to_string(ptr ${recv}, ptr ${enc})`);
            return tmp;
        }
        if (bm === "equals") {
            const other = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_buffer_equals(ptr ${recv}, ptr ${other})`);
            return tmp;
        }
        if (bm === "compare") {
            const other = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_buffer_compare(ptr ${recv}, ptr ${other})`);
            return tmp;
        }
        if (bm === "subarray" || bm === "slice") {
            const st = expr.args.length >= 1 ? emitExpression(expr.args[0]) : "0.0";
            const hasEnd = expr.args.length >= 2 ? 1 : 0;
            const en = expr.args.length >= 2 ? emitExpression(expr.args[1]) : "0.0";
            emit(`${tmp} = call ptr @js_buffer_subarray(ptr ${recv}, double ${st}, i8 ${hasEnd}, double ${en})`);
            return tmp;
        }
        if (bm === "copy") {
            const dst = emitExpression(expr.args[0]);
            const toI64 = (n) => {
                const d = emitExpression(n);
                const t = freshTemp("bc_i");
                emit(`${t} = fptosi double ${d} to i64`);
                return t;
            };
            const ds = expr.args.length >= 2 ? toI64(expr.args[1]) : "0";
            const ss = expr.args.length >= 3 ? toI64(expr.args[2]) : "0";
            const hasEnd = expr.args.length >= 4 ? 1 : 0;
            const se = expr.args.length >= 4 ? toI64(expr.args[3]) : "0";
            emit(`${tmp} = call double @js_buffer_copy(ptr ${recv}, ptr ${dst}, i64 ${ds}, i64 ${ss}, i8 ${hasEnd}, i64 ${se})`);
            return tmp;
        }
        if (bm === "fill") {
            const vd = emitExpression(expr.args[0]);
            const vi = freshTemp("bfv");
            emit(`${vi} = fptosi double ${vd} to i32`);
            emit(`call void @js_buffer_fill(ptr ${recv}, i32 ${vi})`);
            return recv;
        }
        if (bm === "write") {
            const s = emitExpression(expr.args[0]);
            let off = "0";
            if (expr.args.length >= 2) {
                const od = emitExpression(expr.args[1]);
                off = freshTemp("bwo");
                emit(`${off} = fptosi double ${od} to i64`);
            }
            const enc = expr.args.length >= 3 ? emitExpression(expr.args[2]) : internString("utf8");
            emit(`${tmp} = call double @js_buffer_write(ptr ${recv}, ptr ${s}, i64 ${off}, ptr ${enc})`);
            return tmp;
        }
        if (bm === "indexOf") {
            const s = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_buffer_index_of(ptr ${recv}, ptr ${s})`);
            return tmp;
        }
        if (bm === "includes") {
            const s = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_buffer_includes(ptr ${recv}, ptr ${s})`);
            return tmp;
        }
    }

    if (expr.stringMethod || expr.regExpMethod) {
        return emitBuiltinStringCall(fn, expr);
    }

    if (expr.arrayMethod) {
        const arrRes = emitBuiltinArrayCall(fn, expr, emitCallbackTarget);
        if (arrRes !== ARRAY_UNHANDLED) return arrRes;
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
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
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
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(
            `${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`,
        );
        return tmp;
    }

    if (expr.isStaticMethodCall) {
        const mInfo = expr.classMethodInfo;
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = ["ptr null"];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = mInfo.paramTypes[i];
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(
            `${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`,
        );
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
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(mInfo.returnType);
        if (mInfo.returnType === PrimitiveType.VOID) {
            emit(`call void @${mInfo.llvmName}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(
            `${tmp} = call ${retLlvm} @${mInfo.llvmName}(${argParts.join(", ")})`,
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
        if (expr.builtinConversion === "BigInt") {
            if (fromType === PrimitiveType.BIGINT) return val;
            const tmp = freshTemp("bi");
            if (fromType === PrimitiveType.NUMBER) {
                emit(`${tmp} = call ptr @js_bigint_from_double(double ${val})`);
                return tmp;
            }
            if (fromType === PrimitiveType.BOOLEAN) {
                emit(`${tmp} = call ptr @js_bigint_from_bool(i1 ${val})`);
                return tmp;
            }
            emit(`${tmp} = call ptr @js_bigint_from_str(ptr ${val})`);
            return tmp;
        }
        if (expr.builtinConversion === "Boolean") {
            if (fromType === PrimitiveType.BOOLEAN) return val;
            const tmp = freshTemp();
            if (fromType === PrimitiveType.NUMBER) {
                emit(`${tmp} = fcmp one double ${val}, 0.0`);
                return tmp;
            }
            if (fromType === PrimitiveType.BIGINT) {
                emit(`${tmp} = call i1 @js_bigint_to_bool(ptr ${val})`);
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
            const fixedNodes = [
                ...expr.args.slice(0, Math.min(expr.args.length, fixedCount)),
                ...(expr.defaultArgNodes ?? []),
            ];
            for (let i = 0; i < fixedNodes.length; i++) {
                const val = emitExpression(fixedNodes[i]);
                argParts.push(`${toLlvmType(paramTypes[i])} ${val}`);
            }
            const restNodes = expr.args.slice(fixedCount);
            const restArrType = paramTypes[fixedCount];
            const elemType = restArrType.elem;
            const elemLlvm = toLlvmType(elemType);
            const elemAlign = alignOf(elemType);
            const hasSpread = restNodes.some((n) => n.type === "SpreadElement");

            if (
                restNodes.length === 1 &&
                restNodes[0].type === "SpreadElement"
            ) {
                const restArr = emitExpression(restNodes[0].argument);
                argParts.push(`ptr ${restArr}`);
                return argParts;
            }

            if (hasSpread) {
                const restArr = freshTemp("rest_arr");
                emit(
                    `${restArr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, restNodes.length)})`,
                );
                for (const rn of restNodes) {
                    if (rn.type === "SpreadElement") {
                        const srcArr = emitExpression(rn.argument);
                        const len = emitLoadArrayLen(srcArr);
                        const srcData = emitLoadArrayData(srcArr);
                        const idxPtr = emitAlloca(
                            freshName("rsidx"),
                            PrimitiveType.STRING,
                        );
                        emit(`store i64 0, ptr ${idxPtr}, align 8`);

                        const condLabel = freshLabel("rspread_cond");
                        const bodyLabel = freshLabel("rspread_body");
                        const doneLabel = freshLabel("rspread_done");

                        emit(`br label %${condLabel}`);
                        emitLabel(condLabel);
                        const curIdx = freshTemp("rsi");
                        const more = freshTemp("rsmore");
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
                        const val = freshTemp("rsval");
                        emit(
                            `${val} = load ${elemLlvm}, ptr ${srcSlot}, align ${elemAlign}, !tbaa !4`,
                        );
                        const dstSlot = emitInlinePushSlot(restArr, elemType);
                        emit(
                            `store ${elemLlvm} ${val}, ptr ${dstSlot}, align ${elemAlign}, !tbaa !4`,
                        );

                        const nextIdx = freshTemp("rsnext");
                        emit(`${nextIdx} = add nuw nsw i64 ${curIdx}, 1`);
                        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                        emit(`br label %${condLabel}`);

                        emitLabel(doneLabel);
                        continue;
                    }
                    const rawRv = emitExpression(rn);
                    const rv = emitCoerceValue(
                        rawRv,
                        rn.inferredType,
                        elemType,
                    );
                    const dstSlot = emitInlinePushSlot(restArr, elemType);
                    emit(
                        `store ${elemLlvm} ${rv}, ptr ${dstSlot}, align ${elemAlign}, !tbaa !4`,
                    );
                }
                argParts.push(`ptr ${restArr}`);
                return argParts;
            }

            const restArr = freshTemp("rest_arr");
            emit(
                `${restArr} = call ptr @js_array_new_sized(i64 ${sizeOf(elemType)}, i64 ${restNodes.length})`,
            );
            if (restNodes.length > 0) {
                const dataPtr = emitLoadArrayData(restArr);
                for (let i = 0; i < restNodes.length; i++) {
                    const rn = restNodes[i];
                    const rawRv = emitExpression(rn);
                    const rv = emitCoerceValue(
                        rawRv,
                        rn.inferredType,
                        elemType,
                    );
                    const slot = emitUncheckedElemPtr(
                        dataPtr,
                        String(i),
                        elemType,
                    );
                    emit(
                        `store ${elemLlvm} ${rv}, ptr ${slot}, align ${elemAlign}, !tbaa !4`,
                    );
                }
            }
            argParts.push(`ptr ${restArr}`);
            return argParts;
        }
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = paramTypes[i];
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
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
        emit(
            `${tmp} = call ${retLlvmType} ${fnTarget}(${argParts.join(", ")})`,
        );
        return tmp;
    }

    const fnInfo = expr.fnInfo;
    if (int64Fns?.has(fnInfo)) {
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const i64Args = allArgs.map((arg) => {
            const v64 = canEmitExprAsI64(arg, true)
                ? tryEmitExprAsI64(arg, true)
                : null;
            if (v64 !== null) return `i64 ${v64}`;
            const vd = emitExpression(arg);
            const conv = freshTemp("argi64");
            emit(`${conv} = call i64 @js_to_index(double ${vd})`);
            return `i64 ${conv}`;
        });
        const rawI64 = freshTemp();
        const asDouble = freshTemp();
        emit(
            `${rawI64} = call fastcc i64 @${fnInfo.llvmName}(${i64Args.join(", ")})`,
        );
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
