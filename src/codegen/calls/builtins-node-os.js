import { formatDouble, getObjectLayout } from "../layout.js";

export const NODE_OS_UNHANDLED = Symbol("node_os_unhandled");

const SIMPLE_STR_FNS = {
    arch: "js_os_arch",
    platform: "js_os_platform",
    type: "js_os_type",
    machine: "js_os_machine",
    release: "js_os_release",
    version: "js_os_version",
    endianness: "js_os_endianness",
    hostname: "js_os_hostname",
    homedir: "js_os_homedir",
    tmpdir: "js_os_tmpdir",
};

const SIMPLE_NUM_FNS = {
    totalmem: "js_os_totalmem",
    freemem: "js_os_freemem",
    availableParallelism: "js_os_available_parallelism",
    uptime: "js_os_uptime",
};

export function emitBuiltinNodeOs(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "os") return NODE_OS_UNHANDLED;
    if (b.kind === "numConst") {
        return formatDouble(b.meta.value);
    }
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshLabel,
        freshName,
        emitInlineAlloc,
        emitInlinePushSlot,
        emitLoadArrayLen,
        emitLoadArrayData,
        emitExpression,
    } = fn;
    if (b.kind === "const") {
        const fnName = b.name === "EOL" ? "js_os_eol" : "js_os_dev_null";
        const tmp = freshTemp("osconst");
        emit(`${tmp} = call ptr @${fnName}()`);
        return tmp;
    }
    const m = b.name;

    if (Object.hasOwn(SIMPLE_STR_FNS, m)) {
        const tmp = freshTemp("osstr");
        emit(`${tmp} = call ptr @${SIMPLE_STR_FNS[m]}()`);
        return tmp;
    }
    if (Object.hasOwn(SIMPLE_NUM_FNS, m)) {
        const tmp = freshTemp("osnum");
        emit(`${tmp} = call double @${SIMPLE_NUM_FNS[m]}()`);
        return tmp;
    }

    switch (m) {
        case "loadavg": {
            const tmp = freshTemp("osload");
            emit(`${tmp} = call ptr @js_os_loadavg()`);
            return tmp;
        }
        case "getPriority": {
            let pidI32 = "0";
            if (expr.args.length === 1) {
                const d = emitExpression(expr.args[0]);
                pidI32 = freshTemp("ospid");
                emit(`${pidI32} = fptosi double ${d} to i32`);
            }
            const tmp = freshTemp("osprio");
            emit(`${tmp} = call double @js_os_get_priority(i32 ${pidI32})`);
            return tmp;
        }
        case "setPriority": {
            let pidI32 = "0";
            let prioD;
            if (expr.args.length === 1) {
                prioD = emitExpression(expr.args[0]);
            } else {
                const pd = emitExpression(expr.args[0]);
                pidI32 = freshTemp("ospid");
                emit(`${pidI32} = fptosi double ${pd} to i32`);
                prioD = emitExpression(expr.args[1]);
            }
            const prioI32 = freshTemp("ospriov");
            emit(`${prioI32} = fptosi double ${prioD} to i32`);
            emit(
                `call void @js_os_set_priority(i32 ${pidI32}, i32 ${prioI32})`,
            );
            return null;
        }
        case "userInfo": {
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);
            const setNum = (key, cFn) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`ui_${key}`);
                const dptr = freshTemp(`uid_${key}`);
                emit(`${val} = call double @${cFn}()`);
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store double ${val}, ptr ${dptr}, align 8`);
            };
            const setStr = (key, cFn) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`ui_${key}`);
                const dptr = freshTemp(`uid_${key}`);
                emit(`${val} = call ptr @${cFn}()`);
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ptr ${val}, ptr ${dptr}, align 8`);
            };
            setNum("uid", "js_os_uid");
            setNum("gid", "js_os_gid");
            setStr("username", "js_os_username");
            setStr("homedir", "js_os_homedir");
            setStr("shell", "js_os_shell");
            return objPtr;
        }
        case "cpus": {
            const rawArr = freshTemp("cpus_raw");
            emit(`${rawArr} = call ptr @js_os_cpus()`);
            const len = emitLoadArrayLen(rawArr);
            const rawData = emitLoadArrayData(rawArr);
            const outArr = freshTemp("cpus_out");
            emit(
                `${outArr} = call ptr @js_array_new(i64 8, i64 ${Math.max(4, 1)})`,
            );

            const cpuLayout = getObjectLayout(expr.inferredType.elem);
            const timesLayout = getObjectLayout(
                expr.inferredType.elem.fields.get("times"),
            );
            const idxPtr = emitAlloca(freshName("cidx"), "string");
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

            const condL = freshLabel("cpu_cond");
            const bodyL = freshLabel("cpu_body");
            const doneL = freshLabel("cpu_done");
            emit(`br label %${condL}`);
            emitLabel(condL);
            const i = freshTemp("ci");
            const more = freshTemp("cmore");
            emit(`${i} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${i}, ${len}`);
            emit(`br i1 ${more}, label %${bodyL}, label %${doneL}`);

            emitLabel(bodyL);
            const rslot = freshTemp("crp");
            const raw = freshTemp("cr");
            emit(
                `${rslot} = getelementptr inbounds ptr, ptr ${rawData}, i64 ${i}`,
            );
            emit(`${raw} = load ptr, ptr ${rslot}, align 8`);

            const timesObj = emitInlineAlloc(timesLayout.totalSize);
            const storeNum = (base, layout, key, cFn) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`cf_${key}`);
                const dptr = freshTemp(`cfd_${key}`);
                emit(`${val} = call double @${cFn}(ptr ${raw})`);
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${base}, i64 ${info.offset}`,
                );
                emit(`store double ${val}, ptr ${dptr}, align 8`);
            };
            storeNum(timesObj, timesLayout, "user", "js_os_cpu_user");
            storeNum(timesObj, timesLayout, "nice", "js_os_cpu_nice");
            storeNum(timesObj, timesLayout, "sys", "js_os_cpu_sys");
            storeNum(timesObj, timesLayout, "idle", "js_os_cpu_idle");
            storeNum(timesObj, timesLayout, "irq", "js_os_cpu_irq");

            const cpuObj = emitInlineAlloc(cpuLayout.totalSize);
            const mInfo = cpuLayout.fieldMap.get("model");
            const mVal = freshTemp("cmod");
            const mPtr = freshTemp("cmodp");
            emit(`${mVal} = call ptr @js_os_cpu_model(ptr ${raw})`);
            emit(
                `${mPtr} = getelementptr inbounds i8, ptr ${cpuObj}, i64 ${mInfo.offset}`,
            );
            emit(`store ptr ${mVal}, ptr ${mPtr}, align 8`);
            storeNum(cpuObj, cpuLayout, "speed", "js_os_cpu_speed");
            const tInfo = cpuLayout.fieldMap.get("times");
            const tPtr = freshTemp("ctp");
            emit(
                `${tPtr} = getelementptr inbounds i8, ptr ${cpuObj}, i64 ${tInfo.offset}`,
            );
            emit(`store ptr ${timesObj}, ptr ${tPtr}, align 8`);

            const outSlot = emitInlinePushSlot(outArr, expr.inferredType.elem);
            emit(`store ptr ${cpuObj}, ptr ${outSlot}, align 8`);

            const next = freshTemp("cnext");
            emit(`${next} = add nuw nsw i64 ${i}, 1`);
            emit(`store i64 ${next}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condL}`);

            emitLabel(doneL);
            return outArr;
        }
        case "networkInterfaces": {
            const rawArr = freshTemp("ni_raw");
            emit(`${rawArr} = call ptr @js_os_net_interfaces_raw()`);
            const len = emitLoadArrayLen(rawArr);
            const rawData = emitLoadArrayData(rawArr);
            const mapPtr = freshTemp("ni_map");
            // Map key_kind 1 = string, val_size = 8 (ptr to Array)
            emit(`${mapPtr} = call ptr @js_map_new(i64 1, i64 8)`);

            const niLayout = getObjectLayout(expr.inferredType.val.elem);
            const idxPtr = emitAlloca(freshName("niidx"), "string");
            emit(`store i64 0, ptr ${idxPtr}, align 8`);

            const condL = freshLabel("ni_cond");
            const bodyL = freshLabel("ni_body");
            const initArrL = freshLabel("ni_init");
            const haveArrL = freshLabel("ni_have");
            const pushL = freshLabel("ni_push");
            const doneL = freshLabel("ni_done");
            emit(`br label %${condL}`);
            emitLabel(condL);
            const i = freshTemp("nii");
            const more = freshTemp("nimore");
            emit(`${i} = load i64, ptr ${idxPtr}, align 8`);
            emit(`${more} = icmp slt i64 ${i}, ${len}`);
            emit(`br i1 ${more}, label %${bodyL}, label %${doneL}`);

            emitLabel(bodyL);
            const rslot = freshTemp("nirp");
            const raw = freshTemp("nir");
            emit(
                `${rslot} = getelementptr inbounds ptr, ptr ${rawData}, i64 ${i}`,
            );
            emit(`${raw} = load ptr, ptr ${rslot}, align 8`);

            const name = freshTemp("niname");
            emit(`${name} = call ptr @js_os_ni_name(ptr ${raw})`);
            const keyBits = freshTemp("nikey");
            emit(`${keyBits} = ptrtoint ptr ${name} to i64`);
            const hasKey = freshTemp("nihas");
            emit(
                `${hasKey} = call i1 @js_map_has(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            const bucketPtr = emitAlloca(freshName("nibkt"), "string");
            emit(`br i1 ${hasKey}, label %${haveArrL}, label %${initArrL}`);

            emitLabel(initArrL);
            const newArr = freshTemp("niarr");
            emit(`${newArr} = call ptr @js_array_new(i64 8, i64 4)`);
            const setSlot = freshTemp("niset");
            emit(
                `${setSlot} = call ptr @js_map_set_slot(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            emit(`store ptr ${newArr}, ptr ${setSlot}, align 8`);
            emit(`store ptr ${newArr}, ptr ${bucketPtr}, align 8`);
            emit(`br label %${pushL}`);

            emitLabel(haveArrL);
            const getSlot = freshTemp("niget");
            const existingArr = freshTemp("niearr");
            emit(
                `${getSlot} = call ptr @js_map_get_slot(ptr ${mapPtr}, i64 ${keyBits})`,
            );
            emit(`${existingArr} = load ptr, ptr ${getSlot}, align 8`);
            emit(`store ptr ${existingArr}, ptr ${bucketPtr}, align 8`);
            emit(`br label %${pushL}`);

            emitLabel(pushL);
            const niObj = emitInlineAlloc(niLayout.totalSize);
            const storeStr = (key, cFn) => {
                const info = niLayout.fieldMap.get(key);
                const val = freshTemp(`nif_${key}`);
                const dptr = freshTemp(`nifd_${key}`);
                emit(`${val} = call ptr @${cFn}(ptr ${raw})`);
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${niObj}, i64 ${info.offset}`,
                );
                emit(`store ptr ${val}, ptr ${dptr}, align 8`);
            };
            storeStr("address", "js_os_ni_address");
            storeStr("netmask", "js_os_ni_netmask");
            storeStr("family", "js_os_ni_family");
            storeStr("mac", "js_os_ni_mac");
            storeStr("cidr", "js_os_ni_cidr");
            const intInfo = niLayout.fieldMap.get("internal");
            const intVal = freshTemp("niint");
            const intPtr = freshTemp("niintp");
            emit(`${intVal} = call i1 @js_os_ni_internal(ptr ${raw})`);
            emit(
                `${intPtr} = getelementptr inbounds i8, ptr ${niObj}, i64 ${intInfo.offset}`,
            );
            emit(`store i1 ${intVal}, ptr ${intPtr}, align 1`);

            const targetArr = freshTemp("nitarr");
            emit(`${targetArr} = load ptr, ptr ${bucketPtr}, align 8`);
            const outSlot = emitInlinePushSlot(
                targetArr,
                expr.inferredType.val.elem,
            );
            emit(`store ptr ${niObj}, ptr ${outSlot}, align 8`);

            const next = freshTemp("ninext");
            emit(`${next} = add nuw nsw i64 ${i}, 1`);
            emit(`store i64 ${next}, ptr ${idxPtr}, align 8`);
            emit(`br label %${condL}`);

            emitLabel(doneL);
            return mapPtr;
        }
        default:
            return NODE_OS_UNHANDLED;
    }
}
