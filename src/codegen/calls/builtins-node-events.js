import { alignOf, formatDouble, sizeOf, toLlvmType } from "../layout.js";

export const NODE_EVENTS_UNHANDLED = Symbol("node_events_unhandled");

export function emitBuiltinNodeEvents(fn, expr, helpers = {}) {
    const b = expr.builtin;
    if (!b || b.mod !== "events") return NODE_EVENTS_UNHANDLED;
    const { emit, emitAlloca, freshTemp, freshName, emitExpression } = fn;
    const { emitCallbackTarget } = helpers;

    if (b.kind === "const") {
        const c = b.meta;
        return c.type === "number"
            ? formatDouble(c.value)
            : c.value
              ? "true"
              : "false";
    }

    if (b.kind === "new") {
        const tmp = freshTemp("ee");
        emit(`${tmp} = call ptr @js_ee_new()`);
        return tmp;
    }

    if (b.kind === "method") {
        const recv = emitExpression(expr.callee.object);
        const m = b.name;
        switch (m) {
            case "on":
            case "once":
            case "addListener":
            case "prependListener":
            case "prependOnceListener": {
                const ev = emitExpression(expr.args[0]);
                const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);
                const isOnce =
                    m === "once" || m === "prependOnceListener" ? 1 : 0;
                const isPrepend =
                    m === "prependListener" || m === "prependOnceListener"
                        ? 1
                        : 0;
                emit(
                    `call void @js_ee_add(ptr ${recv}, ptr ${ev}, ptr ${fnTarget}, ptr ${envPtr}, i8 ${isOnce}, i8 ${isPrepend})`,
                );
                return recv;
            }
            case "off":
            case "removeListener": {
                const ev = emitExpression(expr.args[0]);
                const { fnTarget, envPtr } = emitCallbackTarget(expr.args[1]);
                emit(
                    `call void @js_ee_remove(ptr ${recv}, ptr ${ev}, ptr ${fnTarget}, ptr ${envPtr})`,
                );
                return recv;
            }
            case "removeAllListeners": {
                const ev =
                    expr.args.length === 1
                        ? emitExpression(expr.args[0])
                        : "null";
                emit(`call void @js_ee_remove_all(ptr ${recv}, ptr ${ev})`);
                return recv;
            }
            case "listenerCount": {
                const ev = emitExpression(expr.args[0]);
                const tmp = freshTemp("eelc");
                emit(
                    `${tmp} = call double @js_ee_listener_count(ptr ${recv}, ptr ${ev})`,
                );
                return tmp;
            }
            case "eventNames": {
                const tmp = freshTemp("eens");
                emit(`${tmp} = call ptr @js_ee_event_names(ptr ${recv})`);
                return tmp;
            }
            case "setMaxListeners": {
                const nd = emitExpression(expr.args[0]);
                const ni = freshTemp("eemax");
                emit(`${ni} = fptosi double ${nd} to i32`);
                emit(
                    `call void @js_ee_set_max_listeners(ptr ${recv}, i32 ${ni})`,
                );
                return recv;
            }
            case "getMaxListeners": {
                const tmp = freshTemp("eegmax");
                emit(
                    `${tmp} = call double @js_ee_get_max_listeners(ptr ${recv})`,
                );
                return tmp;
            }
            case "emit": {
                const ev = emitExpression(expr.args[0]);
                const payloadType = expr.args[1].inferredType;
                const payloadVal = emitExpression(expr.args[1]);
                const pSlot = emitAlloca(freshName("ee_pl"), payloadType);
                emit(
                    `store ${toLlvmType(payloadType)} ${payloadVal}, ptr ${pSlot}, align ${alignOf(payloadType)}`,
                );
                const invName = fn.ensureEventInvokeTrampoline(
                    toLlvmType(payloadType),
                    alignOf(payloadType),
                );
                const pSize = sizeOf(payloadType);
                const tmp = freshTemp("eeemit");
                emit(
                    `${tmp} = call i1 @js_ee_emit(ptr ${recv}, ptr ${ev}, ptr ${pSlot}, i64 ${pSize}, ptr ${invName})`,
                );
                return tmp;
            }
        }
    }

    if (b.kind === "call") {
        const m = b.name;
        switch (m) {
            case "listenerCount": {
                const ee = emitExpression(expr.args[0]);
                const ev = emitExpression(expr.args[1]);
                const tmp = freshTemp("eelc");
                emit(
                    `${tmp} = call double @js_ee_listener_count(ptr ${ee}, ptr ${ev})`,
                );
                return tmp;
            }
            case "getMaxListeners": {
                const ee = emitExpression(expr.args[0]);
                const tmp = freshTemp("eegmax");
                emit(
                    `${tmp} = call double @js_ee_get_max_listeners(ptr ${ee})`,
                );
                return tmp;
            }
            case "setMaxListeners": {
                const nd = emitExpression(expr.args[0]);
                const ee = emitExpression(expr.args[1]);
                const ni = freshTemp("eemax");
                emit(`${ni} = fptosi double ${nd} to i32`);
                emit(
                    `call void @js_ee_set_max_listeners(ptr ${ee}, i32 ${ni})`,
                );
                return null;
            }
            case "once": {
                const ee = emitExpression(expr.args[0]);
                const ev = emitExpression(expr.args[1]);
                const pSize = sizeOf(expr.inferredType.value);
                const tmp = freshTemp("eeonce");
                emit(
                    `${tmp} = call ptr @js_ee_once_promise(ptr ${ee}, ptr ${ev}, i64 ${pSize})`,
                );
                return tmp;
            }
            case "init":
                return null;
        }
    }

    return NODE_EVENTS_UNHANDLED;
}
