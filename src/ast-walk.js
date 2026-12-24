export const AST_CHILD_KEYS = Object.freeze({
    Program: ["body"],
    BlockStmt: ["body"],
    EmptyStmt: [],
    DebuggerStmt: [],
    BreakStmt: [],
    ContinueStmt: [],
    ImportDecl: [],
    ImportMetaExpr: [],
    ThisExpr: [],
    SuperExpr: [],
    Identifier: [],
    NumberLiteral: [],
    BigIntLiteral: [],
    StringLiteral: [],
    BooleanLiteral: [],
    NullLiteral: [],
    UndefinedLiteral: [],
    RegExpLiteral: [],
    VarDecl: ["init"],
    DestructureDecl: ["statements"],
    FunctionDecl: ["paramDefaults", "body"],
    FunctionExpr: ["paramDefaults", "body"],
    ExprStmt: ["expression"],
    ReturnStmt: ["argument"],
    ThrowStmt: ["argument"],
    UnaryExpr: ["argument"],
    AwaitExpr: ["argument"],
    SpreadElement: ["argument"],
    IfStmt: ["test", "consequent", "alternate"],
    WhileStmt: ["test", "body"],
    DoWhileStmt: ["test", "body"],
    ForStmt: ["init", "test", "update", "body"],
    ForOfStmt: ["iterable", "body"],
    TryStmt: ["block", "handler", "finalizer"],
    LabeledStmt: ["body"],
    ExportDecl: ["declaration"],
    BinaryExpr: ["left", "right"],
    TernaryExpr: ["test", "consequent", "alternate"],
    SequenceExpr: ["expressions"],
    TemplateLiteral: ["expressions"],
    ArrayLiteral: ["elements"],
    MemberExpr: ["object"],
    MemberUpdateExpr: ["object"],
    ObjectRestExpr: ["object"],
    MemberAssignExpr: ["object", "value"],
    IndexExpr: ["object", "index"],
    IndexUpdateExpr: ["object", "index"],
    IndexAssignExpr: ["object", "index", "value"],
    AssignExpr: ["value"],
    UpdateExpr: [],
    DestructureAssignExpr: ["pattern", "value"],
    CallExpr: ["callee", "args"],
    NewExpr: ["classExpr", "args"],
    IdentTarget: [],
    MemberTarget: ["object"],
    IndexTarget: ["object", "index"],
    DefaultTarget: ["target", "defaultValue"],
    RestTarget: ["target", "argument"],
    ArrayAssignPattern: ["elements"],
});

export function walkAst(node, visitor) {
    if (!node || typeof node !== "object") return;
    if (visitor(node) === false) return;

    switch (node.type) {
        case "ObjectLiteral":
            for (const prop of node.properties) {
                if (prop.spread) {
                    walkAst(prop.argument, visitor);
                } else {
                    if (prop.computedKey) walkAst(prop.computedKey, visitor);
                    walkAst(prop.value, visitor);
                }
            }
            return;

        case "ObjectAssignPattern":
            for (const prop of node.properties) {
                if (prop.computedKey) walkAst(prop.computedKey, visitor);
                if (prop.target) walkAst(prop.target, visitor);
                if (prop.value) walkAst(prop.value, visitor);
            }
            return;

        case "SwitchStmt":
            walkAst(node.discriminant, visitor);
            for (const c of node.cases) {
                if (c.test) walkAst(c.test, visitor);
                for (const stmt of c.consequent) walkAst(stmt, visitor);
            }
            return;

        case "OptionalChainExpr":
            walkAst(node.base, visitor);
            for (const step of node.steps) {
                if (step.kind === "call") {
                    for (const arg of step.args) walkAst(arg, visitor);
                } else if (step.kind === "index") {
                    walkAst(step.index, visitor);
                }
            }
            return;

        case "ClassDecl":
        case "ClassExpr": {
            if (node.superClass && typeof node.superClass === "object") {
                walkAst(node.superClass, visitor);
            }
            const members = [
                node.constructorMethod,
                ...(node.methods ?? []),
                ...(node.staticMethods ?? []),
                ...(node.getters ?? []),
                ...(node.setters ?? []),
                ...(node.staticGetters ?? []),
                ...(node.staticSetters ?? []),
            ];
            for (const m of members) {
                if (!m) continue;
                if (m.computedKey) walkAst(m.computedKey, visitor);
                for (const def of m.paramDefaults ?? []) {
                    if (def) walkAst(def, visitor);
                }
                walkAst(m.body, visitor);
            }
            for (const f of node.instanceFields ?? []) {
                if (f.computedKey) walkAst(f.computedKey, visitor);
                if (f.init) walkAst(f.init, visitor);
            }
            for (const f of node.staticFields ?? []) {
                if (f.computedKey) walkAst(f.computedKey, visitor);
                if (f.init) walkAst(f.init, visitor);
            }
            for (const b of node.staticBlocks ?? []) walkAst(b, visitor);
            return;
        }
    }

    const keys = AST_CHILD_KEYS[node.type];
    if (!keys) return;
    for (const k of keys) {
        const val = node[k];
        if (!val) continue;
        if (Array.isArray(val)) {
            for (const item of val) {
                if (item && typeof item === "object") walkAst(item, visitor);
            }
        } else if (typeof val === "object") {
            walkAst(val, visitor);
        }
    }
}
