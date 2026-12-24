import { PrimitiveType } from "../analyzer.js";

const SIGNED_BITWISE_BINARY = new Set(["&", "|", "^", "<<", ">>"]);
const SIGNED_BITWISE_ASSIGN = new Set(["&=", "|=", "^=", "<<=", ">>="]);
const MAX_SAFE_I64_LITERAL = 4503599627370496; // 2^52

export function isSafeIntLiteral(node) {
    return (
        node !== null &&
        node !== undefined &&
        node.type === "NumberLiteral" &&
        Number.isInteger(node.value) &&
        Math.abs(node.value) <= MAX_SAFE_I64_LITERAL
    );
}

function isSignedInt32Literal(node) {
    return (
        node !== null &&
        node !== undefined &&
        node.type === "NumberLiteral" &&
        Number.isInteger(node.value) &&
        node.value >= -2147483648 &&
        node.value <= 2147483647
    );
}

function isSignedInt32Expr(node, i32CandidateSet = null) {
    if (!node) return false;
    if (isSignedInt32Literal(node)) return true;
    if (node.type === "UnaryExpr" && node.operator === "~") return true;
    if (
        node.type === "UnaryExpr" &&
        node.operator === "-" &&
        isSignedInt32Literal(node.argument)
    ) {
        const v = -node.argument.value;
        return v >= -2147483648 && v <= 2147483647;
    }
    if (node.type === "BinaryExpr" && SIGNED_BITWISE_BINARY.has(node.operator))
        return true;
    if (
        node.type === "Identifier" &&
        i32CandidateSet &&
        i32CandidateSet.has(node.symbol)
    )
        return true;
    return false;
}

function walkAst(node, visitor) {
    if (!node || typeof node !== "object") return;
    visitor(node);
    for (const [k, val] of Object.entries(node)) {
        if (
            k === "symbol" ||
            k === "fnInfo" ||
            k === "fnRef" ||
            k === "classInfo" ||
            k === "inferredType" ||
            k === "rawType" ||
            k === "classMethodInfo" ||
            k === "getterMethodInfo" ||
            k === "setterMethodInfo" ||
            k === "staticFieldInfo" ||
            k === "tryFnInfo" ||
            k === "catchFnInfo" ||
            k === "tryRetState" ||
            k === "tryReturnState" ||
            k === "tryControlState" ||
            k === "tryJump" ||
            k === "builtin"
        ) {
            continue;
        }
        if (Array.isArray(val)) {
            for (const item of val) {
                if (item && typeof item === "object" && item.type)
                    walkAst(item, visitor);
            }
        } else if (val && typeof val === "object" && val.type) {
            walkAst(val, visitor);
        }
    }
}

export function collectConstInts(ast) {
    const constInts = new Map();
    walkAst(ast, (node) => {
        if (
            node.type === "VarDecl" &&
            node.kind === "const" &&
            node.symbol &&
            node.symbol.type === PrimitiveType.NUMBER &&
            !node.symbol.isCaptured &&
            isSafeIntLiteral(node.init)
        ) {
            constInts.set(node.symbol, node.init.value);
        }
    });
    return constInts;
}

