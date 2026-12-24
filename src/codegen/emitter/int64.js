import { isSafeIntLiteral } from "../opt-analysis.js";

export function createInt64Helpers(ctx) {
    const {
        emit,
        emitLabel,
        emitAllocaI64,
        freshTemp,
        freshName,
        freshLabel,
        emitSymPtr,
        emitLoadArrayLen,
        constInts,
        i32Symbols,
        i64Symbols,
        int64Fns,
        getEmitExpression,
    } = ctx;
    const emitExpression = (e) => getEmitExpression()(e);

    function canEmitExprAsI64(expr, allowMul = false) {
        if (!expr) return false;
        if (isSafeIntLiteral(expr)) return true;
        if (expr.type === "Identifier" && expr.symbol) {
            return (
                i64Symbols.has(expr.symbol) ||
                constInts.has(expr.symbol) ||
                i32Symbols.has(expr.symbol)
            );
        }
        if (expr.type === "MemberExpr" && expr.isArrayLength) return true;
        if (
            expr.type === "UnaryExpr" &&
            (expr.operator === "-" || expr.operator === "+")
        ) {
            return canEmitExprAsI64(expr.argument, allowMul);
        }
        if (expr.type === "TernaryExpr") {
            return (
                canEmitExprAsI64(expr.consequent, allowMul) &&
                canEmitExprAsI64(expr.alternate, allowMul)
            );
        }
        if (
            expr.type === "CallExpr" &&
            expr.fnInfo &&
            int64Fns.has(expr.fnInfo)
        )
            return true;
        if (
            expr.type === "BinaryExpr" &&
            (expr.operator === "+" ||
                expr.operator === "-" ||
                (allowMul && expr.operator === "*"))
        ) {
            return (
                canEmitExprAsI64(expr.left, allowMul) &&
                canEmitExprAsI64(expr.right, allowMul)
            );
        }
        return false;
    }

    function tryEmitExprAsI64(expr, allowMul = false) {
        if (!expr) return null;
        if (isSafeIntLiteral(expr)) {
            return String(expr.value);
        }
        if (expr.type === "Identifier" && expr.symbol) {
            if (i64Symbols.has(expr.symbol)) {
                const ptr = emitSymPtr(expr.symbol);
                const tmp = freshTemp();
                emit(`${tmp} = load i64, ptr ${ptr}, align 8`);
                return tmp;
            }
            if (constInts.has(expr.symbol)) {
                return String(constInts.get(expr.symbol));
            }
            if (i32Symbols.has(expr.symbol)) {
                const ptr = emitSymPtr(expr.symbol);
                const v32 = freshTemp("v32");
                const v64 = freshTemp("v64");
                emit(`${v32} = load i32, ptr ${ptr}, align 4`);
                emit(`${v64} = sext i32 ${v32} to i64`);
                return v64;
            }
            return null;
        }
        if (expr.type === "MemberExpr" && expr.isArrayLength) {
            const arrPtr = emitExpression(expr.object);
            return emitLoadArrayLen(arrPtr);
        }
        if (
            expr.type === "UnaryExpr" &&
            (expr.operator === "-" || expr.operator === "+")
        ) {
            const a = tryEmitExprAsI64(expr.argument, allowMul);
            if (a === null) return null;
            if (expr.operator === "+") return a;
            const tmp = freshTemp();
            emit(`${tmp} = sub i64 0, ${a}`);
            return tmp;
        }
        if (expr.type === "TernaryExpr") {
            if (
                !canEmitExprAsI64(expr.consequent, allowMul) ||
                !canEmitExprAsI64(expr.alternate, allowMul)
            ) {
                return null;
            }
            const resPtr = emitAllocaI64(freshName("ti64"));
            const thenLabel = freshLabel("ti64_then");
            const elseLabel = freshLabel("ti64_else");
            const endLabel = freshLabel("ti64_end");
            const cond = emitExpression(expr.test);
            emit(`br i1 ${cond}, label %${thenLabel}, label %${elseLabel}`);
            emitLabel(thenLabel);
            const lv = tryEmitExprAsI64(expr.consequent, allowMul);
            emit(`store i64 ${lv}, ptr ${resPtr}, align 8`);
            emit(`br label %${endLabel}`);
            emitLabel(elseLabel);
            const rv = tryEmitExprAsI64(expr.alternate, allowMul);
            emit(`store i64 ${rv}, ptr ${resPtr}, align 8`);
            emit(`br label %${endLabel}`);
            emitLabel(endLabel);
            const out = freshTemp("ti64v");
            emit(`${out} = load i64, ptr ${resPtr}, align 8`);
            return out;
        }
        if (
            expr.type === "CallExpr" &&
            expr.fnInfo &&
            int64Fns.has(expr.fnInfo)
        ) {
            const allArgs = [...expr.args, ...(expr.defaultArgNodes ?? [])];
            const i64Args = allArgs.map((arg) => {
                const v64 = canEmitExprAsI64(arg, true)
                    ? tryEmitExprAsI64(arg, true)
                    : null;
                if (v64 !== null) return `i64 ${v64}`;
                const vd = emitExpression(arg);
                const conv = freshTemp("argi64");
                emit(`${conv} = call i64 @js_to_index(double ${vd})`);
                return `i64 ${conv}`;
            });
            const tmp = freshTemp();
            emit(
                `${tmp} = call fastcc i64 @${expr.fnInfo.llvmName}(${i64Args.join(", ")})`,
            );
            return tmp;
        }
        if (
            expr.type === "BinaryExpr" &&
            (expr.operator === "+" ||
                expr.operator === "-" ||
                (allowMul && expr.operator === "*"))
        ) {
            if (
                !canEmitExprAsI64(expr.left, allowMul) ||
                !canEmitExprAsI64(expr.right, allowMul)
            )
                return null;
            const l = tryEmitExprAsI64(expr.left, allowMul);
            const r = tryEmitExprAsI64(expr.right, allowMul);
            const tmp = freshTemp();
            if (expr.operator === "+") emit(`${tmp} = add i64 ${l}, ${r}`);
            else if (expr.operator === "-") emit(`${tmp} = sub i64 ${l}, ${r}`);
            else emit(`${tmp} = mul i64 ${l}, ${r}`);
            return tmp;
        }
        return null;
    }

    return { canEmitExprAsI64, tryEmitExprAsI64 };
}
