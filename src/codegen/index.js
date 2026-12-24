import { PrimitiveType } from "../analyzer/types.js";
import { walkAst } from "../ast-walk.js";
import {
    alignOf,
    encodeLlvmString,
    getClassLayout,
    sizeOf,
    toLlvmType,
    zeroValueOf,
} from "./layout.js";
import { selectRuntimeForIR } from "./runtime-decls.js";
import { createPromiseHelperEmitter } from "./promises.js";
import { createFunctionEmitter } from "./emitter.js";
import {
    collectConstInts,
    findInt32Symbols,
    findInt64Functions,
} from "./opt-analysis.js";

/**
 * Generates LLVM IR (.ll) and required runtime C source filenames from an analyzed AST.
 * @param {{ ast: object, functions: Map<string, object> }} analyzed
 * @param {{ fastInt?: boolean }} [options]
 * @returns {{ ir: string, runtimeFiles: string[] }}
 */
export function generateLLVMWithMeta(analyzed, options = {}) {
    const {
        ast,
        classes = new Map(),
        classMethods = [],
        lambdas = [],
        hoistedGlobalVars = [],
    } = analyzed;

    const stringPool = new Map();
    const stringDecls = [];
    const globalDecls = [];
    const functionDefs = [];
    const helperDefs = [];
    let nextStrId = 0;

    function internString(value) {
        if (stringPool.has(value)) return stringPool.get(value);
        const name = `@.str.${nextStrId++}`;
        const { length, literal } = encodeLlvmString(value);
        stringDecls.push(
            `${name} = private unnamed_addr constant [${length} x i8] ${literal}, align 1`,
        );
        stringPool.set(value, name);
        return name;
    }

    const sortTrampolines = new Map();
    function ensureSortTrampoline(llvmType, align) {
        const key = `${llvmType}_${align}`;
        if (sortTrampolines.has(key)) return sortTrampolines.get(key);
        const safeKey = key.replace(/[^a-zA-Z0-9_]/g, "_");
        const fnName = `js_sort_tramp_${safeKey}`;
        helperDefs.push(
            [
                `define internal double @${fnName}(ptr %senv, ptr %a, ptr %b) {`,
                "entry:",
                "    %fn_slot = getelementptr inbounds ptr, ptr %senv, i64 0",
                "    %fn = load ptr, ptr %fn_slot, align 8",
                "    %env_slot = getelementptr inbounds ptr, ptr %senv, i64 1",
                "    %env = load ptr, ptr %env_slot, align 8",
                `    %va = load ${llvmType}, ptr %a, align ${align}`,
                `    %vb = load ${llvmType}, ptr %b, align ${align}`,
                `    %res = call double %fn(ptr %env, ${llvmType} %va, ${llvmType} %vb)`,
                "    ret double %res",
                "}",
            ].join("\n"),
        );
        const ref = `@${fnName}`;
        sortTrampolines.set(key, ref);
        return ref;
    }

    const eventInvokeTrampolines = new Map();
    function ensureEventInvokeTrampoline(llvmType, align) {
        const key = `${llvmType}_${align}`;
        if (eventInvokeTrampolines.has(key)) {
            return eventInvokeTrampolines.get(key);
        }
        const safeKey = key.replace(/[^a-zA-Z0-9_]/g, "_");
        const fnName = `js_ee_inv_${safeKey}`;
        helperDefs.push(
            [
                `define internal void @${fnName}(ptr %fn_ptr, ptr %env_ptr, ptr %payload_ptr) {`,
                "entry:",
                `    %val = load ${llvmType}, ptr %payload_ptr, align ${align}`,
                `    call void %fn_ptr(ptr %env_ptr, ${llvmType} %val)`,
                "    ret void",
                "}",
            ].join("\n"),
        );
        const ref = `@${fnName}`;
        eventInvokeTrampolines.set(key, ref);
        return ref;
    }

    const cpExecTrampolines = new Map();
    function ensureCpExecTrampoline(arity) {
        if (cpExecTrampolines.has(arity)) return cpExecTrampolines.get(arity);
        const fnName = `js_cp_exec_tramp_${arity}`;
        const lines = [
            `define internal void @${fnName}(ptr %fn_ptr, ptr %env_ptr, ptr %err_ptr, ptr %out_ptr, ptr %err_out_ptr) {`,
            "entry:",
        ];
        if (arity === 0) {
            lines.push("    call void %fn_ptr(ptr %env_ptr)");
        } else {
            lines.push(
                "    %has = icmp ne ptr %err_ptr, null",
                "    %tag = zext i1 %has to i8",
                "    %e1 = insertvalue { i8, ptr } zeroinitializer, i8 %tag, 0",
                "    %e2 = insertvalue { i8, ptr } %e1, ptr %err_ptr, 1",
            );
            if (arity === 1) {
                lines.push(
                    "    call void %fn_ptr(ptr %env_ptr, { i8, ptr } %e2)",
                );
            } else if (arity === 2) {
                lines.push(
                    "    call void %fn_ptr(ptr %env_ptr, { i8, ptr } %e2, ptr %out_ptr)",
                );
            } else {
                lines.push(
                    "    call void %fn_ptr(ptr %env_ptr, { i8, ptr } %e2, ptr %out_ptr, ptr %err_out_ptr)",
                );
            }
        }
        lines.push("    ret void", "}");
        helperDefs.push(lines.join("\n"));
        const ref = `@${fnName}`;
        cpExecTrampolines.set(arity, ref);
        return ref;
    }

    const boundMethodTrampolines = new Map();
    function ensureBoundMethodTrampoline(mInfo, virtualSlot = null) {
        const cacheKey = virtualSlot
            ? `${mInfo.llvmName}__v${virtualSlot.slotIndex}`
            : mInfo.llvmName;
        if (boundMethodTrampolines.has(cacheKey)) {
            return boundMethodTrampolines.get(cacheKey);
        }
        const fnName = virtualSlot
            ? `js_bound_${mInfo.llvmName}_v${virtualSlot.slotIndex}`
            : `js_bound_${mInfo.llvmName}`;
        const retType = toLlvmType(mInfo.returnType);
        const paramSig = ["ptr %env"];
        const callArgs = ["ptr null", "ptr %env"];
        for (let i = 1; i < mInfo.paramTypes.length; i++) {
            const t = toLlvmType(mInfo.paramTypes[i]);
            paramSig.push(`${t} %p${i}`);
            callArgs.push(`${t} %p${i}`);
        }
        const isVoid = mInfo.returnType === PrimitiveType.VOID;
        const bodyLines = [
            `define internal ${retType} @${fnName}(${paramSig.join(", ")}) {`,
            "entry:",
        ];
        if (virtualSlot) {
            bodyLines.push(
                "    %vt = load ptr, ptr %env, align 8",
                `    %vslot = getelementptr inbounds i8, ptr %vt, i64 ${virtualSlot.byteOffset}`,
                "    %vfn = load ptr, ptr %vslot, align 8",
                isVoid
                    ? `    call void %vfn(${callArgs.join(", ")})`
                    : `    %res = call ${retType} %vfn(${callArgs.join(", ")})`,
            );
        } else {
            bodyLines.push(
                isVoid
                    ? `    call void @${mInfo.llvmName}(${callArgs.join(", ")})`
                    : `    %res = call ${retType} @${mInfo.llvmName}(${callArgs.join(", ")})`,
            );
        }
        bodyLines.push(
            isVoid ? "    ret void" : `    ret ${retType} %res`,
            "}",
        );
        helperDefs.push(bodyLines.join("\n"));
        const ref = `@${fnName}`;
        boundMethodTrampolines.set(cacheKey, ref);
        return ref;
    }

    const mathTrampolines = new Map();
    function ensureMathMethodTrampoline(methodName) {
        if (mathTrampolines.has(methodName))
            return mathTrampolines.get(methodName);
        const fnName = `js_math_fn_${methodName}`;
        let sig = "ptr %env, double %x";
        let callLine;
        if (methodName === "random") {
            sig = "ptr %env";
            callLine = "    %res = call double @js_math_random()";
        } else if (methodName === "pow") {
            sig = "ptr %env, double %x, double %y";
            callLine = "    %res = call double @js_pow(double %x, double %y)";
        } else {
            const target =
                methodName === "sqrt"
                    ? "@llvm.sqrt.f64"
                    : methodName === "abs"
                      ? "@llvm.fabs.f64"
                      : methodName === "floor"
                        ? "@llvm.floor.f64"
                        : methodName === "ceil"
                          ? "@llvm.ceil.f64"
                          : methodName === "trunc"
                            ? "@llvm.trunc.f64"
                            : `@js_math_${methodName}`;
            callLine = `    %res = call double ${target}(double %x)`;
        }
        helperDefs.push(
            [
                `define internal double @${fnName}(${sig}) nounwind willreturn {`,
                "entry:",
                callLine,
                "    ret double %res",
                "}",
            ].join("\n"),
        );
        const ref = `@${fnName}`;
        mathTrampolines.set(methodName, ref);
        return ref;
    }

    const constInts = collectConstInts(ast);
    const i32Symbols = findInt32Symbols(ast);
    const int64Fns = options.fastInt
        ? findInt64Functions(ast, constInts)
        : new Set();
    const promises = createPromiseHelperEmitter(helperDefs);
    const modCtx = {
        internString,
        promises,
        ensureSortTrampoline,
        ensureEventInvokeTrampoline,
        ensureCpExecTrampoline,
        ensureBoundMethodTrampoline,
        ensureMathMethodTrampoline,
        constInts,
        i32Symbols,
        int64Fns,
    };

    const hoistedInitValueOf = (sym) => {
        if (
            sym.readBeforeInit &&
            sym.type &&
            typeof sym.type === "object" &&
            sym.type.kind === "Nullable"
        ) {
            return `{ i8 2, ${toLlvmType(sym.type.inner)} ${zeroValueOf(sym.type.inner)} }`;
        }
        return zeroValueOf(sym.type);
    };

    // Mark direct top-level VarDecls (and DestructureDecls) as LLVM globals
    const emittedGlobals = new Set();
    function registerTopLevelVar(stmt) {
        const sym = stmt.symbol;
        if (emittedGlobals.has(sym.uniqueName)) return;
        emittedGlobals.add(sym.uniqueName);
        sym.isGlobal = true;
        if (i32Symbols.has(sym)) {
            globalDecls.push(
                `@${sym.uniqueName} = internal global i32 0, align 4`,
            );
        } else {
            const llvmType = toLlvmType(sym.type);
            const init = hoistedInitValueOf(sym);
            const align = alignOf(sym.type);
            globalDecls.push(
                `@${sym.uniqueName} = internal global ${llvmType} ${init}, align ${align}`,
            );
        }
    }
    for (const rawStmt of ast.body) {
        const stmt =
            rawStmt.type === "ExportDecl" && rawStmt.declaration
                ? rawStmt.declaration
                : rawStmt;
        if (stmt.type === "VarDecl") {
            registerTopLevelVar(stmt);
        } else if (stmt.type === "DestructureDecl") {
            for (const inner of stmt.statements) {
                if (inner.type === "VarDecl") registerTopLevelVar(inner);
            }
        }
    }

    for (const sym of hoistedGlobalVars) {
        if (
            emittedGlobals.has(sym.uniqueName) ||
            !sym.type ||
            sym.type === PrimitiveType.VOID
        )
            continue;
        emittedGlobals.add(sym.uniqueName);
        sym.isGlobal = true;
        if (i32Symbols.has(sym)) {
            globalDecls.push(
                `@${sym.uniqueName} = internal global i32 0, align 4`,
            );
        } else {
            const llvmType = toLlvmType(sym.type);
            const init = hoistedInitValueOf(sym);
            const align = alignOf(sym.type);
            globalDecls.push(
                `@${sym.uniqueName} = internal global ${llvmType} ${init}, align ${align}`,
            );
        }
    }

    // Declare static class fields and vtable constants as internal LLVM globals
    const staticClassInitsToEmit = [];
    for (const classInfo of classes.values()) {
        const layout = getClassLayout(classInfo);
        const superVt = classInfo.superClass
            ? `@${getClassLayout(classInfo.superClass).vtableName}`
            : "null";
        if (layout.vtableMethods.length === 0) {
            globalDecls.push(
                `@${layout.vtableName} = internal unnamed_addr constant { i64, ptr } { i64 ${classInfo.classId}, ptr ${superVt} }, align 8`,
            );
        } else {
            const slotPtrs = layout.vtableMethods.map((slot, idx) => {
                const { mInfo, baseInfo } = slot;
                const sameArity =
                    mInfo.paramTypes.length === baseInfo.paramTypes.length;
                const sameRet =
                    toLlvmType(mInfo.returnType) ===
                    toLlvmType(baseInfo.returnType);
                if (sameArity && sameRet) {
                    return `ptr @${mInfo.llvmName}`;
                }
                // Adapter thunk when subclass override has different parameter count than base
                const thunkName = `js_vthunk_${layout.vtableName}_${idx}`;
                const baseRetLlvm = toLlvmType(baseInfo.returnType);
                const sigParts = ["ptr %env", "ptr %self"];
                const fwdParts = ["ptr %env", "ptr %self"];
                for (let i = 1; i < baseInfo.paramTypes.length; i++) {
                    const pt = toLlvmType(baseInfo.paramTypes[i]);
                    sigParts.push(`${pt} %p${i}`);
                    if (i < mInfo.paramTypes.length) {
                        fwdParts.push(`${pt} %p${i}`);
                    }
                }
                const isVoid = baseInfo.returnType === PrimitiveType.VOID;
                helperDefs.push(
                    [
                        `define internal ${baseRetLlvm} @${thunkName}(${sigParts.join(", ")}) {`,
                        "entry:",
                        isVoid
                            ? `    call void @${mInfo.llvmName}(${fwdParts.join(", ")})`
                            : `    %res = call ${baseRetLlvm} @${mInfo.llvmName}(${fwdParts.join(", ")})`,
                        isVoid ? "    ret void" : `    ret ${baseRetLlvm} %res`,
                        "}",
                    ].join("\n"),
                );
                return `ptr @${thunkName}`;
            });
            const n = slotPtrs.length;
            globalDecls.push(
                `@${layout.vtableName} = internal unnamed_addr constant { i64, ptr, [${n} x ptr] } { i64 ${classInfo.classId}, ptr ${superVt}, [${n} x ptr] [ ${slotPtrs.join(", ")} ] }, align 8`,
            );
        }

        const clsFields = [];
        for (const sf of classInfo.staticFields.values()) {
            if (!sf.type || sf.type === PrimitiveType.VOID) continue;
            const llvmType = toLlvmType(sf.type);
            const zero = zeroValueOf(sf.type);
            const align = alignOf(sf.type);
            globalDecls.push(
                `@${sf.uniqueName} = internal global ${llvmType} ${zero}, align ${align}`,
            );
            if (sf.initExpr && !classInfo.isExpression) clsFields.push(sf);
        }
        if (
            !classInfo.isExpression &&
            (clsFields.length > 0 || (classInfo.staticBlocks?.length ?? 0) > 0)
        ) {
            staticClassInitsToEmit.push({
                fields: clsFields,
                blocks: classInfo.staticBlocks ?? [],
            });
        }
    }

    function emitUnpackCaptures(emitter, fnInfo, envReg = "%env") {
        for (let i = 0; i < fnInfo.captures.length; i++) {
            const capSym = fnInfo.captures[i];
            emitter.emitAlloca(
                `${capSym.uniqueName}_cellslot`,
                PrimitiveType.STRING,
            );
            const slot = emitter.freshTemp("env_slot");
            const cell = emitter.freshTemp("cap_cell");
            emitter.emit(
                `${slot} = getelementptr inbounds ptr, ptr ${envReg}, i64 ${i}`,
            );
            emitter.emit(`${cell} = load ptr, ptr ${slot}, align 8`);
            emitter.emit(
                `store ptr ${cell}, ptr %${capSym.uniqueName}_cellslot, align 8`,
            );
        }
    }

    function emitCompiledFunction(fnInfo, bodyStmts) {
        const isInt64Fn = int64Fns.has(fnInfo);
        if (isInt64Fn) {
            const params = fnInfo.paramSymbols.map((sym, i) => ({
                sym,
                argName: `param_${i}`,
                llvmType: "i64",
            }));
            const emitter = createFunctionEmitter(
                modCtx,
                fnInfo.llvmName,
                PrimitiveType.NUMBER,
                params,
                false,
                null,
                null,
                true,
            );
            for (const p of params) {
                const ptr = emitter.emitAllocaI64(p.sym.uniqueName);
                emitter.emit(`store i64 %${p.argName}, ptr ${ptr}, align 8`);
                emitter.registerI64Symbol(p.sym);
            }
            for (const bodyStmt of bodyStmts) {
                emitter.emitStatement(bodyStmt);
            }
            functionDefs.push(emitter.finish("i64"));
            return;
        }

        const params = fnInfo.paramSymbols.map((sym, i) => ({
            sym,
            argName: `param_${i}`,
            llvmType: toLlvmType(sym.type),
        }));

        if (fnInfo.isAsync) {
            const innerRet = fnInfo.innerReturnType;
            const valBytes =
                innerRet === PrimitiveType.VOID ? 0 : sizeOf(innerRet);
            const bodyFnName = `${fnInfo.llvmName}_async_body`;

            const paramOffsets = [];
            let frameOffset = 16;
            for (const p of params) {
                paramOffsets.push(frameOffset);
                frameOffset += sizeOf(p.sym.type);
            }

            const sigList = [
                "ptr %env",
                ...params.map((p) => `${p.llvmType} %${p.argName}`),
            ];
            const wrapLines = [
                `define internal ptr @${fnInfo.llvmName}(${sigList.join(", ")}) {`,
                "entry:",
                `    %aprom = call ptr @js_promise_new(i64 ${valBytes})`,
                `    %aframe = call ptr @js_alloc(i64 ${frameOffset})`,
                "    %af0 = getelementptr inbounds i8, ptr %aframe, i64 0",
                "    store ptr %env, ptr %af0, align 8",
                "    %af1 = getelementptr inbounds i8, ptr %aframe, i64 8",
                "    store ptr %aprom, ptr %af1, align 8",
            ];
            for (let i = 0; i < params.length; i++) {
                wrapLines.push(
                    `    %afp_${i} = getelementptr inbounds i8, ptr %aframe, i64 ${paramOffsets[i]}`,
                    `    store ${params[i].llvmType} %${params[i].argName}, ptr %afp_${i}, align ${alignOf(params[i].sym.type)}`,
                );
            }
            wrapLines.push(
                `    %athrew = call i1 @js_try_exec(ptr @${bodyFnName}, ptr %aframe)`,
                "    br i1 %athrew, label %async_rej, label %async_done",
                "async_rej:",
                "    %aerr = call ptr @js_get_exception()",
                "    call void @js_promise_reject(ptr %aprom, ptr %aerr)",
                "    br label %async_done",
                "async_done:",
                "    ret ptr %aprom",
                "}",
            );
            functionDefs.push(wrapLines.join("\n"));

            const bodyEmitter = createFunctionEmitter(
                modCtx,
                bodyFnName,
                PrimitiveType.VOID,
                [],
                true,
                "%aprom_out",
                innerRet,
            );
            bodyEmitter.emit(
                "%orig_env_slot = getelementptr inbounds i8, ptr %env, i64 0",
            );
            bodyEmitter.emit(
                "%orig_env = load ptr, ptr %orig_env_slot, align 8",
            );
            bodyEmitter.emit(
                "%aprom_slot = getelementptr inbounds i8, ptr %env, i64 8",
            );
            bodyEmitter.emit("%aprom_out = load ptr, ptr %aprom_slot, align 8");

            emitUnpackCaptures(bodyEmitter, fnInfo, "%orig_env");

            for (let i = 0; i < params.length; i++) {
                const p = params[i];
                const fp = bodyEmitter.freshTemp("apslot");
                const pv = bodyEmitter.freshTemp("apval");
                bodyEmitter.emit(
                    `${fp} = getelementptr inbounds i8, ptr %env, i64 ${paramOffsets[i]}`,
                );
                bodyEmitter.emit(
                    `${pv} = load ${p.llvmType}, ptr ${fp}, align ${alignOf(p.sym.type)}`,
                );
                if (p.sym.isCaptured) {
                    bodyEmitter.emitAlloca(
                        `${p.sym.uniqueName}_cellslot`,
                        PrimitiveType.STRING,
                    );
                    const cell = bodyEmitter.freshTemp("cell");
                    bodyEmitter.emit(
                        `${cell} = call ptr @js_alloc(i64 ${sizeOf(p.sym.type)})`,
                    );
                    bodyEmitter.emit(
                        `store ptr ${cell}, ptr %${p.sym.uniqueName}_cellslot, align 8`,
                    );
                    bodyEmitter.emit(
                        `store ${p.llvmType} ${pv}, ptr ${cell}, align ${alignOf(p.sym.type)}`,
                    );
                } else {
                    const ptr = bodyEmitter.emitAlloca(
                        p.sym.uniqueName,
                        p.sym.type,
                    );
                    bodyEmitter.emit(
                        `store ${p.llvmType} ${pv}, ptr ${ptr}, align ${alignOf(p.sym.type)}`,
                    );
                }
            }

            bodyEmitter.emitHoistedNestedFns(bodyStmts);
            for (const bodyStmt of bodyStmts) {
                bodyEmitter.emitStatement(bodyStmt);
            }
            functionDefs.push(bodyEmitter.finish("void"));
            return;
        }

        const emitter = createFunctionEmitter(
            modCtx,
            fnInfo.llvmName,
            fnInfo.returnType,
            params,
            true,
        );

        emitUnpackCaptures(emitter, fnInfo);

        for (const p of params) {
            if (p.sym.isCaptured) {
                emitter.emitAlloca(
                    `${p.sym.uniqueName}_cellslot`,
                    PrimitiveType.STRING,
                );
                const cell = emitter.freshTemp("cell");
                emitter.emit(
                    `${cell} = call ptr @js_alloc(i64 ${sizeOf(p.sym.type)})`,
                );
                emitter.emit(
                    `store ptr ${cell}, ptr %${p.sym.uniqueName}_cellslot, align 8`,
                );
                emitter.emit(
                    `store ${p.llvmType} %${p.argName}, ptr ${cell}, align ${alignOf(p.sym.type)}`,
                );
            } else {
                const ptr = emitter.emitAlloca(p.sym.uniqueName, p.sym.type);
                emitter.emit(
                    `store ${p.llvmType} %${p.argName}, ptr ${ptr}, align ${alignOf(p.sym.type)}`,
                );
            }
        }

        if (fnInfo.implicitSuperCall) {
            const supCtor = fnInfo.implicitSuperCall.constructorInfo;
            emitter.emit(
                `call void @${supCtor.llvmName}(ptr null, ptr %param_0)`,
            );
        }

        emitter.emitHoistedNestedFns(bodyStmts);
        for (const hsym of fnInfo.hoistedVars ?? []) {
            if (hsym.isGlobal || !hsym.type || hsym.type === PrimitiveType.VOID)
                continue;
            if (hsym.isCaptured) {
                emitter.emitAlloca(
                    `${hsym.uniqueName}_cellslot`,
                    PrimitiveType.STRING,
                );
                emitter.emit(
                    `%hcell_${hsym.uniqueName} = call ptr @js_alloc(i64 ${sizeOf(hsym.type)})`,
                );
                emitter.emit(
                    `store ptr %hcell_${hsym.uniqueName}, ptr %${hsym.uniqueName}_cellslot, align 8`,
                );
            } else {
                const ptr = emitter.emitAlloca(hsym.uniqueName, hsym.type);
                emitter.emit(
                    `store ${toLlvmType(hsym.type)} ${hoistedInitValueOf(hsym)}, ptr ${ptr}, align ${alignOf(hsym.type)}`,
                );
            }
        }
        for (const bodyStmt of bodyStmts) {
            emitter.emitStatement(bodyStmt);
        }

        functionDefs.push(emitter.finish());
    }

    for (const rawStmt of ast.body) {
        const stmt =
            rawStmt.type === "ExportDecl" && rawStmt.declaration
                ? rawStmt.declaration
                : rawStmt;
        if (stmt.type !== "FunctionDecl" || !stmt.name) continue;
        emitCompiledFunction(stmt.fnInfo, stmt.body.body);
    }

    for (const mInfo of classMethods) {
        emitCompiledFunction(mInfo, mInfo.node.body.body);
    }

    // Map catchParamSym initialization for lifted catch blocks
    const catchParamByFn = new Map();
    walkAst(ast, (node) => {
        if (node.type === "TryStmt" && node.catchFnInfo && node.catchParamSym) {
            catchParamByFn.set(node.catchFnInfo, node.catchParamSym);
        }
    });

    for (const lambdaInfo of lambdas) {
        const bodyStmts =
            lambdaInfo.node.type === "BlockStmt"
                ? lambdaInfo.node.body
                : lambdaInfo.node.body.body;

        const catchSym = catchParamByFn.get(lambdaInfo);
        if (catchSym) {
            const emitter = createFunctionEmitter(
                modCtx,
                lambdaInfo.llvmName,
                lambdaInfo.returnType,
                [],
                true,
            );
            emitUnpackCaptures(emitter, lambdaInfo);
            const errPtr = emitter.freshTemp("caught");
            emitter.emit(`${errPtr} = call ptr @js_get_exception()`);
            if (catchSym.isCaptured) {
                emitter.emitAlloca(
                    `${catchSym.uniqueName}_cellslot`,
                    PrimitiveType.STRING,
                );
                const cell = emitter.freshTemp("cell");
                emitter.emit(`${cell} = call ptr @js_alloc(i64 8)`);
                emitter.emit(
                    `store ptr ${cell}, ptr %${catchSym.uniqueName}_cellslot, align 8`,
                );
                emitter.emit(`store ptr ${errPtr}, ptr ${cell}, align 8`);
            } else {
                emitter.emitAlloca(catchSym.uniqueName, catchSym.type);
                emitter.emit(
                    `store ptr ${errPtr}, ptr %${catchSym.uniqueName}, align 8`,
                );
            }
            emitter.emitHoistedNestedFns(bodyStmts);
            for (const bodyStmt of bodyStmts) {
                emitter.emitStatement(bodyStmt);
            }
            functionDefs.push(emitter.finish());
        } else {
            emitCompiledFunction(lambdaInfo, bodyStmts);
        }
    }

    // Emit @main entry point
    const mainEmitter = createFunctionEmitter(
        modCtx,
        "main",
        PrimitiveType.VOID,
        [],
        false,
    );
    mainEmitter.emit("call void @js_init_console()");
    for (const entry of staticClassInitsToEmit) {
        for (const sf of entry.fields) {
            mainEmitter.emitStatement({
                type: "ExprStmt",
                expression: {
                    type: "MemberAssignExpr",
                    operator: "=",
                    isStaticField: true,
                    staticFieldInfo: sf,
                    value: sf.initExpr,
                },
            });
        }
        for (const sb of entry.blocks) {
            mainEmitter.emitStatement(sb);
        }
    }
    for (const stmt of ast.body) {
        if (stmt.type === "FunctionDecl") continue;
        mainEmitter.emitStatement(stmt);
    }
    functionDefs.push(mainEmitter.finish("i32"));
    functionDefs.push(...helperDefs);

    const fnSection = functionDefs.join("\n\n");
    const scanText =
        globalDecls.length > 0
            ? `${globalDecls.join("\n")}\n${fnSection}`
            : fnSection;
    const { decls, runtimeFiles } = selectRuntimeForIR(scanText);

    const sections = [
        "; Generated by jsc",
        "",
        "; Runtime declarations",
        ...decls,
    ];

    if (stringDecls.length > 0) {
        sections.push("", "; String constants", ...stringDecls);
    }

    if (globalDecls.length > 0) {
        sections.push("", "; Global variables", ...globalDecls);
    }

    sections.push(
        "",
        "; Functions",
        fnSection,
        "",
        "; TBAA metadata",
        '!0 = !{!"jsc TBAA"}',
        '!1 = !{!"js_array_hdr", !0, i64 0}',
        '!2 = !{!"js_array_data", !0, i64 0}',
        "!3 = !{!1, !1, i64 0}",
        "!4 = !{!2, !2, i64 0}",
        '!5 = !{!"js_array_len", !0, i64 0}',
        "!6 = !{!5, !5, i64 0}",
        '!7 = !{!"js_array_cap", !0, i64 0}',
        "!8 = !{!7, !7, i64 0}",
        "",
    );

    return { ir: sections.join("\n"), runtimeFiles };
}

/**
 * Generates LLVM IR (.ll) from an analyzed AST.
 * @param {{ ast: object, functions: Map<string, object> }} analyzed
 * @param {{ fastInt?: boolean }} [options]
 * @returns {string}
 */
export function generateLLVM(analyzed, options = {}) {
    return generateLLVMWithMeta(analyzed, options).ir;
}