export function findInt32Symbols(ast) {
    const info = new Map();
    const getInfo = (sym) => {
        let entry = info.get(sym);
        if (!entry) {
            entry = {
                declaredInVarDecl: false,
                eligible: true,
                hasBitwise: false,
            };
            info.set(sym, entry);
        }
        return entry;
    };

    walkAst(ast, (node) => {
        if (node.type === "VarDecl" && node.symbol) {
            const sym = node.symbol;
            const entry = getInfo(sym);
            entry.declaredInVarDecl = true;
            if (sym.type !== PrimitiveType.NUMBER || sym.isCaptured) {
                entry.eligible = false;
                return;
            }
            if (node.init !== null) {
                if (
                    node.init.type === "BinaryExpr" &&
                    SIGNED_BITWISE_BINARY.has(node.init.operator)
                ) {
                    entry.hasBitwise = true;
                } else if (
                    node.init.type === "UnaryExpr" &&
                    node.init.operator === "~"
                ) {
                    entry.hasBitwise = true;
                } else if (!isSignedInt32Expr(node.init)) {
                    entry.eligible = false;
                }
            }
        } else if (node.type === "AssignExpr" && node.symbol) {
            const entry = getInfo(node.symbol);
            const op = node.operator ?? "=";
            if (SIGNED_BITWISE_ASSIGN.has(op)) {
                entry.hasBitwise = true;
            } else if (op === "=") {
                if (
                    node.value.type === "BinaryExpr" &&
                    SIGNED_BITWISE_BINARY.has(node.value.operator)
                ) {
                    entry.hasBitwise = true;
                } else if (
                    node.value.type === "UnaryExpr" &&
                    node.value.operator === "~"
                ) {
                    entry.hasBitwise = true;
                } else if (!isSignedInt32Expr(node.value)) {
                    entry.eligible = false;
                }
            } else {
                entry.eligible = false;
            }
        } else if (node.type === "UpdateExpr" && node.symbol) {
            getInfo(node.symbol).eligible = false;
        }
    });

    const result = new Set();
    for (const [sym, entry] of info.entries()) {
        if (entry.declaredInVarDecl && entry.eligible && entry.hasBitwise) {
            result.add(sym);
        }
    }
    return result;
}

export function isSymbolMutatedIn(node, sym) {
    let mutated = false;
    walkAst(node, (n) => {
        if (mutated) return;
        if (
            (n.type === "AssignExpr" || n.type === "UpdateExpr") &&
            n.symbol === sym
        ) {
            mutated = true;
        }
    });
    return mutated;
}

export function analyzeI64ForLoop(stmt, i64Symbols, constInts) {
    if (!stmt.init || stmt.init.type !== "VarDecl" || !stmt.init.init)
        return null;
    const sym = stmt.init.symbol;
    if (
        !sym ||
        sym.type !== PrimitiveType.NUMBER ||
        sym.isGlobal ||
        sym.isCaptured
    )
        return null;

    // Check init is integer-valued
    const init = stmt.init.init;
    const isI64Atom = (e) =>
        isSafeIntLiteral(e) ||
        (e.type === "Identifier" &&
            (i64Symbols.has(e.symbol) || constInts.has(e.symbol))) ||
        (e.type === "MemberExpr" && e.isArrayLength);
    const isI64SimpleInit = (e) =>
        isI64Atom(e) ||
        (e.type === "UnaryExpr" &&
            e.operator === "-" &&
            isSafeIntLiteral(e.argument)) ||
        (e.type === "BinaryExpr" &&
            (e.operator === "+" || e.operator === "-") &&
            isI64Atom(e.left) &&
            isI64Atom(e.right));
    if (!isI64SimpleInit(init)) return null;

    // Check update is +/- small integer step on sym
    const upd = stmt.update;
    if (!upd) return null;
    let step = null;
    if (upd.type === "UpdateExpr" && upd.symbol === sym) {
        step = upd.operator === "++" ? 1 : -1;
    } else if (upd.type === "AssignExpr" && upd.symbol === sym) {
        if (
            (upd.operator === "+=" || upd.operator === "-=") &&
            isSafeIntLiteral(upd.value) &&
            Math.abs(upd.value.value) <= 1048576
        ) {
            step = upd.operator === "+=" ? upd.value.value : -upd.value.value;
        } else if (
            upd.operator === "=" &&
            upd.value.type === "BinaryExpr" &&
            (upd.value.operator === "+" || upd.value.operator === "-") &&
            upd.value.left.type === "Identifier" &&
            upd.value.left.symbol === sym &&
            isSafeIntLiteral(upd.value.right) &&
            Math.abs(upd.value.right.value) <= 1048576
        ) {
            step =
                upd.value.operator === "+"
                    ? upd.value.right.value
                    : -upd.value.right.value;
        }
    }
    if (step === null) return null;

    // Check test is sym (< | <= | > | >=) bound
    const test = stmt.test;
    if (
        !test ||
        test.type !== "BinaryExpr" ||
        test.left.type !== "Identifier" ||
        test.left.symbol !== sym ||
        (test.operator !== "<" &&
            test.operator !== "<=" &&
            test.operator !== ">" &&
            test.operator !== ">=")
    ) {
        return null;
    }
    // Bound must be provably safe integer to prevent i64 wraparound infinite loops
    if (!isI64Atom(test.right)) {
        return null;
    }
    if (isSymbolMutatedIn(stmt.body, sym)) return null;

    return { sym, step, op: test.operator, bound: test.right };
}

