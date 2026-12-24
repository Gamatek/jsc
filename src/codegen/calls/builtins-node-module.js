import { formatDouble, toLlvmType } from "../layout.js";

export const NODE_MODULE_UNHANDLED = Symbol("node_module_unhandled");

function emitNullableStr(fn, rawPtr, optType) {
    const { emit, freshTemp } = fn;
    const optLlvm = toLlvmType(optType);
    const has = freshTemp("mod_has");
    const tag = freshTemp("mod_tag");
    const s1 = freshTemp("mod_n1");
    const s2 = freshTemp("mod_n2");
    emit(`${has} = icmp ne ptr ${rawPtr}, null`);
    emit(`${tag} = select i1 ${has}, i8 1, i8 2`);
    emit(`${s1} = insertvalue ${optLlvm} zeroinitializer, i8 ${tag}, 0`);
    emit(`${s2} = insertvalue ${optLlvm} ${s1}, ptr ${rawPtr}, 1`);
    return s2;
}

export function emitBuiltinNodeModule(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "module") return NODE_MODULE_UNHANDLED;
    const { emit, freshTemp, internString, emitExpression } = fn;

    if (b.kind === "numConst") {
        return formatDouble(b.meta.value);
    }

    if (b.kind === "const") {
        const tmp = freshTemp("modc");
        if (b.name === "builtinModules") {
            emit(`${tmp} = call ptr @js_module_builtin_modules()`);
            return tmp;
        }
        if (b.name === "globalPaths") {
            emit(`${tmp} = call ptr @js_module_global_paths()`);
            return tmp;
        }
        return NODE_MODULE_UNHANDLED;
    }

    switch (b.name) {
        case "isBuiltin": {
            const s = emitExpression(expr.args[0]);
            const tmp = freshTemp("modbi");
            emit(`${tmp} = call i1 @js_module_is_builtin(ptr ${s})`);
            return tmp;
        }
        case "findPackageJSON": {
            const spec = emitExpression(expr.args[0]);
            const base =
                expr.args.length === 2
                    ? emitExpression(expr.args[1])
                    : internString("");
            const raw = freshTemp("modpkg");
            emit(
                `${raw} = call ptr @js_module_find_package_json(ptr ${spec}, ptr ${base})`,
            );
            return emitNullableStr(fn, raw, expr.inferredType);
        }
        case "getCompileCacheDir": {
            const raw = freshTemp("modccd");
            emit(`${raw} = call ptr @js_module_get_compile_cache_dir()`);
            return emitNullableStr(fn, raw, expr.inferredType);
        }
        case "flushCompileCache":
        case "syncBuiltinESMExports":
            emit("call void @js_module_noop()");
            return null;
        default:
            return NODE_MODULE_UNHANDLED;
    }
}
