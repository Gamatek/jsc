import { PrimitiveType } from "../../analyzer/types.js";
import { formatDouble } from "../layout.js";

export const NODE_BUFFER_UNHANDLED = Symbol("node_buffer_unhandled");

function emitPartsToBuffer(fn, partsNode) {
    const { emit, freshTemp, emitLoadArrayData, emitExpression } = fn;
    if (
        !partsNode ||
        partsNode.type !== "ArrayLiteral" ||
        partsNode.elements.length === 0
    ) {
        const tmp = freshTemp("bb_empty");
        emit(`${tmp} = call ptr @js_buffer_alloc(i64 0, i32 0)`);
        return tmp;
    }
    const arr = freshTemp("bb_arr");
    emit(
        `${arr} = call ptr @js_array_new_sized(i64 8, i64 ${partsNode.elements.length})`,
    );
    const dataPtr = emitLoadArrayData(arr);
    for (let i = 0; i < partsNode.elements.length; i++) {
        const el = partsNode.elements[i];
        const raw = emitExpression(el);
        let bp = raw;
        if (el.inferredType === PrimitiveType.STRING) {
            bp = freshTemp("bb_s");
            emit(`${bp} = call ptr @js_buffer_from_utf8(ptr ${raw})`);
        } else if (
            el.inferredType?.kind === "Opaque" &&
            (el.inferredType.name === "Blob" || el.inferredType.name === "File")
        ) {
            bp = freshTemp("bb_bl");
            emit(`${bp} = call ptr @js_blob_bytes(ptr ${raw})`);
        }
        const slot = freshTemp("bb_sl");
        emit(`${slot} = getelementptr inbounds ptr, ptr ${dataPtr}, i64 ${i}`);
        emit(`store ptr ${bp}, ptr ${slot}, align 8`);
    }
    const out = freshTemp("bb_cat");
    emit(`${out} = call ptr @js_buffer_concat(ptr ${arr})`);
    return out;
}

function extractOptType(fn, optNode) {
    if (!optNode || optNode.type !== "ObjectLiteral")
        return fn.internString("");
    for (const p of optNode.properties) {
        if (!p.spread && p.key === "type") return fn.emitExpression(p.value);
    }
    return fn.internString("");
}

export function emitBuiltinBlobNew(fn, expr, isFile) {
    const { emit, freshTemp, internString, emitExpression } = fn;
    const data =
        expr.args.length >= 1
            ? emitPartsToBuffer(fn, expr.args[0])
            : (() => {
                  const z = freshTemp("bl_z");
                  emit(`${z} = call ptr @js_buffer_alloc(i64 0, i32 0)`);
                  return z;
              })();
    const name = isFile ? emitExpression(expr.args[1]) : internString("");
    const optIdx = isFile ? 2 : 1;
    const typeStr =
        expr.args.length > optIdx
            ? extractOptType(fn, expr.args[optIdx])
            : internString("");
    const tmp = freshTemp("blob");
    emit(
        `${tmp} = call ptr @js_blob_new(ptr ${data}, ptr ${typeStr}, ptr ${name})`,
    );
    return tmp;
}

