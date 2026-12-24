import { getObjectLayout } from "../layout.js";

export const NODE_PATH_UNHANDLED = Symbol("node_path_unhandled");

export function emitBuiltinNodePath(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "path") return NODE_PATH_UNHANDLED;
    const { emit, freshTemp, internString, emitInlineAlloc, emitExpression } = fn;
    if (b.kind === "const") {
        const fnName = b.name === "sep" ? "js_path_sep" : "js_path_delimiter";
        const tmp = freshTemp("pconst");
        emit(`${tmp} = call ptr @${fnName}(i8 ${b.meta.mode})`);
        return tmp;
    }
    const m = b.name;
    const mode = b.meta?.mode ?? -1;

    switch (m) {
        case "basename": {
            const p = emitExpression(expr.args[0]);
            const suf =
                expr.args.length === 2
                    ? emitExpression(expr.args[1])
                    : internString("");
            const tmp = freshTemp("pbase");
            emit(
                `${tmp} = call ptr @js_path_basename(ptr ${p}, ptr ${suf}, i8 ${mode})`,
            );
            return tmp;
        }
        case "dirname": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("pdir");
            emit(`${tmp} = call ptr @js_path_dirname(ptr ${p}, i8 ${mode})`);
            return tmp;
        }
        case "extname": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("pext");
            emit(`${tmp} = call ptr @js_path_extname(ptr ${p}, i8 ${mode})`);
            return tmp;
        }
        case "normalize": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("pnorm");
            emit(`${tmp} = call ptr @js_path_normalize(ptr ${p}, i8 ${mode})`);
            return tmp;
        }
        case "toNamespacedPath": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("pns");
            emit(
                `${tmp} = call ptr @js_path_to_namespaced_path(ptr ${p}, i8 ${mode})`,
            );
            return tmp;
        }
        case "isAbsolute": {
            const p = emitExpression(expr.args[0]);
            const tmp = freshTemp("pabs");
            emit(
                `${tmp} = call i1 @js_path_is_absolute(ptr ${p}, i8 ${mode})`,
            );
            return tmp;
        }
        case "join":
        case "resolve": {
            const arr = freshTemp("pparts");
            emit(
                `${arr} = call ptr @js_array_new_sized(i64 8, i64 ${expr.args.length})`,
            );
            if (expr.args.length > 0) {
                const dataPtr = freshTemp("pdata");
                emit(`${dataPtr} = load ptr, ptr ${arr}, align 8`);
                for (let i = 0; i < expr.args.length; i++) {
                    const val = emitExpression(expr.args[i]);
                    const slot = freshTemp("pslot");
                    emit(
                        `${slot} = getelementptr inbounds ptr, ptr ${dataPtr}, i64 ${i}`,
                    );
                    emit(`store ptr ${val}, ptr ${slot}, align 8`);
                }
            }
            const tmp = freshTemp(m === "join" ? "pjoin" : "pres");
            const fnName = m === "join" ? "js_path_join" : "js_path_resolve";
            emit(`${tmp} = call ptr @${fnName}(ptr ${arr}, i8 ${mode})`);
            return tmp;
        }
        case "relative": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            const tmp = freshTemp("prel");
            emit(
                `${tmp} = call ptr @js_path_relative(ptr ${a}, ptr ${b}, i8 ${mode})`,
            );
            return tmp;
        }
        case "matchesGlob": {
            const p = emitExpression(expr.args[0]);
            const pat = emitExpression(expr.args[1]);
            const tmp = freshTemp("pglob");
            emit(
                `${tmp} = call i1 @js_path_matches_glob(ptr ${p}, ptr ${pat}, i8 ${mode})`,
            );
            return tmp;
        }
        case "parse": {
            const p = emitExpression(expr.args[0]);
            const raw = freshTemp("pparse_raw");
            emit(`${raw} = call ptr @js_path_parse(ptr ${p}, i8 ${mode})`);
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);
            const copyField = (key, getter) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`pp_${key}`);
                const dptr = freshTemp(`ppd_${key}`);
                emit(`${val} = call ptr @${getter}(ptr ${raw})`);
                emit(
                    `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ptr ${val}, ptr ${dptr}, align 8`);
            };
            copyField("root", "js_path_part_root");
            copyField("dir", "js_path_part_dir");
            copyField("base", "js_path_part_base");
            copyField("ext", "js_path_part_ext");
            copyField("name", "js_path_part_name");
            return objPtr;
        }
        case "format": {
            const objPtr = emitExpression(expr.args[0]);
            const objType = expr.args[0].inferredType;
            const layout = getObjectLayout(objType);
            const empty = internString("");
            const loadOpt = (key) => {
                if (!layout.fieldMap.has(key)) return empty;
                const info = layout.fieldMap.get(key);
                const fptr = freshTemp(`pf_${key}`);
                const fval = freshTemp(`pfv_${key}`);
                emit(
                    `${fptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`${fval} = load ptr, ptr ${fptr}, align 8`);
                return fval;
            };
            const root = loadOpt("root");
            const dir = loadOpt("dir");
            const base = loadOpt("base");
            const name = loadOpt("name");
            const ext = loadOpt("ext");
            const tmp = freshTemp("pfmt");
            emit(
                `${tmp} = call ptr @js_path_format(ptr ${root}, ptr ${dir}, ptr ${base}, ptr ${name}, ptr ${ext}, i8 ${mode})`,
            );
            return tmp;
        }
        default:
            return NODE_PATH_UNHANDLED;
    }
}
