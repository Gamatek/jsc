import { PrimitiveType } from "../../analyzer/types.js";
import {
    alignOf,
    getObjectLayout,
    isNullableType,
    sizeOf,
    toLlvmType,
    zeroValueOf,
} from "../layout.js";
import { analyzeI64ForLoop } from "../opt-analysis.js";

export function createStatementEmitter(ctx) {
    const {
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
        emitSymPtr,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitUncheckedElemPtr,
        emitInlineAlloc,
        emitBuildClosureEnv,
        emitHoistedNestedFns,
        tryEmitExprAsI64,
        constInts,
        i32Symbols,
        i64Symbols,
        isInt64Fn,
        returnType,
        asyncPromisePtr,
        asyncInnerReturnType,
        breakTargets,
        continueTargets,
        labelTargets,
        emitExpression,
        values,
    } = ctx;
    const { emitCoerceValue, emitExtractTag } = values;

    function emitStatement(stmt) {
        if (state.blockTerminated) return;

        switch (stmt.type) {
            case "EmptyStmt":
            case "DebuggerStmt":
            case "FunctionDecl":
                return;

            case "ClassDecl": {
                if (stmt.bindingSym) {
                    const classInfo = stmt.classInfo;
                    for (const sf of classInfo.staticFields.values()) {
                        if (
                            sf.initExpr &&
                            sf.type &&
                            sf.type !== PrimitiveType.VOID
                        ) {
                            const rawVal = emitExpression(sf.initExpr);
                            const val = emitCoerceValue(
                                rawVal,
                                sf.initExpr.inferredType,
                                sf.type,
                            );
                            emit(
                                `store ${toLlvmType(sf.type)} ${val}, ptr @${sf.uniqueName}, align ${alignOf(sf.type)}`,
                            );
                        }
                    }
                    for (const sb of classInfo.staticBlocks ?? []) {
                        emitStatement(sb);
                    }
                }
                return;
            }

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
                    bodyType === "LabeledStmt" ||
                    bodyType === "ForStmt" ||
                    bodyType === "ForOfStmt" ||
                    bodyType === "WhileStmt" ||
                    bodyType === "DoWhileStmt" ||
                    bodyType === "SwitchStmt";

                if (isTargetable) {
                    state.pendingLabels.push(stmt.label);
                    emitStatement(stmt.body);
                    return;
                }

                const labels = [...state.pendingLabels, stmt.label];
                state.pendingLabels = [];
                const endLabel = freshLabel("lbl_end");
                for (const lbl of labels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: null,
                    });
                }
                emitStatement(stmt.body);
                for (const lbl of labels) {
                    labelTargets.delete(lbl);
                }
                if (!state.blockTerminated) emit(`br label %${endLabel}`);
                emitLabel(endLabel);
                return;
            }

            case "VarDecl": {
                const sym = stmt.symbol;
                const llvmType = toLlvmType(sym.type);
                const align = alignOf(sym.type);

                if (stmt.isRedeclaration) {
                    if (stmt.init !== null) {
                        const ptr = emitSymPtr(sym);
                        if (i32Symbols.has(sym)) {
                            const init32 = values.emitExprAsInt32(stmt.init);
                            emit(`store i32 ${init32}, ptr ${ptr}, align 4`);
                        } else {
                            const rawInit = emitExpression(stmt.init);
                            const initVal = emitCoerceValue(
                                rawInit,
                                stmt.init.inferredType,
                                sym.type,
                            );
                            emit(
                                `store ${llvmType} ${initVal}, ptr ${ptr}, align ${align}`,
                            );
                        }
                    }
                    return;
                }

                if (
                    isInt64Fn &&
                    !sym.isGlobal &&
                    !sym.isCaptured &&
                    sym.type === PrimitiveType.NUMBER
                ) {
                    emitAllocaI64(sym.uniqueName);
                    i64Symbols.add(sym);
                    const initI64 =
                        stmt.init !== null
                            ? tryEmitExprAsI64(stmt.init, true)
                            : "0";
                    emit(
                        `store i64 ${initI64}, ptr %${sym.uniqueName}, align 8`,
                    );
                    return;
                }

                if (i32Symbols.has(sym)) {
                    if (!sym.isGlobal) {
                        emitAllocaI32(sym.uniqueName);
                    }
                    const ptr = emitSymPtr(sym);
                    const init32 =
                        stmt.init !== null
                            ? values.emitExprAsInt32(stmt.init)
                            : "0";
                    emit(`store i32 ${init32}, ptr ${ptr}, align 4`);
                    return;
                }

                if (!sym.isGlobal && sym.isCaptured) {
                    emitAlloca(
                        `${sym.uniqueName}_cellslot`,
                        PrimitiveType.STRING,
                    );
                    const cell = emitInlineAlloc(sizeOf(sym.type));
                    emit(
                        `store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`,
                    );
                    const rawInit =
                        stmt.init !== null
                            ? emitExpression(stmt.init)
                            : zeroValueOf(sym.type);
                    const initVal =
                        stmt.init !== null
                            ? emitCoerceValue(
                                  rawInit,
                                  stmt.init.inferredType,
                                  sym.type,
                              )
                            : rawInit;
                    emit(
                        `store ${llvmType} ${initVal}, ptr ${cell}, align ${align}`,
                    );
                    return;
                }

                if (!sym.isGlobal) {
                    emitAlloca(sym.uniqueName, sym.type);
                }

                if (stmt.init !== null) {
                    const rawInit = emitExpression(stmt.init);
                    const initVal = emitCoerceValue(
                        rawInit,
                        stmt.init.inferredType,
                        sym.type,
                    );
                    const ptr = emitSymPtr(sym);
                    emit(
                        `store ${llvmType} ${initVal}, ptr ${ptr}, align ${align}`,
                    );
                } else if (!sym.isGlobal) {
                    const ptr = emitSymPtr(sym);
                    emit(
                        `store ${llvmType} ${zeroValueOf(sym.type)}, ptr ${ptr}, align ${align}`,
                    );
                }
                return;
            }

            case "DestructureDecl": {
                for (const inner of stmt.statements) {
                    if (state.blockTerminated) break;
                    emitStatement(inner);
                }
                return;
            }

            case "BlockStmt": {
                emitHoistedNestedFns(stmt.body);
                for (const inner of stmt.body) {
                    if (state.blockTerminated) break;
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
                state.blockTerminated = true;
                return;
            }

            case "TryStmt": {
                const ctrlState = stmt.tryControlState;
                const useControlCells =
                    ctrlState !== null &&
                    (ctrlState.hasReturn || ctrlState.jumps.length > 0);
                const retType =
                    ctrlState !== null &&
                    ctrlState.hasReturn &&
                    ctrlState.enclosingFn !== null
                        ? ctrlState.enclosingFn.isAsync
                            ? ctrlState.enclosingFn.innerReturnType
                            : ctrlState.enclosingFn.returnType
                        : PrimitiveType.VOID;
                const hasValRet =
                    useControlCells &&
                    ctrlState.hasReturn &&
                    retType !== PrimitiveType.VOID;

                if (useControlCells) {
                    emitAlloca(
                        `${ctrlState.exitKindSym.uniqueName}_cellslot`,
                        PrimitiveType.STRING,
                    );
                    const exitCell = freshTemp("cell");
                    emit(`${exitCell} = call ptr @js_alloc(i64 8)`);
                    emit(
                        `store ptr ${exitCell}, ptr %${ctrlState.exitKindSym.uniqueName}_cellslot, align 8`,
                    );
                    emit(`store double 0.0, ptr ${exitCell}, align 8`);

                    if (hasValRet) {
                        emitAlloca(
                            `${ctrlState.retValSym.uniqueName}_cellslot`,
                            PrimitiveType.STRING,
                        );
                        const valCell = freshTemp("cell");
                        emit(
                            `${valCell} = call ptr @js_alloc(i64 ${sizeOf(retType)})`,
                        );
                        emit(
                            `store ptr ${valCell}, ptr %${ctrlState.retValSym.uniqueName}_cellslot, align 8`,
                        );
                        emit(
                            `store ${toLlvmType(retType)} ${zeroValueOf(retType)}, ptr ${valCell}, align ${alignOf(retType)}`,
                        );
                    }
                }

                const tryEnv = emitBuildClosureEnv(stmt.tryFnInfo);
                const threw = freshTemp("threw");
                emit(
                    `${threw} = call i1 @js_try_exec(ptr @${stmt.tryFnInfo.llvmName}, ptr ${tryEnv})`,
                );

                const pendingRethrowPtr =
                    stmt.finalizer !== null
                        ? emitAlloca(
                              freshName("rethrow"),
                              PrimitiveType.BOOLEAN,
                          )
                        : null;
                if (pendingRethrowPtr !== null) {
                    emit(`store i1 false, ptr ${pendingRethrowPtr}, align 1`);
                }

                const catchLabel = freshLabel("try_catch");
                const afterTryLabel = freshLabel("try_after");

                if (stmt.handler !== null) {
                    emit(
                        `br i1 ${threw}, label %${catchLabel}, label %${afterTryLabel}`,
                    );
                    emitLabel(catchLabel);

                    if (stmt.catchFnInfo) {
                        const catchEnv = emitBuildClosureEnv(stmt.catchFnInfo);
                        const catchThrew = freshTemp("cthrew");
                        emit(
                            `${catchThrew} = call i1 @js_try_exec(ptr @${stmt.catchFnInfo.llvmName}, ptr ${catchEnv})`,
                        );
                        emit(
                            `store i1 ${catchThrew}, ptr ${pendingRethrowPtr}, align 1`,
                        );
                        emit(`br label %${afterTryLabel}`);
                    } else {
                        if (stmt.catchParamSym) {
                            const sym = stmt.catchParamSym;
                            const errPtr = freshTemp("caught");
                            emit(`${errPtr} = call ptr @js_get_exception()`);
                            if (sym.isCaptured) {
                                emitAlloca(
                                    `${sym.uniqueName}_cellslot`,
                                    PrimitiveType.STRING,
                                );
                                const cell = freshTemp("cell");
                                emit(`${cell} = call ptr @js_alloc(i64 8)`);
                                emit(
                                    `store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`,
                                );
                                emit(
                                    `store ptr ${errPtr}, ptr ${cell}, align 8`,
                                );
                            } else {
                                emitAlloca(sym.uniqueName, sym.type);
                                emit(
                                    `store ptr ${errPtr}, ptr %${sym.uniqueName}, align 8`,
                                );
                            }
                        }
                        emitHoistedNestedFns(stmt.handler.body);
                        for (const innerStmt of stmt.handler.body) {
                            if (state.blockTerminated) break;
                            emitStatement(innerStmt);
                        }
                        if (!state.blockTerminated) {
                            emit(`br label %${afterTryLabel}`);
                        }
                    }
                } else {
                    emit(
                        `store i1 ${threw}, ptr ${pendingRethrowPtr}, align 1`,
                    );
                    emit(`br label %${afterTryLabel}`);
                }

                emitLabel(afterTryLabel);

                if (stmt.finalizer !== null) {
                    emitHoistedNestedFns(stmt.finalizer.body);
                    for (const finStmt of stmt.finalizer.body) {
                        if (state.blockTerminated) break;
                        emitStatement(finStmt);
                    }
                    if (!state.blockTerminated) {
                        const needRethrow = freshTemp("nrethrow");
                        const rethrowLabel = freshLabel("try_rethrow");
                        const contLabel = freshLabel("try_cont");
                        emit(
                            `${needRethrow} = load i1, ptr ${pendingRethrowPtr}, align 1`,
                        );
                        emit(
                            `br i1 ${needRethrow}, label %${rethrowLabel}, label %${contLabel}`,
                        );
                        emitLabel(rethrowLabel);
                        emit("call void @js_rethrow()");
                        emit("unreachable");
                        emitLabel(contLabel);
                    }
                }

                if (!state.blockTerminated && useControlCells) {
                    const exitPtr = emitSymPtr(ctrlState.exitKindSym);
                    const exitD = freshTemp("try_ekd");
                    const exitCode = freshTemp("try_ek");
                    const doneLabel = freshLabel("try_done");
                    emit(`${exitD} = load double, ptr ${exitPtr}, align 8`);
                    emit(`${exitCode} = fptosi double ${exitD} to i32`);

                    const cases = [];
                    const doRetLabel = ctrlState.hasReturn
                        ? freshLabel("try_doret")
                        : null;
                    if (doRetLabel !== null) {
                        cases.push(`i32 1, label %${doRetLabel}`);
                    }
                    const jumpLabels = ctrlState.jumps.map((_, idx) => {
                        const lbl = freshLabel(`try_jmp_${idx}`);
                        cases.push(`i32 ${2 + idx}, label %${lbl}`);
                        return lbl;
                    });

                    emit(
                        `switch i32 ${exitCode}, label %${doneLabel} [ ${cases.join(" ")} ]`,
                    );

                    if (doRetLabel !== null) {
                        emitLabel(doRetLabel);
                        if (ctrlState.outerReturnState) {
                            const outer = ctrlState.outerReturnState;
                            if (hasValRet) {
                                const srcPtr = emitSymPtr(ctrlState.retValSym);
                                const dstPtr = emitSymPtr(outer.retValSym);
                                const rv = freshTemp("trv");
                                emit(
                                    `${rv} = load ${toLlvmType(retType)}, ptr ${srcPtr}, align ${alignOf(retType)}`,
                                );
                                emit(
                                    `store ${toLlvmType(retType)} ${rv}, ptr ${dstPtr}, align ${alignOf(retType)}`,
                                );
                            }
                            const outerExitPtr = emitSymPtr(outer.exitKindSym);
                            emit(
                                `store double 1.0, ptr ${outerExitPtr}, align 8`,
                            );
                            emit("ret void");
                        } else if (asyncPromisePtr !== null) {
                            if (hasValRet) {
                                const valPtr = emitSymPtr(ctrlState.retValSym);
                                const rv = freshTemp("trv");
                                const pslot = freshTemp("apslot");
                                emit(
                                    `${rv} = load ${toLlvmType(retType)}, ptr ${valPtr}, align ${alignOf(retType)}`,
                                );
                                emit(
                                    `${pslot} = call ptr @js_promise_fulfill_slot(ptr ${asyncPromisePtr})`,
                                );
                                emit(
                                    `store ${toLlvmType(retType)} ${rv}, ptr ${pslot}, align ${alignOf(retType)}`,
                                );
                            }
                            emit(
                                `call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`,
                            );
                            emit("ret void");
                        } else if (hasValRet) {
                            const valPtr = emitSymPtr(ctrlState.retValSym);
                            const rv = freshTemp("trv");
                            emit(
                                `${rv} = load ${toLlvmType(retType)}, ptr ${valPtr}, align ${alignOf(retType)}`,
                            );
                            emit(`ret ${toLlvmType(retType)} ${rv}`);
                        } else {
                            emit("ret void");
                        }
                    }

                    for (let idx = 0; idx < ctrlState.jumps.length; idx++) {
                        const j = ctrlState.jumps[idx];
                        emitLabel(jumpLabels[idx]);
                        if (j.outerTryJump) {
                            const outerExitPtr = emitSymPtr(
                                j.outerTryJump.state.exitKindSym,
                            );
                            emit(
                                `store double ${j.outerTryJump.code}.0, ptr ${outerExitPtr}, align 8`,
                            );
                            emit("ret void");
                        } else {
                            const target =
                                j.kind === "break"
                                    ? j.label !== null
                                        ? labelTargets.get(j.label).breakLabel
                                        : breakTargets[breakTargets.length - 1]
                                    : j.label !== null
                                      ? labelTargets.get(j.label).continueLabel
                                      : continueTargets[
                                            continueTargets.length - 1
                                        ];
                            emit(`br label %${target}`);
                        }
                    }

                    emitLabel(doneLabel);
                }
                return;
            }

            case "ReturnStmt": {
                const undefinedValOf = (t) =>
                    isNullableType(t)
                        ? `{ i8 2, ${toLlvmType(t.inner)} ${zeroValueOf(t.inner)} }`
                        : t === PrimitiveType.UNDEFINED
                          ? "2"
                          : zeroValueOf(t);
                if (stmt.tryControlState) {
                    const cs = stmt.tryControlState;
                    const targetType = cs.retValSym?.type ?? PrimitiveType.VOID;
                    if (stmt.argument !== null) {
                        let val = emitExpression(stmt.argument);
                        let valType = stmt.argument.inferredType;
                        if (stmt.unwrapsReturnedPromise) {
                            const vptr = freshTemp("aw_ret");
                            emit(
                                `${vptr} = call ptr @js_promise_await(ptr ${val})`,
                            );
                            valType = stmt.inferredType;
                            if (valType !== PrimitiveType.VOID) {
                                val = freshTemp("aw_val");
                                emit(
                                    `${val} = load ${toLlvmType(valType)}, ptr ${vptr}, align ${alignOf(valType)}`,
                                );
                            }
                        }
                        if (targetType !== PrimitiveType.VOID) {
                            const coerced = emitCoerceValue(
                                val,
                                valType,
                                targetType,
                            );
                            const valPtr = emitSymPtr(cs.retValSym);
                            emit(
                                `store ${toLlvmType(targetType)} ${coerced}, ptr ${valPtr}, align ${alignOf(targetType)}`,
                            );
                        }
                    } else if (targetType !== PrimitiveType.VOID) {
                        const valPtr = emitSymPtr(cs.retValSym);
                        emit(
                            `store ${toLlvmType(targetType)} ${undefinedValOf(targetType)}, ptr ${valPtr}, align ${alignOf(targetType)}`,
                        );
                    }
                    const exitPtr = emitSymPtr(cs.exitKindSym);
                    emit(`store double 1.0, ptr ${exitPtr}, align 8`);
                    emit("ret void");
                    state.blockTerminated = true;
                    return;
                }

                if (asyncPromisePtr !== null) {
                    if (stmt.argument !== null) {
                        let val = emitExpression(stmt.argument);
                        let valType = stmt.argument.inferredType;
                        if (stmt.unwrapsReturnedPromise) {
                            const vptr = freshTemp("aw_ret");
                            emit(
                                `${vptr} = call ptr @js_promise_await(ptr ${val})`,
                            );
                            valType = stmt.inferredType;
                            if (valType !== PrimitiveType.VOID) {
                                val = freshTemp("aw_val");
                                emit(
                                    `${val} = load ${toLlvmType(valType)}, ptr ${vptr}, align ${alignOf(valType)}`,
                                );
                            }
                        }
                        if (
                            asyncInnerReturnType &&
                            asyncInnerReturnType !== PrimitiveType.VOID
                        ) {
                            const coerced = emitCoerceValue(
                                val,
                                valType,
                                asyncInnerReturnType,
                            );
                            const pslot = freshTemp("apslot");
                            emit(
                                `${pslot} = call ptr @js_promise_fulfill_slot(ptr ${asyncPromisePtr})`,
                            );
                            emit(
                                `store ${toLlvmType(asyncInnerReturnType)} ${coerced}, ptr ${pslot}, align ${alignOf(asyncInnerReturnType)}`,
                            );
                        }
                    } else if (
                        asyncInnerReturnType &&
                        asyncInnerReturnType !== PrimitiveType.VOID
                    ) {
                        const pslot = freshTemp("apslot");
                        emit(
                            `${pslot} = call ptr @js_promise_fulfill_slot(ptr ${asyncPromisePtr})`,
                        );
                        emit(
                            `store ${toLlvmType(asyncInnerReturnType)} ${undefinedValOf(asyncInnerReturnType)}, ptr ${pslot}, align ${alignOf(asyncInnerReturnType)}`,
                        );
                    }
                    emit(
                        `call void @js_promise_notify_fulfilled(ptr ${asyncPromisePtr})`,
                    );
                    emit("ret void");
                    state.blockTerminated = true;
                    return;
                }

                if (isInt64Fn && stmt.argument !== null) {
                    const val64 = tryEmitExprAsI64(stmt.argument, true);
                    emit(`ret i64 ${val64}`);
                    state.blockTerminated = true;
                    return;
                }

                if (stmt.argument !== null) {
                    const rawVal = emitExpression(stmt.argument);
                    if (returnType === PrimitiveType.VOID) {
                        emit("ret void");
                    } else {
                        const val = emitCoerceValue(
                            rawVal,
                            stmt.argument.inferredType,
                            returnType,
                        );
                        const llvmType = toLlvmType(returnType);
                        emit(`ret ${llvmType} ${val}`);
                    }
                } else if (returnType === PrimitiveType.VOID) {
                    emit("ret void");
                } else if (isInt64Fn) {
                    emit("ret i64 0");
                } else {
                    emit(
                        `ret ${toLlvmType(returnType)} ${undefinedValOf(returnType)}`,
                    );
                }
                state.blockTerminated = true;
                return;
            }

            case "IfStmt": {
                const cond = emitExpression(stmt.test);
                const thenLabel = freshLabel("if_then");
                const endLabel = freshLabel("if_end");

                if (stmt.alternate === null) {
                    emit(
                        `br i1 ${cond}, label %${thenLabel}, label %${endLabel}`,
                    );
                    emitLabel(thenLabel);
                    emitStatement(stmt.consequent);
                    if (!state.blockTerminated) emit(`br label %${endLabel}`);
                    emitLabel(endLabel);
                } else {
                    const elseLabel = freshLabel("if_else");
                    emit(
                        `br i1 ${cond}, label %${thenLabel}, label %${elseLabel}`,
                    );

                    emitLabel(thenLabel);
                    emitStatement(stmt.consequent);
                    const thenTerminated = state.blockTerminated;
                    if (!thenTerminated) emit(`br label %${endLabel}`);

                    emitLabel(elseLabel);
                    emitStatement(stmt.alternate);
                    const elseTerminated = state.blockTerminated;
                    if (!elseTerminated) emit(`br label %${endLabel}`);

                    if (!thenTerminated || !elseTerminated) {
                        emitLabel(endLabel);
                    } else {
                        state.blockTerminated = true;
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

                const loopLabels = state.pendingLabels;
                state.pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: condLabel,
                    });
                }
                breakTargets.push(endLabel);
                continueTargets.push(condLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!state.blockTerminated) emit(`br label %${condLabel}`);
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

                const loopLabels = state.pendingLabels;
                state.pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: condLabel,
                    });
                }
                breakTargets.push(endLabel);
                continueTargets.push(condLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!state.blockTerminated) emit(`br label %${condLabel}`);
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
                    emitAlloca(
                        `${sym.uniqueName}_cellslot`,
                        PrimitiveType.STRING,
                    );
                } else {
                    emitAlloca(sym.uniqueName, elemType);
                }

                const idxPtr = emitAlloca(
                    freshName("forof_idx"),
                    PrimitiveType.STRING,
                );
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
                emit(
                    `br i1 ${hasMore}, label %${bodyLabel}, label %${endLabel}`,
                );

                const loopLabels = state.pendingLabels;
                state.pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: nextLabel,
                    });
                }
                breakTargets.push(endLabel);
                continueTargets.push(nextLabel);
                emitLabel(bodyLabel);
                const dataPtr = emitLoadArrayData(arrVal);
                const elemPtr = emitUncheckedElemPtr(dataPtr, curIdx, elemType);
                const elemVal = freshTemp("feval");
                emit(
                    `${elemVal} = load ${elemLlvm}, ptr ${elemPtr}, align ${elemAlign}, !tbaa !4`,
                );

                if (sym.isCaptured) {
                    const cell = emitInlineAlloc(sizeOf(elemType));
                    emit(
                        `store ptr ${cell}, ptr %${sym.uniqueName}_cellslot, align 8`,
                    );
                    emit(
                        `store ${elemLlvm} ${elemVal}, ptr ${cell}, align ${elemAlign}`,
                    );
                } else {
                    emit(
                        `store ${elemLlvm} ${elemVal}, ptr %${sym.uniqueName}, align ${elemAlign}`,
                    );
                }

                emitStatement(stmt.body);
                if (!state.blockTerminated) emit(`br label %${nextLabel}`);
                breakTargets.pop();
                continueTargets.pop();
                for (const lbl of loopLabels) {
                    labelTargets.delete(lbl);
                }

                emitLabel(nextLabel);
                const curIdx2 = freshTemp("fi2");
                const nextIdx = freshTemp("fnext");
                emit(`${curIdx2} = load i64, ptr ${idxPtr}, align 8`);
                emit(`${nextIdx} = add nuw nsw i64 ${curIdx2}, 1`);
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
                        const pred =
                            op === "<"
                                ? "slt"
                                : op === "<="
                                  ? "sle"
                                  : op === ">"
                                    ? "sgt"
                                    : "sge";
                        emit(`${cond} = icmp ${pred} i64 ${cur}, ${boundI64}`);
                    } else {
                        const curD = freshTemp("fid");
                        const boundD = emitExpression(bound);
                        const pred =
                            op === "<"
                                ? "olt"
                                : op === "<="
                                  ? "ole"
                                  : op === ">"
                                    ? "ogt"
                                    : "oge";
                        emit(`${curD} = sitofp i64 ${cur} to double`);
                        emit(
                            `${cond} = fcmp ${pred} double ${curD}, ${boundD}`,
                        );
                    }
                    emit(
                        `br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`,
                    );

                    const loopLabels = state.pendingLabels;
                    state.pendingLabels = [];
                    for (const lbl of loopLabels) {
                        labelTargets.set(lbl, {
                            breakLabel: endLabel,
                            continueLabel: updateLabel,
                        });
                    }
                    breakTargets.push(endLabel);
                    continueTargets.push(updateLabel);
                    emitLabel(bodyLabel);
                    emitStatement(stmt.body);
                    if (!state.blockTerminated)
                        emit(`br label %${updateLabel}`);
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
                    if (
                        stmt.init.type === "VarDecl" ||
                        stmt.init.type === "DestructureDecl"
                    ) {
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
                    emit(
                        `br i1 ${cond}, label %${bodyLabel}, label %${endLabel}`,
                    );
                } else {
                    emit(`br label %${bodyLabel}`);
                }

                const loopLabels = state.pendingLabels;
                state.pendingLabels = [];
                for (const lbl of loopLabels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: updateLabel,
                    });
                }
                breakTargets.push(endLabel);
                continueTargets.push(updateLabel);
                emitLabel(bodyLabel);
                emitStatement(stmt.body);
                if (!state.blockTerminated) emit(`br label %${updateLabel}`);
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
                const switchLabels = state.pendingLabels;
                state.pendingLabels = [];
                const disc = emitExpression(stmt.discriminant);
                const discType = stmt.discriminant.inferredType;
                const endLabel = freshLabel("switch_end");

                if (stmt.cases.length === 0) {
                    emit(`br label %${endLabel}`);
                    emitLabel(endLabel);
                    return;
                }

                const bodyLabels = stmt.cases.map(() =>
                    freshLabel("switch_case"),
                );
                let defaultIdx = -1;
                const testIndices = [];

                for (let i = 0; i < stmt.cases.length; i++) {
                    if (stmt.cases[i].test === null) defaultIdx = i;
                    else testIndices.push(i);
                }

                const fallbackLabel =
                    defaultIdx !== -1 ? bodyLabels[defaultIdx] : endLabel;

                if (testIndices.length === 0) {
                    emit(`br label %${fallbackLabel}`);
                } else {
                    const checkLabels = testIndices.map(() =>
                        freshLabel("switch_check"),
                    );
                    emit(`br label %${checkLabels[0]}`);

                    for (let t = 0; t < testIndices.length; t++) {
                        const caseIdx = testIndices[t];
                        const nextLabel =
                            t + 1 < testIndices.length
                                ? checkLabels[t + 1]
                                : fallbackLabel;

                        emitLabel(checkLabels[t]);
                        const caseVal = emitExpression(
                            stmt.cases[caseIdx].test,
                        );
                        const cmpTmp = freshTemp();
                        if (discType === PrimitiveType.NUMBER) {
                            emit(
                                `${cmpTmp} = fcmp oeq double ${disc}, ${caseVal}`,
                            );
                        } else if (discType === PrimitiveType.BOOLEAN) {
                            emit(`${cmpTmp} = icmp eq i1 ${disc}, ${caseVal}`);
                        } else if (discType === PrimitiveType.STRING) {
                            emit(
                                `${cmpTmp} = call i1 @js_string_eq(ptr ${disc}, ptr ${caseVal})`,
                            );
                        }
                        emit(
                            `br i1 ${cmpTmp}, label %${bodyLabels[caseIdx]}, label %${nextLabel}`,
                        );
                    }
                }

                for (const lbl of switchLabels) {
                    labelTargets.set(lbl, {
                        breakLabel: endLabel,
                        continueLabel: null,
                    });
                }
                breakTargets.push(endLabel);
                for (let i = 0; i < stmt.cases.length; i++) {
                    emitLabel(bodyLabels[i]);
                    for (const innerStmt of stmt.cases[i].consequent) {
                        if (state.blockTerminated) break;
                        emitStatement(innerStmt);
                    }
                    if (!state.blockTerminated) {
                        const fallthrough =
                            i + 1 < stmt.cases.length
                                ? bodyLabels[i + 1]
                                : endLabel;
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
                if (stmt.tryJump) {
                    const { state: ts, code } = stmt.tryJump;
                    const exitPtr = emitSymPtr(ts.exitKindSym);
                    emit(`store double ${code}.0, ptr ${exitPtr}, align 8`);
                    emit("ret void");
                    state.blockTerminated = true;
                    return;
                }
                const target =
                    stmt.label != null
                        ? labelTargets.get(stmt.label).breakLabel
                        : breakTargets[breakTargets.length - 1];
                emit(`br label %${target}`);
                state.blockTerminated = true;
                return;
            }

            case "ContinueStmt": {
                if (stmt.tryJump) {
                    const { state: ts, code } = stmt.tryJump;
                    const exitPtr = emitSymPtr(ts.exitKindSym);
                    emit(`store double ${code}.0, ptr ${exitPtr}, align 8`);
                    emit("ret void");
                    state.blockTerminated = true;
                    return;
                }
                const target =
                    stmt.label != null
                        ? labelTargets.get(stmt.label).continueLabel
                        : continueTargets[continueTargets.length - 1];
                emit(`br label %${target}`);
                state.blockTerminated = true;
                return;
            }

            default:
                throw new Error(
                    `Unsupported statement in codegen: ${stmt.type}`,
                );
        }
    }

    return emitStatement;
}
