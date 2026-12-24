// Lowers non-arrow function references to the ES `arguments` object onto
// jsc's existing rest-parameter and array/object literal representations.

function declaresName(stmt, name, varOnly = false) {
    if (!stmt) return false;
    if (stmt.type === "VarDecl") {
        return stmt.name === name && (!varOnly || stmt.kind === "var");
    }
    if (stmt.type === "DestructureDecl") {
        return stmt.statements.some((s) => declaresName(s, name, varOnly));
    }
    if (varOnly) return false;
    return (
        (stmt.type === "FunctionDecl" || stmt.type === "ClassDecl") &&
        stmt.name === name
    );
}

function hasHoistedVarShadow(node) {
    if (!node || typeof node !== "object") return false;
    switch (node.type) {
        case "VarDecl":
            return node.kind === "var" && node.name === "arguments";
        case "DestructureDecl":
            return node.statements.some((s) => hasHoistedVarShadow(s));
        case "ForOfStmt":
            return (
                (node.kind === "var" && node.name === "arguments") ||
                hasHoistedVarShadow(node.body)
            );
        case "FunctionDecl":
        case "FunctionExpr":
        case "ClassDecl":
        case "ClassExpr":
            return false;
        case "BlockStmt":
            return node.body.some(hasHoistedVarShadow);
        case "IfStmt":
            return (
                hasHoistedVarShadow(node.consequent) ||
                hasHoistedVarShadow(node.alternate)
            );
        case "WhileStmt":
        case "DoWhileStmt":
        case "LabeledStmt":
            return hasHoistedVarShadow(node.body);
        case "ForStmt":
            return (
                hasHoistedVarShadow(node.init) || hasHoistedVarShadow(node.body)
            );
        case "SwitchStmt":
            return node.cases.some((c) =>
                c.consequent.some(hasHoistedVarShadow),
            );
        case "TryStmt":
            return (
                hasHoistedVarShadow(node.block) ||
                hasHoistedVarShadow(node.handler) ||
                hasHoistedVarShadow(node.finalizer)
            );
        default:
            return false;
    }
}

function hasFunctionLevelShadow(fnNode) {
    if (
        fnNode.params.includes("arguments") ||
        fnNode.restParam === "arguments"
    ) {
        return true;
    }
    if (fnNode.type === "FunctionExpr" && fnNode.name === "arguments") {
        return true;
    }
    if (!fnNode.body || fnNode.body.type !== "BlockStmt") return false;
    for (const stmt of fnNode.body.body) {
        if (declaresName(stmt, "arguments", false)) return true;
        if (hasHoistedVarShadow(stmt)) return true;
    }
    return false;
}

function hasBlockShadow(stmts) {
    return stmts.some((s) => declaresName(s, "arguments", false));
}

function patternAssignsArguments(pat) {
    if (!pat) return false;
    switch (pat.type) {
        case "IdentTarget":
            return pat.name === "arguments";
        case "DefaultTarget":
            return patternAssignsArguments(pat.target);
        case "RestTarget":
            return patternAssignsArguments(pat.argument);
        case "ArrayAssignPattern":
            return pat.elements.some((el) => el && patternAssignsArguments(el));
        case "ObjectAssignPattern":
            return pat.properties.some((prop) =>
                patternAssignsArguments(prop.value),
            );
        default:
            return false;
    }
}

function scanPatternExprs(pat, usage, shadowed) {
    if (!pat) return;
    switch (pat.type) {
        case "DefaultTarget":
            scanPatternExprs(pat.target, usage, shadowed);
            scanNode(pat.defaultValue, usage, shadowed);
            break;
        case "RestTarget":
            scanPatternExprs(pat.argument, usage, shadowed);
            break;
        case "MemberTarget":
            scanNode(pat.object, usage, shadowed);
            break;
        case "IndexTarget":
            scanNode(pat.object, usage, shadowed);
            scanNode(pat.index, usage, shadowed);
            break;
        case "ArrayAssignPattern":
            for (const el of pat.elements) {
                if (el) scanPatternExprs(el, usage, shadowed);
            }
            break;
        case "ObjectAssignPattern":
            for (const prop of pat.properties) {
                scanPatternExprs(prop.value, usage, shadowed);
            }
            break;
    }
}

