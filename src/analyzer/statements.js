import {
    PrimitiveType,
    Scope,
    SemanticError,
    T_BOOLEAN,
    T_NUMBER,
    T_UNDEFINED,
    T_VOID,
    checkAssignable,
    createErrorType,
    isNullishType,
    lookupClassGetter,
    lookupClassMethod,
    lookupClassSetter,
    resolve,
    unify,
} from "./types.js";
import { registerClass } from "./hoist.js";

export function createStatementAnalyzer(ctx) {
    const {
        globalScope,
        functions,
        classes,
        lambdas,
        trackedPromises,
        constraints,
        functionStack,
    } = ctx;

    function hoistVarDecls(stmts, scope) {
        const visit = (node) => {
            if (!node) return;
            switch (node.type) {
                case "VarDecl":
                    if (
                        node.kind === "var" &&
                        !scope.variables.has(node.name)
                    ) {
                        const sym = ctx.createSymbol(
                            node.name,
                            "var",
                            ctx.freshTypeVar(),
                            scope,
                        );
                        sym.isUninitializedVarDecl = true;
                        sym.isHoistedVar = true;
                        scope.define(node.name, sym, node.line, node.col);
                        if (scope === globalScope && ctx.hoistedGlobalVars) {
                            ctx.hoistedGlobalVars.push(sym);
                        } else if (ctx.currentFunction) {
                            if (!ctx.currentFunction.hoistedVars)
                                ctx.currentFunction.hoistedVars = [];
                            ctx.currentFunction.hoistedVars.push(sym);
                        }
                    }
                    return;
                case "DestructureDecl":
                    for (const inner of node.statements) visit(inner);
                    return;
                case "ExportDecl":
                    visit(node.declaration);
                    return;
                case "BlockStmt":
                    for (const s of node.body) visit(s);
                    return;
                case "IfStmt":
                    visit(node.consequent);
                    visit(node.alternate);
                    return;
                case "WhileStmt":
                case "DoWhileStmt":
                case "ForOfStmt":
                case "LabeledStmt":
                    visit(node.body);
                    return;
                case "ForStmt":
                    visit(node.init);
                    visit(node.body);
                    return;
                case "SwitchStmt":
                    for (const c of node.cases) {
                        for (const s of c.consequent) visit(s);
                    }
                    return;
                case "TryStmt":
                    visit(node.block);
                    visit(node.handler);
                    visit(node.finalizer);
                    return;
                default:
                    return;
            }
        };
        for (const s of stmts) visit(s);
    }

    ctx.hoistVarDecls = hoistVarDecls;

    function hoistNestedFunctions(stmts, scope) {
        for (const stmt of stmts) {
            if (stmt.type !== "FunctionDecl") continue;
            const seenParams = new Set();
            const paramTypes = [];
            const allParamNames = [...stmt.params];
            const allDefaults = [
                ...(stmt.paramDefaults ?? stmt.params.map(() => null)),
            ];
            for (const paramName of stmt.params) {
                if (seenParams.has(paramName)) {
                    throw new SemanticError(
                        `Duplicate parameter '${paramName}' in function '${stmt.name}'`,
                        stmt.line,
                        stmt.col,
                    );
                }
                seenParams.add(paramName);
                paramTypes.push(ctx.freshTypeVar());
            }
            let restElemType = null;
            if (stmt.restParam) {
                if (seenParams.has(stmt.restParam)) {
                    throw new SemanticError(
                        `Duplicate parameter '${stmt.restParam}' in function '${stmt.name}'`,
                        stmt.line,
                        stmt.col,
                    );
                }
                restElemType = ctx.freshTypeVar();
                allParamNames.push(stmt.restParam);
                allDefaults.push(null);
                paramTypes.push({ kind: "Array", elem: restElemType });
            }

            const lambdaId = ctx.nextLambdaId++;
            const innerRet = ctx.freshTypeVar();
            const isAsync = Boolean(stmt.isAsync);
            const rawRet = isAsync
                ? { kind: "Promise", value: innerRet }
                : innerRet;
            if (isAsync) trackedPromises.push(rawRet);

            const fnInfo = {
                name: stmt.name,
                llvmName: `js_lambda_${lambdaId}`,
                params: allParamNames,
                fixedParamCount: stmt.params.length,
                restParam: stmt.restParam ?? null,
                isSyntheticArgsRest: Boolean(stmt.isSyntheticArgsRest),
                restElemType,
                paramDefaults: allDefaults,
                rawParamTypes: paramTypes,
                rawInnerReturnType: innerRet,
                rawReturnType: rawRet,
                isAsync,
                hasValueReturn: false,
                paramSymbols: [],
                captures: [],
                captureSet: new Set(),
                paramTypes: null,
                returnType: null,
                innerReturnType: null,
                node: stmt,
            };

            lambdas.push(fnInfo);
            const fnType = {
                kind: "Fn",
                params: fnInfo.rawParamTypes,
                ret: fnInfo.rawReturnType,
            };
            const sym = ctx.createSymbol(stmt.name, "const", fnType, scope);
            sym.directFnInfo = fnInfo;
            scope.define(stmt.name, sym, stmt.line, stmt.col);
            stmt.nestedFnInfo = fnInfo;
            stmt.nestedSym = sym;
        }
    }

    function analyzeFunctionBody(fnInfo, bodyBlock, parentScope = globalScope) {
        const fnScope = new Scope(parentScope);
        const prevFunction = ctx.currentFunction;
        const prevLoopDepth = ctx.loopDepth;
        const prevSwitchDepth = ctx.switchDepth;

        // Analyze default parameter values in enclosing scope
        ctx.currentFunction = null;
        ctx.loopDepth = 0;
        ctx.switchDepth = 0;
        for (let i = 0; i < fnInfo.paramDefaults.length; i++) {
            const defExpr = fnInfo.paramDefaults[i];
            if (defExpr !== null) {
                const defType = ctx.analyzeExpression(defExpr, parentScope);
                constraints.push({
                    kind: "NonVoid",
                    type: defType,
                    message: `Default value for parameter '${fnInfo.params[i]}' cannot be 'void'`,
                    node: defExpr,
                });
                checkAssignable(fnInfo.rawParamTypes[i], defType, defExpr);
            }
        }

        const prevReturnTarget = ctx.returnTargetFunction;
        const prevTryControlState = ctx.currentTryControlState;
        const prevActiveLabels = ctx.activeLabels;
        functionStack.push(fnInfo);
        ctx.currentFunction = fnInfo;
        ctx.returnTargetFunction = fnInfo;
        ctx.currentTryControlState = null;
        ctx.activeLabels = [];

        for (let i = 0; i < fnInfo.params.length; i++) {
            const paramName = fnInfo.params[i];
            const sym = ctx.createSymbol(
                paramName,
                "param",
                fnInfo.rawParamTypes[i],
                fnScope,
            );
            fnScope.define(paramName, sym, fnInfo.node.line, fnInfo.node.col);
            fnInfo.paramSymbols.push(sym);
        }

        hoistNestedFunctions(bodyBlock.body, fnScope);
        hoistVarDecls(bodyBlock.body, fnScope);
        for (const bodyStmt of bodyBlock.body) {
            analyzeStatement(bodyStmt, fnScope);
        }

        functionStack.pop();
        ctx.currentFunction = prevFunction;
        ctx.returnTargetFunction = prevReturnTarget;
        ctx.currentTryControlState = prevTryControlState;
        ctx.activeLabels = prevActiveLabels;
        ctx.loopDepth = prevLoopDepth;
        ctx.switchDepth = prevSwitchDepth;
    }

    function analyzeClass(classInfo) {
        if (classInfo.analyzed) return;
        if (classInfo.superClass !== null) {
            analyzeClass(classInfo.superClass);
        }
        classInfo.analyzed = true;

        const prevClass = ctx.currentClass;
        const prevInCtor = ctx.inConstructor;
        const prevInStatic = ctx.inStaticContext;
        const prevFn = ctx.currentFunction;
        const prevRetFn = ctx.returnTargetFunction;
        const prevLoop = ctx.loopDepth;
        const prevSwitch = ctx.switchDepth;
        const prevLabels = ctx.activeLabels;

        ctx.currentClass = classInfo;
        ctx.currentFunction = null;
        ctx.returnTargetFunction = null;
        ctx.loopDepth = 0;
        ctx.switchDepth = 0;
        ctx.activeLabels = [];

        // Reject dynamic (non-literal) computed member keys with a clean SemanticError
        const allMembers = [
            ...classInfo.instanceFieldInits,
            ...classInfo.staticFieldInits,
            ...[...classInfo.methods.values()].map((m) => m.node),
            ...[...classInfo.staticMethods.values()].map((m) => m.node),
            ...[...classInfo.getters.values()].map((m) => m.node),
            ...[...classInfo.setters.values()].map((m) => m.node),
            ...[...classInfo.staticGetters.values()].map((m) => m.node),
            ...[...classInfo.staticSetters.values()].map((m) => m.node),
        ];
        for (const mNode of allMembers) {
            if (mNode.computedKey) {
                throw new SemanticError(
                    "Dynamic computed class member names are not supported yet",
                    mNode.line,
                    mNode.col,
                );
            }
        }

        // Analyze static field initializers, static blocks, static methods & static accessors
        ctx.inConstructor = false;
        ctx.inStaticContext = true;
        for (const fNode of classInfo.staticFieldInits) {
            const sf = classInfo.staticFields.get(fNode.name);
            if (fNode.init !== null) {
                const initType = ctx.analyzeExpression(fNode.init, globalScope);
                constraints.push({
                    kind: "NonVoid",
                    type: initType,
                    message: `Static field '${fNode.name}' initializer cannot be 'void'`,
                    node: fNode.init,
                });
                const resolvedInit = resolve(initType);
                if (isNullishType(resolvedInit)) {
                    sf.rawType = {
                        kind: "Nullable",
                        inner: ctx.freshTypeVar(),
                    };
                } else {
                    sf.rawType = initType;
                }
                sf.initExpr = fNode.init;
            } else {
                sf.rawType = T_UNDEFINED;
                sf.initExpr = null;
            }
        }

        for (const sb of classInfo.staticBlocks ?? []) {
            analyzeStatement(sb, globalScope);
        }

        for (const mInfo of classInfo.staticMethods.values()) {
            analyzeFunctionBody(mInfo, mInfo.node.body, globalScope);
        }
        for (const gInfo of classInfo.staticGetters.values()) {
            analyzeFunctionBody(gInfo, gInfo.node.body, globalScope);
        }
        for (const sInfo of classInfo.staticSetters.values()) {
            analyzeFunctionBody(sInfo, sInfo.node.body, globalScope);
        }
        ctx.inStaticContext = false;

        // Inject instance field initializers as `this.<field> = <init>` into constructor body
        if (classInfo.instanceFieldInits.length > 0) {
            const fieldAssignStmts = classInfo.instanceFieldInits.map(
                (fNode) => ({
                    type: "ExprStmt",
                    expression: {
                        type: "MemberAssignExpr",
                        operator: "=",
                        object: {
                            type: "ThisExpr",
                            line: fNode.line,
                            col: fNode.col,
                        },
                        property: fNode.name,
                        value: fNode.init ?? {
                            type: "Identifier",
                            name: "undefined",
                            line: fNode.line,
                            col: fNode.col,
                        },
                        line: fNode.line,
                        col: fNode.col,
                    },
                    line: fNode.line,
                    col: fNode.col,
                }),
            );
            const ctorBody = classInfo.constructorInfo.node.body;
            const firstStmt = ctorBody.body[0];
            if (
                firstStmt &&
                firstStmt.type === "ExprStmt" &&
                firstStmt.expression.type === "CallExpr" &&
                firstStmt.expression.callee.type === "SuperExpr"
            ) {
                ctorBody.body.splice(1, 0, ...fieldAssignStmts);
            } else {
                ctorBody.body.unshift(...fieldAssignStmts);
            }
        }

        ctx.inConstructor = true;
        if (
            classInfo.constructorInfo.node.isImplicit &&
            classInfo.superClass !== null
        ) {
            classInfo.constructorInfo.implicitSuperCall = classInfo.superClass;
        }
        analyzeFunctionBody(
            classInfo.constructorInfo,
            classInfo.constructorInfo.node.body,
            globalScope,
        );

        ctx.inConstructor = false;
        for (const mInfo of classInfo.methods.values()) {
            analyzeFunctionBody(mInfo, mInfo.node.body, globalScope);
        }
        for (const gInfo of classInfo.getters.values()) {
            analyzeFunctionBody(gInfo, gInfo.node.body, globalScope);
        }
        for (const sInfo of classInfo.setters.values()) {
            analyzeFunctionBody(sInfo, sInfo.node.body, globalScope);
        }

        // Unify overriding methods/getters/setters with parent signatures for sound vtable dispatch
        if (classInfo.superClass !== null) {
            for (const [mName, mInfo] of classInfo.methods.entries()) {
                if (mName.startsWith("#")) continue;
                const superM = lookupClassMethod(classInfo.superClass, mName);
                if (!superM) continue;
                const minParams = Math.min(
                    mInfo.rawParamTypes.length,
                    superM.rawParamTypes.length,
                );
                for (let i = 1; i < minParams; i++) {
                    unify(
                        superM.rawParamTypes[i],
                        mInfo.rawParamTypes[i],
                        mInfo.node,
                    );
                }
                if (superM.hasValueReturn || mInfo.hasValueReturn) {
                    superM.hasValueReturn = true;
                    mInfo.hasValueReturn = true;
                    unify(superM.rawReturnType, mInfo.rawReturnType, mInfo.node);
                }
            }
            for (const [gName, gInfo] of classInfo.getters.entries()) {
                if (gName.startsWith("#")) continue;
                const superG = lookupClassGetter(classInfo.superClass, gName);
                if (!superG) continue;
                if (superG.hasValueReturn || gInfo.hasValueReturn) {
                    superG.hasValueReturn = true;
                    gInfo.hasValueReturn = true;
                    unify(superG.rawReturnType, gInfo.rawReturnType, gInfo.node);
                }
            }
            for (const [sName, sInfo] of classInfo.setters.entries()) {
                if (sName.startsWith("#")) continue;
                const superS = lookupClassSetter(classInfo.superClass, sName);
                if (!superS) continue;
                if (
                    sInfo.rawParamTypes.length >= 2 &&
                    superS.rawParamTypes.length >= 2
                ) {
                    unify(
                        superS.rawParamTypes[1],
                        sInfo.rawParamTypes[1],
                        sInfo.node,
                    );
                }
            }
        }

        ctx.currentClass = prevClass;
        ctx.inConstructor = prevInCtor;
        ctx.inStaticContext = prevInStatic;
        ctx.currentFunction = prevFn;
        ctx.returnTargetFunction = prevRetFn;
        ctx.loopDepth = prevLoop;
        ctx.switchDepth = prevSwitch;
        ctx.activeLabels = prevLabels;
    }

    function analyzeStatement(stmt, scope) {
        switch (stmt.type) {
            case "EmptyStmt":
                return;

            case "ExportDecl": {
                if (!stmt.declaration) return;
                const d = stmt.declaration;
                if (
                    d.type === "VarDecl" ||
                    d.type === "DestructureDecl" ||
                    d.type === "FunctionDecl" ||
                    d.type === "ClassDecl"
                ) {
                    if (
                        (d.type === "FunctionDecl" || d.type === "ClassDecl") &&
                        !d.name
                    ) {
                        return;
                    }
                    analyzeStatement(d, scope);
                } else {
                    ctx.analyzeExpression(d, scope);
                }
                return;
            }

            case "ClassDecl": {
                if (ctx.currentFunction !== null || scope !== globalScope) {
                    const clsInfo = registerClass(ctx, stmt, stmt.name, true);
                    if (stmt.superClass) {
                        const supSym = scope.lookup(stmt.superClass);
                        const sup =
                            supSym?.directClassInfo ??
                            classes.get(stmt.superClass) ??
                            null;
                        if (!sup) {
                            throw new SemanticError(
                                `Superclass '${stmt.superClass}' is not declared`,
                                stmt.line,
                                stmt.col,
                            );
                        }
                        if (sup === clsInfo) {
                            throw new SemanticError(
                                `Circular inheritance detected involving class '${clsInfo.name}'`,
                                stmt.line,
                                stmt.col,
                            );
                        }
                        clsInfo.superClass = sup;
                        sup.subClasses.push(clsInfo);
                    }
                    const sym = ctx.createSymbol(
                        stmt.name,
                        "const",
                        { kind: "ClassCtor", classInfo: clsInfo },
                        scope,
                    );
                    sym.directClassInfo = clsInfo;
                    scope.define(stmt.name, sym, stmt.line, stmt.col);
                    stmt.bindingSym = sym;
                    analyzeClass(clsInfo);
                    return;
                }
                analyzeClass(stmt.classInfo);
                return;
            }

            case "FunctionDecl": {
                if (stmt.nestedFnInfo) {
                    analyzeFunctionBody(stmt.nestedFnInfo, stmt.body, scope);
                    return;
                }
                if (ctx.currentFunction !== null || scope !== globalScope) {
                    hoistNestedFunctions([stmt], scope);
                    analyzeFunctionBody(stmt.nestedFnInfo, stmt.body, scope);
                    return;
                }
                const fnInfo = functions.get(stmt.name);
                analyzeFunctionBody(fnInfo, stmt.body);
                return;
            }

            case "VarDecl": {
                const lookedUp =
                    stmt.kind === "var" ? scope.lookup(stmt.name) : null;
                const existing =
                    lookedUp &&
                    lookedUp.kind === "var" &&
                    lookedUp.ownerFunction === ctx.currentFunction
                        ? lookedUp
                        : null;
                if (existing) {
                    if (stmt.init !== null) {
                        existing.isUninitializedVarDecl = false;
                        const initType = ctx.analyzeExpression(
                            stmt.init,
                            scope,
                        );
                        constraints.push({
                            kind: "NonVoid",
                            type: initType,
                            message: `Cannot assign 'void' to variable '${stmt.name}'`,
                            node: stmt,
                        });
                        if (existing.readBeforeInit) {
                            const r = resolve(existing.rawType);
                            if (r.kind === "TypeVar") {
                                unify(
                                    existing.rawType,
                                    { kind: "Nullable", inner: initType },
                                    stmt,
                                );
                            } else {
                                checkAssignable(existing.rawType, initType, stmt);
                            }
                        } else {
                            checkAssignable(existing.rawType, initType, stmt);
                        }
                    }
                    stmt.symbol = existing;
                    stmt.isRedeclaration = true;
                    ctx.setNodeType(stmt, existing.rawType);
                    return;
                }

                if (
                    stmt.kind === "const" &&
                    stmt.init !== null &&
                    stmt.init.type === "ClassExpr"
                ) {
                    const sym = ctx.createSymbol(
                        stmt.name,
                        stmt.kind,
                        ctx.freshTypeVar(),
                        scope,
                    );
                    scope.define(stmt.name, sym, stmt.line, stmt.col);
                    stmt.init.bindingSym = sym;
                    const initType = ctx.analyzeExpression(stmt.init, scope);
                    sym.rawType = initType;
                    stmt.symbol = sym;
                    ctx.setNodeType(stmt, initType);
                    return;
                }

                let varType;
                if (stmt.init !== null) {
                    const initType = ctx.analyzeExpression(stmt.init, scope);
                    constraints.push({
                        kind: "NonVoid",
                        type: initType,
                        message: `Cannot assign 'void' to variable '${stmt.name}'`,
                        node: stmt,
                    });
                    const resolvedInit = resolve(initType);
                    if (stmt.kind !== "const" && isNullishType(resolvedInit)) {
                        varType = {
                            kind: "Nullable",
                            inner: ctx.freshTypeVar(),
                        };
                    } else {
                        varType = initType;
                    }
                } else {
                    varType = ctx.freshTypeVar();
                }

                const sym = ctx.createSymbol(
                    stmt.name,
                    stmt.kind,
                    varType,
                    scope,
                );
                if (stmt.init === null) {
                    sym.isUninitializedVarDecl = true;
                }
                if (
                    stmt.kind === "const" &&
                    stmt.init !== null &&
                    stmt.init.type === "FunctionExpr"
                ) {
                    sym.directFnInfo = stmt.init.fnInfo;
                }
                if (
                    stmt.kind === "const" &&
                    stmt.init !== null &&
                    stmt.init.type === "ClassExpr"
                ) {
                    sym.directClassInfo = stmt.init.classInfo;
                }
                scope.define(stmt.name, sym, stmt.line, stmt.col);
                stmt.symbol = sym;
                ctx.setNodeType(stmt, varType);
                return;
            }

            case "DestructureDecl": {
                for (const innerStmt of stmt.statements) {
                    analyzeStatement(innerStmt, scope);
                }
                return;
            }

            case "BlockStmt": {
                const blockScope = new Scope(scope);
                hoistNestedFunctions(stmt.body, blockScope);
                for (const innerStmt of stmt.body) {
                    analyzeStatement(innerStmt, blockScope);
                }
                return;
            }

            case "IfStmt": {
                const testType = ctx.analyzeExpression(stmt.test, scope);
                unify(T_BOOLEAN, testType, stmt.test);
                analyzeStatement(stmt.consequent, scope);
                if (stmt.alternate !== null) {
                    analyzeStatement(stmt.alternate, scope);
                }
                return;
            }

            case "WhileStmt": {
                const testType = ctx.analyzeExpression(stmt.test, scope);
                unify(T_BOOLEAN, testType, stmt.test);
                ctx.loopDepth++;
                analyzeStatement(stmt.body, scope);
                ctx.loopDepth--;
                return;
            }

            case "DoWhileStmt": {
                ctx.loopDepth++;
                analyzeStatement(stmt.body, scope);
                ctx.loopDepth--;
                const testType = ctx.analyzeExpression(stmt.test, scope);
                unify(T_BOOLEAN, testType, stmt.test);
                return;
            }

            case "ForStmt": {
                const forScope = new Scope(scope);
                if (stmt.init !== null) {
                    if (
                        stmt.init.type === "VarDecl" ||
                        stmt.init.type === "DestructureDecl"
                    ) {
                        analyzeStatement(stmt.init, forScope);
                    } else {
                        ctx.analyzeExpression(stmt.init, forScope);
                    }
                }
                if (stmt.test !== null) {
                    const testType = ctx.analyzeExpression(stmt.test, forScope);
                    unify(T_BOOLEAN, testType, stmt.test);
                }
                if (stmt.update !== null) {
                    ctx.analyzeExpression(stmt.update, forScope);
                }
                ctx.loopDepth++;
                analyzeStatement(stmt.body, forScope);
                ctx.loopDepth--;
                return;
            }

            case "ForOfStmt": {
                const iterType = ctx.analyzeExpression(stmt.iterable, scope);
                const elemType = ctx.freshTypeVar();
                unify(
                    iterType,
                    { kind: "Array", elem: elemType },
                    stmt.iterable,
                );

                const forScope = new Scope(scope);
                const sym = ctx.createSymbol(
                    stmt.name,
                    stmt.kind,
                    elemType,
                    forScope,
                );
                forScope.define(stmt.name, sym, stmt.line, stmt.col);
                stmt.symbol = sym;
                ctx.setNodeType(stmt, elemType);

                ctx.loopDepth++;
                analyzeStatement(stmt.body, forScope);
                ctx.loopDepth--;
                return;
            }

            case "SwitchStmt": {
                const discType = ctx.analyzeExpression(
                    stmt.discriminant,
                    scope,
                );
                constraints.push({
                    kind: "Equatable",
                    type: discType,
                    node: stmt.discriminant,
                });

                const switchScope = new Scope(scope);
                ctx.switchDepth++;
                for (const clause of stmt.cases) {
                    if (clause.test !== null) {
                        const testType = ctx.analyzeExpression(
                            clause.test,
                            switchScope,
                        );
                        unify(discType, testType, clause.test);
                    }
                    for (const innerStmt of clause.consequent) {
                        analyzeStatement(innerStmt, switchScope);
                    }
                }
                ctx.switchDepth--;
                return;
            }

            case "DebuggerStmt":
                return;

            case "LabeledStmt": {
                if (
                    ctx.activeLabels.some((entry) => entry.label === stmt.label)
                ) {
                    throw new SemanticError(
                        `Label '${stmt.label}' has already been declared`,
                        stmt.line,
                        stmt.col,
                    );
                }
                let innerBody = stmt.body;
                while (innerBody.type === "LabeledStmt")
                    innerBody = innerBody.body;
                const isLoop =
                    innerBody.type === "ForStmt" ||
                    innerBody.type === "ForOfStmt" ||
                    innerBody.type === "WhileStmt" ||
                    innerBody.type === "DoWhileStmt";
                ctx.activeLabels.push({ label: stmt.label, isLoop });
                analyzeStatement(stmt.body, scope);
                ctx.activeLabels.pop();
                return;
            }

            case "BreakStmt": {
                if (stmt.label != null) {
                    if (
                        !ctx.activeLabels.some(
                            (entry) => entry.label === stmt.label,
                        )
                    ) {
                        throw new SemanticError(
                            `Undefined label '${stmt.label}'`,
                            stmt.line,
                            stmt.col,
                        );
                    }
                    const ctrl = ctx.currentTryControlState;
                    if (ctrl !== null && ctrl.outerLabels.has(stmt.label)) {
                        let idx = ctrl.jumps.findIndex(
                            (j) => j.kind === "break" && j.label === stmt.label,
                        );
                        if (idx === -1) {
                            idx = ctrl.jumps.length;
                            ctrl.jumps.push({
                                kind: "break",
                                label: stmt.label,
                                outerTryJump: null,
                            });
                        }
                        ctx.captureVariable(ctrl.exitKindSym);
                        stmt.tryJump = { state: ctrl, code: 2 + idx };
                    }
                    return;
                }
                if (ctx.loopDepth === 0 && ctx.switchDepth === 0) {
                    throw new SemanticError(
                        "'break' statement is only allowed inside a loop or switch",
                        stmt.line,
                        stmt.col,
                    );
                }
                const ctrl = ctx.currentTryControlState;
                if (
                    ctrl !== null &&
                    ctx.loopDepth === ctrl.outerLoopDepth &&
                    ctx.switchDepth === ctrl.outerSwitchDepth
                ) {
                    let idx = ctrl.jumps.findIndex(
                        (j) => j.kind === "break" && j.label === null,
                    );
                    if (idx === -1) {
                        idx = ctrl.jumps.length;
                        ctrl.jumps.push({
                            kind: "break",
                            label: null,
                            outerTryJump: null,
                        });
                    }
                    ctx.captureVariable(ctrl.exitKindSym);
                    stmt.tryJump = { state: ctrl, code: 2 + idx };
                }
                return;
            }

            case "ContinueStmt": {
                if (stmt.label != null) {
                    const found = ctx.activeLabels.find(
                        (entry) => entry.label === stmt.label,
                    );
                    if (!found || !found.isLoop) {
                        throw new SemanticError(
                            `Undefined loop label '${stmt.label}'`,
                            stmt.line,
                            stmt.col,
                        );
                    }
                    const ctrl = ctx.currentTryControlState;
                    if (ctrl !== null && ctrl.outerLabels.has(stmt.label)) {
                        let idx = ctrl.jumps.findIndex(
                            (j) =>
                                j.kind === "continue" && j.label === stmt.label,
                        );
                        if (idx === -1) {
                            idx = ctrl.jumps.length;
                            ctrl.jumps.push({
                                kind: "continue",
                                label: stmt.label,
                                outerTryJump: null,
                            });
                        }
                        ctx.captureVariable(ctrl.exitKindSym);
                        stmt.tryJump = { state: ctrl, code: 2 + idx };
                    }
                    return;
                }
                if (ctx.loopDepth === 0) {
                    throw new SemanticError(
                        "'continue' statement is only allowed inside a loop",
                        stmt.line,
                        stmt.col,
                    );
                }
                const ctrl = ctx.currentTryControlState;
                if (ctrl !== null && ctx.loopDepth === ctrl.outerLoopDepth) {
                    let idx = ctrl.jumps.findIndex(
                        (j) => j.kind === "continue" && j.label === null,
                    );
                    if (idx === -1) {
                        idx = ctrl.jumps.length;
                        ctrl.jumps.push({
                            kind: "continue",
                            label: null,
                            outerTryJump: null,
                        });
                    }
                    ctx.captureVariable(ctrl.exitKindSym);
                    stmt.tryJump = { state: ctrl, code: 2 + idx };
                }
                return;
            }

            case "ThrowStmt": {
                const argType = ctx.analyzeExpression(stmt.argument, scope);
                const resolved = resolve(argType);
                if (
                    resolved.kind === "Concrete" &&
                    resolved.name === PrimitiveType.STRING
                ) {
                    stmt.throwString = true;
                } else {
                    unify(createErrorType(true), argType, stmt.argument);
                    stmt.throwString = false;
                }
                return;
            }

            case "TryStmt": {
                const enclosingRetFn = ctx.returnTargetFunction;
                const tryId = ctx.nextLambdaId++;

                const effectiveRetType =
                    enclosingRetFn !== null
                        ? enclosingRetFn.isAsync
                            ? enclosingRetFn.rawInnerReturnType
                            : enclosingRetFn.rawReturnType
                        : null;
                const exitKindSym = ctx.createSymbol(
                    `__try_exit_${tryId}`,
                    "let",
                    T_NUMBER,
                    scope,
                );
                exitKindSym.isTopLevelGlobal = false;
                let retValSym = null;
                if (effectiveRetType !== null) {
                    retValSym = ctx.createSymbol(
                        `__try_ret_${tryId}`,
                        "let",
                        effectiveRetType,
                        scope,
                    );
                    retValSym.isTopLevelGlobal = false;
                }
                const tryControlState = {
                    exitKindSym,
                    retValSym,
                    jumps: [],
                    hasReturn: false,
                    enclosingFn: enclosingRetFn,
                    outerLoopDepth: ctx.loopDepth,
                    outerSwitchDepth: ctx.switchDepth,
                    outerLabels: new Set(ctx.activeLabels.map((e) => e.label)),
                    outerReturnState: null,
                };

                function liftBlockAsTryFn(blockNode, extraScopeSetup) {
                    const fnId = ctx.nextLambdaId++;
                    const fnInfo = {
                        name: `<try#${fnId}>`,
                        llvmName: `js_try_${fnId}`,
                        params: [],
                        paramDefaults: [],
                        rawParamTypes: [],
                        rawReturnType: T_VOID,
                        hasValueReturn: false,
                        paramSymbols: [],
                        captures: [],
                        captureSet: new Set(),
                        paramTypes: [],
                        returnType: PrimitiveType.VOID,
                        node: blockNode,
                    };
                    lambdas.push(fnInfo);

                    const prevFn = ctx.currentFunction;
                    const prevLoop = ctx.loopDepth;
                    const prevSwitch = ctx.switchDepth;
                    const prevTryCtrl = ctx.currentTryControlState;
                    const prevLabels = ctx.activeLabels;

                    const innerScope = new Scope(scope);
                    functionStack.push(fnInfo);
                    ctx.currentFunction = fnInfo;
                    ctx.currentTryControlState = tryControlState;

                    if (extraScopeSetup) extraScopeSetup(innerScope);
                    hoistNestedFunctions(blockNode.body, innerScope);
                    for (const innerStmt of blockNode.body) {
                        analyzeStatement(innerStmt, innerScope);
                    }

                    functionStack.pop();
                    ctx.currentFunction = prevFn;
                    ctx.loopDepth = prevLoop;
                    ctx.switchDepth = prevSwitch;
                    ctx.currentTryControlState = prevTryCtrl;
                    ctx.activeLabels = prevLabels;
                    return fnInfo;
                }

                stmt.tryFnInfo = liftBlockAsTryFn(stmt.block, null);
                stmt.tryControlState = tryControlState;

                if (stmt.handler !== null) {
                    if (stmt.finalizer !== null) {
                        stmt.catchFnInfo = liftBlockAsTryFn(
                            stmt.handler,
                            (catchScope) => {
                                if (stmt.catchParam !== null) {
                                    const errSym = ctx.createSymbol(
                                        stmt.catchParam,
                                        "let",
                                        createErrorType(),
                                        catchScope,
                                    );
                                    catchScope.define(
                                        stmt.catchParam,
                                        errSym,
                                        stmt.handler.line,
                                        stmt.handler.col,
                                    );
                                    stmt.catchParamSym = errSym;
                                }
                            },
                        );
                    } else {
                        const catchScope = new Scope(scope);
                        if (stmt.catchParam !== null) {
                            const errSym = ctx.createSymbol(
                                stmt.catchParam,
                                "let",
                                createErrorType(),
                                catchScope,
                            );
                            catchScope.define(
                                stmt.catchParam,
                                errSym,
                                stmt.handler.line,
                                stmt.handler.col,
                            );
                            stmt.catchParamSym = errSym;
                        }
                        hoistNestedFunctions(stmt.handler.body, catchScope);
                        for (const innerStmt of stmt.handler.body) {
                            analyzeStatement(innerStmt, catchScope);
                        }
                    }
                }

                if (stmt.finalizer !== null) {
                    const finScope = new Scope(scope);
                    hoistNestedFunctions(stmt.finalizer.body, finScope);
                    for (const innerStmt of stmt.finalizer.body) {
                        analyzeStatement(innerStmt, finScope);
                    }
                }

                // Propagate abrupt exits to any enclosing tryControlState (nested try/finally)
                const outerCtrl = ctx.currentTryControlState;
                if (outerCtrl !== null) {
                    if (tryControlState.hasReturn) {
                        outerCtrl.hasReturn = true;
                        ctx.captureVariable(outerCtrl.exitKindSym);
                        if (outerCtrl.retValSym !== null) {
                            ctx.captureVariable(outerCtrl.retValSym);
                        }
                        tryControlState.outerReturnState = outerCtrl;
                    }
                    for (const j of tryControlState.jumps) {
                        const crossesOuter =
                            j.label !== null
                                ? outerCtrl.outerLabels.has(j.label)
                                : j.kind === "break"
                                  ? ctx.loopDepth ===
                                        outerCtrl.outerLoopDepth &&
                                    ctx.switchDepth ===
                                        outerCtrl.outerSwitchDepth
                                  : ctx.loopDepth === outerCtrl.outerLoopDepth;
                        if (crossesOuter) {
                            let idx = outerCtrl.jumps.findIndex(
                                (oj) =>
                                    oj.kind === j.kind && oj.label === j.label,
                            );
                            if (idx === -1) {
                                idx = outerCtrl.jumps.length;
                                outerCtrl.jumps.push({
                                    kind: j.kind,
                                    label: j.label,
                                    outerTryJump: null,
                                });
                            }
                            ctx.captureVariable(outerCtrl.exitKindSym);
                            j.outerTryJump = {
                                state: outerCtrl,
                                code: 2 + idx,
                            };
                        }
                    }
                }

                return;
            }

            case "ReturnStmt": {
                if (ctx.returnTargetFunction === null) {
                    throw new SemanticError(
                        "Return statement is only allowed inside a function",
                        stmt.line,
                        stmt.col,
                    );
                }
                if (ctx.currentTryControlState !== null) {
                    ctx.currentTryControlState.hasReturn = true;
                    ctx.captureVariable(ctx.currentTryControlState.exitKindSym);
                    stmt.tryControlState = ctx.currentTryControlState;
                }
                const targetRet = ctx.returnTargetFunction.isAsync
                    ? ctx.returnTargetFunction.rawInnerReturnType
                    : ctx.returnTargetFunction.rawReturnType;
                stmt.inAsyncFunction = Boolean(
                    ctx.returnTargetFunction.isAsync,
                );

                if (stmt.argument !== null) {
                    ctx.returnTargetFunction.hasValueReturn = true;
                    const argType = ctx.analyzeExpression(stmt.argument, scope);
                    const resolvedArg = resolve(argType);
                    if (
                        ctx.returnTargetFunction.isAsync &&
                        resolvedArg.kind === "Promise"
                    ) {
                        checkAssignable(
                            targetRet,
                            resolvedArg.value,
                            stmt.argument,
                        );
                        stmt.unwrapsReturnedPromise = true;
                        ctx.setNodeType(stmt, resolvedArg.value);
                    } else {
                        checkAssignable(targetRet, argType, stmt.argument);
                        ctx.setNodeType(stmt, argType);
                    }
                    if (
                        ctx.currentTryControlState !== null &&
                        ctx.currentTryControlState.retValSym !== null
                    ) {
                        ctx.captureVariable(
                            ctx.currentTryControlState.retValSym,
                        );
                    }
                } else if (ctx.returnTargetFunction.isConstructor) {
                    unify(targetRet, T_VOID, stmt);
                    ctx.setNodeType(stmt, T_VOID);
                } else {
                    ctx.returnTargetFunction.hasValueReturn = true;
                    checkAssignable(targetRet, T_UNDEFINED, stmt);
                    ctx.setNodeType(stmt, T_UNDEFINED);
                    if (
                        ctx.currentTryControlState !== null &&
                        ctx.currentTryControlState.retValSym !== null
                    ) {
                        ctx.captureVariable(
                            ctx.currentTryControlState.retValSym,
                        );
                    }
                }
                return;
            }

            case "ExprStmt": {
                const exprType = ctx.analyzeExpression(stmt.expression, scope);
                ctx.setNodeType(stmt, exprType);
                return;
            }

            default:
                throw new SemanticError(
                    `Unsupported statement type '${stmt.type}'`,
                    stmt.line,
                    stmt.col,
                );
        }
    }

    return { analyzeStatement, analyzeFunctionBody, analyzeClass };
}
