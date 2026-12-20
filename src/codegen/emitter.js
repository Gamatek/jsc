import { PrimitiveType } from "../analyzer.js";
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
import { analyzeI64ForLoop, isSafeIntLiteral } from "./opt-analysis.js";

export function createFunctionEmitter(
    modCtx,
    fnName,
    returnType,
    params,
    hasEnv = true,
    asyncPromisePtr = null,
    asyncInnerReturnType = null,
    isInt64Fn = false
) {
    const { internString, promises, constInts = new Map(), i32Symbols = new Set(), int64Fns = new Set() } = modCtx;
    let nextTemp = 0;
    let nextLabel = 0;
    let blockTerminated = false;

    const entryAllocas = [];
    const bodyLines = [];
    const breakTargets = [];
    const continueTargets = [];
    const labelTargets = new Map();
    const i64Symbols = new Set();
    let pendingLabels = [];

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
        blockTerminated = false;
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
        const aligned = ((Math.max(1, sizeBytes) + 7) & ~7);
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
        emit(`${out} = phi ptr [ ${cur}, %${fastLabel} ], [ ${slow}, %${slowLabel} ]`);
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
        emit(`${len} = load i64, ptr ${lenp}, align 8, !tbaa !3`);
        emit(`${cap} = load i64, ptr ${capp}, align 8, !tbaa !3`);
        emit(`${hasCap} = icmp slt i64 ${len}, ${cap}`);
        emit(`br i1 ${hasCap}, label %${fastLabel}, label %${slowLabel}`);

        emitLabel(fastLabel);
        const dataPtr = emitLoadArrayData(arrPtr);
        const fslot = emitUncheckedElemPtr(dataPtr, len, elemType);
        const nlen = freshTemp("pnlen");
        emit(`${nlen} = add i64 ${len}, 1`);
        emit(`store i64 ${nlen}, ptr ${lenp}, align 8, !tbaa !3`);
        emit(`br label %${doneLabel}`);

        emitLabel(slowLabel);
        const sslot = freshTemp("psslot");
        emit(`${sslot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
        emit(`br label %${doneLabel}`);

        emitLabel(doneLabel);
        const slot = freshTemp("pslot");
        emit(`${slot} = phi ptr [ ${fslot}, %${fastLabel} ], [ ${sslot}, %${slowLabel} ]`);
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

    function tryEmitExprAsI64(expr, allowMul = false) {
        if (!expr) return null;
        if (isSafeIntLiteral(expr)) {
            return String(expr.value);
        }
        if (expr.type === "Identifier" && expr.symbol) {
            if (i64Symbols.has(expr.symbol)) {
                const ptr = emitSymPtr(expr.symbol);
                const tmp = freshTemp();
                emit(`${tmp} = load i64, ptr ${ptr}, align 8`);
                return tmp;
            }
            if (constInts.has(expr.symbol)) {
                return String(constInts.get(expr.symbol));
            }
            if (i32Symbols.has(expr.symbol)) {
                const ptr = emitSymPtr(expr.symbol);
                const v32 = freshTemp("v32");
                const v64 = freshTemp("v64");
                emit(`${v32} = load i32, ptr ${ptr}, align 4`);
                emit(`${v64} = sext i32 ${v32} to i64`);
                return v64;
            }
            return null;
        }
        if (expr.type === "MemberExpr" && expr.isArrayLength) {
            const arrPtr = emitExpression(expr.object);
            return emitLoadArrayLen(arrPtr);
        }
        if (expr.type === "UnaryExpr" && (expr.operator === "-" || expr.operator === "+")) {
            const a = tryEmitExprAsI64(expr.argument, allowMul);
            if (a === null) return null;
            if (expr.operator === "+") return a;
            const tmp = freshTemp();
            emit(`${tmp} = sub i64 0, ${a}`);
            return tmp;
        }
        if (expr.type === "CallExpr" && expr.fnInfo && int64Fns.has(expr.fnInfo)) {
            const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
            const i64Args = allArgs.map((arg) => {
                const v64 = tryEmitExprAsI64(arg, true);
                if (v64 !== null) return `i64 ${v64}`;
                const vd = emitExpression(arg);
                const conv = freshTemp("argi64");
                emit(`${conv} = fptosi double ${vd} to i64`);
                return `i64 ${conv}`;
            });
            const tmp = freshTemp();
            emit(`${tmp} = call fastcc i64 @${expr.fnInfo.llvmName}(${i64Args.join(", ")})`);
            return tmp;
        }
        if (expr.type === "BinaryExpr" && (expr.operator === "+" || expr.operator === "-" || (allowMul && expr.operator === "*"))) {
            const canCheck = (e) => {
                if (!e) return false;
                if (isSafeIntLiteral(e)) return true;
                if (e.type === "Identifier" && e.symbol && (i64Symbols.has(e.symbol) || constInts.has(e.symbol) || i32Symbols.has(e.symbol))) return true;
                if (e.type === "MemberExpr" && e.isArrayLength) return true;
                if (e.type === "CallExpr" && e.fnInfo && int64Fns.has(e.fnInfo)) return true;
                if (e.type === "UnaryExpr" && (e.operator === "-" || e.operator === "+")) return canCheck(e.argument);
                if (e.type === "BinaryExpr" && (e.operator === "+" || e.operator === "-" || (allowMul && e.operator === "*"))) {
                    return canCheck(e.left) && canCheck(e.right);
                }
                return false;
            };
            if (!canCheck(expr.left) || !canCheck(expr.right)) return null;
            const l = tryEmitExprAsI64(expr.left, allowMul);
            const r = tryEmitExprAsI64(expr.right, allowMul);
            const tmp = freshTemp();
            if (expr.operator === "+") emit(`${tmp} = add i64 ${l}, ${r}`);
            else if (expr.operator === "-") emit(`${tmp} = sub i64 ${l}, ${r}`);
            else emit(`${tmp} = mul i64 ${l}, ${r}`);
            return tmp;
        }
        return null;
    }

    function emitLoadArrayLen(arrPtr) {
        const lenPtr = freshTemp("alenp");
        const len = freshTemp("alen");
        emit(`${lenPtr} = getelementptr inbounds i8, ptr ${arrPtr}, i64 8`);
        emit(`${len} = load i64, ptr ${lenPtr}, align 8, !tbaa !3`);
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
            const strideType = elemType === PrimitiveType.NUMBER ? "double" : "i64";
            emit(`${eptr} = getelementptr inbounds ${strideType}, ptr ${dataPtr}, i64 ${idxI64}`);
        } else {
            const off = freshTemp("eoff");
            emit(`${off} = mul i64 ${idxI64}, ${elemSize}`);
            emit(`${eptr} = getelementptr inbounds i8, ptr ${dataPtr}, i64 ${off}`);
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
                emit(`store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`);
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
                emit(`${cls1} = insertvalue { ptr, ptr } poison, ptr @${fnInfo.llvmName}, 0`);
                emit(`${clsVal} = insertvalue { ptr, ptr } ${cls1}, ptr ${envPtr}, 1`);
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
            emit(`${slot} = getelementptr inbounds ptr, ptr ${envPtr}, i64 ${i}`);
            emit(`store ptr ${capCell}, ptr ${slot}, align 8`);
        }
        return envPtr;
    }

    const fnCtx = {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        promises,
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlineAlloc,
        emitInlinePushSlot,
        tryEmitExprAsI64,
        i32Symbols,
        i64Symbols,
        int64Fns,
        emitExpression: null,
        values: null,
    };

    const values = createValueHelpers(fnCtx);
    fnCtx.values = values;
    const { emitCoerceValue, emitExtractTag, emitToString, emitBitwiseBinary } = values;

    function emitStatement(stmt) {
        if (blockTerminated) return;

        switch (stmt.type) {
            case "EmptyStmt":
            case "DebuggerStmt":
            case "ClassDecl":
            case "FunctionDecl":
                return;

            case "ExportDecl": {
                if (!stmt.declaration) return;
                const d = stmt.declaration;
                if (
                    d.type === "VarDecl" ||
                    d.type === "DestructureDecl" ||
                    d.type === "FunctionDecl" ||
                    d.type === "ClassDecl"
                ) {
                    emitStatement(d);
                } else {
                    emitExpression(d);
                }
                return;
            }

            case "LabeledStmt": {
                const bodyType = stmt.body.type;
                const isTargetable =
                    bodyType === "ForStmt" ||
                    bodyType === "ForOfStmt" ||
                    bodyType === "WhileStmt" ||
                    bodyType === "DoWhileStmt" ||
                    bodyType === "SwitchStmt";

                if (isTargetable) {
                    pendingLabels.push(stmt.label);
                    emitStatement(stmt.body);
                    return;
                }

                const labels = [...pendingLabels, stmt.label];
                pendingLabels = [];
                const endLabel = freshLabel("lbl_end");
                for (const lbl of labels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: null });
                }
                emitStatement(stmt.body);
                for (const lbl of labels) {
                    labelTargets.delete(lbl);
                }
                if (!blockTerminated) emit(`br label %${endLabel}`);
                emitLabel(endLabel);
                return;
            }

            case "VarDecl": {
                const sym = stmt.symbol;
                const llvmType = toLlvmType(sym.type);
                const align = alignOf(sym.type);

                if (stmt.isRedeclaration) {
                    if (stmt.init !== null) {
                        const rawInit = emitExpression(stmt.init);
                        const initVal = emitCoerceValue(rawInit, stmt.init.inferredType, sym.type);
                        const ptr = emitSymPtr(sym);
                        emit(`store ${llvmType} ${initVal}, ptr ${ptr}, align ${align}`);
                    }
                    return;
                }

                if (isInt64Fn && !sym.isGlobal && !sym.isCaptured && sym.type === PrimitiveType.NUMBER) {
                    emitAllocaI64(sym.uniqueName);
                    i64Symbols.add(sym);
                    const initI64 = stmt.init !== null ? tryEmitExprAsI64(stmt.init, true) : "0";
                    emit(`store i64 ${initI64}, ptr %${sym.uniqueName}, align 8`);
                    return;
                }

                if (i32Symbols.has(sym)) {
                    if (!sym.isGlobal) {
                        emitAllocaI32(sym.uniqueName);
                    }
                    const ptr = emitSymPtr(sym);
                    const init32 = stmt.init !== null ? values.emitExprAsInt32(stmt.init) : "0";
                    emit(`store i32 ${init32}, ptr ${ptr}, align 4`);
                    return;
                }

                if (!sym.isGlobal && sym.isCaptured) {
                    emitAlloca(`${sym.uniqueName}_cellslot`, PrimitiveType.STRING);
                    const cell = emitInlineAlloc(sizeOf(sym.type));
                    emit(`store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`);
                    const rawInit = stmt.init !== null ? emitExpression(stmt.init) : zeroValueOf(sym.type);
                    const initVal = stmt.init !== null ? emitCoerceValue(rawInit, stmt.init.inferredType, sym.type) : rawInit;
                    emit(`store ${llvmType} ${initVal}, ptr ${cell}, align ${align}`);
                    return;
                }

                if (!sym.isGlobal) {
                    emitAlloca(sym.uniqueName, sym.type);
                }

                if (stmt.init !== null) {
                    const rawInit = emitExpression(stmt.init);
                    const initVal = emitCoerceValue(rawInit, stmt.init.inferredType, sym.type);
                    const ptr = emitSymPtr(sym);
                    emit(`store ${llvmType} ${initVal}, ptr ${ptr}, align ${align}`);
                } else if (!sym.isGlobal) {
                    const ptr = emitSymPtr(sym);
                    emit(`store ${llvmType} ${zeroValueOf(sym.type)}, ptr ${ptr}, align ${align}`);
                }
                return;
            }

            case "DestructureDecl": {
                for (const inner of stmt.statements) {
                    if (blockTerminated) break;
                    emitStatement(inner);
                }
                return;
            }

            case "BlockStmt": {
                emitHoistedNestedFns(stmt.body);
                for (const inner of stmt.body) {
                    if (blockTerminated) break;
                    emitStatement(inner);
                }
                return;
            }

            case "ExprStmt": {
                emitExpression(stmt.expression);
                return;
            }

            case "ThrowStmt": {
                const val = emitExpression(stmt.argument);
                if (stmt.throwString) {
                    const errPtr = freshTemp("err");
                    emit(`${errPtr} = call ptr @js_error_new(ptr ${val})`);
                    emit(`call void @js_throw(ptr ${errPtr})`);
                } else {
                    emit(`call void @js_throw(ptr ${val})`);
                }
                emit("unreachable");
                blockTerminated = true;
                return;
            }

            case "TryStmt": {
                const retState = stmt.tryRetState;
                const useRetCells = retState !== null && retState.used;
                const retType = useRetCells
                    ? (retState.enclosingFn.isAsync ? retState.enclosingFn.innerReturnType : retState.enclosingFn.returnType)
                    : PrimitiveType.VOID;
                const hasValRet = useRetCells && retType !== PrimitiveType.VOID;

                if (useRetCells) {
                    emitAlloca(`${retState.didReturnSym.uniqueName}_cellslot`, PrimitiveType.STRING);
                    const didCell = freshTemp("cell");
                    emit(`${didCell} = call ptr @js_alloc(i64 8)`);
                    emit(`store ptr ${didCell}, ptr %${retState.didReturnSym.uniqueName}_cellslot, align 8`);
                    emit(`store i1 false, ptr ${didCell}, align 1`);

                    if (hasValRet) {
                        emitAlloca(`${retState.retValSym.uniqueName}_cellslot`, PrimitiveType.STRING);
                        const valCell = freshTemp("cell");
                        emit(`${valCell} = call ptr @js_alloc(i64 ${sizeOf(retType)})`);
                        emit(`store ptr ${valCell}, ptr %${retState.retValSym.uniqueName}_cellslot, align 8`);
                        emit(`store ${toLlvmType(retType)} ${zeroValueOf(retType)}, ptr ${valCell}, align ${alignOf(retType)}`);
                    }
                }

                const tryEnv = emitBuildClosureEnv(stmt.tryFnInfo);
                const threw = freshTemp("threw");
                emit(`${threw} = call i1 @js_try_exec(ptr @${stmt.tryFnInfo.llvmName}, ptr ${tryEnv})`);

                const pendingRethrowPtr = stmt.finalizer !== null
                    ? emitAlloca(freshName("rethrow"), PrimitiveType.BOOLEAN)
                    : null;
                if (pendingRethrowPtr !== null) {
                    emit(`store i1 false, ptr ${pendingRethrowPtr}, align 1`);
                }

                const catchLabel = freshLabel("try_catch");
                const afterTryLabel = freshLabel("try_after");

                if (stmt.handler !== null) {
                    emit(`br i1 ${threw}, label %${catchLabel}, label %${afterTryLabel}`);
                    emitLabel(catchLabel);

                    if (stmt.catchFnInfo) {
                        const catchEnv = emitBuildClosureEnv(stmt.catchFnInfo);
                        const catchThrew = freshTemp("cthrew");
                        emit(`${catchThrew} = call i1 @js_try_exec(ptr @${stmt.catchFnInfo.llvmName}, ptr ${catchEnv})`);
                        emit(`store i1 ${catchThrew}, ptr ${pendingRethrowPtr}, align 1`);
                        emit(`br label %${afterTryLabel}`);
                    } else {
                        if (stmt.catchParamSym) {
                            const sym = stmt.catchParamSym;
                            const errPtr = freshTemp("caught");
                            emit(`${errPtr} = call ptr @js_get_exception()`);
                            if (sym.isCaptured) {
                                emitAlloca(`${sym.uniqueName}_cellslot`, PrimitiveType.STRING);
                                const cell = freshTemp("cell");
                                emit(`${cell} = call ptr @js_alloc(i64 8)`);
                                emit(`store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`);
                                emit(`store ptr ${errPtr}, ptr ${cell}, align 8`);
                            } else {
                                emitAlloca(sym.uniqueName, sym.type);
                                emit(`store ptr ${errPtr}, ptr %${sym.uniqueName}, align 8`);
                            }
                        }
                        emitHoistedNestedFns(stmt.handler.body);
                        for (const innerStmt of stmt.handler.body) {
                            if (blockTerminated) break;
                            emitStatement(innerStmt);
                        }
                        if (!blockTerminated) {
                            emit(`br label %${afterTryLabel}`);
                        }
                    }
                } else {
                    emit(`store i1 ${threw}, ptr ${pendingRethrowPtr}, align 1`);
                    emit(`br label %${afterTryLabel}`);
                }

                emitLabel(afterTryLabel);

                if (stmt.finalizer !== null) {
                    emitHoistedNestedFns(stmt.finalizer.body);
                    for (const finStmt of stmt.finalizer.body) {
                        if (blockTerminated) break;
                        emitStatement(finStmt);
                    }
                    if (!blockTerminated) {
                        const needRethrow = freshTemp("nrethrow");
                        const rethrowLabel = freshLabel("try_rethrow");
                        const contLabel = freshLabel("try_cont");
                        emit(`${needRethrow} = load i1, ptr ${pendingRethrowPtr}, align 1`);
                        emit(`br i1 ${needRethrow}, label %${rethrowLabel}, label %${contLabel}`);
                        emitLabel(rethrowLabel);
                        emit("call void @js_rethrow()");
                        emit("unreachable");
                        emitLabel(contLabel);
                    }
                }

                if (!blockTerminated && useRetCells) {
                    const didPtr = emitSymPtr(retState.didReturnSym);
                    const didRet = freshTemp("didret");
                    const doRetLabel = freshLabel("try_doret");
                    const doneLabel = freshLabel("try_done");
                    emit(`${didRet} = load i1, ptr ${didPtr}, align 1`);
                    emit(`br i1 ${didRet}, label %${doRetLabel}, label %${doneLabel}`);

                    emitLabel(doRetLabel);
                    if (asyncPromisePtr !== null) {
                        if (hasValRet) {
                            const valPtr = emitSymPtr(retState.retValSym);
                            const rv = freshTemp("trv");
                            const pslot = freshTemp("apslot");
                            emit(`${rv} = load ${toLlvmType(retType)}, ptr ${valPtr}, align ${alignOf(retType)}`);
                            emit(`${pslot} = call ptr @js_promise_fulfill_slot(ptr ${asyncPromisePtr})`);
                            emit(`store ${toLlvmType(retType)} ${rv}, ptr ${pslot}, align ${alignOf(retType)}`);
                        }
                        emit(`call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`);
                        emit("ret void");
                    } else if (hasValRet) {
                        const valPtr = emitSymPtr(retState.retValSym);
                        const rv = freshTemp("trv");
                        emit(`${rv} = load ${toLlvmType(retType)}, ptr ${valPtr}, align ${alignOf(retType)}`);
                        emit(`ret ${toLlvmType(retType)} ${rv}`);
                    } else {
                        emit("ret void");
                    }

                    emitLabel(doneLabel);
                }
                return;
            }

            case "ReturnStmt": {
                if (stmt.tryReturnState) {
                    const rs = stmt.tryReturnState;
                    if (stmt.argument !== null) {
                        let val = emitExpression(stmt.argument);
                        let valType = stmt.argument.inferredType;
                        if (stmt.unwrapsReturnedPromise) {
                            const vptr = freshTemp("aw_ret");
                            emit(`${vptr} = call ptr @js_promise_await(ptr ${val})`);
                            valType = stmt.inferredType;
                            if (valType !== PrimitiveType.VOID) {
                                val = freshTemp("aw_val");
                                emit(`${val} = load ${toLlvmType(valType)}, ptr ${vptr}, align ${alignOf(valType)}`);
                            }
                        }
                        if (valType !== PrimitiveType.VOID) {
                            const valPtr = emitSymPtr(rs.retValSym);
                            emit(`store ${toLlvmType(valType)} ${val}, ptr ${valPtr}, align ${alignOf(valType)}`);
                        }
                    }
                    const didPtr = emitSymPtr(rs.didReturnSym);
                    emit(`store i1 true, ptr ${didPtr}, align 1`);
                    emit("ret void");
                    blockTerminated = true;
                    return;
                }

                if (asyncPromisePtr !== null) {
                    if (stmt.argument !== null) {
                        let val = emitExpression(stmt.argument);
                        let valType = stmt.argument.inferredType;
                        if (stmt.unwrapsReturnedPromise) {
                            const vptr = freshTemp("aw_ret");
                            emit(`${vptr} = call ptr @js_promise_await(ptr ${val})`);
                            valType = stmt.inferredType;
                            if (valType !== PrimitiveType.VOID) {
                                val = freshTemp("aw_val");
                                emit(`${val} = load ${toLlvmType(valType)}, ptr ${vptr}, align ${alignOf(valType)}`);
                            }
                        }
                        if (valType !== PrimitiveType.VOID) {
                            const pslot = freshTemp("apslot");
                            emit(`${pslot} = call ptr @js_promise_fulfill_slot(ptr ${asyncPromisePtr})`);
                            emit(`store ${toLlvmType(valType)} ${val}, ptr ${pslot}, align ${alignOf(valType)}`);
                        }
                    }
                    emit(`call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`);
                    emit("ret void");
                    blockTerminated = true;
                    return;
                }

                if (isInt64Fn && stmt.argument !== null) {
                    const val64 = tryEmitExprAsI64(stmt.argument, true);
                    emit(`ret i64 ${val64}`);
                    blockTerminated = true;
                    return;
                }

                if (stmt.argument !== null) {
                    const val = emitExpression(stmt.argument);
                    if (stmt.argument.inferredType === PrimitiveType.VOID) {
                        emit("ret void");
                    } else {
                        const llvmType = toLlvmType(stmt.argument.inferredType);
                        emit(`ret ${llvmType} ${val}`);
                    }
                } else {
                    emit("ret void");
                }
                blockTerminated = true;
                return;
            }

            case "IfStmt": {
                const cond = emitExpression(stmt.test);
                const thenLabel = freshLabel("if_then");
                const endLabel = freshLabel("if_end");

                if (stmt.alternate === null) {
                    emit(`br i1 ${cond}, label %${thenLabel}, label %${endLabel}`);
                    emitLabel(thenLabel);
                    emitStatement(stmt.consequent);
                    if (!blockTerminated) emit(`br label %${endLabel}`);
                    emitLabel(endLabel);
                } else {
                    const elseLabel = freshLabel("if_else");
                    emit(`br i1 ${cond}, label %${thenLabel}, label %${elseLabel}`);

                    emitLabel(thenLabel);
                    emitStatement(stmt.consequent);
                    const thenTerminated = blockTerminated;
                    if (!thenTerminated) emit(`br label %${endLabel}`);

                    emitLabel(elseLabel);
                    emitStatement(stmt.alternate);
                    const elseTerminated = blockTerminated;
                    if (!elseTerminated) emit(`br label %${endLabel}`);

                    if (!thenTerminated || !elseTerminated) {
                        emitLabel(endLabel);
                    } else {
                        blockTerminated = true;
                    }
                }
                return;
            }

            case "WhileStmt": {
                const condLabel = freshLabel("while_cond");
                const bodyLabel = freshLabel("while_body");
                const endLabel = freshLabel("while_end");

                emit(`br label %${condLabel}`);
                emitLabel(condLabel);
                const cond = emitExpression(stmt.test);
                emit(`br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`);

                const loopLabels = pendingLabels;
                pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: condLabel });
                }
                breakTargets.push(endLabel);
                continueTargets.push(condLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!blockTerminated) emit(`br label %${condLabel}`);
                breakTargets.pop();
                continueTargets.pop();
                for (const lbl of loopLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(endLabel);
                return;
            }

            case "DoWhileStmt": {
                const bodyLabel = freshLabel("do_body");
                const condLabel = freshLabel("do_cond");
                const endLabel = freshLabel("do_end");

                emit(`br label %${bodyLabel}`);

                const loopLabels = pendingLabels;
                pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: condLabel });
                }
                breakTargets.push(endLabel);
                continueTargets.push(condLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!blockTerminated) emit(`br label %${condLabel}`);
                breakTargets.pop();
                continueTargets.pop();
                for (const lbl of loopLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(condLabel);
                const cond = emitExpression(stmt.test);
                emit(`br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`);

                emitLabel(endLabel);
                return;
            }

            case "ForOfStmt": {
                const arrVal = emitExpression(stmt.iterable);
                const elemType = stmt.symbol.type;
                const elemLlvm = toLlvmType(elemType);
                const elemAlign = alignOf(elemType);
                const sym = stmt.symbol;

                if (sym.isCaptured) {
                    emitAlloca(`${sym.uniqueName}_cellslot`, PrimitiveType.STRING);
                } else {
                    emitAlloca(sym.uniqueName, elemType);
                }

                const idxPtr = emitAlloca(freshName("forof_idx"), PrimitiveType.STRING);
                emit(`store i64 0, ptr ${idxPtr}, align 8`);

                const condLabel = freshLabel("forof_cond");
                const bodyLabel = freshLabel("forof_body");
                const nextLabel = freshLabel("forof_next");
                const endLabel = freshLabel("forof_end");

                emit(`br label %${condLabel}`);
                emitLabel(condLabel);
                const curIdx = freshTemp("fi");
                const len = emitLoadArrayLen(arrVal);
                const hasMore = freshTemp("fmore");
                emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
                emit(`${hasMore} = icmp slt i64 ${curIdx}, ${len}`);
                emit(`br i1 ${hasMore}, label %${bodyLabel}, label %${endLabel}`);

                const loopLabels = pendingLabels;
                pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: nextLabel });
                }
                breakTargets.push(endLabel);
                continueTargets.push(nextLabel);
                emitLabel(bodyLabel);
                const dataPtr = emitLoadArrayData(arrVal);
                const elemPtr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
                const elemVal = freshTemp("feval");
                emit(`${elemVal} = load ${elemLlvm}, ptr ${elemPtr}, align ${elemAlign}, !tbaa !4`);

                if (sym.isCaptured) {
                    const cell = emitInlineAlloc(sizeOf(elemType));
                    emit(`store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`);
                    emit(`store ${elemLlvm} ${elemVal}, ptr ${cell}, align ${elemAlign}`);
                } else {
                    emit(`store ${elemLlvm} ${elemVal}, ptr %${sym.uniqueName}, align ${elemAlign}`);
                }

                emitStatement(stmt.body);
                if (!blockTerminated) emit(`br label %${nextLabel}`);
                breakTargets.pop();
                continueTargets.pop();
                for (const lbl of loopLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(nextLabel);
                const curIdx2 = freshTemp("fi2");
                const nextIdx = freshTemp("fnext");
                emit(`${curIdx2} = load i64, ptr ${idxPtr}, align 8`);
                emit(`${nextIdx} = add i64 ${curIdx2}, 1`);
                emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                emit(`br label %${condLabel}`);

                emitLabel(endLabel);
                return;
            }

            case "ForStmt": {
                const i64Loop = analyzeI64ForLoop(stmt, i64Symbols, constInts);
                if (i64Loop !== null) {
                    const { sym, step, op, bound } = i64Loop;
                    const symPtr = emitAllocaI64(sym.uniqueName);
                    const initVal = tryEmitExprAsI64(stmt.init.init, false);
                    emit(`store i64 ${initVal}, ptr ${symPtr}, align 8`);
                    i64Symbols.add(sym);

                    const condLabel = freshLabel("for_cond");
                    const bodyLabel = freshLabel("for_body");
                    const updateLabel = freshLabel("for_update");
                    const endLabel = freshLabel("for_end");

                    emit(`br label %${condLabel}`);
                    emitLabel(condLabel);

                    const cur = freshTemp("fi");
                    emit(`${cur} = load i64, ptr ${symPtr}, align 8`);
                    const boundI64 = tryEmitExprAsI64(bound, false);
                    const cond = freshTemp("fcond");
                    if (boundI64 !== null) {
                        const pred = op === "<" ? "slt" : op === "<=" ? "sle" : op === ">" ? "sgt" : "sge";
                        emit(`${cond} = icmp ${pred} i64 ${cur}, ${boundI64}`);
                    } else {
                        const curD = freshTemp("fid");
                        const boundD = emitExpression(bound);
                        const pred = op === "<" ? "olt" : op === "<=" ? "ole" : op === ">" ? "ogt" : "oge";
                        emit(`${curD} = sitofp i64 ${cur} to double`);
                        emit(`${cond} = fcmp ${pred} double ${curD}, ${boundD}`);
                    }
                    emit(`br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`);

                    const loopLabels = pendingLabels;
                    pendingLabels = [];
                    for (const lbl of loopLabels) {
                        labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: updateLabel });
                    }
                    breakTargets.push(endLabel);
                    continueTargets.push(updateLabel);
                    emitLabel(bodyLabel);
                    emitStatement(stmt.body);
                    if (!blockTerminated) emit(`br label %${updateLabel}`);
                    breakTargets.pop();
                    continueTargets.pop();
                    for (const lbl of loopLabels) {
                        labelTargets.delete(lbl);
                    }

                    emitLabel(updateLabel);
                    const curU = freshTemp("fiu");
                    const nextU = freshTemp("fin");
                    emit(`${curU} = load i64, ptr ${symPtr}, align 8`);
                    if (step >= 0) emit(`${nextU} = add i64 ${curU}, ${step}`);
                    else emit(`${nextU} = sub i64 ${curU}, ${-step}`);
                    emit(`store i64 ${nextU}, ptr ${symPtr}, align 8`);
                    emit(`br label %${condLabel}`);

                    emitLabel(endLabel);
                    return;
                }

                if (stmt.init !== null) {
                    if (stmt.init.type === "VarDecl" || stmt.init.type === "DestructureDecl") {
                        emitStatement(stmt.init);
                    } else {
                        emitExpression(stmt.init);
                    }
                }

                const condLabel = freshLabel("for_cond");
                const bodyLabel = freshLabel("for_body");
                const updateLabel = freshLabel("for_update");
                const endLabel = freshLabel("for_end");

                emit(`br label %${condLabel}`);
                emitLabel(condLabel);

                if (stmt.test !== null) {
                    const cond = emitExpression(stmt.test);
                    emit(`br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`);
                } else {
                    emit(`br label %${bodyLabel}`);
                }

                const loopLabels = pendingLabels;
                pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: updateLabel });
                }
                breakTargets.push(endLabel);
                continueTargets.push(updateLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!blockTerminated) emit(`br label %${updateLabel}`);
                breakTargets.pop();
                continueTargets.pop();
                for (const lbl of loopLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(updateLabel);
                if (stmt.update !== null) emitExpression(stmt.update);
                emit(`br label %${condLabel}`);

                emitLabel(endLabel);
                return;
            }

            case "SwitchStmt": {
                const switchLabels = pendingLabels;
                pendingLabels = [];
                const disc = emitExpression(stmt.discriminant);
                const discType = stmt.discriminant.inferredType;
                const endLabel = freshLabel("switch_end");

                if (stmt.cases.length === 0) {
                    emit(`br label %${endLabel}`);
                    emitLabel(endLabel);
                    return;
                }

                const bodyLabels = stmt.cases.map(() => freshLabel("switch_case"));
                let defaultIdx = -1;
                const testIndices = [];

                for (let i = 0; i < stmt.cases.length; i++) {
                    if (stmt.cases[i].test === null) defaultIdx = i;
                    else testIndices.push(i);
                }

                const fallbackLabel = defaultIdx !== -1 ? bodyLabels[defaultIdx] : endLabel;

                if (testIndices.length === 0) {
                    emit(`br label %${fallbackLabel}`);
                } else {
                    const checkLabels = testIndices.map(() => freshLabel("switch_check"));
                    emit(`br label %${checkLabels[0]}`);

                    for (let t = 0; t < testIndices.length; t++) {
                        const caseIdx = testIndices[t];
                        const nextLabel = t + 1 < testIndices.length ? checkLabels[t + 1] : fallbackLabel;

                        emitLabel(checkLabels[t]);
                        const caseVal = emitExpression(stmt.cases[caseIdx].test);
                        const cmpTmp = freshTemp();
                        if (discType === PrimitiveType.NUMBER) {
                            emit(`${cmpTmp} = fcmp oeq double ${disc}, ${caseVal}`);
                        } else if (discType === PrimitiveType.BOOLEAN) {
                            emit(`${cmpTmp} = icmp eq i1 ${disc}, ${caseVal}`);
                        } else if (discType === PrimitiveType.STRING) {
                            emit(`${cmpTmp} = call i1 @js_string_eq(ptr ${disc}, ptr ${caseVal})`);
                        }
                        emit(`br i1 ${cmpTmp}, label %${bodyLabels[caseIdx]}, label %${nextLabel}`);
                    }
                }

                for (const lbl of switchLabels) {
                    labelTargets.set(lbl, { breakLabel: endLabel, continueLabel: null });
                }
                breakTargets.push(endLabel);
                for (let i = 0; i < stmt.cases.length; i++) {
                    emitLabel(bodyLabels[i]);
                    for (const innerStmt of stmt.cases[i].consequent) {
                        if (blockTerminated) break;
                        emitStatement(innerStmt);
                    }
                    if (!blockTerminated) {
                        const fallthrough = i + 1 < stmt.cases.length ? bodyLabels[i + 1] : endLabel;
                        emit(`br label %${fallthrough}`);
                    }
                }
                breakTargets.pop();
                for (const lbl of switchLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(endLabel);
                return;
            }

            case "BreakStmt": {
                const target = stmt.label != null
                    ? labelTargets.get(stmt.label).breakLabel
                    : breakTargets[breakTargets.length - 1];
                emit(`br label %${target}`);
                blockTerminated = true;
                return;
            }

            case "ContinueStmt": {
                const target = stmt.label != null
                    ? labelTargets.get(stmt.label).continueLabel
                    : continueTargets[continueTargets.length - 1];
                emit(`br label %${target}`);
                blockTerminated = true;
                return;
            }

            default:
                throw new Error(`Unsupported statement in codegen: ${stmt.type}`);
        }
    }

    function emitExpression(expr) {
        switch (expr.type) {
            case "NumberLiteral":
                return formatDouble(expr.value);

            case "BooleanLiteral":
                return expr.value ? "true" : "false";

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
                const elemType = expr.inferredType.elem;
                const elemLlvm = toLlvmType(elemType);
                const elemAlign = alignOf(elemType);
                const initCap = Math.max(4, expr.elements.length);
                const arrPtr = freshTemp("arr");
                emit(`${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${initCap})`);

                for (const elem of expr.elements) {
                    if (elem.type === "SpreadElement") {
                        const srcArr = emitExpression(elem.argument);
                        const len = emitLoadArrayLen(srcArr);
                        const srcData = emitLoadArrayData(srcArr);
                        const idxPtr = emitAlloca(freshName("sidx"), PrimitiveType.STRING);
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
                        emit(`br i1 ${more}, label %${bodyLabel}, label %${doneLabel}`);

                        emitLabel(bodyLabel);
                        const srcSlot = emitUncheckedElemPtr(srcData, curIdx, elemType);
                        const val = freshTemp("sval");
                        const dstSlot = freshTemp("sdst");
                        emit(`${val} = load ${elemLlvm}, ptr ${srcSlot}, align ${elemAlign}, !tbaa !4`);
                        emit(`${dstSlot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
                        emit(`store ${elemLlvm} ${val}, ptr ${dstSlot}, align ${elemAlign}, !tbaa !4`);

                        const nextIdx = freshTemp("snext");
                        emit(`${nextIdx} = add i64 ${curIdx}, 1`);
                        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                        emit(`br label %${condLabel}`);

                        emitLabel(doneLabel);
                        continue;
                    }

                    const rawVal = emitExpression(elem);
                    const val = emitCoerceValue(rawVal, elem.inferredType, elemType);
                    const slot = emitInlinePushSlot(arrPtr, elemType);
                    emit(`store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}, !tbaa !4`);
                }
                return arrPtr;
            }

            case "IndexExpr": {
                if (expr.isStringIndex) {
                    const strPtr = emitExpression(expr.object);
                    const idxDouble = emitExpression(expr.index);
                    const tmp = freshTemp("ch");
                    emit(`${tmp} = call ptr @js_string_at(ptr ${strPtr}, double ${idxDouble})`);
                    return tmp;
                }
                const arrPtr = emitExpression(expr.object);
                const elemType = expr.inferredType;
                const idxI64 = tryEmitExprAsI64(expr.index, true);
                const elemPtr = idxI64 !== null
                    ? emitArrayElemPtrI64(arrPtr, idxI64, elemType)
                    : emitArrayElemPtr(arrPtr, emitExpression(expr.index), elemType);
                const tmp = freshTemp();
                emit(`${tmp} = load ${toLlvmType(elemType)}, ptr ${elemPtr}, align ${alignOf(elemType)}, !tbaa !4`);
                return tmp;
            }

            case "IndexAssignExpr": {
                const arrPtr = emitExpression(expr.object);
                const elemType = expr.inferredType;
                const idxI64 = tryEmitExprAsI64(expr.index, true);
                const elemPtr = idxI64 !== null
                    ? emitArrayElemPtrI64(arrPtr, idxI64, elemType)
                    : emitArrayElemPtr(arrPtr, emitExpression(expr.index), elemType);
                const llvmType = toLlvmType(elemType);
                const align = alignOf(elemType);
                const op = expr.operator ?? "=";

                if (op === "=") {
                    const rawVal = emitExpression(expr.value);
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, elemType);
                    emit(`store ${llvmType} ${val}, ptr ${elemPtr}, align ${align}, !tbaa !4`);
                    return val;
                }

                const cur = freshTemp();
                emit(`${cur} = load ${llvmType}, ptr ${elemPtr}, align ${align}, !tbaa !4`);

                if (op === "&&=" || op === "||=") {
                    const rhsLabel = freshLabel("la_rhs");
                    const doneLabel = freshLabel("la_done");
                    const resPtr = emitAlloca(freshName("la_res"), PrimitiveType.BOOLEAN);
                    emit(`store i1 ${cur}, ptr ${resPtr}, align 1`);
                    if (op === "&&=") emit(`br i1 ${cur}, label %${rhsLabel}, label %${doneLabel}`);
                    else emit(`br i1 ${cur}, label %${doneLabel}, label %${rhsLabel}`);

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

                if (op === "&=" || op === "|=" || op === "^=" || op === "<<=" || op === ">>=" || op === ">>>=") {
                    const bitVal = emitBitwiseBinary(op.slice(0, -1), cur, rhs);
                    emit(`store double ${bitVal}, ptr ${elemPtr}, align 8, !tbaa !4`);
                    return bitVal;
                }

                const next = freshTemp();
                if (op === "+=" && elemType === PrimitiveType.STRING) emit(`${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`);
                else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
                else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
                else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
                else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
                else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
                else if (op === "**=") emit(`${next} = call double @js_pow(double ${cur}, double ${rhs})`);
                emit(`store ${llvmType} ${next}, ptr ${elemPtr}, align ${align}, !tbaa !4`);
                return next;
            }

            case "IndexUpdateExpr": {
                const arrPtr = emitExpression(expr.object);
                const idxI64 = tryEmitExprAsI64(expr.index, true);
                const elemPtr = idxI64 !== null
                    ? emitArrayElemPtrI64(arrPtr, idxI64, PrimitiveType.NUMBER)
                    : emitArrayElemPtr(arrPtr, emitExpression(expr.index), PrimitiveType.NUMBER);

                const oldVal = freshTemp();
                const newVal = freshTemp();
                emit(`${oldVal} = load double, ptr ${elemPtr}, align 8, !tbaa !4`);
                if (expr.operator === "++") emit(`${newVal} = fadd double ${oldVal}, 1.0`);
                else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
                emit(`store double ${newVal}, ptr ${elemPtr}, align 8, !tbaa !4`);
                return expr.prefix ? newVal : oldVal;
            }

            case "ObjectLiteral": {
                const layout = getObjectLayout(expr.inferredType);
                const objPtr = emitInlineAlloc(layout.totalSize);

                for (const prop of expr.properties) {
                    if (prop.kind === "set") continue;
                    if (prop.spread) {
                        const srcPtr = emitExpression(prop.argument);
                        const srcLayout = getObjectLayout(prop.argument.inferredType);
                        for (const [key, srcInfo] of srcLayout.fieldMap.entries()) {
                            const dstInfo = layout.fieldMap.get(key);
                            const sptr = freshTemp("sfptr");
                            const sval = freshTemp("sfval");
                            const dptr = freshTemp("dfptr");
                            emit(`${sptr} = getelementptr inbounds i8, ptr ${srcPtr}, i64 ${srcInfo.offset}`);
                            emit(`${sval} = load ${srcInfo.llvmType}, ptr ${sptr}, align ${srcInfo.align}`);
                            emit(`${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${dstInfo.offset}`);
                            emit(`store ${dstInfo.llvmType} ${sval}, ptr ${dptr}, align ${dstInfo.align}`);
                        }
                        continue;
                    }
                    const val = emitExpression(prop.value);
                    const info = layout.fieldMap.get(prop.key);
                    const fptr = freshTemp("fptr");
                    emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
                    emit(`store ${info.llvmType} ${val}, ptr ${fptr}, align ${info.align}`);
                }
                return objPtr;
            }

            case "MemberExpr": {
                if (expr.staticGetterInfo) {
                    const gInfo = expr.staticGetterInfo;
                    const tmp = freshTemp("sget");
                    emit(`${tmp} = call ${toLlvmType(gInfo.returnType)} @${gInfo.llvmName}(ptr null)`);
                    return tmp;
                }
                if (expr.isStaticField) {
                    const sf = expr.staticFieldInfo;
                    const tmp = freshTemp("sfval");
                    emit(`${tmp} = load ${toLlvmType(sf.type)}, ptr @${sf.uniqueName}, align ${alignOf(sf.type)}`);
                    return tmp;
                }
                if (expr.getterMethodInfo) {
                    const gInfo = expr.getterMethodInfo;
                    const recvVal = emitExpression(expr.object);
                    const tmp = freshTemp("get");
                    emit(`${tmp} = call ${toLlvmType(gInfo.returnType)} @${gInfo.llvmName}(ptr null, ptr ${recvVal})`);
                    return tmp;
                }
                if (expr.mathConstantValue !== undefined) {
                    return formatDouble(expr.mathConstantValue);
                }
                if (expr.isCollectionSize) {
                    const colPtr = emitExpression(expr.object);
                    const tmp = freshTemp("size");
                    emit(`${tmp} = call double @js_map_size(ptr ${colPtr})`);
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
                if (expr.isObjectGetter) {
                    const objPtr = emitExpression(expr.object);
                    const layout = getObjectLayout(expr.object.inferredType);
                    const info = layout.fieldMap.get(expr.property);
                    const fptr = freshTemp("fptr");
                    const clsVal = freshTemp("gcls");
                    const fnPtr = freshTemp("gfn");
                    const envPtr = freshTemp("genv");
                    emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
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
                    emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
                    emit(`${tmp} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);
                    return tmp;
                }
                throw new Error(`Unsupported MemberExpr in codegen: .${expr.property}`);
            }

            case "MemberAssignExpr": {
                if (expr.staticSetterInfo) {
                    const sInfo = expr.staticSetterInfo;
                    const rawVal = emitExpression(expr.value);
                    const targetType = sInfo.paramTypes[0];
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, targetType);
                    emit(`call void @${sInfo.llvmName}(ptr null, ${toLlvmType(targetType)} ${val})`);
                    return rawVal;
                }
                if (expr.isStaticField) {
                    const sf = expr.staticFieldInfo;
                    const llvmType = toLlvmType(sf.type);
                    const align = alignOf(sf.type);
                    const op = expr.operator ?? "=";
                    if (op === "=") {
                        const rawVal = emitExpression(expr.value);
                        const val = emitCoerceValue(rawVal, expr.value.inferredType, sf.type);
                        emit(`store ${llvmType} ${val}, ptr @${sf.uniqueName}, align ${align}`);
                        return val;
                    }
                    const cur = freshTemp();
                    emit(`${cur} = load ${llvmType}, ptr @${sf.uniqueName}, align ${align}`);
                    const rhs = emitExpression(expr.value);
                    const next = freshTemp();
                    if (op === "+=" && sf.type === PrimitiveType.STRING) emit(`${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`);
                    else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
                    else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
                    else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
                    else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
                    else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
                    emit(`store ${llvmType} ${next}, ptr @${sf.uniqueName}, align ${align}`);
                    return next;
                }
                if (expr.setterMethodInfo) {
                    const sInfo = expr.setterMethodInfo;
                    const recvVal = emitExpression(expr.object);
                    const rawVal = emitExpression(expr.value);
                    const targetType = sInfo.paramTypes[1];
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, targetType);
                    emit(`call void @${sInfo.llvmName}(ptr null, ptr ${recvVal}, ${toLlvmType(targetType)} ${val})`);
                    return rawVal;
                }
                const objPtr = emitExpression(expr.object);
                const layout = getStructLayout(expr.object.inferredType);
                const info = layout.fieldMap.get(expr.property);
                const fptr = freshTemp("fptr");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);

                const op = expr.operator ?? "=";
                if (op === "=") {
                    const rawVal = emitExpression(expr.value);
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, info.type);
                    emit(`store ${info.llvmType} ${val}, ptr ${fptr}, align ${info.align}`);
                    return val;
                }

                const cur = freshTemp();
                emit(`${cur} = load ${info.llvmType}, ptr ${fptr}, align ${info.align}`);

                if (op === "&&=" || op === "||=") {
                    const rhsLabel = freshLabel("la_rhs");
                    const doneLabel = freshLabel("la_done");
                    const resPtr = emitAlloca(freshName("la_res"), PrimitiveType.BOOLEAN);
                    emit(`store i1 ${cur}, ptr ${resPtr}, align 1`);
                    if (op === "&&=") emit(`br i1 ${cur}, label %${rhsLabel}, label %${doneLabel}`);
                    else emit(`br i1 ${cur}, label %${doneLabel}, label %${rhsLabel}`);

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

                if (op === "&=" || op === "|=" || op === "^=" || op === "<<=" || op === ">>=" || op === ">>>=") {
                    const bitVal = emitBitwiseBinary(op.slice(0, -1), cur, rhs);
                    emit(`store double ${bitVal}, ptr ${fptr}, align 8`);
                    return bitVal;
                }

                const next = freshTemp();
                if (op === "+=" && info.type === PrimitiveType.STRING) emit(`${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`);
                else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
                else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
                else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
                else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
                else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
                else if (op === "**=") emit(`${next} = call double @js_pow(double ${cur}, double ${rhs})`);
                emit(`store ${info.llvmType} ${next}, ptr ${fptr}, align ${info.align}`);
                return next;
            }

            case "MemberUpdateExpr": {
                const objPtr = emitExpression(expr.object);
                const layout = getStructLayout(expr.object.inferredType);
                const info = layout.fieldMap.get(expr.property);
                const fptr = freshTemp("fptr");
                emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);

                const oldVal = freshTemp();
                const newVal = freshTemp();
                emit(`${oldVal} = load double, ptr ${fptr}, align 8`);
                if (expr.operator === "++") emit(`${newVal} = fadd double ${oldVal}, 1.0`);
                else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
                emit(`store double ${newVal}, ptr ${fptr}, align 8`);
                return expr.prefix ? newVal : oldVal;
            }

            case "TemplateLiteral": {
                let acc = internString(expr.quasis[0]);
                for (let i = 0; i < expr.expressions.length; i++) {
                    const subExpr = expr.expressions[i];
                    const val = emitExpression(subExpr);
                    const strVal = emitToString(val, subExpr.inferredType);

                    if (i === 0 && expr.quasis[0] === "") {
                        acc = strVal;
                    } else {
                        const nextAcc = freshTemp();
                        emit(`${nextAcc} = call ptr @js_string_concat(ptr ${acc}, ptr ${strVal})`);
                        acc = nextAcc;
                    }

                    const tail = expr.quasis[i + 1];
                    if (tail !== "") {
                        const tailPtr = internString(tail);
                        const nextAcc = freshTemp();
                        emit(`${nextAcc} = call ptr @js_string_concat(ptr ${acc}, ptr ${tailPtr})`);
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
                    emit(`${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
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
                        emit(`${arrPtr} = call ptr @js_array_new_sized(i64 ${sizeOf(elemType)}, i64 ${lenI64})`);
                        return arrPtr;
                    }
                    const arrPtr = freshTemp("arr");
                    emit(`${arrPtr} = call ptr @js_array_new(i64 ${sizeOf(elemType)}, i64 ${Math.max(4, expr.args.length)})`);
                    for (const arg of expr.args) {
                        const rawVal = emitExpression(arg);
                        const val = emitCoerceValue(rawVal, arg.inferredType, elemType);
                        const slot = freshTemp("slot");
                        emit(`${slot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
                        emit(`store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}`);
                    }
                    return arrPtr;
                }
                if (expr.isBuiltinPromise) {
                    const valType = expr.inferredType.value;
                    const valBytes = valType === PrimitiveType.VOID ? 0 : sizeOf(valType);
                    const pPtr = freshTemp("prom");
                    emit(`${pPtr} = call ptr @js_promise_new(i64 ${valBytes})`);

                    const resFn = promises.emitResolveHelper(valType);
                    const resCls1 = freshTemp("rcls");
                    const resCls = freshTemp("rcls");
                    emit(`${resCls1} = insertvalue { ptr, ptr } poison, ptr ${resFn}, 0`);
                    emit(`${resCls} = insertvalue { ptr, ptr } ${resCls1}, ptr ${pPtr}, 1`);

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
                        emit(`${rejCls1} = insertvalue { ptr, ptr } poison, ptr ${rejFn}, 0`);
                        emit(`${rejCls} = insertvalue { ptr, ptr } ${rejCls1}, ptr ${pPtr}, 1`);
                        execArgs.push(`{ ptr, ptr } ${rejCls}`);
                    }

                    if (execType.ret === PrimitiveType.VOID) {
                        emit(`call void ${execFn}(${execArgs.join(", ")})`);
                    } else {
                        const ign = freshTemp("eign");
                        emit(`${ign} = call ${toLlvmType(execType.ret)} ${execFn}(${execArgs.join(", ")})`);
                    }
                    return pPtr;
                }
                if (expr.isBuiltinError) {
                    const msgVal = expr.args.length === 1 ? emitExpression(expr.args[0]) : internString("");
                    const tmp = freshTemp("err");
                    if (expr.builtinErrorName && expr.builtinErrorName !== "Error") {
                        const nameVal = internString(expr.builtinErrorName);
                        emit(`${tmp} = call ptr @js_error_new_named(ptr ${nameVal}, ptr ${msgVal})`);
                    } else {
                        emit(`${tmp} = call ptr @js_error_new(ptr ${msgVal})`);
                    }
                    return tmp;
                }
                if (expr.isBuiltinMap) {
                    const mapType = expr.inferredType;
                    const tmp = freshTemp("map");
                    emit(`${tmp} = call ptr @js_map_new(i64 ${mapKeyKind(mapType.key)}, i64 ${sizeOf(mapType.val)})`);
                    return tmp;
                }
                if (expr.isBuiltinSet) {
                    const setType = expr.inferredType;
                    const tmp = freshTemp("set");
                    emit(`${tmp} = call ptr @js_map_new(i64 ${mapKeyKind(setType.elem)}, i64 0)`);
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
                    const val = emitCoerceValue(rawVal, allArgs[i].inferredType, targetType);
                    argParts.push(`${toLlvmType(targetType)} ${val}`);
                }
                emit(`call void @${ctor.llvmName}(${argParts.join(", ")})`);
                return instPtr;
            }

            case "Identifier": {
                if (expr.isUndefinedLiteral) return "2";
                if (expr.builtinNumberConst !== undefined) return formatDouble(expr.builtinNumberConst);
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
                emit(`${tmp} = load ${toLlvmType(sym.type)}, ptr ${ptr}, align ${alignOf(sym.type)}`);
                return tmp;
            }

            case "ClassExpr": {
                const classInfo = expr.classInfo;
                for (const sf of classInfo.staticFields.values()) {
                    if (sf.initExpr) {
                        const rawVal = emitExpression(sf.initExpr);
                        const val = emitCoerceValue(rawVal, sf.initExpr.inferredType, sf.type);
                        emit(`store ${toLlvmType(sf.type)} ${val}, ptr @${sf.uniqueName}, align ${alignOf(sf.type)}`);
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
                emit(`${cls1} = insertvalue { ptr, ptr } poison, ptr @${fnInfo.llvmName}, 0`);
                emit(`${cls2} = insertvalue { ptr, ptr } ${cls1}, ptr ${envPtr}, 1`);
                return cls2;
            }

            case "DestructureAssignExpr": {
                const rhsVal = emitExpression(expr.value);
                const tmpSym = expr.tmpSym;
                const tmpPtr = emitAlloca(tmpSym.uniqueName, tmpSym.type);
                emit(`store ${toLlvmType(tmpSym.type)} ${rhsVal}, ptr ${tmpPtr}, align ${alignOf(tmpSym.type)}`);

                for (const st of expr.steps) {
                    if (st.type === "DestrTempBind") {
                        const subVal = emitExpression(st.init);
                        const subPtr = emitAlloca(st.sym.uniqueName, st.sym.type);
                        emit(`store ${toLlvmType(st.sym.type)} ${subVal}, ptr ${subPtr}, align ${alignOf(st.sym.type)}`);
                    } else {
                        emitExpression(st);
                    }
                }
                return rhsVal;
            }

            case "AssignExpr": {
                const sym = expr.symbol;
                const llvmType = toLlvmType(sym.type);
                const align = alignOf(sym.type);
                const op = expr.operator ?? "=";

                if (i64Symbols.has(sym)) {
                    const ptr = emitSymPtr(sym);
                    let res64;
                    if (op === "=") {
                        res64 = tryEmitExprAsI64(expr.value, true);
                    } else {
                        const cur = freshTemp("v64");
                        const rhs = tryEmitExprAsI64(expr.value, true);
                        res64 = freshTemp("n64");
                        emit(`${cur} = load i64, ptr ${ptr}, align 8`);
                        if (op === "+=") emit(`${res64} = add i64 ${cur}, ${rhs}`);
                        else if (op === "-=") emit(`${res64} = sub i64 ${cur}, ${rhs}`);
                        else if (op === "*=") emit(`${res64} = mul i64 ${cur}, ${rhs}`);
                    }
                    emit(`store i64 ${res64}, ptr ${ptr}, align 8`);
                    const asD = freshTemp();
                    emit(`${asD} = sitofp i64 ${res64} to double`);
                    return asD;
                }

                if (i32Symbols.has(sym)) {
                    const ptr = emitSymPtr(sym);
                    let res32;
                    if (op === "=") {
                        res32 = values.emitExprAsInt32(expr.value);
                    } else {
                        const cur = freshTemp("v32");
                        emit(`${cur} = load i32, ptr ${ptr}, align 4`);
                        const rhs = values.emitExprAsInt32(expr.value);
                        res32 = values.emitBitwiseBinaryI32(op.slice(0, -1), cur, rhs);
                    }
                    emit(`store i32 ${res32}, ptr ${ptr}, align 4`);
                    const asD = freshTemp();
                    emit(`${asD} = sitofp i32 ${res32} to double`);
                    return asD;
                }

                if (op === "=") {
                    const rawVal = emitExpression(expr.value);
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, sym.type);
                    const ptr = emitSymPtr(sym);
                    emit(`store ${llvmType} ${val}, ptr ${ptr}, align ${align}`);
                    return val;
                }

                if (op === "??=") {
                    const ptr = emitSymPtr(sym);
                    const cur = freshTemp();
                    emit(`${cur} = load ${llvmType}, ptr ${ptr}, align ${align}`);
                    if (!isNullableType(sym.type)) {
                        if (isNullishType(sym.type)) {
                            const rhs = emitExpression(expr.value);
                            emit(`store ${llvmType} ${rhs}, ptr ${ptr}, align ${align}`);
                            return rhs;
                        }
                        return cur;
                    }
                    const tag = emitExtractTag(cur, sym.type);
                    const isPresent = freshTemp("isp");
                    const setLabel = freshLabel("ncassign_set");
                    const keepLabel = freshLabel("ncassign_keep");
                    emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                    emit(`br i1 ${isPresent}, label %${keepLabel}, label %${setLabel}`);

                    emitLabel(setLabel);
                    const rhsRaw = emitExpression(expr.value);
                    const rhsVal = emitCoerceValue(rhsRaw, expr.value.inferredType, sym.type);
                    emit(`store ${llvmType} ${rhsVal}, ptr ${ptr}, align ${align}`);
                    emit(`br label %${keepLabel}`);

                    emitLabel(keepLabel);
                    const res = freshTemp("ncassign_res");
                    emit(`${res} = load ${llvmType}, ptr ${ptr}, align ${align}`);
                    return res;
                }

                const ptr = emitSymPtr(sym);
                const cur = freshTemp();
                emit(`${cur} = load ${llvmType}, ptr ${ptr}, align ${align}`);

                if (op === "&&=" || op === "||=") {
                    const rhsLabel = freshLabel("la_rhs");
                    const doneLabel = freshLabel("la_done");
                    const resPtr = emitAlloca(freshName("la_res"), PrimitiveType.BOOLEAN);
                    emit(`store i1 ${cur}, ptr ${resPtr}, align 1`);
                    if (op === "&&=") emit(`br i1 ${cur}, label %${rhsLabel}, label %${doneLabel}`);
                    else emit(`br i1 ${cur}, label %${doneLabel}, label %${rhsLabel}`);

                    emitLabel(rhsLabel);
                    const rhsVal = emitExpression(expr.value);
                    emit(`store i1 ${rhsVal}, ptr ${ptr}, align 1`);
                    emit(`store i1 ${rhsVal}, ptr ${resPtr}, align 1`);
                    emit(`br label %${doneLabel}`);

                    emitLabel(doneLabel);
                    const out = freshTemp("la_out");
                    emit(`${out} = load i1, ptr ${resPtr}, align 1`);
                    return out;
                }

                const rhs = emitExpression(expr.value);

                if (op === "&=" || op === "|=" || op === "^=" || op === "<<=" || op === ">>=" || op === ">>>=") {
                    const bitVal = emitBitwiseBinary(op.slice(0, -1), cur, rhs);
                    emit(`store double ${bitVal}, ptr ${ptr}, align 8`);
                    return bitVal;
                }

                const next = freshTemp();
                if (op === "+=" && sym.type === PrimitiveType.STRING) emit(`${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`);
                else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
                else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
                else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
                else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
                else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
                else if (op === "**=") emit(`${next} = call double @js_pow(double ${cur}, double ${rhs})`);

                emit(`store ${llvmType} ${next}, ptr ${ptr}, align ${align}`);
                return next;
            }

            case "AwaitExpr": {
                const val = emitExpression(expr.argument);
                if (!expr.awaitsPromise) return val;
                const vptr = freshTemp("aw_ptr");
                emit(`${vptr} = call ptr @js_promise_await(ptr ${val})`);
                if (expr.inferredType === PrimitiveType.VOID) return null;
                const tmp = freshTemp("aw_val");
                emit(`${tmp} = load ${toLlvmType(expr.inferredType)}, ptr ${vptr}, align ${alignOf(expr.inferredType)}`);
                return tmp;
            }

            case "UnaryExpr": {
                if (expr.operator === "typeof") {
                    if (expr.typeofConst) return internString(expr.typeofConst);
                    if (expr.typeofUndeclared) return internString("undefined");
                    const argVal = emitExpression(expr.argument);
                    const argType = expr.argument.inferredType;
                    if (isNullableType(argType)) {
                        const tag = emitExtractTag(argVal, argType);
                        const isUndef = freshTemp("tu");
                        const isNull = freshTemp("tn");
                        const s1 = freshTemp("ts1");
                        const s2 = freshTemp("ts2");
                        emit(`${isUndef} = icmp eq i8 ${tag}, 2`);
                        emit(`${isNull} = icmp eq i8 ${tag}, 0`);
                        const innerStr = argType.inner === PrimitiveType.VOID ? "undefined" : typeofName(argType.inner);
                        emit(`${s1} = select i1 ${isNull}, ptr ${internString("object")}, ptr ${internString(innerStr)}`);
                        emit(`${s2} = select i1 ${isUndef}, ptr ${internString("undefined")}, ptr ${s1}`);
                        return s2;
                    }
                    return internString(typeofName(argType));
                }
                if (expr.operator === "void") {
                    emitExpression(expr.argument);
                    return "2";
                }
                if (expr.operator === "~") {
                    const i32Val = values.emitExprAsInt32(expr.argument);
                    const notVal = freshTemp();
                    const f64Val = freshTemp();
                    emit(`${notVal} = xor i32 ${i32Val}, -1`);
                    emit(`${f64Val} = sitofp i32 ${notVal} to double`);
                    return f64Val;
                }
                const arg = emitExpression(expr.argument);
                if (expr.operator === "+") return arg;
                if (expr.operator === "-") {
                    const tmp = freshTemp();
                    emit(`${tmp} = fneg double ${arg}`);
                    return tmp;
                }
                if (expr.operator === "!") {
                    const tmp = freshTemp();
                    emit(`${tmp} = xor i1 ${arg}, true`);
                    return tmp;
                }
                throw new Error(`Unsupported unary operator in codegen: ${expr.operator}`);
            }

            case "BinaryExpr": {
                const op = expr.operator;

                if (op === "&&") {
                    const resPtr = emitAlloca(freshName("and_res"), PrimitiveType.BOOLEAN);
                    const rhsLabel = freshLabel("and_rhs");
                    const endLabel = freshLabel("and_end");

                    const lhs = emitExpression(expr.left);
                    emit(`store i1 false, ptr ${resPtr}, align 1`);
                    emit(`br i1 ${lhs}, label %${rhsLabel}, label %${endLabel}`);

                    emitLabel(rhsLabel);
                    const rhs = emitExpression(expr.right);
                    emit(`store i1 ${rhs}, ptr ${resPtr}, align 1`);
                    emit(`br label %${endLabel}`);

                    emitLabel(endLabel);
                    const tmp = freshTemp();
                    emit(`${tmp} = load i1, ptr ${resPtr}, align 1`);
                    return tmp;
                }

                if (op === "||") {
                    const resPtr = emitAlloca(freshName("or_res"), PrimitiveType.BOOLEAN);
                    const rhsLabel = freshLabel("or_rhs");
                    const endLabel = freshLabel("or_end");

                    const lhs = emitExpression(expr.left);
                    emit(`store i1 true, ptr ${resPtr}, align 1`);
                    emit(`br i1 ${lhs}, label %${endLabel}, label %${rhsLabel}`);

                    emitLabel(rhsLabel);
                    const rhs = emitExpression(expr.right);
                    emit(`store i1 ${rhs}, ptr ${resPtr}, align 1`);
                    emit(`br label %${endLabel}`);

                    emitLabel(endLabel);
                    const tmp = freshTemp();
                    emit(`${tmp} = load i1, ptr ${resPtr}, align 1`);
                    return tmp;
                }

                if (op === "??") {
                    const lt = expr.left.inferredType;
                    if (isNullishType(lt)) {
                        emitExpression(expr.left);
                        return emitExpression(expr.right);
                    }
                    if (!isNullableType(lt)) {
                        return emitExpression(expr.left);
                    }
                    const lhsVal = emitExpression(expr.left);
                    const resType = expr.inferredType;
                    const resPtr = emitAlloca(freshName("nc_res"), resType);
                    const llvmRes = toLlvmType(resType);
                    const alignRes = alignOf(resType);
                    const tag = emitExtractTag(lhsVal, lt);
                    const isPresent = freshTemp("ncp");
                    const someLabel = freshLabel("nc_some");
                    const fallbackLabel = freshLabel("nc_fallback");
                    const endLabel = freshLabel("nc_end");

                    emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                    emit(`br i1 ${isPresent}, label %${someLabel}, label %${fallbackLabel}`);

                    emitLabel(someLabel);
                    const innerVal = freshTemp("ncv");
                    emit(`${innerVal} = extractvalue ${toLlvmType(lt)} ${lhsVal}, 1`);
                    emit(`store ${llvmRes} ${innerVal}, ptr ${resPtr}, align ${alignRes}`);
                    emit(`br label %${endLabel}`);

                    emitLabel(fallbackLabel);
                    const rhsVal = emitExpression(expr.right);
                    emit(`store ${llvmRes} ${rhsVal}, ptr ${resPtr}, align ${alignRes}`);
                    emit(`br label %${endLabel}`);

                    emitLabel(endLabel);
                    const out = freshTemp("nc_out");
                    emit(`${out} = load ${llvmRes}, ptr ${resPtr}, align ${alignRes}`);
                    return out;
                }

                if (op === "instanceof") {
                    const lhsVal = emitExpression(expr.left);
                    const lhsType = expr.left.inferredType;

                    const emitInnerCheck = (val, innerType) => {
                        if (expr.instanceofConst !== undefined) {
                            return expr.instanceofConst ? "true" : "false";
                        }
                        if (expr.instanceofClassIds) {
                            const cid = freshTemp("cid");
                            emit(`${cid} = load i64, ptr ${val}, align 8`);
                            const ids = expr.instanceofClassIds;
                            let acc = freshTemp("iof");
                            emit(`${acc} = icmp eq i64 ${cid}, ${ids[0]}`);
                            for (let i = 1; i < ids.length; i++) {
                                const eq = freshTemp("iof");
                                const next = freshTemp("iof");
                                emit(`${eq} = icmp eq i64 ${cid}, ${ids[i]}`);
                                emit(`${next} = or i1 ${acc}, ${eq}`);
                                acc = next;
                            }
                            return acc;
                        }
                        if (expr.instanceofErrorKind) {
                            const layout = getStructLayout(innerType);
                            const nameInfo = layout.fieldMap.get("name");
                            const namePtr = freshTemp("enp");
                            const nameStr = freshTemp("ens");
                            const res = freshTemp("eiof");
                            emit(`${namePtr} = getelementptr inbounds i8, ptr ${val}, i64 ${nameInfo.offset}`);
                            emit(`${nameStr} = load ptr, ptr ${namePtr}, align 8`);
                            if (expr.instanceofErrorKind === "any") {
                                emit(`${res} = call i1 @js_string_ends_with(ptr ${nameStr}, ptr ${internString("Error")})`);
                            } else {
                                emit(`${res} = call i1 @js_string_eq(ptr ${nameStr}, ptr ${internString(expr.instanceofErrorKind)})`);
                            }
                            return res;
                        }
                        return "false";
                    };

                    if (expr.instanceofNullable && isNullableType(lhsType)) {
                        if (expr.instanceofConst === false) {
                            return "false";
                        }
                        const tag = emitExtractTag(lhsVal, lhsType);
                        const isPresent = freshTemp("iof_p");
                        const resPtr = emitAlloca(freshName("iof_res"), PrimitiveType.BOOLEAN);
                        const someLabel = freshLabel("iof_some");
                        const doneLabel = freshLabel("iof_done");
                        emit(`store i1 false, ptr ${resPtr}, align 1`);
                        emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                        emit(`br i1 ${isPresent}, label %${someLabel}, label %${doneLabel}`);

                        emitLabel(someLabel);
                        const iv = freshTemp("iof_iv");
                        emit(`${iv} = extractvalue ${toLlvmType(lhsType)} ${lhsVal}, 1`);
                        const innerRes = emitInnerCheck(iv, lhsType.inner);
                        emit(`store i1 ${innerRes}, ptr ${resPtr}, align 1`);
                        emit(`br label %${doneLabel}`);

                        emitLabel(doneLabel);
                        const out = freshTemp("iof_out");
                        emit(`${out} = load i1, ptr ${resPtr}, align 1`);
                        return out;
                    }

                    return emitInnerCheck(lhsVal, lhsType);
                }

                if (op === "&" || op === "|" || op === "^" || op === "<<" || op === ">>" || op === ">>>") {
                    const li = values.emitExprAsInt32(expr.left);
                    const ri = values.emitExprAsInt32(expr.right);
                    const resI32 = values.emitBitwiseBinaryI32(op, li, ri);
                    const resF64 = freshTemp();
                    if (op === ">>>") emit(`${resF64} = uitofp i32 ${resI32} to double`);
                    else emit(`${resF64} = sitofp i32 ${resI32} to double`);
                    return resF64;
                }

                if (
                    !expr.isNullishEq &&
                    expr.left.inferredType === PrimitiveType.NUMBER &&
                    expr.right.inferredType === PrimitiveType.NUMBER &&
                    (op === "<" || op === "<=" || op === ">" || op === ">=" || op === "==" || op === "===" || op === "!=" || op === "!==") &&
                    !(expr.left.type === "NumberLiteral" && expr.right.type === "NumberLiteral")
                ) {
                    const l64 = tryEmitExprAsI64(expr.left, isInt64Fn);
                    if (l64 !== null) {
                        const r64 = tryEmitExprAsI64(expr.right, isInt64Fn);
                        if (r64 !== null) {
                            const pred =
                                op === "<" ? "slt"
                                    : op === "<=" ? "sle"
                                        : op === ">" ? "sgt"
                                            : op === ">=" ? "sge"
                                                : (op === "==" || op === "===") ? "eq" : "ne";
                            const cmp = freshTemp();
                            emit(`${cmp} = icmp ${pred} i64 ${l64}, ${r64}`);
                            return cmp;
                        }
                    }
                }

                const lhs = emitExpression(expr.left);
                const rhs = emitExpression(expr.right);
                const operandType = expr.left.inferredType;

                if (expr.isNullishEq) {
                    const lt = expr.left.inferredType;
                    const rt = expr.right.inferredType;
                    const ltag = emitExtractTag(lhs, lt);
                    const rtag = emitExtractTag(rhs, rt);
                    const isLoose = op === "==" || op === "!=";
                    const isNeg = op === "!=" || op === "!==";

                    let eqVal;
                    if (isNullableType(lt) && isNullableType(rt)) {
                        const tagsEq = freshTemp("teq");
                        emit(`${tagsEq} = icmp eq i8 ${ltag}, ${rtag}`);
                        if (isLoose) {
                            const lNullish = freshTemp("ln");
                            const rNullish = freshTemp("rn");
                            const bothNullish = freshTemp("bn");
                            emit(`${lNullish} = icmp ne i8 ${ltag}, 1`);
                            emit(`${rNullish} = icmp ne i8 ${rtag}, 1`);
                            emit(`${bothNullish} = and i1 ${lNullish}, ${rNullish}`);
                            eqVal = freshTemp("neq");
                            emit(`${eqVal} = or i1 ${tagsEq}, ${bothNullish}`);
                        } else {
                            eqVal = tagsEq;
                        }
                    } else if (isLoose && (isNullishType(lt) || isNullableType(lt)) && (isNullishType(rt) || isNullableType(rt))) {
                        const lNullish = freshTemp("ln");
                        const rNullish = freshTemp("rn");
                        emit(`${lNullish} = icmp ne i8 ${ltag}, 1`);
                        emit(`${rNullish} = icmp ne i8 ${rtag}, 1`);
                        eqVal = freshTemp("neq");
                        emit(`${eqVal} = and i1 ${lNullish}, ${rNullish}`);
                    } else {
                        eqVal = freshTemp("neq");
                        emit(`${eqVal} = icmp eq i8 ${ltag}, ${rtag}`);
                    }

                    if (isNeg) {
                        const neg = freshTemp("nne");
                        emit(`${neg} = xor i1 ${eqVal}, true`);
                        return neg;
                    }
                    return eqVal;
                }

                if (operandType === PrimitiveType.STRING) {
                    if (op === "+") {
                        const tmp = freshTemp();
                        emit(`${tmp} = call ptr @js_string_concat(ptr ${lhs}, ptr ${rhs})`);
                        return tmp;
                    }
                    if (op === "==" || op === "===") {
                        const tmp = freshTemp();
                        emit(`${tmp} = call i1 @js_string_eq(ptr ${lhs}, ptr ${rhs})`);
                        return tmp;
                    }
                    if (op === "!=" || op === "!==") {
                        const eqTmp = freshTemp();
                        const tmp = freshTemp();
                        emit(`${eqTmp} = call i1 @js_string_eq(ptr ${lhs}, ptr ${rhs})`);
                        emit(`${tmp} = xor i1 ${eqTmp}, true`);
                        return tmp;
                    }
                }

                if (operandType === PrimitiveType.BOOLEAN) {
                    const tmp = freshTemp();
                    if (op === "==" || op === "===") {
                        emit(`${tmp} = icmp eq i1 ${lhs}, ${rhs}`);
                        return tmp;
                    }
                    if (op === "!=" || op === "!==") {
                        emit(`${tmp} = icmp ne i1 ${lhs}, ${rhs}`);
                        return tmp;
                    }
                }

                if (
                    isArrayType(operandType) ||
                    isObjectType(operandType) ||
                    isClassType(operandType) ||
                    isMapType(operandType) ||
                    isSetType(operandType) ||
                    isPromiseType(operandType)
                ) {
                    const tmp = freshTemp();
                    if (op === "==" || op === "===") {
                        emit(`${tmp} = icmp eq ptr ${lhs}, ${rhs}`);
                        return tmp;
                    }
                    if (op === "!=" || op === "!==") {
                        emit(`${tmp} = icmp ne ptr ${lhs}, ${rhs}`);
                        return tmp;
                    }
                }

                if (op === "&" || op === "|" || op === "^" || op === "<<" || op === ">>" || op === ">>>") {
                    return emitBitwiseBinary(op, lhs, rhs);
                }

                const tmp = freshTemp();
                switch (op) {
                    case "+": emit(`${tmp} = fadd double ${lhs}, ${rhs}`); return tmp;
                    case "-": emit(`${tmp} = fsub double ${lhs}, ${rhs}`); return tmp;
                    case "*": emit(`${tmp} = fmul double ${lhs}, ${rhs}`); return tmp;
                    case "/": emit(`${tmp} = fdiv double ${lhs}, ${rhs}`); return tmp;
                    case "%": {
                        if (
                            expr.right.type === "NumberLiteral" &&
                            Number.isInteger(expr.right.value) &&
                            expr.right.value > 0 &&
                            expr.right.value <= 2147483647
                        ) {
                            const k = expr.right.value;
                            const bits = freshTemp("mbits");
                            const nonNeg = freshTemp("mnneg");
                            const leMax = freshTemp("mle");
                            const rangeOk = freshTemp("mrok");
                            const chkIntLabel = freshLabel("mod_chk");
                            const fastLabel = freshLabel("mod_fast");
                            const slowLabel = freshLabel("mod_slow");
                            const doneLabel = freshLabel("mod_done");

                            emit(`${bits} = bitcast double ${lhs} to i64`);
                            emit(`${nonNeg} = icmp sge i64 ${bits}, 0`);
                            emit(`${leMax} = fcmp ole double ${lhs}, 4503599627370496.0`);
                            emit(`${rangeOk} = and i1 ${nonNeg}, ${leMax}`);
                            emit(`br i1 ${rangeOk}, label %${chkIntLabel}, label %${slowLabel}`);

                            emitLabel(chkIntLabel);
                            const lhsI64 = freshTemp("mi64");
                            const backD = freshTemp("mbk");
                            const isInt = freshTemp("misint");
                            emit(`${lhsI64} = fptosi double ${lhs} to i64`);
                            emit(`${backD} = sitofp i64 ${lhsI64} to double`);
                            emit(`${isInt} = fcmp oeq double ${backD}, ${lhs}`);
                            emit(`br i1 ${isInt}, label %${fastLabel}, label %${slowLabel}`);

                            emitLabel(fastLabel);
                            const remI64 = freshTemp("mrem");
                            const fastRes = freshTemp("mfd");
                            emit(`${remI64} = urem i64 ${lhsI64}, ${k}`);
                            emit(`${fastRes} = uitofp i64 ${remI64} to double`);
                            emit(`br label %${doneLabel}`);

                            emitLabel(slowLabel);
                            const slowRes = freshTemp("msd");
                            emit(`${slowRes} = frem double ${lhs}, ${rhs}`);
                            emit(`br label %${doneLabel}`);

                            emitLabel(doneLabel);
                            emit(`${tmp} = phi double [ ${fastRes}, %${fastLabel} ], [ ${slowRes}, %${slowLabel} ]`);
                            return tmp;
                        }
                        emit(`${tmp} = frem double ${lhs}, ${rhs}`);
                        return tmp;
                    }
                    case "**": {
                        if (expr.right.type === "NumberLiteral") {
                            if (expr.right.value === 0) return "1.0";
                            if (expr.right.value === 1) return lhs;
                            if (expr.right.value === 2) {
                                emit(`${tmp} = fmul double ${lhs}, ${lhs}`);
                                return tmp;
                            }
                            if (expr.right.value === 3) {
                                const sq = freshTemp();
                                emit(`${sq} = fmul double ${lhs}, ${lhs}`);
                                emit(`${tmp} = fmul double ${sq}, ${lhs}`);
                                return tmp;
                            }
                        }
                        emit(`${tmp} = call double @js_pow(double ${lhs}, double ${rhs})`);
                        return tmp;
                    }
                    case "<": emit(`${tmp} = fcmp olt double ${lhs}, ${rhs}`); return tmp;
                    case "<=": emit(`${tmp} = fcmp ole double ${lhs}, ${rhs}`); return tmp;
                    case ">": emit(`${tmp} = fcmp ogt double ${lhs}, ${rhs}`); return tmp;
                    case ">=": emit(`${tmp} = fcmp oge double ${lhs}, ${rhs}`); return tmp;
                    case "==":
                    case "===": emit(`${tmp} = fcmp oeq double ${lhs}, ${rhs}`); return tmp;
                    case "!=":
                    case "!==": emit(`${tmp} = fcmp one double ${lhs}, ${rhs}`); return tmp;
                    default:
                        throw new Error(`Unsupported binary operator in codegen: ${op}`);
                }
            }

            case "CallExpr":
                return emitCallExpr(fnCtx, expr);

            case "UpdateExpr": {
                const ptr = emitSymPtr(expr.symbol);
                if (i64Symbols.has(expr.symbol)) {
                    const oldVal = freshTemp();
                    const newVal = freshTemp();
                    const asD = freshTemp();
                    emit(`${oldVal} = load i64, ptr ${ptr}, align 8`);
                    if (expr.operator === "++") emit(`${newVal} = add i64 ${oldVal}, 1`);
                    else emit(`${newVal} = sub i64 ${oldVal}, 1`);
                    emit(`store i64 ${newVal}, ptr ${ptr}, align 8`);
                    emit(`${asD} = sitofp i64 ${expr.prefix ? newVal : oldVal} to double`);
                    return asD;
                }
                const oldVal = freshTemp();
                const newVal = freshTemp();
                emit(`${oldVal} = load double, ptr ${ptr}, align 8`);
                if (expr.operator === "++") emit(`${newVal} = fadd double ${oldVal}, 1.0`);
                else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
                emit(`store double ${newVal}, ptr ${ptr}, align 8`);
                return expr.prefix ? newVal : oldVal;
            }

            case "OptionalChainExpr": {
                if (expr.alwaysUndefined) {
                    return "2";
                }
                const ops = expr.ops ?? [];
                const resType = expr.inferredType;
                const isVoidRes = resType === PrimitiveType.VOID;
                const needsResultSlot = expr.mayShortCircuit;
                const resPtr = needsResultSlot ? emitAlloca(freshName("opt_res"), resType) : null;
                const nullLabel = needsResultSlot ? freshLabel("opt_short") : null;
                const doneLabel = needsResultSlot ? freshLabel("opt_done") : null;

                let curVal = emitExpression(expr.base);
                let curType = expr.base.inferredType;

                for (const op of ops) {
                    const sym = op.recvSym;
                    const symPtr = emitAlloca(sym.uniqueName, sym.type);

                    if (op.checkNull && isNullableType(curType)) {
                        const tag = emitExtractTag(curVal, curType);
                        const isPresent = freshTemp("opt_ok");
                        const contLabel = freshLabel("opt_cont");
                        emit(`${isPresent} = icmp eq i8 ${tag}, 1`);
                        emit(`br i1 ${isPresent}, label %${contLabel}, label %${nullLabel}`);
                        emitLabel(contLabel);
                        if (sym.type !== PrimitiveType.VOID) {
                            const innerVal = freshTemp("opt_iv");
                            emit(`${innerVal} = extractvalue ${toLlvmType(curType)} ${curVal}, 1`);
                            emit(`store ${toLlvmType(sym.type)} ${innerVal}, ptr ${symPtr}, align ${alignOf(sym.type)}`);
                        }
                    } else if (sym.type !== PrimitiveType.VOID) {
                        emit(`store ${toLlvmType(sym.type)} ${curVal}, ptr ${symPtr}, align ${alignOf(sym.type)}`);
                    }

                    curVal = emitExpression(op.stepExpr);
                    curType = op.stepExpr.inferredType;
                }

                if (!needsResultSlot) {
                    return isVoidRes ? null : curVal;
                }

                const coerced = emitCoerceValue(curVal, curType, resType);
                emit(`store ${toLlvmType(resType)} ${coerced}, ptr ${resPtr}, align ${alignOf(resType)}`);
                emit(`br label %${doneLabel}`);

                emitLabel(nullLabel);
                const undefVal = resType === PrimitiveType.UNDEFINED
                    ? "2"
                    : isNullableType(resType)
                        ? emitCoerceValue("2", PrimitiveType.UNDEFINED, resType)
                        : zeroValueOf(resType);
                emit(`store ${toLlvmType(resType)} ${undefVal}, ptr ${resPtr}, align ${alignOf(resType)}`);
                emit(`br label %${doneLabel}`);

                emitLabel(doneLabel);
                const out = freshTemp("opt_out");
                emit(`${out} = load ${toLlvmType(resType)}, ptr ${resPtr}, align ${alignOf(resType)}`);
                return out;
            }

            case "TernaryExpr": {
                if (expr.alwaysConsequent) return emitExpression(expr.consequent);
                if (expr.alwaysAlternate) return emitExpression(expr.alternate);

                const isVoid = expr.inferredType === PrimitiveType.VOID;
                const resPtr = isVoid ? null : emitAlloca(freshName("tern_res"), expr.inferredType);
                const llvmType = isVoid ? null : toLlvmType(expr.inferredType);
                const align = isVoid ? 0 : alignOf(expr.inferredType);

                const thenLabel = freshLabel("tern_then");
                const elseLabel = freshLabel("tern_else");
                const endLabel = freshLabel("tern_end");

                const cond = emitExpression(expr.test);
                emit(`br i1 ${cond}, label %${thenLabel}, label %${elseLabel}`);

                emitLabel(thenLabel);
                const rawThen = emitExpression(expr.consequent);
                const thenVal = isVoid ? null : emitCoerceValue(rawThen, expr.consequent.inferredType, expr.inferredType);
                if (!isVoid) emit(`store ${llvmType} ${thenVal}, ptr ${resPtr}, align ${align}`);
                emit(`br label %${endLabel}`);

                emitLabel(elseLabel);
                const rawElse = emitExpression(expr.alternate);
                const elseVal = isVoid ? null : emitCoerceValue(rawElse, expr.alternate.inferredType, expr.inferredType);
                if (!isVoid) emit(`store ${llvmType} ${elseVal}, ptr ${resPtr}, align ${align}`);
                emit(`br label %${endLabel}`);

                emitLabel(endLabel);
                if (isVoid) return null;

                const tmp = freshTemp();
                emit(`${tmp} = load ${llvmType}, ptr ${resPtr}, align ${align}`);
                return tmp;
            }

            default:
                throw new Error(`Unsupported expression in codegen: ${expr.type}`);
        }
    }

    fnCtx.emitExpression = emitExpression;

    function finish(llvmReturnType = toLlvmType(returnType)) {
        if (!blockTerminated) {
            if (asyncPromisePtr !== null) {
                emit(`call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`);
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

    return { emit, emitAlloca, emitAllocaI64, registerI64Symbol, emitHoistedNestedFns, emitStatement, finish, freshTemp };
}
