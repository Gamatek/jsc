export function emitBuiltinStringCall(fn, expr) {
    const { emit, freshTemp, emitExpression } = fn;

    if (expr.stringMethod) {
        const s = emitExpression(expr.stringObject);
        const m = expr.stringMethod;
        const tmp = freshTemp("str");

        if (m === "trim") {
            emit(`${tmp} = call ptr @js_string_trim(ptr ${s})`);
            return tmp;
        }
        if (m === "toUpperCase") {
            emit(`${tmp} = call ptr @js_string_to_upper(ptr ${s})`);
            return tmp;
        }
        if (m === "toLowerCase") {
            emit(`${tmp} = call ptr @js_string_to_lower(ptr ${s})`);
            return tmp;
        }
        if (m === "slice" || m === "substring") {
            const start = emitExpression(expr.args[0]);
            const hasEnd = expr.args.length === 2 ? "true" : "false";
            const end = expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            emit(`${tmp} = call ptr @js_string_${m}(ptr ${s}, double ${start}, i1 ${hasEnd}, double ${end})`);
            return tmp;
        }
        if (m === "repeat") {
            const count = emitExpression(expr.args[0]);
            emit(`${tmp} = call ptr @js_string_repeat(ptr ${s}, double ${count})`);
            return tmp;
        }
        if (m === "charAt") {
            const idx = expr.args.length === 1 ? emitExpression(expr.args[0]) : "0.0";
            emit(`${tmp} = call ptr @js_string_at(ptr ${s}, double ${idx})`);
            return tmp;
        }
        if (m === "charCodeAt") {
            const idx = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_string_char_code_at(ptr ${s}, double ${idx})`);
            return tmp;
        }
        if (m === "indexOf") {
            const needle = emitExpression(expr.args[0]);
            emit(`${tmp} = call double @js_string_index_of(ptr ${s}, ptr ${needle})`);
            return tmp;
        }
        if (m === "includes") {
            const needle = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_includes(ptr ${s}, ptr ${needle})`);
            return tmp;
        }
        if (m === "startsWith") {
            const prefix = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_starts_with(ptr ${s}, ptr ${prefix})`);
            return tmp;
        }
        if (m === "endsWith") {
            const suffix = emitExpression(expr.args[0]);
            emit(`${tmp} = call i1 @js_string_ends_with(ptr ${s}, ptr ${suffix})`);
            return tmp;
        }
        if (m === "split") {
            const sep = emitExpression(expr.args[0]);
            emit(`${tmp} = call ptr @js_string_split(ptr ${s}, ptr ${sep})`);
            return tmp;
        }
        if (m === "replace" || m === "replaceAll") {
            const search = emitExpression(expr.args[0]);
            const rep = emitExpression(expr.args[1]);
            const allFlag = m === "replaceAll" ? "true" : "false";
            emit(`${tmp} = call ptr @js_string_replace(ptr ${s}, ptr ${search}, ptr ${rep}, i1 ${allFlag})`);
            return tmp;
        }
    }


    return undefined;
}