export function emitBuiltinNodeBuffer(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "buffer") return NODE_BUFFER_UNHANDLED;
    const { emit, freshTemp, internString, emitExpression } = fn;
    const meta = b.meta ?? {};

    if (b.kind === "numConst") {
        return formatDouble(meta.value);
    }

    if (b.kind === "prop") {
        const rawPtr = emitExpression(expr.object);
        const tmp = freshTemp("blp");
        if (b.name === "blob.size")
            emit(`${tmp} = call double @js_blob_size(ptr ${rawPtr})`);
        else if (b.name === "blob.type")
            emit(`${tmp} = call ptr @js_blob_type(ptr ${rawPtr})`);
        else emit(`${tmp} = call ptr @js_blob_name(ptr ${rawPtr})`);
        return tmp;
    }

    if (b.kind === "new") {
        return emitBuiltinBlobNew(fn, expr, b.name === "File");
    }

    if (b.kind === "method") {
        const recv = emitExpression(expr.callee.object);
        if (b.name === "blob.text") {
            const tmp = freshTemp("bl_txtp");
            emit(`${tmp} = call ptr @js_blob_text_promise(ptr ${recv})`);
            return tmp;
        }
        if (b.name === "blob.bytes") {
            const tmp = freshTemp("bl_bp");
            emit(`${tmp} = call ptr @js_blob_bytes_promise(ptr ${recv})`);
            return tmp;
        }
        if (b.name === "blob.slice") {
            const st =
                expr.args.length >= 1 ? emitExpression(expr.args[0]) : "0.0";
            const hasEnd = expr.args.length >= 2 ? 1 : 0;
            const en =
                expr.args.length >= 2 ? emitExpression(expr.args[1]) : "0.0";
            const ty =
                expr.args.length >= 3
                    ? emitExpression(expr.args[2])
                    : internString("");
            const tmp = freshTemp("bl_sl");
            emit(
                `${tmp} = call ptr @js_blob_slice(ptr ${recv}, double ${st}, i8 ${hasEnd}, double ${en}, ptr ${ty})`,
            );
            return tmp;
        }
    }

    if (b.kind === "static") {
        const m = b.name;
        switch (m) {
            case "from": {
                const mode = meta.fromMode;
                const a0 = emitExpression(expr.args[0]);
                const tmp = freshTemp("bfrom");
                if (mode === "array") {
                    emit(`${tmp} = call ptr @js_buffer_from_array(ptr ${a0})`);
                } else if (mode === "buffer") {
                    emit(`${tmp} = call ptr @js_buffer_from_buffer(ptr ${a0})`);
                } else {
                    const enc =
                        expr.args.length === 2
                            ? emitExpression(expr.args[1])
                            : internString("utf8");
                    emit(
                        `${tmp} = call ptr @js_buffer_from_string(ptr ${a0}, ptr ${enc})`,
                    );
                }
                return tmp;
            }
            case "alloc":
            case "allocUnsafe": {
                const szD = emitExpression(expr.args[0]);
                const sz = freshTemp("bsz");
                emit(`${sz} = fptosi double ${szD} to i64`);
                let fill = "0";
                if (m === "alloc" && expr.args.length === 2) {
                    const fd = emitExpression(expr.args[1]);
                    fill = freshTemp("bfill");
                    emit(`${fill} = fptosi double ${fd} to i32`);
                }
                const tmp = freshTemp("balloc");
                emit(
                    `${tmp} = call ptr @js_buffer_alloc(i64 ${sz}, i32 ${fill})`,
                );
                return tmp;
            }
            case "concat": {
                const list = emitExpression(expr.args[0]);
                const tmp = freshTemp("bcat");
                emit(`${tmp} = call ptr @js_buffer_concat(ptr ${list})`);
                return tmp;
            }
            case "isBuffer":
                emitExpression(expr.args[0]);
                return meta.isBufferResult ? "true" : "false";
            case "byteLength": {
                const s = emitExpression(expr.args[0]);
                const enc =
                    expr.args.length === 2
                        ? emitExpression(expr.args[1])
                        : internString("utf8");
                const tmp = freshTemp("bblen");
                emit(
                    `${tmp} = call double @js_buffer_byte_length(ptr ${s}, ptr ${enc})`,
                );
                return tmp;
            }
            case "compare": {
                const a = emitExpression(expr.args[0]);
                const b2 = emitExpression(expr.args[1]);
                const tmp = freshTemp("bcmp");
                emit(
                    `${tmp} = call double @js_buffer_compare(ptr ${a}, ptr ${b2})`,
                );
                return tmp;
            }
        }
    }

    if (b.kind === "call") {
        const m = b.name;
        switch (m) {
            case "SlowBuffer": {
                const szD = emitExpression(expr.args[0]);
                const sz = freshTemp("sbsz");
                const tmp = freshTemp("sb");
                emit(`${sz} = fptosi double ${szD} to i64`);
                emit(`${tmp} = call ptr @js_buffer_alloc(i64 ${sz}, i32 0)`);
                return tmp;
            }
            case "atob": {
                const s = emitExpression(expr.args[0]);
                const tmp = freshTemp("atob");
                emit(`${tmp} = call ptr @js_buffer_atob(ptr ${s})`);
                return tmp;
            }
            case "btoa": {
                const s = emitExpression(expr.args[0]);
                const tmp = freshTemp("btoa");
                emit(`${tmp} = call ptr @js_buffer_btoa(ptr ${s})`);
                return tmp;
            }
            case "isAscii": {
                const b = emitExpression(expr.args[0]);
                const tmp = freshTemp("isasc");
                emit(`${tmp} = call i1 @js_buffer_is_ascii(ptr ${b})`);
                return tmp;
            }
            case "isUtf8": {
                const b = emitExpression(expr.args[0]);
                const tmp = freshTemp("isutf");
                emit(`${tmp} = call i1 @js_buffer_is_utf8(ptr ${b})`);
                return tmp;
            }
            case "transcode": {
                const b = emitExpression(expr.args[0]);
                const f = emitExpression(expr.args[1]);
                const t = emitExpression(expr.args[2]);
                const tmp = freshTemp("btr");
                emit(
                    `${tmp} = call ptr @js_buffer_transcode(ptr ${b}, ptr ${f}, ptr ${t})`,
                );
                return tmp;
            }
        }
    }

    return NODE_BUFFER_UNHANDLED;
}
