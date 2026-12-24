export function emitBuiltinStringCall(fn, expr) {
    const { emit, freshTemp, emitExpression } = fn;

    const wrapNullablePtr = (rawPtr) => {
        const isn = freshTemp("renull");
        const tag = freshTemp("retag");
        const o1 = freshTemp("reopt1");
        const o2 = freshTemp("reopt2");
        emit(`${isn} = icmp eq ptr ${rawPtr}, null`);
        emit(`${tag} = select i1 ${isn}, i8 0, i8 1`);
        emit(`${o1} = insertvalue { i8, ptr } zeroinitializer, i8 ${tag}, 0`);
        emit(`${o2} = insertvalue { i8, ptr } ${o1}, ptr ${rawPtr}, 1`);
        return o2;
    };

    if (expr.regExpMethod) {
        const re = emitExpression(expr.regExpObject);
        const s = emitExpression(expr.args[0]);
        if (expr.regExpMethod === "test") {
            const tmp = freshTemp("retest");
            emit(`${tmp} = call i1 @js_regexp_test(ptr ${re}, ptr ${s})`);
            return tmp;
        }
        if (expr.regExpMethod === "exec") {
            const raw = freshTemp("reexec");
            emit(`${raw} = call ptr @js_regexp_exec(ptr ${re}, ptr ${s})`);
            return wrapNullablePtr(raw);
        }
    }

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
            const end =
                expr.args.length === 2 ? emitExpression(expr.args[1]) : "0.0";
            emit(
                `${tmp} = call ptr @js_string_${m}(ptr ${s}, double ${start}, i1 ${hasEnd}, double ${end})`,
            );
            return tmp;
        }
        if (m === "repeat") {
            const count = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call ptr @js_string_repeat(ptr ${s}, double ${count})`,
            );
            return tmp;
        }
        if (m === "charAt") {
            const idx =
                expr.args.length === 1 ? emitExpression(expr.args[0]) : "0.0";
            emit(`${tmp} = call ptr @js_string_at(ptr ${s}, double ${idx})`);
            return tmp;
        }
        if (m === "charCodeAt") {
            const idx = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call double @js_string_char_code_at(ptr ${s}, double ${idx})`,
            );
            return tmp;
        }
        if (m === "indexOf") {
            const needle = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call double @js_string_index_of(ptr ${s}, ptr ${needle})`,
            );
            return tmp;
        }
        if (m === "includes") {
            const needle = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call i1 @js_string_includes(ptr ${s}, ptr ${needle})`,
            );
            return tmp;
        }
        if (m === "startsWith") {
            const prefix = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call i1 @js_string_starts_with(ptr ${s}, ptr ${prefix})`,
            );
            return tmp;
        }
        if (m === "endsWith") {
            const suffix = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call i1 @js_string_ends_with(ptr ${s}, ptr ${suffix})`,
            );
            return tmp;
        }
        if (m === "split") {
            const sep = emitExpression(expr.args[0]);
            if (expr.stringRegexArg) {
                emit(
                    `${tmp} = call ptr @js_string_split_regex(ptr ${s}, ptr ${sep})`,
                );
            } else {
                emit(
                    `${tmp} = call ptr @js_string_split(ptr ${s}, ptr ${sep})`,
                );
            }
            return tmp;
        }
        if (m === "search") {
            const re = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call double @js_string_search_regex(ptr ${s}, ptr ${re})`,
            );
            return tmp;
        }
        if (m === "match") {
            const re = emitExpression(expr.args[0]);
            emit(
                `${tmp} = call ptr @js_string_match_regex(ptr ${s}, ptr ${re})`,
            );
            return wrapNullablePtr(tmp);
        }
        if (m === "replace" || m === "replaceAll") {
            const search = emitExpression(expr.args[0]);
            const rep = emitExpression(expr.args[1]);
            const allFlag = m === "replaceAll" ? "true" : "false";
            if (expr.stringRegexArg) {
                emit(
                    `${tmp} = call ptr @js_string_replace_regex(ptr ${s}, ptr ${search}, ptr ${rep}, i1 ${allFlag})`,
                );
            } else {
                emit(
                    `${tmp} = call ptr @js_string_replace(ptr ${s}, ptr ${search}, ptr ${rep}, i1 ${allFlag})`,
                );
            }
            return tmp;
        }
    }

    return undefined;
}
