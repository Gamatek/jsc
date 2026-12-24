import { PrimitiveType } from "../analyzer/types.js";
import {
    alignOf,
    formatDouble,
    getClassLayout,
    getObjectLayout,
    getStructLayout,
    isArrayType,
    isClassType,
    isMapType,
    isNullableType,
    isNullishType,
    isObjectType,
    isPromiseType,
    isSetType,
    mapKeyKind,
    sizeOf,
    toLlvmType,
    typeofName,
    zeroValueOf,
} from "./layout.js";
import { createValueHelpers } from "./values.js";
import { emitCallExpr } from "./calls.js";
import { createInt64Helpers } from "./emitter/int64.js";
import { createStatementEmitter } from "./emitter/statements.js";
import {
    emitLiteralOrMemberExpr,
    LITERAL_EXPR_UNHANDLED,
} from "./emitter/expressions-literals.js";
import { emitOperatorExpr } from "./emitter/expressions-ops.js";

export function createFunctionEmitter(
    modCtx,
    fnName,
    returnType,
    params,
    hasEnv = true,
    asyncPromisePtr = null,
    asyncInnerReturnType = null,
    isInt64Fn = false,
) {
    const {
        internString,
        promises,
        ensureSortTrampoline,
        ensureEventInvokeTrampoline,
        ensureCpExecTrampoline,
        ensureBoundMethodTrampoline,
        ensureMathMethodTrampoline,
        constInts = new Map(),
        i32Symbols = new Set(),
        int64Fns = new Set(),
    } = modCtx;
    let nextTemp = 0;
    let nextLabel = 0;
    const state = { blockTerminated: false, pendingLabels: [] };

    const entryAllocas = [];
    const bodyLines = [];
    const breakTargets = [];
    const continueTargets = [];
    const labelTargets = new Map();
    const i64Symbols = new Set();

    function freshTemp(prefix = "t") {
        return `%${prefix}${nextTemp++}`;
    }

    function freshName(prefix) {
        return `${prefix}_${nextTemp++}`;
    }

    function freshLabel(prefix) {
        return `${prefix}_${nextLabel++}`;
    }

    function emit(line) {
        bodyLines.push(`    ${line}`);
    }

    function emitLabel(label) {
        bodyLines.push(`${label}:`);
        state.blockTerminated = false;
    }

    function emitAlloca(name, type) {
        const llvmType = toLlvmType(type);
        const align = alignOf(type);
        entryAllocas.push(`    %${name} = alloca ${llvmType}, align ${align}`);
        return `%${name}`;
    }

    function emitAllocaI64(name) {
        entryAllocas.push(`    %${name} = alloca i64, align 8`);
        return `%${name}`;
    }

    function emitAllocaI32(name) {
        entryAllocas.push(`    %${name} = alloca i32, align 4`);
        return `%${name}`;
    }

    function registerI64Symbol(sym) {
        i64Symbols.add(sym);
    }

    function emitInlineAlloc(sizeBytes) {
        const aligned = (Math.max(1, sizeBytes) + 7) & ~7;
        if (aligned > 262144) {
            const p = freshTemp("alloc");
            emit(`${p} = call ptr @js_alloc(i64 ${aligned})`);
            return p;
        }
        const cur = freshTemp("acur");
        const end = freshTemp("aend");
        const curI = freshTemp("acuri");
        const endI = freshTemp("aendi");
        const rem = freshTemp("arem");
        const ok = freshTemp("aok");
        const fastLabel = freshLabel("alloc_fast");
        const slowLabel = freshLabel("alloc_slow");
        const doneLabel = freshLabel("alloc_done");

        emit(`${cur} = load ptr, ptr @js_arena_cur, align 8`);
        emit(`${end} = load ptr, ptr @js_arena_end, align 8`);
        emit(`${curI} = ptrtoint ptr ${cur} to i64`);
        emit(`${endI} = ptrtoint ptr ${end} to i64`);
        emit(`${rem} = sub i64 ${endI}, ${curI}`);
        emit(`${ok} = icmp uge i64 ${rem}, ${aligned}`);
        emit(`br i1 ${ok}, label %${fastLabel}, label %${slowLabel}`);

        emitLabel(fastLabel);
        const next = freshTemp("anext");
        emit(`${next} = getelementptr inbounds i8, ptr ${cur}, i64 ${aligned}`);
        emit(`store ptr ${next}, ptr @js_arena_cur, align 8`);
        emit(`br label %${doneLabel}`);

        emitLabel(slowLabel);
        const slow = freshTemp("aslow");
        emit(`${slow} = call ptr @js_alloc_slow(i64 ${aligned})`);
        emit(`br label %${doneLabel}`);

        emitLabel(doneLabel);
        const out = freshTemp("aptr");
        emit(
            `${out} = phi ptr [ ${cur}, %${fastLabel} ], [ ${slow}, %${slowLabel} ]`,
        );
        return out;
    }

    function emitInlinePushSlot(arrPtr, elemType) {
        const lenp = freshTemp("plenp");
        const capp = freshTemp("pcapp");
        const len = freshTemp("plen");
        const cap = freshTemp("pcap");
        const hasCap = freshTemp("phascap");
        const fastLabel = freshLabel("push_fast");
        const slowLabel = freshLabel("push_slow");
        const doneLabel = freshLabel("push_done");

        emit(`${lenp} = getelementptr inbounds i8, ptr ${arrPtr}, i64 8`);
        emit(`${capp} = getelementptr inbounds i8, ptr ${arrPtr}, i64 16`);
        emit(`${len} = load i64, ptr ${lenp}, align 8, !tbaa !6`);
        emit(`${cap} = load i64, ptr ${capp}, align 8, !tbaa !8`);
        emit(`${hasCap} = icmp slt i64 ${len}, ${cap}`);
        emit(`br i1 ${hasCap}, label %${fastLabel}, label %${slowLabel}`);

        emitLabel(fastLabel);
        const dataPtr = emitLoadArrayData(arrPtr);
        const fslot = emitUncheckedElemPtr(dataPtr, len, elemType);
        const nlen = freshTemp("pnlen");
        emit(`${nlen} = add nsw i64 ${len}, 1`);
        emit(`store i64 ${nlen}, ptr ${lenp}, align 8, !tbaa !6`);
        emit(`br label %${doneLabel}`);

        emitLabel(slowLabel);
        const sslot = freshTemp("psslot");
        emit(`${sslot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
        emit(`br label %${doneLabel}`);

        emitLabel(doneLabel);
        const slot = freshTemp("pslot");
        emit(
            `${slot} = phi ptr [ ${fslot}, %${fastLabel} ], [ ${sslot}, %${slowLabel} ]`,
        );
        return slot;
    }

    function emitArrayElemPtrI64(arrPtr, idxI64, elemType) {
        const len = emitLoadArrayLen(arrPtr);
        const inBounds = freshTemp("abnd");
        const oobLabel = freshLabel("arr_oob");
        const okLabel = freshLabel("arr_ok");

        emit(`${inBounds} = icmp ult i64 ${idxI64}, ${len}`);
        emit(`br i1 ${inBounds}, label %${okLabel}, label %${oobLabel}`);

        emitLabel(oobLabel);
        emit(`call void @js_array_oob(i64 ${idxI64}, i64 ${len})`);
        emit("unreachable");

        emitLabel(okLabel);
        const dataPtr = emitLoadArrayData(arrPtr);
        return emitUncheckedElemPtr(dataPtr, idxI64, elemType);
    }

    const int64Helpers = createInt64Helpers({
        emit,
        emitLabel,
        emitAllocaI64,
        freshTemp,
        freshName,
        freshLabel,
        emitSymPtr: (s) => emitSymPtr(s),
        emitLoadArrayLen: (p) => emitLoadArrayLen(p),
        constInts,
        i32Symbols,
        i64Symbols,
        int64Fns,
        getEmitExpression: () => emitExpression,
    });
    const { canEmitExprAsI64, tryEmitExprAsI64 } = int64Helpers;

    function emitLoadArrayLen(arrPtr) {
        const lenPtr = freshTemp("alenp");
        const len = freshTemp("alen");
        emit(`${lenPtr} = getelementptr inbounds i8, ptr ${arrPtr}, i64 8`);
        emit(`${len} = load i64, ptr ${lenPtr}, align 8, !tbaa !6`);
        return len;
    }

    function emitLoadArrayData(arrPtr) {
        const dataPtr = freshTemp("adata");
        emit(`${dataPtr} = load ptr, ptr ${arrPtr}, align 8, !tbaa !3`);
        return dataPtr;
    }

    function emitUncheckedElemPtr(dataPtr, idxI64, elemType) {
        const elemSize = sizeOf(elemType);
        const eptr = freshTemp("eptr");
        if (elemSize === 8) {
            const strideType =
                elemType === PrimitiveType.NUMBER ? "double" : "i64";
            emit(
                `${eptr} = getelementptr inbounds ${strideType}, ptr ${dataPtr}, i64 ${idxI64}`,
            );
        } else {
            const off = freshTemp("eoff");
            emit(`${off} = mul i64 ${idxI64}, ${elemSize}`);
            emit(
                `${eptr} = getelementptr inbounds i8, ptr ${dataPtr}, i64 ${off}`,
            );
        }
        return eptr;
    }

    function emitArrayElemPtr(arrPtr, idxDouble, elemType) {
        const len = emitLoadArrayLen(arrPtr);
        const lenD = freshTemp("alend");
        const loOk = freshTemp("alo");
        const hiOk = freshTemp("ahi");
        const inBounds = freshTemp("abnd");
        const oobLabel = freshLabel("arr_oob");
        const okLabel = freshLabel("arr_ok");

        emit(`${lenD} = sitofp i64 ${len} to double`);
        emit(`${loOk} = fcmp oge double ${idxDouble}, 0.0`);
        emit(`${hiOk} = fcmp olt double ${idxDouble}, ${lenD}`);
        emit(`${inBounds} = and i1 ${loOk}, ${hiOk}`);
        emit(`br i1 ${inBounds}, label %${okLabel}, label %${oobLabel}`);

        emitLabel(oobLabel);
        const oobIdx = freshTemp("oobidx");
        emit(`${oobIdx} = call i64 @js_to_index(double ${idxDouble})`);
        emit(`call void @js_array_oob(i64 ${oobIdx}, i64 ${len})`);
        emit("unreachable");

        emitLabel(okLabel);
        const idx = freshTemp("idx");
        emit(`${idx} = fptosi double ${idxDouble} to i64`);
        const dataPtr = emitLoadArrayData(arrPtr);
        return emitUncheckedElemPtr(dataPtr, idx, elemType);
    }

    function emitSymPtr(sym) {
        if (sym.isGlobal) return `@${sym.uniqueName}`;
        if (!sym.isCaptured) return `%${sym.uniqueName}`;
        const tmp = freshTemp("cell");
        emit(`${tmp} = load ptr, ptr %${sym.uniqueName}_cellslot, align 8`);
        return tmp;
    }

    function emitHoistedNestedFns(stmts) {
        const nested = [];
        for (const s of stmts) {
            if (s.type === "FunctionDecl" && s.nestedFnInfo && s.nestedSym) {
                nested.push(s);
            }
        }
        if (nested.length === 0) return;

        // Pass 1: allocate slots/cells so mutually recursive closures can capture each other
        for (const s of nested) {
            const sym = s.nestedSym;
            if (sym.isCaptured) {
                emitAlloca(`${sym.uniqueName}_cellslot`, PrimitiveType.STRING);
                const cell = emitInlineAlloc(sizeOf(sym.type));
                emit(
                    `store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`,
                );
            } else {
                emitAlloca(sym.uniqueName, sym.type);
            }
        }

        // Pass 2: build closure envs and initialize each hoisted function binding
        for (const s of nested) {
            const fnInfo = s.nestedFnInfo;
            const sym = s.nestedSym;
            const ptr = emitSymPtr(sym);
            let clsVal;
            if (fnInfo.captures.length === 0) {
                clsVal = `{ ptr @${fnInfo.llvmName}, ptr null }`;
            } else {
                const envPtr = emitBuildClosureEnv(fnInfo);
                const cls1 = freshTemp("cls");
                clsVal = freshTemp("cls");
                emit(
                    `${cls1} = insertvalue { ptr, ptr } poison, ptr @${fnInfo.llvmName}, 0`,
                );
                emit(
                    `${clsVal} = insertvalue { ptr, ptr } ${cls1}, ptr ${envPtr}, 1`,
                );
            }
            emit(`store { ptr, ptr } ${clsVal}, ptr ${ptr}, align 8`);
        }
    }

    function emitBuildClosureEnv(fnInfo) {
        if (fnInfo.captures.length === 0) {
            return "null";
        }
        const envBytes = fnInfo.captures.length * 8;
        const envPtr = emitInlineAlloc(envBytes);
        for (let i = 0; i < fnInfo.captures.length; i++) {
            const capCell = emitSymPtr(fnInfo.captures[i]);
            const slot = freshTemp("env_slot");
            emit(
                `${slot} = getelementptr inbounds ptr, ptr ${envPtr}, i64 ${i}`,
            );
            emit(`store ptr ${capCell}, ptr ${slot}, align 8`);
        }
        return envPtr;
    }

    const ctx = {
        state,
        emit,
        emitLabel,
        emitAlloca,
        emitAllocaI64,
        emitAllocaI32,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        promises,
        ensureSortTrampoline,
        ensureEventInvokeTrampoline,
        ensureCpExecTrampoline,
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
        emitHoistedNestedFns,
        canEmitExprAsI64,
        tryEmitExprAsI64,
        constInts,
        i32Symbols,
        i64Symbols,
        int64Fns,
        isInt64Fn,
        returnType,
        asyncPromisePtr,
        asyncInnerReturnType,
        breakTargets,
        continueTargets,
        labelTargets,
        emitStatement: null,
        emitExpression: null,
        emitAssignToSlot: null,
        emitDirectCall: null,
        values: null,
    };

    const values = createValueHelpers(ctx);
    ctx.values = values;
    const { emitCoerceValue, emitExtractTag, emitBitwiseBinary } = values;

    function emitAssignToSlot(
        slotPtr,
        targetType,
        op,
        valueExpr,
        { tbaa = null } = {},
    ) {
        const llvmType = toLlvmType(targetType);
        const align = alignOf(targetType);
        const tbaaSuffix = tbaa ? `, !tbaa ${tbaa}` : "";

        if (op === "=") {
            const rawVal = emitExpression(valueExpr);
            const val = emitCoerceValue(
                rawVal,
                valueExpr.inferredType,
                targetType,
            );
            emit(
                `store ${llvmType} ${val}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
            );
            return val;
        }

        const cur = freshTemp();
        emit(
            `${cur} = load ${llvmType}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
        );

        if (op === "??=") {
            if (!isNullableType(targetType)) {
                if (isNullishType(targetType)) {
                    const rhs = emitExpression(valueExpr);
                    emit(
                        `store ${llvmType} ${rhs}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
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
            emit(
                `store ${llvmType} ${rhsVal}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
            );
            emit(`br label %${keepLabel}`);

            emitLabel(keepLabel);
            const res = freshTemp("ncassign_res");
            emit(
                `${res} = load ${llvmType}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
            );
            return res;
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
                emit(`br i1 ${cur}, label %${rhsLabel}, label %${doneLabel}`);
            else emit(`br i1 ${cur}, label %${doneLabel}, label %${rhsLabel}`);

            emitLabel(rhsLabel);
            const rhsVal = emitExpression(valueExpr);
            emit(`store i1 ${rhsVal}, ptr ${slotPtr}, align 1${tbaaSuffix}`);
            emit(`store i1 ${rhsVal}, ptr ${resPtr}, align 1`);
            emit(`br label %${doneLabel}`);

            emitLabel(doneLabel);
            const out = freshTemp("la_out");
            emit(`${out} = load i1, ptr ${resPtr}, align 1`);
            return out;
        }

        const rhs = emitExpression(valueExpr);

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
                `store double ${bitVal}, ptr ${slotPtr}, align 8${tbaaSuffix}`,
            );
            return bitVal;
        }

        const next = freshTemp();
        if (op === "+=" && targetType === PrimitiveType.STRING)
            emit(
                `${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`,
            );
        else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
        else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
        else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
        else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
        else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
        else if (op === "**=")
            emit(`${next} = call double @js_pow(double ${cur}, double ${rhs})`);
        emit(
            `store ${llvmType} ${next}, ptr ${slotPtr}, align ${align}${tbaaSuffix}`,
        );
        return next;
    }

    function emitDirectCall(
        target,
        paramTypes,
        returnType,
        prefixArgs,
        expr,
        paramOffset = 0,
    ) {
        const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
        const argParts = [...prefixArgs];
        for (let i = 0; i < allArgs.length; i++) {
            const rawVal = emitExpression(allArgs[i]);
            const targetType = paramTypes[i + paramOffset];
            const val = emitCoerceValue(
                rawVal,
                allArgs[i].inferredType,
                targetType,
            );
            argParts.push(`${toLlvmType(targetType)} ${val}`);
        }
        const retLlvm = toLlvmType(returnType);
        if (returnType === PrimitiveType.VOID) {
            emit(`call void ${target}(${argParts.join(", ")})`);
            return null;
        }
        const tmp = freshTemp();
        emit(`${tmp} = call ${retLlvm} ${target}(${argParts.join(", ")})`);
        return tmp;
    }

    ctx.emitAssignToSlot = emitAssignToSlot;
    ctx.emitDirectCall = emitDirectCall;

    function emitExpression(expr) {
        const res = emitLiteralOrMemberExpr(ctx, expr);
        if (res !== LITERAL_EXPR_UNHANDLED) return res;
        return emitOperatorExpr(ctx, expr);
    }
    ctx.emitExpression = emitExpression;

    const emitStatement = createStatementEmitter(ctx);
    ctx.emitStatement = emitStatement;

    function finish(llvmReturnType = toLlvmType(returnType)) {
        if (!state.blockTerminated) {
            if (asyncPromisePtr !== null) {
                emit(
                    `call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`,
                );
                emit("ret void");
            } else if (llvmReturnType === "void") {
                emit("ret void");
            } else if (llvmReturnType === "i32") {
                emit("call void @js_event_loop_run()");
                emit("ret i32 0");
            } else {
                emit(`ret ${llvmReturnType} ${zeroValueOf(returnType)}`);
            }
        }

        const sigList = params.map((p) => `${p.llvmType} %${p.argName}`);
        if (hasEnv) sigList.unshift("ptr %env");
        const linkage = fnName === "main" ? "" : "internal ";
        const cc = isInt64Fn ? "fastcc " : "";
        return [
            `define ${linkage}${cc}${llvmReturnType} @${fnName}(${sigList.join(", ")}) {`,
            "entry:",
            ...entryAllocas,
            ...bodyLines,
            "}",
        ].join("\n");
    }

    return {
        emit,
        emitAlloca,
        emitAllocaI64,
        registerI64Symbol,
        emitHoistedNestedFns,
        emitStatement,
        finish,
        freshTemp,
    };
}
