import {
    analyzeLiteralOrMemberExpr,
    LITERAL_MEMBER_UNHANDLED,
} from "./expressions/literals-members.js";
import { analyzeOperatorExpr } from "./expressions/operators.js";

export function createExpressionAnalyzer(ctx) {
    function analyzeExpression(expr, scope) {
        const res = analyzeLiteralOrMemberExpr(
            ctx,
            expr,
            scope,
            analyzeExpression,
        );
        if (res !== LITERAL_MEMBER_UNHANDLED) return res;
        return analyzeOperatorExpr(ctx, expr, scope, analyzeExpression);
    }

    return { analyzeExpression };
}
