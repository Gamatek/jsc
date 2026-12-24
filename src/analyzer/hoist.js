import {
    SemanticError,
    T_VOID,
    safeLlvmIdent,
    safeLlvmMember,
} from "./types.js";

export function createFnInfo(
    ctx,
    {
        name,
        llvmName,
        params = [],
        paramDefaults = null,
        restParam = null,
        isSyntheticArgsRest = false,
        isAsync = false,
        hasThis = false,
        thisType = null,
        fixedReturnType = null,
        validateDupParams = false,
        dupErrorContext = null,
        node,
        extra = null,
    },
) {
    const allParamNames = hasThis ? ["this"] : [];
    const allDefaults = hasThis ? [null] : [];
    const rawParamTypes = hasThis ? [thisType] : [];
    const rawDefaults = paramDefaults ?? params.map(() => null);

    const seenParams = validateDupParams ? new Set() : null;
    for (let i = 0; i < params.length; i++) {
        const paramName = params[i];
        if (seenParams) {
            if (seenParams.has(paramName)) {
                throw new SemanticError(
                    `Duplicate parameter '${paramName}' in ${dupErrorContext}`,
                    node.line,
                    node.col,
                );
            }
            seenParams.add(paramName);
        }
        allParamNames.push(paramName);
        allDefaults.push(rawDefaults[i] ?? null);
        rawParamTypes.push(ctx.freshTypeVar());
    }

    let restElemType = null;
    if (restParam) {
        if (seenParams && seenParams.has(restParam)) {
            throw new SemanticError(
                `Duplicate parameter '${restParam}' in ${dupErrorContext}`,
                node.line,
                node.col,
            );
        }
        restElemType = ctx.freshTypeVar();
        allParamNames.push(restParam);
        allDefaults.push(null);
        rawParamTypes.push({ kind: "Array", elem: restElemType });
    }

    const asyncFlag = Boolean(isAsync);
    const rawInnerReturnType = fixedReturnType ?? ctx.freshTypeVar();
    const rawReturnType = asyncFlag
        ? { kind: "Promise", value: rawInnerReturnType }
        : rawInnerReturnType;
    if (asyncFlag) ctx.trackedPromises.push(rawReturnType);

    const fnInfo = {
        name,
        llvmName,
        params: allParamNames,
        fixedParamCount: hasThis ? params.length + 1 : params.length,
        restParam: restParam ?? null,
        isSyntheticArgsRest: Boolean(isSyntheticArgsRest),
        restElemType,
        paramDefaults: allDefaults,
        rawParamTypes,
        rawInnerReturnType,
        rawReturnType,
        isAsync: asyncFlag,
        hasValueReturn: false,
        paramSymbols: [],
        captures: [],
        captureSet: new Set(),
        paramTypes: null,
        returnType: null,
        innerReturnType: null,
        node,
    };
    if (extra) Object.assign(fnInfo, extra);
    return fnInfo;
}