function scanNode(node, usage, shadowed) {
    if (!node || typeof node !== "object") return;

    if (node.type === "Identifier") {
        if (!shadowed && node.name === "arguments") {
            usage.used = true;
            usage.onlyLength = false;
        }
        return;
    }

    if (node.type === "MemberExpr") {
        if (
            !shadowed &&
            node.object &&
            node.object.type === "Identifier" &&
            node.object.name === "arguments"
        ) {
            usage.used = true;
            if (node.property !== "length") {
                usage.onlyLength = false;
            }
            return;
        }
        scanNode(node.object, usage, shadowed);
        return;
    }

    if (node.type === "OptionalChainExpr") {
        if (
            !shadowed &&
            node.base &&
            node.base.type === "Identifier" &&
            node.base.name === "arguments"
        ) {
            usage.used = true;
            const first = node.steps[0];
            if (
                !(
                    first &&
                    first.kind === "member" &&
                    first.property === "length"
                )
            ) {
                usage.onlyLength = false;
            }
        } else {
            scanNode(node.base, usage, shadowed);
        }
        for (const step of node.steps) {
            if (step.kind === "call") {
                for (const arg of step.args) scanNode(arg, usage, shadowed);
            } else if (step.kind === "index") {
                scanNode(step.index, usage, shadowed);
            }
        }
        return;
    }

    // Do not descend into nested non-arrow functions (they get their own `arguments`)
    if (node.type === "FunctionDecl") {
        for (const def of node.paramDefaults ?? []) {
            if (def) scanNode(def, usage, shadowed);
        }
        return;
    }
    if (node.type === "FunctionExpr") {
        for (const def of node.paramDefaults ?? []) {
            if (def) scanNode(def, usage, shadowed);
        }
        if (node.isArrow) {
            const arrowShadowed =
                shadowed ||
                node.params.includes("arguments") ||
                node.restParam === "arguments" ||
                hasFunctionLevelShadow(node);
            scanNode(node.body, usage, arrowShadowed);
        }
        return;
    }
    if (node.type === "ClassDecl" || node.type === "ClassExpr") {
        scanNode(node.superClass, usage, shadowed);
        return;
    }

    switch (node.type) {
        case "BlockStmt": {
            const nextShadow = shadowed || hasBlockShadow(node.body);
            for (const stmt of node.body) scanNode(stmt, usage, nextShadow);
            break;
        }
        case "VarDecl":
            scanNode(node.init, usage, shadowed);
            break;
        case "DestructureDecl":
            for (const stmt of node.statements) scanNode(stmt, usage, shadowed);
            break;
        case "ExprStmt":
            scanNode(node.expression, usage, shadowed);
            break;
        case "ReturnStmt":
        case "ThrowStmt":
        case "SpreadElement":
        case "UnaryExpr":
        case "AwaitExpr":
            scanNode(node.argument, usage, shadowed);
            break;
        case "IfStmt":
            scanNode(node.test, usage, shadowed);
            scanNode(node.consequent, usage, shadowed);
            scanNode(node.alternate, usage, shadowed);
            break;
        case "WhileStmt":
        case "DoWhileStmt":
            scanNode(node.test, usage, shadowed);
            scanNode(node.body, usage, shadowed);
            break;
        case "ForStmt": {
            const nextShadow =
                shadowed || declaresName(node.init, "arguments", false);
            scanNode(node.init, usage, nextShadow);
            scanNode(node.test, usage, nextShadow);
            scanNode(node.update, usage, nextShadow);
            scanNode(node.body, usage, nextShadow);
            break;
        }
        case "ForOfStmt": {
            scanNode(node.iterable, usage, shadowed);
            const nextShadow =
                shadowed || (node.kind !== "var" && node.name === "arguments");
            scanNode(node.body, usage, nextShadow);
            break;
        }
        case "SwitchStmt":
            scanNode(node.discriminant, usage, shadowed);
            for (const c of node.cases) {
                scanNode(c.test, usage, shadowed);
                const nextShadow = shadowed || hasBlockShadow(c.consequent);
                for (const stmt of c.consequent)
                    scanNode(stmt, usage, nextShadow);
            }
            break;
        case "TryStmt":
            scanNode(node.block, usage, shadowed);
            scanNode(
                node.handler,
                usage,
                shadowed || node.catchParam === "arguments",
            );
            scanNode(node.finalizer, usage, shadowed);
            break;
        case "LabeledStmt":
            scanNode(node.body, usage, shadowed);
            break;
        case "ExportDecl":
            scanNode(node.declaration, usage, shadowed);
            break;
        case "BinaryExpr":
            scanNode(node.left, usage, shadowed);
            scanNode(node.right, usage, shadowed);
            break;
        case "TernaryExpr":
            scanNode(node.test, usage, shadowed);
            scanNode(node.consequent, usage, shadowed);
            scanNode(node.alternate, usage, shadowed);
            break;
        case "SequenceExpr":
            for (const expr of node.expressions)
                scanNode(expr, usage, shadowed);
            break;
        case "TemplateLiteral":
            for (const expr of node.expressions)
                scanNode(expr, usage, shadowed);
            break;
        case "ArrayLiteral":
            for (const el of node.elements) {
                if (el) scanNode(el, usage, shadowed);
            }
            break;
        case "ObjectLiteral":
            for (const prop of node.properties) {
                if (prop.spread) {
                    scanNode(prop.argument, usage, shadowed);
                } else {
                    scanNode(prop.computedKey, usage, shadowed);
                    scanNode(prop.value, usage, shadowed);
                }
            }
            break;
        case "IndexExpr":
        case "IndexUpdateExpr":
            scanNode(node.object, usage, shadowed);
            scanNode(node.index, usage, shadowed);
            break;
        case "MemberUpdateExpr":
        case "ObjectRestExpr":
            scanNode(node.object, usage, shadowed);
            break;
        case "AssignExpr":
            if (!shadowed && node.name === "arguments") {
                usage.used = true;
                usage.onlyLength = false;
            }
            scanNode(node.value, usage, shadowed);
            break;
        case "UpdateExpr":
            if (!shadowed && node.name === "arguments") {
                usage.used = true;
                usage.onlyLength = false;
            }
            break;
        case "MemberAssignExpr":
            if (
                !shadowed &&
                node.object &&
                node.object.type === "Identifier" &&
                node.object.name === "arguments"
            ) {
                usage.used = true;
                usage.onlyLength = false;
            } else {
                scanNode(node.object, usage, shadowed);
            }
            scanNode(node.value, usage, shadowed);
            break;
        case "IndexAssignExpr":
            scanNode(node.object, usage, shadowed);
            scanNode(node.index, usage, shadowed);
            scanNode(node.value, usage, shadowed);
            break;
        case "DestructureAssignExpr":
            if (!shadowed && patternAssignsArguments(node.pattern)) {
                usage.used = true;
                usage.onlyLength = false;
            }
            scanPatternExprs(node.pattern, usage, shadowed);
            scanNode(node.value, usage, shadowed);
            break;
        case "CallExpr":
            scanNode(node.callee, usage, shadowed);
            for (const arg of node.args) scanNode(arg, usage, shadowed);
            break;
        case "NewExpr":
            scanNode(node.classExpr, usage, shadowed);
            for (const arg of node.args) scanNode(arg, usage, shadowed);
            break;
    }
}