export function findInt64Functions(ast, constInts) {
    const escapedFns = new Set();
    walkAst(ast, (node) => {
        if (node.type === "Identifier" && node.fnRef) {
            escapedFns.add(node.fnRef);
        }
    });

    const candidates = new Set();
    const fnDecls = new Map();
    for (const rawStmt of ast.body) {
        const stmt =
            rawStmt.type === "ExportDecl" && rawStmt.declaration
                ? rawStmt.declaration
                : rawStmt;
        if (stmt.type !== "FunctionDecl") continue;
        const fnInfo = stmt.fnInfo;
        if (
            !fnInfo ||
            fnInfo.isAsync ||
            fnInfo.restParam ||
            fnInfo.captures.length > 0 ||
            fnInfo.returnType !== PrimitiveType.NUMBER ||
            fnInfo.paramTypes.some((t) => t !== PrimitiveType.NUMBER) ||
            escapedFns.has(fnInfo)
        ) {
            continue;
        }
        candidates.add(fnInfo);
        fnDecls.set(fnInfo, stmt);
    }

    if (candidates.size === 0) return candidates;

    // Collect loop induction vars across whole AST so calls like fib(i) qualify
    const i64LoopVars = new Set();
    walkAst(ast, (node) => {
        if (node.type === "ForStmt") {
            const loopInfo = analyzeI64ForLoop(node, i64LoopVars, constInts);
            if (loopInfo) i64LoopVars.add(loopInfo.sym);
        }
    });

    function isIntExprInCtx(expr, localI64Syms, activeSet) {
        if (!expr) return false;
        switch (expr.type) {
            case "NumberLiteral":
                return isSafeIntLiteral(expr);
            case "Identifier":
                return (
                    localI64Syms.has(expr.symbol) ||
                    constInts.has(expr.symbol) ||
                    i64LoopVars.has(expr.symbol)
                );
            case "UnaryExpr":
                if (expr.operator === "-" || expr.operator === "+") {
                    return isIntExprInCtx(
                        expr.argument,
                        localI64Syms,
                        activeSet,
                    );
                }
                return false;
            case "BinaryExpr":
                if (
                    expr.operator === "+" ||
                    expr.operator === "-" ||
                    expr.operator === "*"
                ) {
                    return (
                        isIntExprInCtx(expr.left, localI64Syms, activeSet) &&
                        isIntExprInCtx(expr.right, localI64Syms, activeSet)
                    );
                }
                return false;
            case "TernaryExpr":
                return (
                    isSafeBoolExpr(expr.test, localI64Syms, activeSet) &&
                    isIntExprInCtx(expr.consequent, localI64Syms, activeSet) &&
                    isIntExprInCtx(expr.alternate, localI64Syms, activeSet)
                );
            case "CallExpr":
                if (!expr.fnInfo || !activeSet.has(expr.fnInfo)) return false;
                return expr.args.every((a) =>
                    isIntExprInCtx(a, localI64Syms, activeSet),
                );
            case "MemberExpr":
                return Boolean(expr.isArrayLength);
            default:
                return false;
        }
    }

    function isSafeBoolExpr(expr, localI64Syms, activeSet) {
        if (!expr) return false;
        if (expr.type === "BooleanLiteral") return true;
        if (expr.type === "UnaryExpr" && expr.operator === "!") {
            return isSafeBoolExpr(expr.argument, localI64Syms, activeSet);
        }
        if (expr.type === "BinaryExpr") {
            if (expr.operator === "&&" || expr.operator === "||") {
                return (
                    isSafeBoolExpr(expr.left, localI64Syms, activeSet) &&
                    isSafeBoolExpr(expr.right, localI64Syms, activeSet)
                );
            }
            if (
                ["<", "<=", ">", ">=", "==", "===", "!=", "!=="].includes(
                    expr.operator,
                )
            ) {
                return (
                    isIntExprInCtx(expr.left, localI64Syms, activeSet) &&
                    isIntExprInCtx(expr.right, localI64Syms, activeSet)
                );
            }
        }
        return false;
    }

    function isPureIntBody(fnInfo, activeSet) {
        const decl = fnDecls.get(fnInfo);
        const localI64 = new Set(fnInfo.paramSymbols);
        for (const defExpr of fnInfo.paramDefaults ?? []) {
            if (defExpr !== null && !isSafeIntLiteral(defExpr)) return false;
        }

        function checkStmt(s) {
            switch (s.type) {
                case "EmptyStmt":
                    return true;
                case "BlockStmt":
                    return s.body.every(checkStmt);
                case "VarDecl":
                    if (
                        s.symbol.type !== PrimitiveType.NUMBER ||
                        s.symbol.isCaptured
                    )
                        return false;
                    if (
                        s.init !== null &&
                        !isIntExprInCtx(s.init, localI64, activeSet)
                    )
                        return false;
                    localI64.add(s.symbol);
                    return true;
                case "IfStmt":
                    return (
                        isSafeBoolExpr(s.test, localI64, activeSet) &&
                        checkStmt(s.consequent) &&
                        (s.alternate === null || checkStmt(s.alternate))
                    );
                case "WhileStmt":
                    return (
                        isSafeBoolExpr(s.test, localI64, activeSet) &&
                        checkStmt(s.body)
                    );
                case "ForStmt": {
                    if (s.init !== null) {
                        if (s.init.type !== "VarDecl" || !checkStmt(s.init))
                            return false;
                    }
                    if (
                        s.test !== null &&
                        !isSafeBoolExpr(s.test, localI64, activeSet)
                    )
                        return false;
                    if (s.update !== null) {
                        const u = s.update;
                        if (u.type === "UpdateExpr") {
                            if (!localI64.has(u.symbol)) return false;
                        } else if (u.type === "AssignExpr") {
                            if (!localI64.has(u.symbol)) return false;
                            if (
                                !["=", "+=", "-=", "*="].includes(
                                    u.operator ?? "=",
                                )
                            )
                                return false;
                            if (!isIntExprInCtx(u.value, localI64, activeSet))
                                return false;
                        } else {
                            return false;
                        }
                    }
                    return checkStmt(s.body);
                }
                case "ReturnStmt":
                    return (
                        s.argument !== null &&
                        isIntExprInCtx(s.argument, localI64, activeSet)
                    );
                case "ExprStmt": {
                    const e = s.expression;
                    if (
                        e.type === "AssignExpr" &&
                        localI64.has(e.symbol) &&
                        ["=", "+=", "-=", "*="].includes(e.operator ?? "=")
                    ) {
                        return isIntExprInCtx(e.value, localI64, activeSet);
                    }
                    if (e.type === "UpdateExpr" && localI64.has(e.symbol))
                        return true;
                    return false;
                }
                default:
                    return false;
            }
        }

        return decl.body.body.every(checkStmt);
    }

    // Fixed-point refinement
    let changed = true;
    while (changed) {
        changed = false;
        for (const fnInfo of [...candidates]) {
            if (!isPureIntBody(fnInfo, candidates)) {
                candidates.delete(fnInfo);
                changed = true;
            }
        }
        // Verify all call sites outside candidate bodies pass integer arguments
        const emptyLocal = new Set();
        const checkCallsInNode = (root, localSet) => {
            walkAst(root, (n) => {
                if (
                    n.type === "CallExpr" &&
                    n.fnInfo &&
                    candidates.has(n.fnInfo)
                ) {
                    for (const arg of n.args) {
                        if (!isIntExprInCtx(arg, localSet, candidates)) {
                            candidates.delete(n.fnInfo);
                            changed = true;
                            break;
                        }
                    }
                }
            });
        };
        for (const rawStmt of ast.body) {
            const stmt =
                rawStmt.type === "ExportDecl" && rawStmt.declaration
                    ? rawStmt.declaration
                    : rawStmt;
            if (stmt.type === "FunctionDecl" && candidates.has(stmt.fnInfo))
                continue;
            checkCallsInNode(stmt, emptyLocal);
        }
    }

    return candidates;
}