export function registerClass(
    ctx,
    stmt,
    internalName = stmt.name,
    isExpression = false,
) {
    const { classes, classMethods } = ctx;
    const safeCls = safeLlvmIdent(internalName);
    const displayName = stmt.displayName ?? stmt.name ?? "<anonymous>";

    const classInfo = {
        classId: classes.size + 1,
        name: internalName,
        displayName,
        isExpression,
        superName: stmt.superClass,
        superClass: null,
        subClasses: [],
        ownFields: new Map(),
        resolvedOwnFields: null,
        staticFields: new Map(),
        resolvedStaticFields: null,
        staticFieldInits: stmt.staticFields ?? [],
        instanceFieldInits: stmt.instanceFields ?? [],
        methods: new Map(),
        staticMethods: new Map(),
        getters: new Map(),
        setters: new Map(),
        staticGetters: new Map(),
        staticSetters: new Map(),
        staticBlocks: stmt.staticBlocks ?? [],
        constructorInfo: null,
        instanceType: null,
        analyzed: false,
        node: stmt,
    };

    for (const fNode of classInfo.instanceFieldInits) {
        classInfo.ownFields.set(fNode.name, ctx.freshTypeVar());
    }

    for (const fNode of classInfo.staticFieldInits) {
        classInfo.staticFields.set(fNode.name, {
            name: fNode.name,
            uniqueName: `js_cls_${safeCls}_static_${safeLlvmMember(fNode.name)}`,
            rawType: ctx.freshTypeVar(),
            type: null,
            init: fNode.init,
            line: fNode.line,
            col: fNode.col,
        });
    }
    classInfo.instanceType = { kind: "Class", classInfo };

    const ctorNode = stmt.constructorMethod ?? {
        name: "constructor",
        params: [],
        paramDefaults: [],
        body: { type: "BlockStmt", body: [], line: stmt.line, col: stmt.col },
        isImplicit: true,
        line: stmt.line,
        col: stmt.col,
    };

    classInfo.constructorInfo = createFnInfo(ctx, {
        name: `${displayName}.constructor`,
        llvmName: `js_cls_${safeCls}_ctor`,
        params: ctorNode.params,
        paramDefaults: ctorNode.paramDefaults,
        hasThis: true,
        thisType: classInfo.instanceType,
        fixedReturnType: T_VOID,
        node: ctorNode,
        extra: { isMethod: true, isConstructor: true, classInfo },
    });
    classMethods.push(classInfo.constructorInfo);

    const replaceClassMember = (map, key, newInfo) => {
        if (map.has(key)) {
            const prev = map.get(key);
            const idx = classMethods.indexOf(prev);
            if (idx !== -1) classMethods.splice(idx, 1);
        }
        map.set(key, newInfo);
        classMethods.push(newInfo);
    };

    for (const mNode of stmt.methods) {
        const mInfo = createFnInfo(ctx, {
            name: `${displayName}.${mNode.name}`,
            llvmName: `js_cls_${safeCls}_${safeLlvmMember(mNode.name)}`,
            params: mNode.params,
            paramDefaults: mNode.paramDefaults,
            isAsync: mNode.isAsync,
            hasThis: true,
            thisType: classInfo.instanceType,
            node: mNode,
            extra: {
                methodName: mNode.name,
                isMethod: true,
                isConstructor: false,
                classInfo,
            },
        });
        replaceClassMember(classInfo.methods, mNode.name, mInfo);
    }

    for (const mNode of stmt.staticMethods ?? []) {
        const mInfo = createFnInfo(ctx, {
            name: `${displayName}.${mNode.name}`,
            llvmName: `js_cls_${safeCls}_s_${safeLlvmMember(mNode.name)}`,
            params: mNode.params,
            paramDefaults: mNode.paramDefaults,
            isAsync: mNode.isAsync,
            node: mNode,
            extra: {
                methodName: mNode.name,
                isStatic: true,
                isMethod: true,
                isConstructor: false,
                classInfo,
            },
        });
        replaceClassMember(classInfo.staticMethods, mNode.name, mInfo);
    }

    for (const gNode of stmt.getters ?? []) {
        const gInfo = createFnInfo(ctx, {
            name: `${displayName}.get ${gNode.name}`,
            llvmName: `js_cls_${safeCls}_get_${safeLlvmMember(gNode.name)}`,
            hasThis: true,
            thisType: classInfo.instanceType,
            node: gNode,
            extra: { isMethod: true, isConstructor: false, classInfo },
        });
        replaceClassMember(classInfo.getters, gNode.name, gInfo);
    }

    for (const sNode of stmt.setters ?? []) {
        const sInfo = createFnInfo(ctx, {
            name: `${displayName}.set ${sNode.name}`,
            llvmName: `js_cls_${safeCls}_set_${safeLlvmMember(sNode.name)}`,
            params: sNode.params,
            paramDefaults: sNode.paramDefaults,
            hasThis: true,
            thisType: classInfo.instanceType,
            fixedReturnType: T_VOID,
            node: sNode,
            extra: { isMethod: true, isConstructor: false, classInfo },
        });
        replaceClassMember(classInfo.setters, sNode.name, sInfo);
    }

    for (const gNode of stmt.staticGetters ?? []) {
        const gInfo = createFnInfo(ctx, {
            name: `${displayName}.static get ${gNode.name}`,
            llvmName: `js_cls_${safeCls}_sget_${safeLlvmMember(gNode.name)}`,
            node: gNode,
            extra: {
                isStatic: true,
                isMethod: true,
                isConstructor: false,
                classInfo,
            },
        });
        replaceClassMember(classInfo.staticGetters, gNode.name, gInfo);
    }

    for (const sNode of stmt.staticSetters ?? []) {
        const sInfo = createFnInfo(ctx, {
            name: `${displayName}.static set ${sNode.name}`,
            llvmName: `js_cls_${safeCls}_sset_${safeLlvmMember(sNode.name)}`,
            params: sNode.params,
            paramDefaults: sNode.paramDefaults,
            fixedReturnType: T_VOID,
            node: sNode,
            extra: {
                isStatic: true,
                isMethod: true,
                isConstructor: false,
                classInfo,
            },
        });
        replaceClassMember(classInfo.staticSetters, sNode.name, sInfo);
    }

    classes.set(internalName, classInfo);
    stmt.classInfo = classInfo;
    return classInfo;
}

