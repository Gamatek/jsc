import { getObjectLayout, getStructLayout } from "../layout.js";

export const NODE_URL_UNHANDLED = Symbol("node_url_unhandled");

function emitBuildUrlObj(emit, freshTemp, emitInlineAlloc, raw, objType) {
    const layout = getObjectLayout(objType);
    const objPtr = emitInlineAlloc(layout.totalSize);
    const copyStr = (key, getter) => {
        if (!layout.fieldMap.has(key)) return;
        const info = layout.fieldMap.get(key);
        const val = freshTemp(`u_${key}`);
        const dptr = freshTemp(`ud_${key}`);
        emit(`${val} = call ptr @${getter}(ptr ${raw})`);
        emit(
            `${dptr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
        );
        emit(`store ptr ${val}, ptr ${dptr}, align 8`);
    };
    copyStr("href", "js_url_href");
    copyStr("protocol", "js_url_protocol");
    copyStr("origin", "js_url_origin");
    copyStr("username", "js_url_username");
    copyStr("password", "js_url_password");
    copyStr("host", "js_url_host");
    copyStr("hostname", "js_url_hostname");
    copyStr("port", "js_url_port");
    copyStr("pathname", "js_url_pathname");
    copyStr("search", "js_url_search");
    copyStr("hash", "js_url_hash");
    return objPtr;
}

function loadObjStrField(emit, freshTemp, internString, objPtr, objType, key) {
    const layout = getObjectLayout(objType);
    if (!layout.fieldMap.has(key)) return internString("");
    const info = layout.fieldMap.get(key);
    const fp = freshTemp(`uf_${key}`);
    const fv = freshTemp(`ufv_${key}`);
    emit(
        `${fp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
    );
    emit(`${fv} = load ptr, ptr ${fp}, align 8`);
    return fv;
}

export function emitBuiltinUrlNew(fn, expr, meta = {}) {
    const { emit, freshTemp, internString, emitInlineAlloc, emitExpression } =
        fn;
    const input = emitExpression(expr.args[0]);
    let base = internString("");
    if (expr.args.length === 2) {
        const bVal = emitExpression(expr.args[1]);
        base = meta.baseIsObj
            ? loadObjStrField(
                  emit,
                  freshTemp,
                  internString,
                  bVal,
                  expr.args[1].inferredType,
                  "href",
              )
            : bVal;
    }
    const raw = freshTemp("url_raw");
    emit(`${raw} = call ptr @js_url_parse(ptr ${input}, ptr ${base})`);
    return emitBuildUrlObj(
        emit,
        freshTemp,
        emitInlineAlloc,
        raw,
        expr.inferredType,
    );
}

export function emitBuiltinUspNew(fn, expr) {
    const { emit, freshTemp, internString, emitExpression } = fn;
    const init =
        expr.args.length === 1
            ? emitExpression(expr.args[0])
            : internString("");
    const raw = freshTemp("usp_raw");
    emit(`${raw} = call ptr @js_usp_new(ptr ${init})`);
    return raw;
}

function emitBuiltinUspMethod(fn, expr, m) {
    const { emit, freshTemp, emitExpression } = fn;
    const recv = emitExpression(expr.callee.object);
    switch (m) {
        case "get": {
            const k = emitExpression(expr.args[0]);
            const raw = freshTemp("usp_gv");
            const isNull = freshTemp("usp_gn");
            const tag = freshTemp("usp_gt");
            const v1 = freshTemp("usp_g1");
            const v2 = freshTemp("usp_g2");
            emit(`${raw} = call ptr @js_usp_get(ptr ${recv}, ptr ${k})`);
            emit(`${isNull} = icmp eq ptr ${raw}, null`);
            emit(`${tag} = select i1 ${isNull}, i8 0, i8 1`);
            emit(
                `${v1} = insertvalue { i8, ptr } zeroinitializer, i8 ${tag}, 0`,
            );
            emit(`${v2} = insertvalue { i8, ptr } ${v1}, ptr ${raw}, 1`);
            return v2;
        }
        case "has": {
            const k = emitExpression(expr.args[0]);
            const tmp = freshTemp("usp_has");
            emit(`${tmp} = call i1 @js_usp_has(ptr ${recv}, ptr ${k})`);
            return tmp;
        }
        case "set": {
            const k = emitExpression(expr.args[0]);
            const v = emitExpression(expr.args[1]);
            emit(`call void @js_usp_set(ptr ${recv}, ptr ${k}, ptr ${v})`);
            return null;
        }
        case "append": {
            const k = emitExpression(expr.args[0]);
            const v = emitExpression(expr.args[1]);
            emit(`call void @js_usp_append(ptr ${recv}, ptr ${k}, ptr ${v})`);
            return null;
        }
        case "delete": {
            const k = emitExpression(expr.args[0]);
            emit(`call void @js_usp_delete(ptr ${recv}, ptr ${k})`);
            return null;
        }
        case "toString": {
            const tmp = freshTemp("usp_str");
            emit(`${tmp} = call ptr @js_usp_to_string(ptr ${recv})`);
            return tmp;
        }
        default:
            return NODE_URL_UNHANDLED;
    }
}

export function emitBuiltinLegacyUrlNew(fn, expr) {
    const { emit, freshTemp, internString, emitInlineAlloc } = fn;
    const layout = getObjectLayout(expr.inferredType);
    const objPtr = emitInlineAlloc(layout.totalSize);
    const empty = internString("");
    for (const info of layout.fieldMap.values()) {
        const dp = freshTemp("lu");
        emit(
            `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
        );
        emit(`store ptr ${empty}, ptr ${dp}, align 8`);
    }
    return objPtr;
}

export function emitBuiltinUrlPatNew(fn, expr, meta = {}) {
    const { emit, freshTemp, internString, emitExpression } = fn;
    const star = internString("*");
    if (meta.initIsObj) {
        const objPtr = emitExpression(expr.args[0]);
        const objType = expr.args[0].inferredType;
        const layout = getObjectLayout(objType);
        const f = (k) => {
            if (!layout.fieldMap.has(k)) return star;
            const info = layout.fieldMap.get(k);
            const fp = freshTemp(`upf_${k}`);
            const fv = freshTemp(`upv_${k}`);
            emit(
                `${fp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
            );
            emit(`${fv} = load ptr, ptr ${fp}, align 8`);
            return fv;
        };
        const raw = freshTemp("urlpat");
        emit(
            `${raw} = call ptr @js_urlpat_new(ptr ${f("protocol")}, ptr ${f("hostname")}, ptr ${f("port")}, ptr ${f("pathname")}, ptr ${f("search")}, ptr ${f("hash")})`,
        );
        return raw;
    }
    const s = emitExpression(expr.args[0]);
    const base =
        expr.args.length === 2
            ? emitExpression(expr.args[1])
            : internString("");
    const parsed = freshTemp("up_u");
    emit(`${parsed} = call ptr @js_url_parse(ptr ${s}, ptr ${base})`);
    const pn = freshTemp("up_pn");
    const sc = freshTemp("up_sc");
    const h = freshTemp("up_h");
    const hn = freshTemp("up_hn");
    const pr = freshTemp("up_pr");
    const pt = freshTemp("up_pt");
    emit(`${pr} = call ptr @js_url_protocol(ptr ${parsed})`);
    emit(`${hn} = call ptr @js_url_hostname(ptr ${parsed})`);
    emit(`${pt} = call ptr @js_url_port(ptr ${parsed})`);
    emit(`${pn} = call ptr @js_url_pathname(ptr ${parsed})`);
    emit(`${sc} = call ptr @js_url_search(ptr ${parsed})`);
    emit(`${h} = call ptr @js_url_hash(ptr ${parsed})`);
    const raw = freshTemp("urlpat");
    emit(
        `${raw} = call ptr @js_urlpat_new(ptr ${pr}, ptr ${hn}, ptr ${pt}, ptr ${pn}, ptr ${sc}, ptr ${h})`,
    );
    return raw;
}

export function emitBuiltinNodeUrl(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "url") return NODE_URL_UNHANDLED;
    const { emit, freshTemp, internString, emitInlineAlloc, emitExpression } =
        fn;
    const meta = b.meta ?? {};

    if (b.kind === "prop" && b.name === "usp.size") {
        const rawPtr = emitExpression(expr.object);
        const tmp = freshTemp("uspsz");
        emit(`${tmp} = call double @js_usp_size(ptr ${rawPtr})`);
        return tmp;
    }
    if (b.kind === "new") {
        if (b.name === "URL") return emitBuiltinUrlNew(fn, expr, meta);
        if (b.name === "URLSearchParams") return emitBuiltinUspNew(fn, expr);
        if (b.name === "Url") return emitBuiltinLegacyUrlNew(fn, expr);
        if (b.name === "URLPattern")
            return emitBuiltinUrlPatNew(fn, expr, meta);
        return NODE_URL_UNHANDLED;
    }
    if (b.kind === "method") {
        if (b.name === "urlpat.test") {
            const recv = emitExpression(expr.callee.object);
            const inp = emitExpression(expr.args[0]);
            const base =
                expr.args.length === 2
                    ? emitExpression(expr.args[1])
                    : internString("");
            const tmp = freshTemp("up_test");
            emit(
                `${tmp} = call i1 @js_urlpat_test(ptr ${recv}, ptr ${inp}, ptr ${base})`,
            );
            return tmp;
        }
        if (b.name.startsWith("usp.")) {
            return emitBuiltinUspMethod(fn, expr, b.name.slice(4));
        }
        return NODE_URL_UNHANDLED;
    }

    const m = b.name;

    switch (m) {
        case "fileURLToPath": {
            const arg = emitExpression(expr.args[0]);
            const href = meta.urlArgIsObj
                ? loadObjStrField(
                      emit,
                      freshTemp,
                      internString,
                      arg,
                      expr.args[0].inferredType,
                      "href",
                  )
                : arg;
            const tmp = freshTemp("f2p");
            emit(`${tmp} = call ptr @js_url_file_url_to_path(ptr ${href})`);
            return tmp;
        }
        case "fileURLToPathBuffer": {
            const arg = emitExpression(expr.args[0]);
            const href = meta.urlArgIsObj
                ? loadObjStrField(
                      emit,
                      freshTemp,
                      internString,
                      arg,
                      expr.args[0].inferredType,
                      "href",
                  )
                : arg;
            const pathStr = freshTemp("f2pb_s");
            const buf = freshTemp("f2pb");
            emit(`${pathStr} = call ptr @js_url_file_url_to_path(ptr ${href})`);
            emit(`${buf} = call ptr @js_buffer_from_utf8(ptr ${pathStr})`);
            return buf;
        }
        case "pathToFileURL": {
            const p = emitExpression(expr.args[0]);
            const raw = freshTemp("p2u_raw");
            emit(`${raw} = call ptr @js_url_path_to_file_url(ptr ${p})`);
            return emitBuildUrlObj(
                emit,
                freshTemp,
                emitInlineAlloc,
                raw,
                expr.inferredType,
            );
        }
        case "parse":
        case "resolveObject": {
            const raw = freshTemp("uparse_raw");
            if (m === "resolveObject") {
                const a = emitExpression(expr.args[0]);
                const b = emitExpression(expr.args[1]);
                emit(`${raw} = call ptr @js_url_parse(ptr ${b}, ptr ${a})`);
            } else {
                const s = emitExpression(expr.args[0]);
                emit(
                    `${raw} = call ptr @js_url_parse(ptr ${s}, ptr ${internString("")})`,
                );
            }
            const objPtr = emitBuildUrlObj(
                emit,
                freshTemp,
                emitInlineAlloc,
                raw,
                expr.inferredType,
            );
            const layout = getObjectLayout(expr.inferredType);
            const pn = freshTemp("up_pn");
            const sc = freshTemp("up_sc");
            const pathVal = freshTemp("up_path");
            emit(`${pn} = call ptr @js_url_pathname(ptr ${raw})`);
            emit(`${sc} = call ptr @js_url_search(ptr ${raw})`);
            emit(
                `${pathVal} = call ptr @js_string_concat(ptr ${pn}, ptr ${sc})`,
            );
            const pInfo = layout.fieldMap.get("path");
            const pPtr = freshTemp("up_pp");
            emit(
                `${pPtr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${pInfo.offset}`,
            );
            emit(`store ptr ${pathVal}, ptr ${pPtr}, align 8`);

            const qInfo = layout.fieldMap.get("query");
            const qPtr = freshTemp("up_qp");
            emit(
                `${qPtr} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${qInfo.offset}`,
            );
            emit(`store ptr ${sc}, ptr ${qPtr}, align 8`);
            return objPtr;
        }
        case "resolve": {
            const a = emitExpression(expr.args[0]);
            const b = emitExpression(expr.args[1]);
            const tmp = freshTemp("ures");
            emit(`${tmp} = call ptr @js_url_resolve(ptr ${a}, ptr ${b})`);
            return tmp;
        }
        case "domainToASCII": {
            const d = emitExpression(expr.args[0]);
            const tmp = freshTemp("ud2a");
            emit(`${tmp} = call ptr @js_url_domain_to_ascii(ptr ${d})`);
            return tmp;
        }
        case "domainToUnicode": {
            const d = emitExpression(expr.args[0]);
            const tmp = freshTemp("ud2u");
            emit(`${tmp} = call ptr @js_url_domain_to_unicode(ptr ${d})`);
            return tmp;
        }
        case "format": {
            const o = emitExpression(expr.args[0]);
            const t = expr.args[0].inferredType;
            const f = (k) =>
                loadObjStrField(emit, freshTemp, internString, o, t, k);
            const tmp = freshTemp("ufmt");
            emit(
                `${tmp} = call ptr @js_url_format(ptr ${f("protocol")}, ptr ${f("username")}, ptr ${f("password")}, ptr ${f("host")}, ptr ${f("hostname")}, ptr ${f("port")}, ptr ${f("pathname")}, ptr ${f("search")}, ptr ${f("hash")})`,
            );
            return tmp;
        }
        case "urlToHttpOptions": {
            const o = emitExpression(expr.args[0]);
            const t = expr.args[0].inferredType;
            const f = (k) =>
                loadObjStrField(emit, freshTemp, internString, o, t, k);
            const layout = getObjectLayout(expr.inferredType);
            const objPtr = emitInlineAlloc(layout.totalSize);
            const setStr = (key, val) => {
                const info = layout.fieldMap.get(key);
                const dp = freshTemp(`ho_${key}`);
                emit(
                    `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ptr ${val}, ptr ${dp}, align 8`);
            };
            const pn = f("pathname");
            const sc = f("search");
            const fullPath = freshTemp("ho_path");
            emit(
                `${fullPath} = call ptr @js_string_concat(ptr ${pn}, ptr ${sc})`,
            );
            setStr("protocol", f("protocol"));
            setStr("hostname", f("hostname"));
            setStr("host", f("host"));
            setStr("port", f("port"));
            setStr("path", fullPath);
            setStr("pathname", pn);
            setStr("search", sc);
            setStr("hash", f("hash"));
            setStr("auth", internString(""));
            return objPtr;
        }
        default:
            return NODE_URL_UNHANDLED;
    }
}
