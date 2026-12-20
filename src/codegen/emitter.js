import { PrimitiveType } from "../analyzer.js";
import {
    alignOf,
    formatDouble,
    getClassLayout,
    getObjectLayout,
    getStructLayout,
    isNullableType,
    isNullishType,
    mapKeyKind,
    sizeOf,
    toLlvmType,
    typeofName,
    zeroValueOf,
} from "./layout.js";
import { createValueHelpers } from "./values.js";
import { emitCallExpr } from "./calls.js";

export function createFunctionEmitter(
    modCtx,
    fnName,
    returnType,
    params,
    hasEnv = true,
    asyncPromisePtr = null,
    asyncInnerReturnType = null
) {
    const { internString, promises } = modCtx;
    let nextTemp = 0;
    let nextLabel = 0;
    let blockTerminated = false;

    const entryAllocas = [];
    const bodyLines = [];
    const breakTargets = [];
    const continueTargets = [];
    const labelTargets = new Map();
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

    function emitSymPtr(sym) {
        if (sym.isGlobal) return `@${sym.uniqueName}`;
        if (!sym.isCaptured) return `%${sym.uniqueName}`;
        const tmp = freshTemp("cell");
        emit(`${tmp} = load ptr, ptr %${sym.uniqueName}_cellslot, align 8`);
        return tmp;
    }

    function emitBuildClosureEnv(fnInfo) {
        if (fnInfo.captures.length === 0) {
            return "null";
        }
        const envBytes = fnInfo.captures.length * 8;
        const envPtr = freshTemp("env");
        emit(`${envPtr} = call ptr @js_alloc(i64 ${envBytes})`);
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

                if (!sym.isGlobal && sym.isCaptured) {
                    emitAlloca(`${sym.uniqueName}_cellslot`, PrimitiveType.STRING);
                    const cell = freshTemp("cell");
                    emit(`${cell} = call ptr @js_alloc(i64 ${sizeOf(sym.type)})`);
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
                const len = freshTemp("flen");
                const hasMore = freshTemp("fmore");
                emit(`${curIdx} = load i64, ptr ${idxPtr}, align 8`);
                emit(`${len} = call i64 @js_array_length_i64(ptr ${arrVal})`);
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
                const elemPtr = freshTemp("feptr");
                const elemVal = freshTemp("feval");
                emit(`${elemPtr} = call ptr @js_array_elem_ptr(ptr ${arrVal}, i64 ${curIdx})`);
                emit(`${elemVal} = load ${elemLlvm}, ptr ${elemPtr}, align ${elemAlign}`);

                if (sym.isCaptured) {
                    const cell = freshTemp("cell");
                    emit(`${cell} = call ptr @js_alloc(i64 ${sizeOf(elemType)})`);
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
                        const len = freshTemp("slen");
                        emit(`${len} = call i64 @js_array_length_i64(ptr ${srcArr})`);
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
                        const srcSlot = freshTemp("ssrc");
                        const val = freshTemp("sval");
                        const dstSlot = freshTemp("sdst");
                        emit(`${srcSlot} = call ptr @js_array_elem_ptr(ptr ${srcArr}, i64 ${curIdx})`);
                        emit(`${val} = load ${elemLlvm}, ptr ${srcSlot}, align ${elemAlign}`);
                        emit(`${dstSlot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
                        emit(`store ${elemLlvm} ${val}, ptr ${dstSlot}, align ${elemAlign}`);

                        const nextIdx = freshTemp("snext");
                        emit(`${nextIdx} = add i64 ${curIdx}, 1`);
                        emit(`store i64 ${nextIdx}, ptr ${idxPtr}, align 8`);
                        emit(`br label %${condLabel}`);

                        emitLabel(doneLabel);
                        continue;
                    }

                    const rawVal = emitExpression(elem);
                    const val = emitCoerceValue(rawVal, elem.inferredType, elemType);
                    const slot = freshTemp("slot");
                    emit(`${slot} = call ptr @js_array_push_slot(ptr ${arrPtr})`);
                    emit(`store ${elemLlvm} ${val}, ptr ${slot}, align ${elemAlign}`);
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
                const idxDouble = emitExpression(expr.index);
                const idxI64 = freshTemp("idx");
                emit(`${idxI64} = call i64 @js_to_index(double ${idxDouble})`);
                const elemPtr = freshTemp("eptr");
                emit(`${elemPtr} = call ptr @js_array_elem_ptr(ptr ${arrPtr}, i64 ${idxI64})`);
                const elemType = expr.inferredType;
                const tmp = freshTemp();
                emit(`${tmp} = load ${toLlvmType(elemType)}, ptr ${elemPtr}, align ${alignOf(elemType)}`);
                return tmp;
            }

            case "IndexAssignExpr": {
                const arrPtr = emitExpression(expr.object);
                const idxDouble = emitExpression(expr.index);
                const idxI64 = freshTemp("idx");
                emit(`${idxI64} = call i64 @js_to_index(double ${idxDouble})`);
                const elemPtr = freshTemp("eptr");
                emit(`${elemPtr} = call ptr @js_array_elem_ptr(ptr ${arrPtr}, i64 ${idxI64})`);

                const elemType = expr.inferredType;
                const llvmType = toLlvmType(elemType);
                const align = alignOf(elemType);
                const op = expr.operator ?? "=";

                if (op === "=") {
                    const rawVal = emitExpression(expr.value);
                    const val = emitCoerceValue(rawVal, expr.value.inferredType, elemType);
                    emit(`store ${llvmType} ${val}, ptr ${elemPtr}, align ${align}`);
                    return val;
                }

                const cur = freshTemp();
                emit(`${cur} = load ${llvmType}, ptr ${elemPtr}, align ${align}`);
                const rhs = emitExpression(expr.value);

                if (op === "&=" || op === "|=" || op === "^=" || op === "<<=" || op === ">>=" || op === ">>>=") {
                    const bitVal = emitBitwiseBinary(op.slice(0, -1), cur, rhs);
                    emit(`store double ${bitVal}, ptr ${elemPtr}, align 8`);
                    return bitVal;
                }

                const next = freshTemp();
                if (op === "+=" && elemType === PrimitiveType.STRING) emit(`${next} = call ptr @js_string_concat(ptr ${cur}, ptr ${rhs})`);
                else if (op === "+=") emit(`${next} = fadd double ${cur}, ${rhs}`);
                else if (op === "-=") emit(`${next} = fsub double ${cur}, ${rhs}`);
                else if (op === "*=") emit(`${next} = fmul double ${cur}, ${rhs}`);
                else if (op === "/=") emit(`${next} = fdiv double ${cur}, ${rhs}`);
                else if (op === "%=") emit(`${next} = frem double ${cur}, ${rhs}`);
                emit(`store ${llvmType} ${next}, ptr ${elemPtr}, align ${align}`);
                return next;
            }

            case "IndexUpdateExpr": {
                const arrPtr = emitExpression(expr.object);
                const idxDouble = emitExpression(expr.index);
                const idxI64 = freshTemp("idx");
                emit(`${idxI64} = call i64 @js_to_index(double ${idxDouble})`);
                const elemPtr = freshTemp("eptr");
                emit(`${elemPtr} = call ptr @js_array_elem_ptr(ptr ${arrPtr}, i64 ${idxI64})`);

                const oldVal = freshTemp();
                const newVal = freshTemp();
                emit(`${oldVal} = load double, ptr ${elemPtr}, align 8`);
                if (expr.operator === "++") emit(`${newVal} = fadd double ${oldVal}, 1.0`);
                else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
                emit(`store double ${newVal}, ptr ${elemPtr}, align 8`);
                return expr.prefix ? newVal : oldVal;
            }

            case "ObjectLiteral": {
                const layout = getObjectLayout(expr.inferredType);
                const objPtr = freshTemp("obj");
                emit(`${objPtr} = call ptr @js_alloc(i64 ${layout.totalSize})`);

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
                    const tmp = freshTemp("len");
                    emit(`${tmp} = call double @js_array_length(ptr ${arrPtr})`);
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

            case "ThisExpr": {
                const ptr = emitSymPtr(expr.symbol);
                const tmp = freshTemp("this");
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
                const instPtr = freshTemp("inst");
                emit(`${instPtr} = call ptr @js_alloc(i64 ${layout.totalSize})`);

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
                const tmp = freshTemp();
                emit(`${tmp} = load ${toLlvmType(sym.type)}, ptr ${ptr}, align ${alignOf(sym.type)}`);
                return tmp;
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

            case "AssignExpr": {
                const sym = expr.symbol;
                const llvmType = toLlvmType(sym.type);
                const align = alignOf(sym.type);
                const op = expr.operator ?? "=";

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
                if (expr.operator === "~") {
                    const i32Val = freshTemp();
                    const notVal = freshTemp();
                    const f64Val = freshTemp();
                    emit(`${i32Val} = call i32 @js_to_int32(double ${arg})`);
                    emit(`${notVal} = xor i32 ${i32Val}, -1`);
                    emit(`${f64Val} = sitofp i32 ${notVal} to double`);
                    return f64Val;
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

                if (op === "&" || op === "|" || op === "^" || op === "<<" || op === ">>" || op === ">>>") {
                    return emitBitwiseBinary(op, lhs, rhs);
                }

                const tmp = freshTemp();
                switch (op) {
                    case "+": emit(`${tmp} = fadd double ${lhs}, ${rhs}`); return tmp;
                    case "-": emit(`${tmp} = fsub double ${lhs}, ${rhs}`); return tmp;
                    case "*": emit(`${tmp} = fmul double ${lhs}, ${rhs}`); return tmp;
                    case "/": emit(`${tmp} = fdiv double ${lhs}, ${rhs}`); return tmp;
                    case "%": emit(`${tmp} = frem double ${lhs}, ${rhs}`); return tmp;
                    case "**": emit(`${tmp} = call double @js_pow(double ${lhs}, double ${rhs})`); return tmp;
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
                const oldVal = freshTemp();
                const newVal = freshTemp();
                emit(`${oldVal} = load double, ptr ${ptr}, align 8`);
                if (expr.operator === "++") emit(`${newVal} = fadd double ${oldVal}, 1.0`);
                else emit(`${newVal} = fsub double ${oldVal}, 1.0`);
                emit(`store double ${newVal}, ptr ${ptr}, align 8`);
                return expr.prefix ? newVal : oldVal;
            }

            case "TernaryExpr": {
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
                const thenVal = emitExpression(expr.consequent);
                if (!isVoid) emit(`store ${llvmType} ${thenVal}, ptr ${resPtr}, align ${align}`);
                emit(`br label %${endLabel}`);

                emitLabel(elseLabel);
                const elseVal = emitExpression(expr.alternate);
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
        return [
            `define ${llvmReturnType} @${fnName}(${sigList.join(", ")}) {`,
            "entry:",
            ...entryAllocas,
            ...bodyLines,
            "}",
        ].join("\n");
    }

    return { emit, emitAlloca, emitStatement, finish, freshTemp };
}