export function hoistTopLevel(ctx, ast) {
    const { classes, functions } = ctx;

    const topLevelStmts = ast.body.map((s) =>
        s.type === "ExportDecl" && s.declaration ? s.declaration : s,
    );

    for (const stmt of topLevelStmts) {
        if (stmt.type === "ClassDecl" && stmt.name) {
            if (classes.has(stmt.name) || functions.has(stmt.name)) {
                throw new SemanticError(
                    `Class '${stmt.name}' is already declared`,
                    stmt.line,
                    stmt.col,
                );
            }
            registerClass(ctx, stmt, stmt.name, false);
        }
    }

    for (const classInfo of classes.values()) {
        if (classInfo.superName !== null) {
            const sup = classes.get(classInfo.superName);
            if (!sup) {
                throw new SemanticError(
                    `Superclass '${classInfo.superName}' is not declared`,
                    classInfo.node.line,
                    classInfo.node.col,
                );
            }
            classInfo.superClass = sup;
            sup.subClasses.push(classInfo);
        }
    }
    for (const classInfo of classes.values()) {
        const seen = new Set([classInfo]);
        let cur = classInfo.superClass;
        while (cur !== null) {
            if (seen.has(cur)) {
                throw new SemanticError(
                    `Circular inheritance detected involving class '${classInfo.name}'`,
                    classInfo.node.line,
                    classInfo.node.col,
                );
            }
            seen.add(cur);
            cur = cur.superClass;
        }
    }

    for (const stmt of topLevelStmts) {
        if (stmt.type === "FunctionDecl" && stmt.name) {
            if (functions.has(stmt.name)) {
                throw new SemanticError(
                    `Function '${stmt.name}' is already declared`,
                    stmt.line,
                    stmt.col,
                );
            }

            const fnInfo = createFnInfo(ctx, {
                name: stmt.name,
                llvmName: `js_fn_${safeLlvmIdent(stmt.name)}`,
                params: stmt.params,
                paramDefaults: stmt.paramDefaults,
                restParam: stmt.restParam,
                isSyntheticArgsRest: stmt.isSyntheticArgsRest,
                isAsync: stmt.isAsync,
                validateDupParams: true,
                dupErrorContext: `function '${stmt.name}'`,
                node: stmt,
            });

            functions.set(stmt.name, fnInfo);
            stmt.fnInfo = fnInfo;
        }
    }
}
