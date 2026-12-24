import { PrimitiveType } from "../../analyzer/types.js";
import { formatDouble, getObjectLayout, toLlvmType } from "../layout.js";

export const NODE_CRYPTO_UNHANDLED = Symbol("node_crypto_unhandled");

function emitAsBuffer(fn, arg, encArg = null) {
    const { emit, freshTemp, internString, emitExpression } = fn;
    const raw = emitExpression(arg);
    if (arg.inferredType === PrimitiveType.BUFFER) return raw;
    const enc = encArg ? emitExpression(encArg) : internString("utf8");
    const tmp = freshTemp("cbuf");
    emit(`${tmp} = call ptr @js_buffer_from_string(ptr ${raw}, ptr ${enc})`);
    return tmp;
}

export function emitBuiltinNodeCrypto(fn, expr) {
    const b = expr.builtin;
    if (!b || b.mod !== "crypto") return NODE_CRYPTO_UNHANDLED;
    const {
        emit,
        emitLabel,
        emitAlloca,
        freshTemp,
        freshName,
        freshLabel,
        internString,
        emitInlineAlloc,
        emitExpression,
    } = fn;
    const meta = b.meta ?? {};

    if (b.kind === "numConst") {
        return formatDouble(meta.value);
    }

    if (b.kind === "method") {
        const recv = emitExpression(expr.callee.object);
        switch (b.name) {
            case "hash.update":
            case "hmac.update": {
                const isHmac = b.name === "hmac.update";
                const prefix = isHmac ? "js_crypto_hmac" : "js_crypto_hash";
                const tmp = freshTemp("cupd");
                if (expr.args[0].inferredType === PrimitiveType.BUFFER) {
                    const buf = emitExpression(expr.args[0]);
                    emit(
                        `${tmp} = call ptr @${prefix}_update_buf(ptr ${recv}, ptr ${buf})`,
                    );
                } else {
                    const str = emitExpression(expr.args[0]);
                    const enc =
                        expr.args.length === 2
                            ? emitExpression(expr.args[1])
                            : internString("utf8");
                    emit(
                        `${tmp} = call ptr @${prefix}_update_str(ptr ${recv}, ptr ${str}, ptr ${enc})`,
                    );
                }
                return tmp;
            }
            case "hash.digest":
            case "hmac.digest": {
                const isHmac = b.name === "hmac.digest";
                const prefix = isHmac ? "js_crypto_hmac" : "js_crypto_hash";
                const tmp = freshTemp("cdig");
                if (meta.hasEnc) {
                    const enc = emitExpression(expr.args[0]);
                    emit(
                        `${tmp} = call ptr @${prefix}_digest_str(ptr ${recv}, ptr ${enc})`,
                    );
                } else {
                    emit(
                        `${tmp} = call ptr @${prefix}_digest_buf(ptr ${recv})`,
                    );
                }
                return tmp;
            }
            case "hash.copy": {
                const tmp = freshTemp("hcp");
                emit(`${tmp} = call ptr @js_crypto_hash_copy(ptr ${recv})`);
                return tmp;
            }
            case "cipher.update": {
                const inEncNode =
                    meta.inEncArgIdx >= 0 ? expr.args[meta.inEncArgIdx] : null;
                const inBuf = emitAsBuffer(fn, expr.args[0], inEncNode);
                const outBuf = freshTemp("cipu");
                emit(
                    `${outBuf} = call ptr @js_crypto_cipher_update_buf(ptr ${recv}, ptr ${inBuf})`,
                );
                if (meta.hasOutEnc) {
                    const enc = emitExpression(expr.args[meta.outEncArgIdx]);
                    const str = freshTemp("cipus");
                    emit(
                        `${str} = call ptr @js_buffer_to_string(ptr ${outBuf}, ptr ${enc})`,
                    );
                    return str;
                }
                return outBuf;
            }
            case "cipher.final": {
                const outBuf = freshTemp("cipf");
                emit(
                    `${outBuf} = call ptr @js_crypto_cipher_final_buf(ptr ${recv})`,
                );
                if (meta.hasOutEnc) {
                    const enc = emitExpression(expr.args[0]);
                    const str = freshTemp("cipfs");
                    emit(
                        `${str} = call ptr @js_buffer_to_string(ptr ${outBuf}, ptr ${enc})`,
                    );
                    return str;
                }
                return outBuf;
            }
            case "cipher.setAAD": {
                const aadBuf = emitAsBuffer(fn, expr.args[0]);
                emit(
                    `call void @js_crypto_cipher_set_aad(ptr ${recv}, ptr ${aadBuf})`,
                );
                return recv;
            }
            case "cipher.getAuthTag": {
                const tmp = freshTemp("gtag");
                emit(
                    `${tmp} = call ptr @js_crypto_cipher_get_auth_tag(ptr ${recv})`,
                );
                return tmp;
            }
            case "cipher.setAuthTag": {
                const tagBuf = emitExpression(expr.args[0]);
                emit(
                    `call void @js_crypto_cipher_set_auth_tag(ptr ${recv}, ptr ${tagBuf})`,
                );
                return recv;
            }
            case "cipher.setAutoPadding": {
                let flag = "1";
                if (expr.args.length === 1) {
                    const bv = emitExpression(expr.args[0]);
                    flag = freshTemp("padb");
                    emit(`${flag} = zext i1 ${bv} to i8`);
                }
                emit(
                    `call void @js_crypto_cipher_set_auto_padding(ptr ${recv}, i8 ${flag})`,
                );
                return recv;
            }
            default:
                return NODE_CRYPTO_UNHANDLED;
        }
    }

    switch (b.name) {
        case "createHash": {
            const alg = emitExpression(expr.args[0]);
            const tmp = freshTemp("chash");
            emit(`${tmp} = call ptr @js_crypto_create_hash(ptr ${alg})`);
            return tmp;
        }
        case "hash": {
            const alg = emitExpression(expr.args[0]);
            const dataBuf = emitAsBuffer(fn, expr.args[1]);
            const tmp = freshTemp("h1");
            if (meta.returnsBuffer) {
                emit(
                    `${tmp} = call ptr @js_crypto_hash_oneshot_buf(ptr ${alg}, ptr ${dataBuf})`,
                );
            } else {
                const enc =
                    expr.args.length === 3
                        ? emitExpression(expr.args[2])
                        : internString("hex");
                emit(
                    `${tmp} = call ptr @js_crypto_hash_oneshot_str(ptr ${alg}, ptr ${dataBuf}, ptr ${enc})`,
                );
            }
            return tmp;
        }
        case "createHmac": {
            const alg = emitExpression(expr.args[0]);
            const keyBuf = emitAsBuffer(fn, expr.args[1]);
            const tmp = freshTemp("chmac");
            emit(
                `${tmp} = call ptr @js_crypto_create_hmac(ptr ${alg}, ptr ${keyBuf})`,
            );
            return tmp;
        }
        case "getHashes": {
            const tmp = freshTemp("ghash");
            emit(`${tmp} = call ptr @js_crypto_get_hashes()`);
            return tmp;
        }
        case "getCiphers": {
            const tmp = freshTemp("gciph");
            emit(`${tmp} = call ptr @js_crypto_get_ciphers()`);
            return tmp;
        }
        case "getCipherInfo": {
            const name = emitExpression(expr.args[0]);
            const raw = freshTemp("ci_raw");
            emit(`${raw} = call ptr @js_crypto_get_cipher_info(ptr ${name})`);
            const isNull = freshTemp("ci_null");
            emit(`${isNull} = icmp eq ptr ${raw}, null`);
            const optType = expr.inferredType;
            const optLlvm = toLlvmType(optType);
            const resPtr = emitAlloca(freshName("ci_res"), optType);
            const nullL = freshLabel("ci_none");
            const someL = freshLabel("ci_some");
            const doneL = freshLabel("ci_done");
            emit(`br i1 ${isNull}, label %${nullL}, label %${someL}`);

            emitLabel(nullL);
            const noneVal = freshTemp("ci_n");
            emit(
                `${noneVal} = insertvalue ${optLlvm} zeroinitializer, i8 0, 0`,
            );
            emit(`store ${optLlvm} ${noneVal}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneL}`);

            emitLabel(someL);
            const layout = getObjectLayout(optType.inner);
            const objPtr = emitInlineAlloc(layout.totalSize);
            const setStr = (key, cFn) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`ci_${key}`);
                const dp = freshTemp(`cid_${key}`);
                emit(`${val} = call ptr @${cFn}(ptr ${raw})`);
                emit(
                    `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store ptr ${val}, ptr ${dp}, align 8`);
            };
            const setNum = (key, cFn) => {
                const info = layout.fieldMap.get(key);
                const val = freshTemp(`ci_${key}`);
                const dp = freshTemp(`cid_${key}`);
                emit(`${val} = call double @${cFn}(ptr ${raw})`);
                emit(
                    `${dp} = getelementptr inbounds i8, ptr ${objPtr}, i64 ${info.offset}`,
                );
                emit(`store double ${val}, ptr ${dp}, align 8`);
            };
            setStr("name", "js_crypto_ci_name");
            setStr("mode", "js_crypto_ci_mode");
            setNum("nid", "js_crypto_ci_nid");
            setNum("blockSize", "js_crypto_ci_block_size");
            setNum("ivLength", "js_crypto_ci_iv_length");
            setNum("keyLength", "js_crypto_ci_key_length");
            const s1 = freshTemp("ci_s1");
            const s2 = freshTemp("ci_s2");
            emit(`${s1} = insertvalue ${optLlvm} zeroinitializer, i8 1, 0`);
            emit(`${s2} = insertvalue ${optLlvm} ${s1}, ptr ${objPtr}, 1`);
            emit(`store ${optLlvm} ${s2}, ptr ${resPtr}, align 8`);
            emit(`br label %${doneL}`);

            emitLabel(doneL);
            const out = freshTemp("ci_out");
            emit(`${out} = load ${optLlvm}, ptr ${resPtr}, align 8`);
            return out;
        }
        case "randomBytes": {
            const sz = emitExpression(expr.args[0]);
            const tmp = freshTemp("rbytes");
            emit(`${tmp} = call ptr @js_crypto_random_bytes(double ${sz})`);
            return tmp;
        }
        case "randomFillSync": {
            const buf = emitExpression(expr.args[0]);
            const off =
                expr.args.length >= 2 ? emitExpression(expr.args[1]) : "0.0";
            const hasSz = expr.args.length === 3 ? 1 : 0;
            const sz =
                expr.args.length === 3 ? emitExpression(expr.args[2]) : "0.0";
            const tmp = freshTemp("rfill");
            emit(
                `${tmp} = call ptr @js_crypto_random_fill_sync(ptr ${buf}, double ${off}, i8 ${hasSz}, double ${sz})`,
            );
            return tmp;
        }
        case "randomUUID": {
            const tmp = freshTemp("ruuid");
            emit(`${tmp} = call ptr @js_crypto_random_uuid()`);
            return tmp;
        }
        case "randomInt": {
            const min =
                expr.args.length === 2 ? emitExpression(expr.args[0]) : "0.0";
            const max =
                expr.args.length === 2
                    ? emitExpression(expr.args[1])
                    : emitExpression(expr.args[0]);
            const tmp = freshTemp("rint");
            emit(
                `${tmp} = call double @js_crypto_random_int(double ${min}, double ${max})`,
            );
            return tmp;
        }
        case "pbkdf2Sync": {
            const pass = emitAsBuffer(fn, expr.args[0]);
            const salt = emitAsBuffer(fn, expr.args[1]);
            const iter = emitExpression(expr.args[2]);
            const klen = emitExpression(expr.args[3]);
            const alg = emitExpression(expr.args[4]);
            const tmp = freshTemp("pbkdf");
            emit(
                `${tmp} = call ptr @js_crypto_pbkdf2_sync(ptr ${pass}, ptr ${salt}, double ${iter}, double ${klen}, ptr ${alg})`,
            );
            return tmp;
        }
        case "hkdfSync": {
            const alg = emitExpression(expr.args[0]);
            const ikm = emitAsBuffer(fn, expr.args[1]);
            const salt = emitAsBuffer(fn, expr.args[2]);
            const info = emitAsBuffer(fn, expr.args[3]);
            const klen = emitExpression(expr.args[4]);
            const tmp = freshTemp("hkdf");
            emit(
                `${tmp} = call ptr @js_crypto_hkdf_sync(ptr ${alg}, ptr ${ikm}, ptr ${salt}, ptr ${info}, double ${klen})`,
            );
            return tmp;
        }
        case "scryptSync": {
            const pass = emitAsBuffer(fn, expr.args[0]);
            const salt = emitAsBuffer(fn, expr.args[1]);
            const klen = emitExpression(expr.args[2]);
            let nVal = "0.0";
            let rVal = "0.0";
            let pVal = "0.0";
            if (expr.args.length === 4) {
                const optPtr = emitExpression(expr.args[3]);
                const ot = expr.args[3].inferredType;
                if (ot && ot.kind === "Object") {
                    const layout = getObjectLayout(ot);
                    const loadNum = (keys) => {
                        for (const k of keys) {
                            if (layout.fieldMap.has(k)) {
                                const info = layout.fieldMap.get(k);
                                const fp = freshTemp(`sc_${k}`);
                                const fv = freshTemp(`scv_${k}`);
                                emit(
                                    `${fp} = getelementptr inbounds i8, ptr ${optPtr}, i64 ${info.offset}`,
                                );
                                emit(`${fv} = load double, ptr ${fp}, align 8`);
                                return fv;
                            }
                        }
                        return "0.0";
                    };
                    nVal = loadNum(["N", "cost"]);
                    rVal = loadNum(["r", "blockSize"]);
                    pVal = loadNum(["p", "parallelization"]);
                }
            }
            const tmp = freshTemp("scrypt");
            emit(
                `${tmp} = call ptr @js_crypto_scrypt_sync(ptr ${pass}, ptr ${salt}, double ${klen}, double ${nVal}, double ${rVal}, double ${pVal})`,
            );
            return tmp;
        }
        case "createCipheriv":
        case "createDecipheriv": {
            const alg = emitExpression(expr.args[0]);
            const key = emitAsBuffer(fn, expr.args[1]);
            const iv = emitAsBuffer(fn, expr.args[2]);
            const isDec = meta.isDecipher ? 1 : 0;
            const tmp = freshTemp("ciph");
            emit(
                `${tmp} = call ptr @js_crypto_create_cipheriv(ptr ${alg}, ptr ${key}, ptr ${iv}, i8 ${isDec})`,
            );
            return tmp;
        }
        case "timingSafeEqual": {
            const a = emitExpression(expr.args[0]);
            const b2 = emitExpression(expr.args[1]);
            const tmp = freshTemp("tseq");
            emit(
                `${tmp} = call i1 @js_crypto_timing_safe_equal(ptr ${a}, ptr ${b2})`,
            );
            return tmp;
        }
        case "checkPrimeSync": {
            const arg = expr.args[0];
            const val = emitExpression(arg);
            const tmp = freshTemp("cprime");
            if (arg.inferredType === PrimitiveType.NUMBER) {
                emit(
                    `${tmp} = call i1 @js_crypto_check_prime_u64(double ${val})`,
                );
            } else if (arg.inferredType === PrimitiveType.BIGINT) {
                const s = freshTemp("cpstr");
                emit(`${s} = call ptr @js_bigint_to_string(ptr ${val})`);
                emit(`${tmp} = call i1 @js_crypto_check_prime_str(ptr ${s})`);
            } else {
                emit(`${tmp} = call i1 @js_crypto_check_prime_buf(ptr ${val})`);
            }
            return tmp;
        }
        default:
            return NODE_CRYPTO_UNHANDLED;
    }
}
