import {
    SemanticError,
    T_VOID,
    safeLlvmIdent,
    safeLlvmMember,
} from "./types.js";

export function registerClass(
    ctx,
    stmt,
    internalName = stmt.name,
    isExpression = false,
) {
    const { classes, classMethods, trackedPromises } = ctx;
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

    const ctorParamTypes = [classInfo.instanceType];
    for (let i = 0; i < ctorNode.params.length; i++) {
        ctorParamTypes.push(ctx.freshTypeVar());
    }

    classInfo.constructorInfo = {
        name: `${displayName}.constructor`,
        llvmName: `js_cls_${safeCls}_ctor`,
        params: ["this", ...ctorNode.params],
        paramDefaults: [null, ...ctorNode.paramDefaults],
        rawParamTypes: ctorParamTypes,
        rawReturnType: T_VOID,
        hasValueReturn: false,
        paramSymbols: [],
        captures: [],
        captureSet: new Set(),
        paramTypes: null,
        returnType: null,
        isMethod: true,
        isConstructor: true,
        classInfo,
        node: ctorNode,
    };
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
        const mParamTypes = [classInfo.instanceType];
        for (let i = 0; i < mNode.params.length; i++) {
            mParamTypes.push(ctx.freshTypeVar());
        }
        const mInnerRet = ctx.freshTypeVar();
        const mIsAsync = Boolean(mNode.isAsync);
        const mRawRet = mIsAsync
            ? { kind: "Promise", value: mInnerRet }
            : mInnerRet;
        if (mIsAsync) trackedPromises.push(mRawRet);
        const mInfo = {
            name: `${displayName}.${mNode.name}`,
            methodName: mNode.name,
            llvmName: `js_cls_${safeCls}_${safeLlvmMember(mNode.name)}`,
            params: ["this", ...mNode.params],
            paramDefaults: [null, ...mNode.paramDefaults],
            rawParamTypes: mParamTypes,
            rawInnerReturnType: mInnerRet,
            rawReturnType: mRawRet,
            isAsync: mIsAsync,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: mNode,
        };
        replaceClassMember(classInfo.methods, mNode.name, mInfo);
    }

    for (const mNode of stmt.staticMethods ?? []) {
        const mParamTypes = mNode.params.map(() => ctx.freshTypeVar());
        const mInnerRet = ctx.freshTypeVar();
        const mIsAsync = Boolean(mNode.isAsync);
        const mRawRet = mIsAsync
            ? { kind: "Promise", value: mInnerRet }
            : mInnerRet;
        if (mIsAsync) trackedPromises.push(mRawRet);
        const mInfo = {
            name: `${displayName}.${mNode.name}`,
            methodName: mNode.name,
            llvmName: `js_cls_${safeCls}_s_${safeLlvmMember(mNode.name)}`,
            params: [...mNode.params],
            paramDefaults: [...mNode.paramDefaults],
            rawParamTypes: mParamTypes,
            rawInnerReturnType: mInnerRet,
            rawReturnType: mRawRet,
            isAsync: mIsAsync,
            isStatic: true,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: mNode,
        };
        replaceClassMember(classInfo.staticMethods, mNode.name, mInfo);
    }

    for (const gNode of stmt.getters ?? []) {
        const gInfo = {
            name: `${displayName}.get ${gNode.name}`,
            llvmName: `js_cls_${safeCls}_get_${safeLlvmMember(gNode.name)}`,
            params: ["this"],
            paramDefaults: [null],
            rawParamTypes: [classInfo.instanceType],
            rawInnerReturnType: ctx.freshTypeVar(),
            rawReturnType: ctx.freshTypeVar(),
            isAsync: false,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: gNode,
        };
        replaceClassMember(classInfo.getters, gNode.name, gInfo);
    }

    for (const sNode of stmt.setters ?? []) {
        const sInfo = {
            name: `${displayName}.set ${sNode.name}`,
            llvmName: `js_cls_${safeCls}_set_${safeLlvmMember(sNode.name)}`,
            params: ["this", ...sNode.params],
            paramDefaults: [null, ...sNode.paramDefaults],
            rawParamTypes: [
                classInfo.instanceType,
                ...sNode.params.map(() => ctx.freshTypeVar()),
            ],
            rawInnerReturnType: T_VOID,
            rawReturnType: T_VOID,
            isAsync: false,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: sNode,
        };
        replaceClassMember(classInfo.setters, sNode.name, sInfo);
    }

    for (const gNode of stmt.staticGetters ?? []) {
        const gInfo = {
            name: `${displayName}.static get ${gNode.name}`,
            llvmName: `js_cls_${safeCls}_sget_${safeLlvmMember(gNode.name)}`,
            params: [],
            paramDefaults: [],
            rawParamTypes: [],
            rawInnerReturnType: ctx.freshTypeVar(),
            rawReturnType: ctx.freshTypeVar(),
            isAsync: false,
            isStatic: true,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: gNode,
        };
        replaceClassMember(classInfo.staticGetters, gNode.name, gInfo);
    }

    for (const sNode of stmt.staticSetters ?? []) {
        const sInfo = {
            name: `${displayName}.static set ${sNode.name}`,
            llvmName: `js_cls_${safeCls}_sset_${safeLlvmMember(sNode.name)}`,
            params: [...sNode.params],
            paramDefaults: [...sNode.paramDefaults],
            rawParamTypes: sNode.params.map(() => ctx.freshTypeVar()),
            rawInnerReturnType: T_VOID,
            rawReturnType: T_VOID,
            isAsync: false,
            isStatic: true,
            hasValueReturn: false,
            paramSymbols: [],
            captures: [],
            captureSet: new Set(),
            paramTypes: null,
            returnType: null,
            innerReturnType: null,
            isMethod: true,
            isConstructor: false,
            classInfo,
            node: sNode,
        };
        replaceClassMember(classInfo.staticSetters, sNode.name, sInfo);
    }

    classes.set(internalName, classInfo);
    stmt.classInfo = classInfo;
    return classInfo;
}

export function hoistTopLevel(ctx, ast) {
    const { classes, functions, trackedPromises } = ctx;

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

            const innerRet = ctx.freshTypeVar();
            const isAsync = Boolean(stmt.isAsync);
            const rawRet = isAsync
                ? { kind: "Promise", value: innerRet }
                : innerRet;
            if (isAsync) trackedPromises.push(rawRet);
            const fnInfo = {
                name: stmt.name,
                llvmName: `js_fn_${safeLlvmIdent(stmt.name)}`,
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

            functions.set(stmt.name, fnInfo);
            stmt.fnInfo = fnInfo;
        }
    }
}
