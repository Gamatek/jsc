import { getObjectLayout } from "../layout.js";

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
    if (!expr.nodeFsMethod) return NODE_FS_UNHANDLED;
    const { emit, freshTemp, emitInlineAlloc, emitExpression } = fn;
    const m = expr.nodeFsMethod;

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
            emit(`call void @js_fs_copy_file_sync(ptr ${a}, ptr ${b}, i32 ${modeI32})`);
            return null;
        }
        case "mkdirSync": {
            const p = emitExpression(expr.args[0]);
            const rec =
                expr.args.length === 2
                    ? emitBoolOpt(emit, freshTemp, emitExpression, expr.args[1], "recursive")
                    : "0";
            emit(`call void @js_fs_mkdir_sync(ptr ${p}, i8 ${rec})`);
            return null;
        }
        case "rmSync": {
            const p = emitExpression(expr.args[0]);
            const rec =
                expr.args.length === 2
                    ? emitBoolOpt(emit, freshTemp, emitExpression, expr.args[1], "recursive")
                    : "0";
            const force =
                expr.args.length === 2
                    ? emitBoolOpt(emit, freshTemp, emitExpression, expr.args[1], "force")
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
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);

            const copyDouble = (offset, key) => {
                const info = layout.fieldMap.get(key);
                const sptr = freshTemp("st_sp");
                const sval = freshTemp("st_sv");
                const dptr = freshTemp("st_dp");
                emit(`${sptr} = getelementptr inbounds i8, ptr ${raw}, i64 ${offset}`);
                emit(`${sval} = load double, ptr ${sptr}, align 8`);
                emit(`${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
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
                emit(`${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`);
                emit(`store { ptr, ptr } ${c2}, ptr ${dptr}, align 8`);
            };
            storeFn("isFile", "js_fs_stat_is_file");
            storeFn("isDirectory", "js_fs_stat_is_dir");
            storeFn("isSymbolicLink", "js_fs_stat_is_symlink");
            return objPtr;
        }
        default:
            return NODE_FS_UNHANDLED;
    }
}