export function lowerArgumentsObjects(programBody) {
    let nextExtraId = 0;

    function maybeLowerFunction(fnNode, isClassMember = false) {
        if (
            !fnNode ||
            fnNode.isArrow ||
            !fnNode.body ||
            fnNode.body.type !== "BlockStmt"
        )
            return;
        if (hasFunctionLevelShadow(fnNode)) return;

        const usage = { used: false, onlyLength: true };
        for (const stmt of fnNode.body.body) {
            scanNode(stmt, usage, false);
        }
        if (!usage.used) return;

        const params = fnNode.params ?? [];
        const hasFixedParams = params.length > 0;
        const hasRestParam = Boolean(fnNode.restParam);
        const line = fnNode.line ?? 1;
        const col = fnNode.col ?? 1;

        const makeIdent = (name) => ({ type: "Identifier", name, line, col });
        const makeNum = (value) => ({
            type: "NumberLiteral",
            value,
            line,
            col,
        });
        const makeConst = (init) => ({
            type: "VarDecl",
            kind: "const",
            name: "arguments",
            init,
            line,
            col,
        });
        const makeLengthObj = (valueExpr) => ({
            type: "ObjectLiteral",
            properties: [
                {
                    spread: false,
                    kind: "init",
                    key: "length",
                    computedKey: null,
                    value: valueExpr,
                    line,
                    col,
                },
            ],
            hasCoverInit: false,
            line,
            col,
        });
        const prepend = (stmt) => {
            fnNode.body.body = [stmt, ...fnNode.body.body];
        };

        if (isClassMember) {
            if (usage.onlyLength) {
                const lenExpr = hasRestParam
                    ? {
                          type: "BinaryExpr",
                          operator: "+",
                          left: makeNum(params.length),
                          right: {
                              type: "MemberExpr",
                              object: makeIdent(fnNode.restParam),
                              property: "length",
                              line,
                              col,
                          },
                          line,
                          col,
                      }
                    : makeNum(params.length);
                prepend(makeConst(makeLengthObj(lenExpr)));
            } else {
                const elements = params.map(makeIdent);
                if (hasRestParam) {
                    elements.push({
                        type: "SpreadElement",
                        argument: makeIdent(fnNode.restParam),
                        line,
                        col,
                    });
                }
                prepend(
                    makeConst({ type: "ArrayLiteral", elements, line, col }),
                );
            }
            return;
        }

        // Case 1: 0 fixed params, no rest param -> bind rest parameter directly as `arguments`
        if (!hasFixedParams && !hasRestParam) {
            fnNode.restParam = "arguments";
            fnNode.isSyntheticArgsRest = true;
            return;
        }

        // Ensure a rest parameter exists so calls with extra arguments keep working
        let extraName = fnNode.restParam;
        if (!extraName) {
            extraName = `__args_extra_${nextExtraId++}`;
            fnNode.restParam = extraName;
            fnNode.isSyntheticArgsRest = true;
        }

        // Case 2: only `.length` accessed -> object literal avoids unifying heterogeneous fixed params
        if (usage.onlyLength) {
            const lenExpr = hasFixedParams
                ? {
                      type: "BinaryExpr",
                      operator: "+",
                      left: makeNum(params.length),
                      right: {
                          type: "MemberExpr",
                          object: makeIdent(extraName),
                          property: "length",
                          line,
                          col,
                      },
                      line,
                      col,
                  }
                : {
                      type: "MemberExpr",
                      object: makeIdent(extraName),
                      property: "length",
                      line,
                      col,
                  };
            prepend(makeConst(makeLengthObj(lenExpr)));
            return;
        }

        // Case 3: indexed / iterated / escaped -> build array `[...params, ...extra]`
        const elements = [
            ...params.map(makeIdent),
            {
                type: "SpreadElement",
                argument: makeIdent(extraName),
                line,
                col,
            },
        ];
        prepend(makeConst({ type: "ArrayLiteral", elements, line, col }));
    }

    function visit(node) {
        if (!node || typeof node !== "object") return;

        if (node.type === "FunctionDecl" || node.type === "FunctionExpr") {
            for (const def of node.paramDefaults ?? []) {
                if (def) visit(def);
            }
            maybeLowerFunction(node, false);
            visit(node.body);
            return;
        }

        if (node.type === "ClassDecl" || node.type === "ClassExpr") {
            visit(node.superClass);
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
                for (const def of m.paramDefaults ?? []) {
                    if (def) visit(def);
                }
                maybeLowerFunction(m, true);
                visit(m.body);
            }
            for (const f of node.instanceFields ?? []) visit(f.init);
            for (const f of node.staticFields ?? []) visit(f.init);
            for (const b of node.staticBlocks ?? []) visit(b);
            return;
        }

        switch (node.type) {
            case "BlockStmt":
                for (const stmt of node.body) visit(stmt);
                break;
            case "VarDecl":
                visit(node.init);
                break;
            case "DestructureDecl":
                for (const stmt of node.statements) visit(stmt);
                break;
            case "ExprStmt":
                visit(node.expression);
                break;
            case "ReturnStmt":
            case "ThrowStmt":
            case "SpreadElement":
            case "UnaryExpr":
            case "AwaitExpr":
                visit(node.argument);
                break;
            case "IfStmt":
                visit(node.test);
                visit(node.consequent);
                visit(node.alternate);
                break;
            case "WhileStmt":
            case "DoWhileStmt":
                visit(node.test);
                visit(node.body);
                break;
            case "ForStmt":
                visit(node.init);
                visit(node.test);
                visit(node.update);
                visit(node.body);
                break;
            case "ForOfStmt":
                visit(node.iterable);
                visit(node.body);
                break;
            case "SwitchStmt":
                visit(node.discriminant);
                for (const c of node.cases) {
                    visit(c.test);
                    for (const stmt of c.consequent) visit(stmt);
                }
                break;
            case "TryStmt":
                visit(node.block);
                visit(node.handler);
                visit(node.finalizer);
                break;
            case "LabeledStmt":
                visit(node.body);
                break;
            case "ExportDecl":
                visit(node.declaration);
                break;
            case "BinaryExpr":
                visit(node.left);
                visit(node.right);
                break;
            case "TernaryExpr":
                visit(node.test);
                visit(node.consequent);
                visit(node.alternate);
                break;
            case "SequenceExpr":
                for (const expr of node.expressions) visit(expr);
                break;
            case "TemplateLiteral":
                for (const expr of node.expressions) visit(expr);
                break;
            case "ArrayLiteral":
                for (const el of node.elements) {
                    if (el) visit(el);
                }
                break;
            case "ObjectLiteral":
                for (const prop of node.properties) {
                    if (prop.spread) {
                        visit(prop.argument);
                    } else {
                        visit(prop.computedKey);
                        if (
                            prop.value &&
                            prop.value.type === "FunctionExpr" &&
                            !prop.value.isArrow
                        ) {
                            for (const def of prop.value.paramDefaults ?? []) {
                                if (def) visit(def);
                            }
                            maybeLowerFunction(prop.value, true);
                            visit(prop.value.body);
                        } else {
                            visit(prop.value);
                        }
                    }
                }
                break;
            case "IndexExpr":
            case "IndexUpdateExpr":
                visit(node.object);
                visit(node.index);
                break;
            case "MemberExpr":
            case "MemberUpdateExpr":
            case "ObjectRestExpr":
                visit(node.object);
                break;
            case "AssignExpr":
            case "DestructureAssignExpr":
                visit(node.value);
                break;
            case "MemberAssignExpr":
                visit(node.object);
                visit(node.value);
                break;
            case "IndexAssignExpr":
                visit(node.object);
                visit(node.index);
                visit(node.value);
                break;
            case "OptionalChainExpr":
                visit(node.base);
                for (const step of node.steps) {
                    if (step.kind === "call") {
                        for (const arg of step.args) visit(arg);
                    } else if (step.kind === "index") {
                        visit(step.index);
                    }
                }
                break;
            case "CallExpr":
                visit(node.callee);
                for (const arg of node.args) visit(arg);
                break;
            case "NewExpr":
                visit(node.classExpr);
                for (const arg of node.args) visit(arg);
                break;
        }
    }

    for (const stmt of programBody) visit(stmt);
}
