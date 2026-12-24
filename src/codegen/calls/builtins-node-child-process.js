import { PrimitiveType } from "../../analyzer/types.js";
import { getObjectLayout, toLlvmType } from "../layout.js";

export const NODE_CHILD_PROCESS_UNHANDLED = Symbol(
    "node_child_process_unhandled",
);

function emitExtractOptions(fn, optNode, defaultShell) {
    const { emit, freshTemp, internString, emitExpression } = fn;
    let cwd = internString("");
    let input = "null";
    let useShell = defaultShell ? "1" : "0";
    let timeout = "0.0";
    let encoding = internString("utf8");

    if (!optNode) {
        return { cwd, input, useShell, timeout, encoding };
    }

    const optPtr = emitExpression(optNode);
    const ot = optNode.inferredType;
    if (!ot || ot.kind !== "Object") {
        return { cwd, input, useShell, timeout, encoding };
    }
    const layout = getObjectLayout(ot);

    if (layout.fieldMap.has("cwd")) {
        const info = layout.fieldMap.get("cwd");
        const fp = freshTemp("cp_cwdp");
        const fv = freshTemp("cp_cwd");
        emit(
            `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
        );
        emit(`${fv} = load ptr, ptr ${fp}, align 8`);
        cwd = fv;
    }
    if (layout.fieldMap.has("encoding")) {
        const info = layout.fieldMap.get("encoding");
        const fp = freshTemp("cp_encp");
        const fv = freshTemp("cp_enc");
        emit(
            `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
        );
        emit(`${fv} = load ptr, ptr ${fp}, align 8`);
        encoding = fv;
    }
    if (layout.fieldMap.has("timeout")) {
        const info = layout.fieldMap.get("timeout");
        const fp = freshTemp("cp_top");
        const fv = freshTemp("cp_to");
        emit(
            `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
        );
        emit(`${fv} = load double, ptr ${fp}, align 8`);
        timeout = fv;
    }
    if (layout.fieldMap.has("input")) {
        const info = layout.fieldMap.get("input");
        const fp = freshTemp("cp_inp");
        const fv = freshTemp("cp_in");
        emit(
            `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
        );
        emit(`${fv} = load ptr, ptr ${fp}, align 8`);
        if (info.type === PrimitiveType.BUFFER) {
            input = fv;
        } else {
            const b = freshTemp("cp_inb");
            emit(`${b} = call ptr @js_buffer_from_utf8(ptr ${fv})`);
            input = b;
        }
    }
    if (layout.fieldMap.has("shell")) {
        const info = layout.fieldMap.get("shell");
        const fp = freshTemp("cp_shp");
        emit(
            `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
        );
        if (info.type === PrimitiveType.BOOLEAN) {
            const bv = freshTemp("cp_shb");
            const i8v = freshTemp("cp_sh8");
            emit(`${bv} = load i1, ptr ${fp}, align 1`);
            emit(`${i8v} = zext i1 ${bv} to i8`);
            useShell = i8v;
        } else {
            useShell = "1";
        }
    }

    return { cwd, input, useShell, timeout, encoding };
}

function emitNullablePtr(fn, rawPtr, optType) {
    const { emit, freshTemp } = fn;
    const optLlvm = toLlvmType(optType);
    const has = freshTemp("cp_has");
    const tag = freshTemp("cp_tag");
    const s1 = freshTemp("cp_n1");
    const s2 = freshTemp("cp_n2");
    emit(`${has} = icmp ne ptr ${rawPtr}, null`);
    emit(`${tag} = zext i1 ${has} to i8`);
    emit(`${s1} = insertvalue ${optLlvm} zeroinitializer, i8 ${tag}, 0`);
    emit(`${s2} = insertvalue ${optLlvm} ${s1}, ptr ${rawPtr}, 1`);
    return s2;
}

export function emitBuiltinNodeChildProcess(
    fn,
    expr,
    { emitCallbackTarget } = {},
) {
    const b = expr.builtin;
    if (!b || b.mod !== "child_process") return NODE_CHILD_PROCESS_UNHANDLED;
    const {
        emit,
        freshTemp,
        internString,
        emitInlineAlloc,
        emitExpression,
        ensureCpExecTrampoline,
    } = fn;
    const meta = b.meta ?? {};

    if (b.kind === "prop") {
        const recv = emitExpression(expr.object);
        const tmp = freshTemp("cpp");
        switch (b.name) {
            case "cp.pid":
                emit(`${tmp} = call double @js_cp_pid(ptr ${recv})`);
                return tmp;
            case "cp.exitCode":
                emit(`${tmp} = call double @js_cp_exit_code(ptr ${recv})`);
                return tmp;
            case "cp.killed":
                emit(`${tmp} = call i1 @js_cp_killed(ptr ${recv})`);
                return tmp;
            case "cp.stdout":
                emit(`${tmp} = call ptr @js_cp_stdout(ptr ${recv})`);
                return tmp;
            case "cp.stderr":
                emit(`${tmp} = call ptr @js_cp_stderr(ptr ${recv})`);
                return tmp;
            default:
                return NODE_CHILD_PROCESS_UNHANDLED;
        }
    }

    if (b.kind === "method") {
        const recv = emitExpression(expr.callee.object);
        if (b.name === "cp.kill") {
            const sig =
                expr.args.length === 1
                    ? emitExpression(expr.args[0])
                    : internString("SIGTERM");
            const tmp = freshTemp("cpk");
            emit(`${tmp} = call i1 @js_cp_kill(ptr ${recv}, ptr ${sig})`);
            return tmp;
        }
        if (b.name === "cp.on" || b.name === "stream.on") {
            const ev = emitExpression(expr.args[0]);
            const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);
            const once = meta.once ? 1 : 0;
            let eePtr = recv;
            if (b.name === "cp.on") {
                eePtr = freshTemp("cpee");
                emit(`${eePtr} = call ptr @js_cp_ee(ptr ${recv})`);
            }
            emit(
                `call void @js_ee_add(ptr ${eePtr}, ptr ${ev}, ptr ${fnTarget}, ptr ${envPtr}, i8 ${once}, i8 0)`,
            );
            return recv;
        }
        return NODE_CHILD_PROCESS_UNHANDLED;
    }

    switch (b.name) {
        case "execSync":
        case "execFileSync": {
            const cmd = emitExpression(expr.args[0]);
            const argsArr =
                meta.argsArgIdx >= 0
                    ? emitExpression(expr.args[meta.argsArgIdx])
                    : "null";
            const optNode =
                meta.optArgIdx >= 0 ? expr.args[meta.optArgIdx] : null;
            const { cwd, input, useShell, timeout, encoding } =
                emitExtractOptions(fn, optNode, meta.useShell);
            const tmp = freshTemp("cpex");
            if (meta.returnsString) {
                emit(
                    `${tmp} = call ptr @js_cp_exec_sync_str(ptr ${cmd}, ptr ${argsArr}, ptr ${cwd}, ptr ${input}, i8 ${useShell}, double ${timeout}, ptr ${encoding})`,
                );
            } else {
                emit(
                    `${tmp} = call ptr @js_cp_exec_sync_buf(ptr ${cmd}, ptr ${argsArr}, ptr ${cwd}, ptr ${input}, i8 ${useShell}, double ${timeout})`,
                );
            }
            return tmp;
        }

        case "spawnSync": {
            const cmd = emitExpression(expr.args[0]);
            const argsArr =
                meta.argsArgIdx >= 0
                    ? emitExpression(expr.args[meta.argsArgIdx])
                    : "null";
            const optNode =
                meta.optArgIdx >= 0 ? expr.args[meta.optArgIdx] : null;
            const { cwd, input, useShell, timeout, encoding } =
                emitExtractOptions(fn, optNode, false);
            const raw = freshTemp("cpsp_raw");
            emit(
                `${raw} = call ptr @js_cp_spawn_sync(ptr ${cmd}, ptr ${argsArr}, ptr ${cwd}, ptr ${input}, i8 ${useShell}, double ${timeout})`,
            );
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);

            const storeField = (key, val, llvmType, align) => {
                const info = layout.fieldMap.get(key);
                const dp = freshTemp(`cpr_${key}`);
                emit(
                    `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ${llvmType} ${val}, ptr ${dp}, align ${align}`);
            };

            const pidV = freshTemp("cp_pid");
            emit(`${pidV} = call double @js_cp_res_pid(ptr ${raw})`);
            storeField("pid", pidV, "double", 8);

            const stV = freshTemp("cp_st");
            emit(`${stV} = call double @js_cp_res_status(ptr ${raw})`);
            storeField("status", stV, "double", 8);

            const outV = freshTemp("cp_out");
            const errV = freshTemp("cp_err");
            if (meta.returnsString) {
                emit(
                    `${outV} = call ptr @js_cp_res_stdout_str(ptr ${raw}, ptr ${encoding})`,
                );
                emit(
                    `${errV} = call ptr @js_cp_res_stderr_str(ptr ${raw}, ptr ${encoding})`,
                );
            } else {
                emit(`${outV} = call ptr @js_cp_res_stdout_buf(ptr ${raw})`);
                emit(`${errV} = call ptr @js_cp_res_stderr_buf(ptr ${raw})`);
            }
            storeField("stdout", outV, "ptr", 8);
            storeField("stderr", errV, "ptr", 8);

            const sigRaw = freshTemp("cp_sigr");
            emit(`${sigRaw} = call ptr @js_cp_res_signal(ptr ${raw})`);
            const sigOpt = emitNullablePtr(
                fn,
                sigRaw,
                layout.fieldMap.get("signal").type,
            );
            storeField(
                "signal",
                sigOpt,
                layout.fieldMap.get("signal").llvmType,
                8,
            );

            const errRaw = freshTemp("cp_errr");
            emit(`${errRaw} = call ptr @js_cp_res_error(ptr ${raw})`);
            const errOpt = emitNullablePtr(
                fn,
                errRaw,
                layout.fieldMap.get("error").type,
            );
            storeField(
                "error",
                errOpt,
                layout.fieldMap.get("error").llvmType,
                8,
            );

            return objPtr;
        }

        case "spawn": {
            const cmd = emitExpression(expr.args[0]);
            const argsArr =
                meta.argsArgIdx >= 0
                    ? emitExpression(expr.args[meta.argsArgIdx])
                    : "null";
            const optNode =
                meta.optArgIdx >= 0 ? expr.args[meta.optArgIdx] : null;
            const { cwd, useShell, timeout } = emitExtractOptions(
                fn,
                optNode,
                false,
            );
            const tmp = freshTemp("cpsp");
            emit(
                `${tmp} = call ptr @js_cp_spawn(ptr ${cmd}, ptr ${argsArr}, ptr ${cwd}, i8 ${useShell}, double ${timeout})`,
            );
            return tmp;
        }

        case "exec":
        case "execFile": {
            const cmd = emitExpression(expr.args[0]);
            const argsArr =
                meta.argsArgIdx >= 0
                    ? emitExpression(expr.args[meta.argsArgIdx])
                    : "null";
            const optNode =
                meta.optArgIdx >= 0 ? expr.args[meta.optArgIdx] : null;
            const { cwd, useShell, timeout, encoding } = emitExtractOptions(
                fn,
                optNode,
                meta.useShell,
            );
            let cbFn = "null";
            let cbEnv = "null";
            let cbTramp = "null";
            if (meta.cbArgIdx >= 0) {
                const target = emitCallbackTarget(expr.args[meta.cbArgIdx]);
                cbFn = target.fnTarget;
                cbEnv = target.envPtr;
                cbTramp = ensureCpExecTrampoline(meta.cbArity);
            }
            const encIsBuf = meta.returnsString ? 0 : 1;
            const tmp = freshTemp("cpexa");
            emit(
                `${tmp} = call ptr @js_cp_exec_async(ptr ${cmd}, ptr ${argsArr}, ptr ${cwd}, i8 ${useShell}, double ${timeout}, i8 ${encIsBuf}, ptr ${encoding}, ptr ${cbFn}, ptr ${cbEnv}, ptr ${cbTramp})`,
            );
            return tmp;
        }

        default:
            return NODE_CHILD_PROCESS_UNHANDLED;
    }
}
