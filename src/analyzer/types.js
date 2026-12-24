export const PrimitiveType = Object.freeze({
    NUMBER: "number",
    BIGINT: "bigint",
    BOOLEAN: "boolean",
    STRING: "string",
    REGEXP: "regexp",
    BUFFER: "buffer",
    VOID: "void",
    NULL: "null",
    UNDEFINED: "undefined",
});

export class SemanticError extends Error {
    constructor(message, line, col) {
        super(`Semantic error (${line}:${col}): ${message}`);
        this.name = "SemanticError";
        this.line = line;
        this.col = col;
    }
}

export const T_NUMBER = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.NUMBER,
});
export const T_BIGINT = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.BIGINT,
});
export const T_BOOLEAN = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.BOOLEAN,
});
export const T_STRING = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.STRING,
});
export const T_REGEXP = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.REGEXP,
});
export const T_BUFFER = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.BUFFER,
});
export const T_VOID = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.VOID,
});
export const T_NULL = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.NULL,
});
export const T_UNDEFINED = Object.freeze({
    kind: "Concrete",
    name: PrimitiveType.UNDEFINED,
});

export const ARRAY_METHODS = new Set([
    "push",
    "pop",
    "shift",
    "unshift",
    "reverse",
    "slice",
    "indexOf",
    "includes",
    "join",
    "toString",
    "forEach",
    "map",
    "filter",
    "reduce",
    "some",
    "every",
    "sort",
    "fill",
    "concat",
]);

export const STRING_ONLY_METHODS = new Set([
    "substring",
    "startsWith",
    "endsWith",
    "trim",
    "toUpperCase",
    "toLowerCase",
    "repeat",
    "split",
    "replace",
    "replaceAll",
    "charCodeAt",
    "charAt",
    "search",
    "match",
]);

export const STRING_METHODS = new Set([
    ...STRING_ONLY_METHODS,
    "slice",
    "indexOf",
    "includes",
]);

export const MATH_CONSTANTS = new Map([
    ["PI", Math.PI],
    ["E", Math.E],
    ["LN2", Math.LN2],
    ["LN10", Math.LN10],
    ["LOG2E", Math.LOG2E],
    ["LOG10E", Math.LOG10E],
    ["SQRT2", Math.SQRT2],
    ["SQRT1_2", Math.SQRT1_2],
]);

export const NUMBER_CONSTANTS = new Map([
    ["MAX_SAFE_INTEGER", Number.MAX_SAFE_INTEGER],
    ["MIN_SAFE_INTEGER", Number.MIN_SAFE_INTEGER],
    ["MAX_VALUE", Number.MAX_VALUE],
    ["MIN_VALUE", Number.MIN_VALUE],
    ["EPSILON", Number.EPSILON],
    ["NaN", Number.NaN],
    ["POSITIVE_INFINITY", Number.POSITIVE_INFINITY],
    ["NEGATIVE_INFINITY", Number.NEGATIVE_INFINITY],
]);

export const BUILTIN_ERROR_NAMES = new Set([
    "Error",
    "TypeError",
    "ReferenceError",
    "SyntaxError",
    "RangeError",
    "EvalError",
    "URIError",
]);

export const MATH_UNARY_METHODS = new Set([
    "abs",
    "floor",
    "ceil",
    "round",
    "trunc",
    "sqrt",
    "cbrt",
    "sin",
    "cos",
    "tan",
    "asin",
    "acos",
    "atan",
    "sinh",
    "cosh",
    "tanh",
    "asinh",
    "acosh",
    "atanh",
    "log",
    "log2",
    "log10",
    "log1p",
    "exp",
    "expm1",
    "sign",
    "fround",
    "clz32",
]);

export function isNullishType(t) {
    return (
        t.kind === "Concrete" &&
        (t.name === PrimitiveType.NULL || t.name === PrimitiveType.UNDEFINED)
    );
}

