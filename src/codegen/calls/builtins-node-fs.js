import { formatDouble, getObjectLayout } from "../layout.js";

export const NODE_FS_UNHANDLED = Symbol("node_fs_unhandled");

function extractStaticBoolOption(optNode, key) {
    if (!optNode || optNode.type !== "ObjectLiteral") return null;
    for (const prop of optNode.properties) {
        if (!prop.spread && prop.key === key) {
            return prop.value;
        }
    }
    return null;
}

function emitBoolOpt(emit, freshTemp, emitExpression, optNode, key) {
    const valNode = extractStaticBoolOption(optNode, key);
    if (!valNode) return "0";
    const cond = emitExpression(valNode);
    const tmp = freshTemp("fsopt");
    emit(`${tmp} = zext i1 ${cond} to i8`);
    return tmp;
}

export function emitBuiltinNodeFs(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "fs") return NODE_FS_UNHANDLED;
    if (b.kind === "numConst") {
        return formatDouble(b.meta.value);
    }
    const { emit, freshTemp, internString, emitInlineAlloc, emitExpression } =
        fn;
    const m = b.name;

    const toI32 = (node, tag = "fsi") => {
        const d = emitExpression(node);
        const tmp = freshTemp(tag);
        emit(`${tmp} = fptosi double ${d} to i32`);
        return tmp;
    };
    const toI64 = (node, tag = "fsl") => {
        const d = emitExpression(node);
        const tmp = freshTemp(tag);
        emit(`${tmp} = fptosi double ${d} to i64`);
        return tmp;
    };
    const emitStatsObject = (raw) => {
        const layout = getObjectLayout(expr.inferredType);
        const objPtr = emitInlineAlloc(layout.totalSize);
        const copyDouble = (offset, key) => {
            const info = layout.fieldMap.get(key);
            const sptr = freshTemp("st_sp");
            const sval = freshTemp("st_sv");
            const dptr = freshTemp("st_dp");
            emit(
                `${sptr} = getelementptr inbounds i8, ptr ${raw}, i64 ${offset}`,
            );
            emit(`${sval} = load double, ptr ${sptr}, align 8`);
            emit(
                `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
            );
            emit(`store double ${sval}, ptr ${dptr}, align 8`);
        };
        copyDouble(0, "size");
        copyDouble(8, "mtimeMs");
        copyDouble(16, "mode");
        const storeFn = (key, cFn) => {
            const info = layout.fieldMap.get(key);
            const c1 = freshTemp("st_c1");
            const c2 = freshTemp("st_c2");
            const dptr = freshTemp("st_fp");
            emit(`${c1} = insertvalue { ptr, ptr } poison, ptr @${cFn}, 0`);
            emit(`${c2} = insertvalue { ptr, ptr } ${c1}, ptr ${raw}, 1`);
            emit(
                `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
            );
            emit(`store { ptr, ptr } ${c2}, ptr ${dptr}, align 8`);
        };
        storeFn("isFile", "js_fs_stat_is_file");
        storeFn("isDirectory", "js_fs_stat_is_dir");
        storeFn("isSymbolicLink", "js_fs_stat_is_symlink");
        return objPtr;
    };

    switch (m) {
        case "existsSync": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("fsexists");
            emit(`${tmp} = call i1 @js_fs_exists_sync(ptr ${p})`);
            return tmp;
        }
        case "readFileSync": {
            const p = emitExpression(expr.args[0]);
            if (expr.args.length === 2) emitExpression(expr.args[1]);
            const tmp = freshTemp("fsread");
            emit(`${tmp} = call ptr @js_fs_read_file_sync(ptr ${p})`);
            return tmp;
        }
        case "writeFileSync":
        case "appendFileSync": {
            const p = emitExpression(expr.args[0]);
            const data = emitExpression(expr.args[1]);
            if (expr.args.length === 3) emitExpression(expr.args[2]);
            emit(
                `call void @js_fs_write_file_sync(ptr ${p}, ptr ${data}, i8 ${m === "appendFileSync" ? 1 : 0})`,
            );
            return null;
        }
        case "unlinkSync": {
            const p = emitExpression(expr.args[0]);
            emit(`call void @js_fs_unlink_sync(ptr ${p})`);
            return null;
        }
        case "rmdirSync": {
            const p = emitExpression(expr.args[0]);
            emit(`call void @js_fs_rmdir_sync(ptr ${p})`);
            return null;
        }
        case "renameSync": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            emit(`call void @js_fs_rename_sync(ptr ${a}, ptr ${b})`);
            return null;
        }
        case "copyFileSync": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            let modeI32 = "0";
            if (expr.args.length === 3) {
                const modeD = emitExpression(expr.args[2]);
                modeI32 = freshTemp("fsmode");
                emit(`${modeI32} = fptosi double ${modeD} to i32`);
            }
            emit(
                `call void @js_fs_copy_file_sync(ptr ${a}, ptr ${b}, i32 ${modeI32})`,
            );
            return null;
        }
        case "mkdirSync": {
            const p = emitExpression(expr.args[0]);
            const rec =
                expr.args.length === 2
                    ? emitBoolOpt(
                          emit,
                          freshTemp,
                          emitExpression,
                          expr.args[1],
                          "recursive",
                      )
                    : "0";
            emit(`call void @js_fs_mkdir_sync(ptr ${p}, i8 ${rec})`);
            return null;
        }
        case "rmSync": {
            const p = emitExpression(expr.args[0]);
            const rec =
                expr.args.length === 2
                    ? emitBoolOpt(
                          emit,
                          freshTemp,
                          emitExpression,
                          expr.args[1],
                          "recursive",
                      )
                    : "0";
            const force =
                expr.args.length === 2
                    ? emitBoolOpt(
                          emit,
                          freshTemp,
                          emitExpression,
                          expr.args[1],
                          "force",
                      )
                    : "0";
            emit(`call void @js_fs_rm_sync(ptr ${p}, i8 ${rec}, i8 ${force})`);
            return null;
        }
        case "readdirSync": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("fsdir");
            emit(`${tmp} = call ptr @js_fs_readdir_sync(ptr ${p})`);
            return tmp;
        }
        case "realpathSync": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("fsreal");
            emit(`${tmp} = call ptr @js_fs_realpath_sync(ptr ${p})`);
            return tmp;
        }
        case "mkdtempSync": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("fstmp");
            emit(`${tmp} = call ptr @js_fs_mkdtemp_sync(ptr ${p})`);
            return tmp;
        }
        case "accessSync": {
            const p = emitExpression(expr.args[0]);
            let modeI32 = "0";
            if (expr.args.length === 2) {
                const modeD = emitExpression(expr.args[1]);
                modeI32 = freshTemp("fsacc");
                emit(`${modeI32} = fptosi double ${modeD} to i32`);
            }
            emit(`call void @js_fs_access_sync(ptr ${p}, i32 ${modeI32})`);
            return null;
        }
        case "statSync":
        case "lstatSync": {
            const p = emitExpression(expr.args[0]);
            const raw = freshTemp("fsstat_raw");
            emit(
                `${raw} = call ptr @js_fs_stat_sync(ptr ${p}, i8 ${m === "lstatSync" ? 1 : 0})`,
            );
            return emitStatsObject(raw);
        }
        case "fstatSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const raw = freshTemp("fsfstat_raw");
            emit(`${raw} = call ptr @js_fs_fstat_sync(i32 ${fd})`);
            return emitStatsObject(raw);
        }
        case "statfsSync": {
            const p = emitExpression(expr.args[0]);
            const raw = freshTemp("fsstatfs_raw");
            emit(`${raw} = call ptr @js_fs_statfs_sync(ptr ${p})`);
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);
            const keys = [
                "type",
                "bsize",
                "blocks",
                "bfree",
                "bavail",
                "files",
                "ffree",
            ];
            for (let i = 0; i < keys.length; i++) {
                const info = layout.fieldMap.get(keys[i]);
                const sp = freshTemp("sf_sp");
                const sv = freshTemp("sf_sv");
                const dp = freshTemp("sf_dp");
                emit(
                    `${sp} = getelementptr inbounds i8, ptr ${raw}, i64 ${i * 8}`,
                );
                emit(`${sv} = load double, ptr ${sp}, align 8`);
                emit(
                    `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store double ${sv}, ptr ${dp}, align 8`);
            }
            return objPtr;
        }
        case "openSync": {
            const p = emitExpression(expr.args[0]);
            const fl =
                expr.args.length >= 2
                    ? emitExpression(expr.args[1])
                    : internString("r");
            const mode =
                expr.args.length === 3 ? toI32(expr.args[2], "fsmode") : "0";
            const tmp = freshTemp("fsopen");
            emit(
                `${tmp} = call double @js_fs_open_sync(ptr ${p}, ptr ${fl}, i32 ${mode})`,
            );
            return tmp;
        }
        case "closeSync": {
            const fd = toI32(expr.args[0], "fsfd");
            emit(`call void @js_fs_close_sync(i32 ${fd})`);
            return null;
        }
        case "writeSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const data = emitExpression(expr.args[1]);
            const tmp = freshTemp("fswr");
            emit(
                `${tmp} = call double @js_fs_write_sync(i32 ${fd}, ptr ${data})`,
            );
            return tmp;
        }
        case "fsyncSync": {
            const fd = toI32(expr.args[0], "fsfd");
            emit(`call void @js_fs_fsync_sync(i32 ${fd})`);
            return null;
        }
        case "fdatasyncSync": {
            const fd = toI32(expr.args[0], "fsfd");
            emit(`call void @js_fs_fdatasync_sync(i32 ${fd})`);
            return null;
        }
        case "ftruncateSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const len =
                expr.args.length === 2 ? toI64(expr.args[1], "fslen") : "0";
            emit(`call void @js_fs_ftruncate_sync(i32 ${fd}, i64 ${len})`);
            return null;
        }
        case "truncateSync": {
            const p = emitExpression(expr.args[0]);
            const len =
                expr.args.length === 2 ? toI64(expr.args[1], "fslen") : "0";
            emit(`call void @js_fs_truncate_sync(ptr ${p}, i64 ${len})`);
            return null;
        }
        case "chmodSync":
        case "lchmodSync": {
            const p = emitExpression(expr.args[0]);
            const mode = toI32(expr.args[1], "fsmode");
            emit(
                `call void @${m === "lchmodSync" ? "js_fs_lchmod_sync" : "js_fs_chmod_sync"}(ptr ${p}, i32 ${mode})`,
            );
            return null;
        }
        case "fchmodSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const mode = toI32(expr.args[1], "fsmode");
            emit(`call void @js_fs_fchmod_sync(i32 ${fd}, i32 ${mode})`);
            return null;
        }
        case "chownSync":
        case "lchownSync": {
            const p = emitExpression(expr.args[0]);
            const uid = toI32(expr.args[1], "fsuid");
            const gid = toI32(expr.args[2], "fsgid");
            emit(
                `call void @${m === "lchownSync" ? "js_fs_lchown_sync" : "js_fs_chown_sync"}(ptr ${p}, i32 ${uid}, i32 ${gid})`,
            );
            return null;
        }
        case "fchownSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const uid = toI32(expr.args[1], "fsuid");
            const gid = toI32(expr.args[2], "fsgid");
            emit(
                `call void @js_fs_fchown_sync(i32 ${fd}, i32 ${uid}, i32 ${gid})`,
            );
            return null;
        }
        case "utimesSync":
        case "lutimesSync": {
            const p = emitExpression(expr.args[0]);
            const at = emitExpression(expr.args[1]);
            const mt = emitExpression(expr.args[2]);
            emit(
                `call void @${m === "lutimesSync" ? "js_fs_lutimes_sync" : "js_fs_utimes_sync"}(ptr ${p}, double ${at}, double ${mt})`,
            );
            return null;
        }
        case "futimesSync": {
            const fd = toI32(expr.args[0], "fsfd");
            const at = emitExpression(expr.args[1]);
            const mt = emitExpression(expr.args[2]);
            emit(
                `call void @js_fs_futimes_sync(i32 ${fd}, double ${at}, double ${mt})`,
            );
            return null;
        }
        case "linkSync": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            emit(`call void @js_fs_link_sync(ptr ${a}, ptr ${b})`);
            return null;
        }
        case "symlinkSync": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            emit(`call void @js_fs_symlink_sync(ptr ${a}, ptr ${b})`);
            return null;
        }
        case "readlinkSync": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("fsrl");
            emit(`${tmp} = call ptr @js_fs_readlink_sync(ptr ${p})`);
            return tmp;
        }
        case "cpSync": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            const rec =
                expr.args.length === 3
                    ? emitBoolOpt(
                          emit,
                          freshTemp,
                          emitExpression,
                          expr.args[2],
                          "recursive",
                      )
                    : "0";
            emit(`call void @js_fs_cp_sync(ptr ${a}, ptr ${b}, i8 ${rec})`);
            return null;
        }
        default:
            return NODE_FS_UNHANDLED;
    }
}
