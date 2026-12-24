import { PrimitiveType, Scope, SemanticError, safeLlvmIdent } from "./types.js";
import { hoistTopLevel } from "./hoist.js";
import { createStatementAnalyzer } from "./statements.js";
import { createExpressionAnalyzer } from "./expressions.js";
import { finalizeAnalysis } from "./constraints.js";

export { PrimitiveType, SemanticError };

/**
 * Performs semantic analysis and Rust-style type inference on an AST.
 * Mutates and returns the annotated AST along with inferred function & class signatures.
 * @param {{ type: "Program", body: Array<object> }} ast
 * @returns {{ ast: object, functions: Map<string, object>, classes: Map<string, object>, classMethods: Array<object>, lambdas: Array<object> }}
 */
export function analyze(ast) {
    const globalScope = new Scope();
    const ctx = {
        nextTypeVarId: 0,
        nextSymbolId: 0,
        nextLambdaId: 0,
        nextClassExprId: 0,

        globalScope,
        functions: new Map(),
        classes: new Map(),
        classMethods: [],
        lambdas: [],
        trackedPromises: [],
        constraints: [],
        trackedNodes: [],
        trackedSymbols: [],
        hoistedGlobalVars: [],

        functionStack: [],
        currentFunction: null,
        returnTargetFunction: null,
        currentTryControlState: null,
        currentClass: null,
        inConstructor: false,
        inStaticContext: false,
        loopDepth: 0,
        switchDepth: 0,
        activeLabels: [],

        freshTypeVar() {
            return { kind: "TypeVar", id: ctx.nextTypeVarId++, instance: null };
        },

        createSymbol(name, kind, type, scope) {
            const sym = {
                name,
                uniqueName: `${safeLlvmIdent(name)}_${ctx.nextSymbolId++}`,
                kind,
                rawType: type,
                type: null,
                ownerFunction: ctx.currentFunction,
                isTopLevelGlobal:
                    ctx.currentFunction === null && scope === globalScope,
                isCaptured: false,
                directFnInfo: null,
            };
            ctx.trackedSymbols.push(sym);
            return sym;
        },

        captureVariable(sym) {
            if (
                sym.isTopLevelGlobal ||
                sym.ownerFunction === ctx.currentFunction
            ) {
                return;
            }
            sym.isCaptured = true;
            for (let i = ctx.functionStack.length - 1; i >= 0; i--) {
                const fn = ctx.functionStack[i];
                if (fn === sym.ownerFunction) break;
                if (!fn.captureSet.has(sym)) {
                    fn.captureSet.add(sym);
                    fn.captures.push(sym);
                }
            }
        },

        setNodeType(node, type) {
            node.rawType = type;
            ctx.trackedNodes.push(node);
            return type;
        },

        assertPrivateAccess(classInfo, propName, node) {
            if (propName.startsWith("#") && ctx.currentClass !== classInfo) {
                throw new SemanticError(
                    `Private field or method '${propName}' is not accessible outside class '${classInfo.name}'`,
                    node.line,
                    node.col,
                );
            }
        },
    };

    const { analyzeStatement, analyzeFunctionBody, analyzeClass } =
        createStatementAnalyzer(ctx);
    const { analyzeExpression } = createExpressionAnalyzer(ctx);
    ctx.analyzeStatement = analyzeStatement;
    ctx.analyzeFunctionBody = analyzeFunctionBody;
    ctx.analyzeClass = analyzeClass;
    ctx.analyzeExpression = analyzeExpression;

    // Pass 1: Hoist top-level classes, functions & var declarations
    hoistTopLevel(ctx, ast);
    ctx.hoistVarDecls(ast.body, globalScope);

    // Pass 2: Analyze statements & expressions
    for (const stmt of ast.body) {
        analyzeStatement(stmt, globalScope);
    }

    // Pass 3: Solve deferred constraints & finalize inferred types
    finalizeAnalysis(ctx);

    return {
        ast,
        functions: ctx.functions,
        classes: ctx.classes,
        classMethods: ctx.classMethods,
        lambdas: ctx.lambdas,
        hoistedGlobalVars: ctx.hoistedGlobalVars,
    };
}