export function createOpaqueType(name, typeArgs = []) {
    return { kind: "Opaque", name, typeArgs };
}

export function createErrorType(open = false) {
    return {
        kind: "Object",
        fields: new Map([
            ["message", T_STRING],
            ["name", T_STRING],
        ]),
        open,
        redirect: null,
    };
}

export function safeLlvmIdent(name) {
    return name.replace(
        /[^a-zA-Z0-9_$]/gu,
        (ch) => `_u${ch.codePointAt(0).toString(16)}_`,
    );
}

export function safeLlvmMember(name) {
    return safeLlvmIdent(name.replace(/^#/, "priv_"));
}

export class Scope {
    constructor(parent = null) {
        this.parent = parent;
        this.variables = new Map();
    }

    define(name, symbol, line, col) {
        if (this.variables.has(name)) {
            throw new SemanticError(
                `Variable '${name}' is already declared in this scope`,
                line,
                col,
            );
        }
        this.variables.set(name, symbol);
    }

    lookup(name) {
        if (this.variables.has(name)) {
            return this.variables.get(name);
        }
        return this.parent ? this.parent.lookup(name) : null;
    }
}

export function resolve(type) {
    if (type.kind === "TypeVar" && type.instance !== null) {
        type.instance = resolve(type.instance);
        return type.instance;
    }
    if (type.kind === "Object" && type.redirect !== null) {
        type.redirect = resolve(type.redirect);
        return type.redirect;
    }
    return type;
}

export function occursIn(typeVar, type, visited = new Set()) {
    const t = resolve(type);
    if (t === typeVar) return true;
    if (visited.has(t)) return false;
    visited.add(t);
    if (t.kind === "Array") return occursIn(typeVar, t.elem, visited);
    if (t.kind === "Tuple")
        return t.elems.some((e) => occursIn(typeVar, e, visited));
    if (t.kind === "Map")
        return (
            occursIn(typeVar, t.key, visited) ||
            occursIn(typeVar, t.val, visited)
        );
    if (t.kind === "Set") return occursIn(typeVar, t.elem, visited);
    if (t.kind === "Promise") return occursIn(typeVar, t.value, visited);
    if (t.kind === "Nullable") return occursIn(typeVar, t.inner, visited);
    if (t.kind === "Opaque") {
        return (t.typeArgs ?? []).some((a) => occursIn(typeVar, a, visited));
    }
    if (t.kind === "Object") {
        for (const v of t.fields.values()) {
            if (occursIn(typeVar, v, visited)) return true;
        }
        return false;
    }
    if (t.kind === "Fn") {
        return (
            t.params.some((p) => occursIn(typeVar, p, visited)) ||
            occursIn(typeVar, t.ret, visited)
        );
    }
    return false;
}

export function lookupClassField(classInfo, propName) {
    let cur = classInfo;
    while (cur !== null) {
        if (cur.ownFields.has(propName)) return cur.ownFields.get(propName);
        cur = cur.superClass;
    }
    return null;
}

export function lookupClassMethod(classInfo, methodName) {
    let cur = classInfo;
    while (cur !== null) {
        if (cur.methods.has(methodName)) return cur.methods.get(methodName);
        cur = cur.superClass;
    }
    return null;
}

export function lookupClassGetter(classInfo, propName) {
    let cur = classInfo;
    while (cur !== null) {
        if (cur.getters.has(propName)) return cur.getters.get(propName);
        cur = cur.superClass;
    }
    return null;
}

export function lookupClassSetter(classInfo, propName) {
    let cur = classInfo;
    while (cur !== null) {
        if (cur.setters.has(propName)) return cur.setters.get(propName);
        cur = cur.superClass;
    }
    return null;
}

export function isSubclassOf(child, ancestor) {
    let cur = child;
    while (cur !== null) {
        if (cur === ancestor) return true;
        cur = cur.superClass;
    }
    return false;
}

export function findCommonSuperclass(a, b) {
    if (a === b) return a;
    const ancestors = new Set();
    let cur = a;
    while (cur !== null) {
        ancestors.add(cur);
        cur = cur.superClass;
    }
    cur = b;
    while (cur !== null) {
        if (ancestors.has(cur)) return cur;
        cur = cur.superClass;
    }
    return null;
}

export function formatType(type, visited = new Set()) {
    const t = resolve(type);
    if (visited.has(t)) return "<recursive>";
    if (t.kind === "Concrete") return t.name;
    if (t.kind === "Class") return t.classInfo.name;
    if (t.kind === "ClassCtor")
        return `class ${t.classInfo.displayName ?? t.classInfo.name}`;
    visited.add(t);
    let out;
    if (t.kind === "Array") out = `Array<${formatType(t.elem, visited)}>`;
    else if (t.kind === "Tuple")
        out = `[${t.elems.map((e) => formatType(e, visited)).join(", ")}]`;
    else if (t.kind === "Map")
        out = `Map<${formatType(t.key, visited)}, ${formatType(t.val, visited)}>`;
    else if (t.kind === "Set") out = `Set<${formatType(t.elem, visited)}>`;
    else if (t.kind === "Promise")
        out = `Promise<${formatType(t.value, visited)}>`;
    else if (t.kind === "Nullable")
        out = `Nullable<${formatType(t.inner, visited)}>`;
    else if (t.kind === "Opaque") {
        out =
            t.typeArgs && t.typeArgs.length > 0
                ? `${t.name}<${t.typeArgs.map((a) => formatType(a, visited)).join(", ")}>`
                : t.name;
    } else if (t.kind === "Object") {
        const parts = [];
        for (const [k, v] of t.fields.entries()) {
            parts.push(`${k}: ${formatType(v, visited)}`);
        }
        out = `{ ${parts.join(", ")} }`;
    } else if (t.kind === "Fn") {
        out = `(${t.params.map((p) => formatType(p, visited)).join(", ")}) => ${formatType(t.ret, visited)}`;
    } else {
        out = `<unknown #${t.id}>`;
    }
    visited.delete(t);
    return out;
}

export function unify(a, b, node) {
    const t1 = resolve(a);
    const t2 = resolve(b);

    if (t1 === t2) return;

    if (t1.kind === "TypeVar") {
        if (occursIn(t1, t2)) {
            throw new SemanticError(
                "Infinite recursive type detected",
                node.line,
                node.col,
            );
        }
        t1.instance = t2;
        return;
    }

    if (t2.kind === "TypeVar") {
        if (occursIn(t2, t1)) {
            throw new SemanticError(
                "Infinite recursive type detected",
                node.line,
                node.col,
            );
        }
        t2.instance = t1;
        return;
    }

    if (
        t1.kind === "Concrete" &&
        t2.kind === "Concrete" &&
        t1.name === t2.name
    ) {
        return;
    }

    if (t1.kind === "ClassCtor" && t2.kind === "ClassCtor") {
        if (t1.classInfo === t2.classInfo) return;
        throw new SemanticError(
            `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
            node.line,
            node.col,
        );
    }

    if (t1.kind === "Class" && t2.kind === "Class") {
        if (
            t1.classInfo === t2.classInfo ||
            isSubclassOf(t2.classInfo, t1.classInfo)
        ) {
            return;
        }
        throw new SemanticError(
            `Type mismatch: expected '${t1.classInfo.name}', got '${t2.classInfo.name}'`,
            node.line,
            node.col,
        );
    }

    if (t1.kind === "Object" && t1.open && t2.kind === "Class") {
        for (const [k, v1] of t1.fields.entries()) {
            const getter = lookupClassGetter(t2.classInfo, k);
            const fieldType = getter
                ? getter.rawReturnType
                : lookupClassField(t2.classInfo, k);
            if (!fieldType) {
                throw new SemanticError(
                    `Property '${k}' does not exist on class '${t2.classInfo.name}'`,
                    node.line,
                    node.col,
                );
            }
            unify(v1, fieldType, node);
        }
        t1.redirect = t2;
        return;
    }

    if (t2.kind === "Object" && t2.open && t1.kind === "Class") {
        for (const [k, v2] of t2.fields.entries()) {
            const getter = lookupClassGetter(t1.classInfo, k);
            const fieldType = getter
                ? getter.rawReturnType
                : lookupClassField(t1.classInfo, k);
            if (!fieldType) {
                throw new SemanticError(
                    `Property '${k}' does not exist on class '${t1.classInfo.name}'`,
                    node.line,
                    node.col,
                );
            }
            unify(fieldType, v2, node);
        }
        t2.redirect = t1;
        return;
    }

    if (t1.kind === "Array" && t2.kind === "Array") {
        const e1 = resolve(t1.elem);
        const e2 = resolve(t2.elem);
        if (
            e1.kind === "Nullable" &&
            e2.kind !== "Nullable" &&
            e2.kind !== "TypeVar"
        ) {
            unify(e1.inner, e2, node);
            t2.elem = e1;
            return;
        }
        if (
            e2.kind === "Nullable" &&
            e1.kind !== "Nullable" &&
            e1.kind !== "TypeVar"
        ) {
            unify(e2.inner, e1, node);
            t1.elem = e2;
            return;
        }
        unify(t1.elem, t2.elem, node);
        return;
    }

    if (t1.kind === "Tuple" && t2.kind === "Tuple") {
        if (t1.elems.length !== t2.elems.length) {
            throw new SemanticError(
                `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
                node.line,
                node.col,
            );
        }
        for (let i = 0; i < t1.elems.length; i++) {
            unify(t1.elems[i], t2.elems[i], node);
        }
        return;
    }

    if (t1.kind === "Map" && t2.kind === "Map") {
        unify(t1.key, t2.key, node);
        unify(t1.val, t2.val, node);
        return;
    }

    if (t1.kind === "Set" && t2.kind === "Set") {
        unify(t1.elem, t2.elem, node);
        return;
    }

    if (t1.kind === "Promise" && t2.kind === "Promise") {
        unify(t1.value, t2.value, node);
        return;
    }

    if (t1.kind === "Nullable" && t2.kind === "Nullable") {
        unify(t1.inner, t2.inner, node);
        return;
    }

    if (t1.kind === "Opaque" && t2.kind === "Opaque") {
        if (
            t1.name !== t2.name ||
            (t1.typeArgs?.length ?? 0) !== (t2.typeArgs?.length ?? 0)
        ) {
            throw new SemanticError(
                `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
                node.line,
                node.col,
            );
        }
        const a1 = t1.typeArgs ?? [];
        const a2 = t2.typeArgs ?? [];
        for (let i = 0; i < a1.length; i++) {
            unify(a1[i], a2[i], node);
        }
        return;
    }

    if (t1.kind === "Object" && t2.kind === "Object") {
        if (t1.open && t2.open) {
            t2.redirect = t1;
            try {
                for (const [k, v2] of t2.fields.entries()) {
                    if (t1.fields.has(k)) {
                        unify(t1.fields.get(k), v2, node);
                    } else {
                        t1.fields.set(k, v2);
                    }
                }
            } catch (err) {
                t2.redirect = null;
                throw err;
            }
            return;
        }

        if (t1.open && !t2.open) {
            for (const [k, v1] of t1.fields.entries()) {
                if (!t2.fields.has(k)) {
                    throw new SemanticError(
                        `Property '${k}' does not exist on object type '${formatType(t2)}'`,
                        node.line,
                        node.col,
                    );
                }
                unify(v1, t2.fields.get(k), node);
            }
            t1.redirect = t2;
            return;
        }

        if (!t1.open && t2.open) {
            for (const [k, v2] of t2.fields.entries()) {
                if (!t1.fields.has(k)) {
                    throw new SemanticError(
                        `Property '${k}' does not exist on object type '${formatType(t1)}'`,
                        node.line,
                        node.col,
                    );
                }
                unify(t1.fields.get(k), v2, node);
            }
            t2.redirect = t1;
            return;
        }

        if (t1.fields.size !== t2.fields.size) {
            throw new SemanticError(
                `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
                node.line,
                node.col,
            );
        }
        for (const [k, v1] of t1.fields.entries()) {
            if (!t2.fields.has(k)) {
                throw new SemanticError(
                    `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
                    node.line,
                    node.col,
                );
            }
            unify(v1, t2.fields.get(k), node);
        }
        return;
    }

    if (t1.kind === "Fn" && t2.kind === "Fn") {
        if (t1.params.length !== t2.params.length) {
            throw new SemanticError(
                `Function arity mismatch: expected ${t1.params.length} parameter(s), got ${t2.params.length}`,
                node.line,
                node.col,
            );
        }
        for (let i = 0; i < t1.params.length; i++) {
            unify(t1.params[i], t2.params[i], node);
        }
        unify(t1.ret, t2.ret, node);
        return;
    }

    throw new SemanticError(
        `Type mismatch: expected '${formatType(t1)}', got '${formatType(t2)}'`,
        node.line,
        node.col,
    );
}

export function checkAssignable(target, source, node) {
    const t = resolve(target);
    const s = resolve(source);
    if (t.kind === "Nullable") {
        if (isNullishType(s)) return;
        if (s.kind === "Nullable") {
            unify(t.inner, s.inner, node);
            return;
        }
        if (s.kind !== "TypeVar") {
            unify(t.inner, s, node);
            return;
        }
    }
    if (
        t.kind === "Opaque" &&
        s.kind === "Opaque" &&
        t.name === "Blob" &&
        s.name === "File"
    ) {
        return;
    }
    if (
        s.kind === "Nullable" &&
        t.kind !== "TypeVar" &&
        t.kind !== "Nullable"
    ) {
        throw new SemanticError(
            `Cannot assign nullable type '${formatType(s)}' to '${formatType(t)}'; handle null/undefined with '??' first`,
            node.line,
            node.col,
        );
    }
    unify(t, s, node);
}

export function analyzeCompoundAssign(
    ctx,
    targetType,
    valueType,
    op,
    node,
    valueNode = node,
) {
    if (op === "=") {
        checkAssignable(targetType, valueType, node);
    } else if (op === "??=") {
        const resolvedTarget = resolve(targetType);
        if (resolvedTarget.kind === "Nullable") {
            unify(resolvedTarget.inner, valueType, valueNode);
        } else {
            unify(targetType, valueType, node);
        }
    } else if (op === "+=") {
        unify(targetType, valueType, node);
        ctx.constraints.push({
            kind: "Addable",
            type: targetType,
            node,
        });
    } else if (op === "&&=" || op === "||=") {
        unify(T_BOOLEAN, targetType, node);
        unify(T_BOOLEAN, valueType, valueNode);
    } else {
        unify(T_NUMBER, targetType, node);
        unify(T_NUMBER, valueType, valueNode);
    }
}

export function analyzeFixedArgs(
    ctx,
    label,
    rawParamTypes,
    paramDefaults,
    args,
    paramOffset,
    scope,
    node,
    { argTypes = null, checkNonVoid = false, nonVoidLabel = null } = {},
) {
    const expectedMax = rawParamTypes.length - paramOffset;
    if (args.length > expectedMax) {
        throw new SemanticError(
            `${label} expects ${expectedMax} argument(s), got ${args.length}`,
            node.line,
            node.col,
        );
    }
    const defaultArgNodes = [];
    for (let i = args.length; i < expectedMax; i++) {
        const defNode = paramDefaults[i + paramOffset];
        if (defNode === null) {
            throw new SemanticError(
                `${label} expects ${expectedMax} argument(s), got ${args.length}`,
                node.line,
                node.col,
            );
        }
        defaultArgNodes.push(defNode);
    }
    for (let i = 0; i < args.length; i++) {
        const argType =
            argTypes !== null
                ? argTypes[i]
                : ctx.analyzeExpression(args[i], scope);
        if (checkNonVoid) {
            if (argTypes !== null) {
                const resolvedArg = resolve(argType);
                if (
                    resolvedArg.kind === "Concrete" &&
                    resolvedArg.name === PrimitiveType.VOID
                ) {
                    throw new SemanticError(
                        `Cannot pass 'void' as argument ${i + 1} to '${nonVoidLabel}'`,
                        args[i].line,
                        args[i].col,
                    );
                }
            } else {
                ctx.constraints.push({
                    kind: "NonVoid",
                    type: argType,
                    message: `Cannot pass 'void' as argument ${i + 1} to '${nonVoidLabel}'`,
                    node: args[i],
                });
            }
        }
        checkAssignable(rawParamTypes[i + paramOffset], argType, args[i]);
    }
    return defaultArgNodes;
}

export function finalizeType(raw, node, errMsg) {
    const t = resolve(raw);
    if (t.kind === "Concrete") return t.name;
    if (t.kind === "Class") return { kind: "Class", classInfo: t.classInfo };
    if (t.kind === "ClassCtor")
        return { kind: "ClassCtor", classInfo: t.classInfo };
    if (t.kind === "Array") {
        return { kind: "Array", elem: finalizeType(t.elem, node, errMsg) };
    }
    if (t.kind === "Tuple") {
        return {
            kind: "Tuple",
            elems: t.elems.map((e) => finalizeType(e, node, errMsg)),
        };
    }
    if (t.kind === "Map") {
        return {
            kind: "Map",
            key: finalizeType(t.key, node, errMsg),
            val: finalizeType(t.val, node, errMsg),
        };
    }
    if (t.kind === "Set") {
        return { kind: "Set", elem: finalizeType(t.elem, node, errMsg) };
    }
    if (t.kind === "Promise") {
        return { kind: "Promise", value: finalizeType(t.value, node, errMsg) };
    }
    if (t.kind === "Nullable") {
        const inner = resolve(t.inner);
        if (inner.kind === "TypeVar") {
            return { kind: "Nullable", inner: PrimitiveType.VOID };
        }
        return { kind: "Nullable", inner: finalizeType(t.inner, node, errMsg) };
    }
    if (t.kind === "Opaque") {
        return {
            kind: "Opaque",
            name: t.name,
            typeArgs: (t.typeArgs ?? []).map((a) => {
                const ra = resolve(a);
                if (ra.kind === "TypeVar" && t.name === "EventEmitter") {
                    return PrimitiveType.VOID;
                }
                return finalizeType(a, node, errMsg);
            }),
        };
    }
    if (t.kind === "Object") {
        const fields = new Map();
        for (const [k, v] of t.fields.entries()) {
            fields.set(k, finalizeType(v, node, errMsg));
        }
        const res = {
            kind: "Object",
            fields,
            getterKeys: t.getterKeys ?? new Set(),
        };
        if (t.setters && t.setters.size > 0) {
            const setters = new Map();
            for (const [k, v] of t.setters.entries()) {
                setters.set(k, finalizeType(v, node, errMsg));
            }
            res.setters = setters;
        }
        return res;
    }
    if (t.kind === "Fn") {
        return {
            kind: "Fn",
            params: t.params.map((p) => finalizeType(p, node, errMsg)),
            ret: finalizeType(t.ret, node, errMsg),
        };
    }
    throw new SemanticError(errMsg, node ? node.line : 0, node ? node.col : 0);
}
