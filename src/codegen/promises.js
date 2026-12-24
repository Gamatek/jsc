import { PrimitiveType } from "../analyzer/types.js";
import { alignOf, toLlvmType } from "./layout.js";

export function createPromiseHelperEmitter(helperDefs) {
    let nextHelperFnId = 0;
    let hasRejectTrampoline = false;
    const resolveCache = new Map();
    const forwardCache = new Map();
    const allCache = new Map();
    const thenCache = new Map();
    const catchCache = new Map();

    const reprKey = (t) =>
        t === PrimitiveType.VOID ? "v" : `${toLlvmType(t)}_${alignOf(t)}`;

    function ensureRejectTrampoline() {
        if (hasRejectTrampoline) return "@js_prom_reject_trampoline";
        hasRejectTrampoline = true;
        helperDefs.push(
            [
                "define internal void @js_prom_reject_trampoline(ptr %env, ptr %err) {",
                "entry:",
                "    call void @js_promise_reject(ptr %env, ptr %err)",
                "    ret void",
                "}",
            ].join("\n"),
        );
        return "@js_prom_reject_trampoline";
    }

    function emitResolveHelper(valType) {
        const key = reprKey(valType);
        if (resolveCache.has(key)) return resolveCache.get(key);
        const name = `js_prom_resolve_${nextHelperFnId++}`;
        const lines = [];
        if (valType === PrimitiveType.VOID) {
            lines.push(
                `define internal void @${name}(ptr %env) {`,
                "entry:",
                "    call void @js_promise_notify_fulfilled(ptr %env)",
                "    ret void",
                "}",
            );
        } else {
            const llvmType = toLlvmType(valType);
            const align = alignOf(valType);
            lines.push(
                `define internal void @${name}(ptr %env, ${llvmType} %val) {`,
                "entry:",
                "    %slot = call ptr @js_promise_fulfill_slot(ptr %env)",
                `    store ${llvmType} %val, ptr %slot, align ${align}`,
                "    call void @js_promise_notify_fulfilled(ptr %env)",
                "    ret void",
                "}",
            );
        }
        helperDefs.push(lines.join("\n"));
        const ref = `@${name}`;
        resolveCache.set(key, ref);
        return ref;
    }

    function emitForwardHelper(valType) {
        const key = reprKey(valType);
        if (forwardCache.has(key)) return forwardCache.get(key);
        const name = `js_prom_fwd_${nextHelperFnId++}`;
        const isVoid = valType === PrimitiveType.VOID;
        const lines = [
            `define internal void @${name}(ptr %env) {`,
            "entry:",
            "    %src_slot = getelementptr inbounds ptr, ptr %env, i64 0",
            "    %src = load ptr, ptr %src_slot, align 8",
            "    %dst_slot = getelementptr inbounds ptr, ptr %env, i64 1",
            "    %dst = load ptr, ptr %dst_slot, align 8",
            "    %dst_st = call i32 @js_promise_state(ptr %dst)",
            "    %dst_done = icmp ne i32 %dst_st, 0",
            "    br i1 %dst_done, label %already, label %check_src",
            "already:",
            "    ret void",
            "check_src:",
            "    %st = call i32 @js_promise_state(ptr %src)",
            "    %is_rej = icmp eq i32 %st, 2",
            "    br i1 %is_rej, label %rej, label %ful",
            "rej:",
            "    %reason = call ptr @js_promise_reason(ptr %src)",
            "    call void @js_promise_reject(ptr %dst, ptr %reason)",
            "    ret void",
            "ful:",
        ];
        if (!isVoid) {
            const llvmType = toLlvmType(valType);
            const align = alignOf(valType);
            lines.push(
                "    %vptr = call ptr @js_promise_value_ptr(ptr %src)",
                `    %val = load ${llvmType}, ptr %vptr, align ${align}`,
                "    %dslot = call ptr @js_promise_fulfill_slot(ptr %dst)",
                `    store ${llvmType} %val, ptr %dslot, align ${align}`,
            );
        }
        lines.push(
            "    call void @js_promise_notify_fulfilled(ptr %dst)",
            "    ret void",
            "}",
        );
        helperDefs.push(lines.join("\n"));
        const ref = `@${name}`;
        forwardCache.set(key, ref);
        return ref;
    }

    function emitThenHelper(
        inValType,
        cbRetType,
        cbArity,
        outValType,
        flattensPromise,
        hasRejectCb = false,
        rejArity = 1,
    ) {
        const key = `${reprKey(inValType)}|${reprKey(cbRetType)}|${cbArity}|${reprKey(outValType)}|${flattensPromise ? 1 : 0}|${hasRejectCb ? 1 : 0}|${rejArity}`;
        if (thenCache.has(key)) return thenCache.get(key);
        const name = `js_prom_then_${nextHelperFnId++}`;
        const fwdHelper = flattensPromise
            ? emitForwardHelper(outValType)
            : null;
        const lines = [
            `define internal void @${name}(ptr %env) {`,
            "entry:",
            "    %p_slot = getelementptr inbounds i8, ptr %env, i64 0",
            "    %p = load ptr, ptr %p_slot, align 8",
            "    %next_slot = getelementptr inbounds i8, ptr %env, i64 8",
            "    %nextp = load ptr, ptr %next_slot, align 8",
            "    %cb_slot = getelementptr inbounds i8, ptr %env, i64 16",
            "    %cb = load { ptr, ptr }, ptr %cb_slot, align 8",
            "    %st = call i32 @js_promise_state(ptr %p)",
            "    %is_rej = icmp eq i32 %st, 2",
            "    br i1 %is_rej, label %rej, label %ful",
            "rej:",
            ...(hasRejectCb
                ? [
                      "    %rcb_slot = getelementptr inbounds i8, ptr %env, i64 32",
                      "    %rcb = load { ptr, ptr }, ptr %rcb_slot, align 8",
                      "    %rcb_fn = extractvalue { ptr, ptr } %rcb, 0",
                      "    %rcb_env = extractvalue { ptr, ptr } %rcb, 1",
                      ...(rejArity === 1
                          ? [
                                "    %reason = call ptr @js_promise_reason(ptr %p)",
                            ]
                          : []),
                      ...(outValType === PrimitiveType.VOID
                          ? [
                                `    call void %rcb_fn(${rejArity === 1 ? "ptr %rcb_env, ptr %reason" : "ptr %rcb_env"})`,
                                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                                "    ret void",
                            ]
                          : [
                                `    %rres = call ${toLlvmType(outValType)} %rcb_fn(${rejArity === 1 ? "ptr %rcb_env, ptr %reason" : "ptr %rcb_env"})`,
                                "    %rslot = call ptr @js_promise_fulfill_slot(ptr %nextp)",
                                `    store ${toLlvmType(outValType)} %rres, ptr %rslot, align ${alignOf(outValType)}`,
                                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                                "    ret void",
                            ]),
                  ]
                : [
                      "    %reason = call ptr @js_promise_reason(ptr %p)",
                      "    call void @js_promise_reject(ptr %nextp, ptr %reason)",
                      "    ret void",
                  ]),
            "ful:",
            "    %cb_fn = extractvalue { ptr, ptr } %cb, 0",
            "    %cb_env = extractvalue { ptr, ptr } %cb, 1",
        ];

        const cbArgs = ["ptr %cb_env"];
        if (cbArity === 1 && inValType !== PrimitiveType.VOID) {
            const inLlvm = toLlvmType(inValType);
            const inAlign = alignOf(inValType);
            lines.push(
                "    %vptr = call ptr @js_promise_value_ptr(ptr %p)",
                `    %val = load ${inLlvm}, ptr %vptr, align ${inAlign}`,
            );
            cbArgs.push(`${inLlvm} %val`);
        }

        if (cbRetType === PrimitiveType.VOID) {
            lines.push(
                `    call void %cb_fn(${cbArgs.join(", ")})`,
                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                "    ret void",
                "}",
            );
        } else if (flattensPromise) {
            lines.push(
                `    %inner = call ptr %cb_fn(${cbArgs.join(", ")})`,
                "    %fenv = call ptr @js_alloc(i64 16)",
                "    %fs0 = getelementptr inbounds ptr, ptr %fenv, i64 0",
                "    store ptr %inner, ptr %fs0, align 8",
                "    %fs1 = getelementptr inbounds ptr, ptr %fenv, i64 1",
                "    store ptr %nextp, ptr %fs1, align 8",
                `    call void @js_promise_add_reaction(ptr %inner, ptr ${fwdHelper}, ptr %fenv, ptr %nextp)`,
                "    ret void",
                "}",
            );
        } else {
            const outLlvm = toLlvmType(outValType);
            const outAlign = alignOf(outValType);
            lines.push(
                `    %res = call ${outLlvm} %cb_fn(${cbArgs.join(", ")})`,
                "    %dslot = call ptr @js_promise_fulfill_slot(ptr %nextp)",
                `    store ${outLlvm} %res, ptr %dslot, align ${outAlign}`,
                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                "    ret void",
                "}",
            );
        }

        helperDefs.push(lines.join("\n"));
        const ref = `@${name}`;
        thenCache.set(key, ref);
        return ref;
    }

    function emitCatchHelper(valType, cbArity) {
        const key = `${reprKey(valType)}|${cbArity}`;
        if (catchCache.has(key)) return catchCache.get(key);
        const name = `js_prom_catch_${nextHelperFnId++}`;
        const isVoid = valType === PrimitiveType.VOID;
        const lines = [
            `define internal void @${name}(ptr %env) {`,
            "entry:",
            "    %p_slot = getelementptr inbounds i8, ptr %env, i64 0",
            "    %p = load ptr, ptr %p_slot, align 8",
            "    %next_slot = getelementptr inbounds i8, ptr %env, i64 8",
            "    %nextp = load ptr, ptr %next_slot, align 8",
            "    %cb_slot = getelementptr inbounds i8, ptr %env, i64 16",
            "    %cb = load { ptr, ptr }, ptr %cb_slot, align 8",
            "    %st = call i32 @js_promise_state(ptr %p)",
            "    %is_rej = icmp eq i32 %st, 2",
            "    br i1 %is_rej, label %rej, label %ful",
            "ful:",
        ];
        if (!isVoid) {
            const llvmType = toLlvmType(valType);
            const align = alignOf(valType);
            lines.push(
                "    %vptr = call ptr @js_promise_value_ptr(ptr %p)",
                `    %val = load ${llvmType}, ptr %vptr, align ${align}`,
                "    %dslot = call ptr @js_promise_fulfill_slot(ptr %nextp)",
                `    store ${llvmType} %val, ptr %dslot, align ${align}`,
            );
        }
        lines.push(
            "    call void @js_promise_notify_fulfilled(ptr %nextp)",
            "    ret void",
            "rej:",
            "    %cb_fn = extractvalue { ptr, ptr } %cb, 0",
            "    %cb_env = extractvalue { ptr, ptr } %cb, 1",
        );
        const cbArgs = ["ptr %cb_env"];
        if (cbArity === 1) {
            lines.push("    %reason = call ptr @js_promise_reason(ptr %p)");
            cbArgs.push("ptr %reason");
        }
        if (isVoid) {
            lines.push(
                `    call void %cb_fn(${cbArgs.join(", ")})`,
                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                "    ret void",
                "}",
            );
        } else {
            const llvmType = toLlvmType(valType);
            const align = alignOf(valType);
            lines.push(
                `    %res = call ${llvmType} %cb_fn(${cbArgs.join(", ")})`,
                "    %dslot2 = call ptr @js_promise_fulfill_slot(ptr %nextp)",
                `    store ${llvmType} %res, ptr %dslot2, align ${align}`,
                "    call void @js_promise_notify_fulfilled(ptr %nextp)",
                "    ret void",
                "}",
            );
        }

        helperDefs.push(lines.join("\n"));
        const ref = `@${name}`;
        catchCache.set(key, ref);
        return ref;
    }

    function emitAllHelper(valType, elemBytes) {
        const key = `${reprKey(valType)}_${elemBytes}`;
        if (allCache.has(key)) return allCache.get(key);
        const name = `js_prom_all_${nextHelperFnId++}`;
        const isVoid = valType === PrimitiveType.VOID;
        const lines = [
            `define internal void @${name}(ptr %env) {`,
            "entry:",
            "    %src_s = getelementptr inbounds ptr, ptr %env, i64 0",
            "    %src = load ptr, ptr %src_s, align 8",
            "    %out_s = getelementptr inbounds ptr, ptr %env, i64 1",
            "    %out = load ptr, ptr %out_s, align 8",
            "    %arr_s = getelementptr inbounds ptr, ptr %env, i64 2",
            "    %arr = load ptr, ptr %arr_s, align 8",
            "    %rem_s = getelementptr inbounds ptr, ptr %env, i64 3",
            "    %rem_ptr = load ptr, ptr %rem_s, align 8",
            "    %idx_s = getelementptr inbounds i8, ptr %env, i64 32",
            "    %idx = load i64, ptr %idx_s, align 8",
            "    %st = call i32 @js_promise_state(ptr %src)",
            "    %is_rej = icmp eq i32 %st, 2",
            "    br i1 %is_rej, label %rej, label %check_out",
            "rej:",
            "    %reason = call ptr @js_promise_reason(ptr %src)",
            "    call void @js_promise_reject(ptr %out, ptr %reason)",
            "    ret void",
            "check_out:",
            "    %ost = call i32 @js_promise_state(ptr %out)",
            "    %out_done = icmp ne i32 %ost, 0",
            "    br i1 %out_done, label %done, label %ful",
            "ful:",
        ];
        if (!isVoid) {
            const llvmType = toLlvmType(valType);
            const align = alignOf(valType);
            lines.push(
                "    %vptr = call ptr @js_promise_value_ptr(ptr %src)",
                `    %val = load ${llvmType}, ptr %vptr, align ${align}`,
                "    %data = load ptr, ptr %arr, align 8",
                `    %off = mul i64 %idx, ${elemBytes}`,
                "    %slot = getelementptr inbounds i8, ptr %data, i64 %off",
                `    store ${llvmType} %val, ptr %slot, align ${align}`,
            );
        }
        lines.push(
            "    %rem = load i64, ptr %rem_ptr, align 8",
            "    %next_rem = sub i64 %rem, 1",
            "    store i64 %next_rem, ptr %rem_ptr, align 8",
            "    %all_done = icmp eq i64 %next_rem, 0",
            "    br i1 %all_done, label %finish, label %done",
            "finish:",
            "    %oslot = call ptr @js_promise_fulfill_slot(ptr %out)",
            "    store ptr %arr, ptr %oslot, align 8",
            "    call void @js_promise_notify_fulfilled(ptr %out)",
            "    ret void",
            "done:",
            "    ret void",
            "}",
        );
        helperDefs.push(lines.join("\n"));
        const ref = `@${name}`;
        allCache.set(key, ref);
        return ref;
    }

    return {
        ensureRejectTrampoline,
        emitResolveHelper,
        emitForwardHelper,
        emitAllHelper,
        emitThenHelper,
        emitCatchHelper,
    };
}
