import { PrimitiveType } from "../analyzer.js";
import { safeLlvmIdent } from "../analyzer/types.js";

export function isFnType(type) {
    return typeof type === "object" && type !== null && type.kind === "Fn";
}

export function isArrayType(type) {
    return typeof type === "object" && type !== null && type.kind === "Array";
}

export function isTupleType(type) {
    return typeof type === "object" && type !== null && type.kind === "Tuple";
}

export function isObjectType(type) {
    return typeof type === "object" && type !== null && type.kind === "Object";
}

export function isClassType(type) {
    return typeof type === "object" && type !== null && type.kind === "Class";
}

export function isClassCtorType(type) {
    return (
        typeof type === "object" && type !== null && type.kind === "ClassCtor"
    );
}

export function isMapType(type) {
    return typeof type === "object" && type !== null && type.kind === "Map";
}

export function isSetType(type) {
    return typeof type === "object" && type !== null && type.kind === "Set";
}

export function isPromiseType(type) {
    return typeof type === "object" && type !== null && type.kind === "Promise";
}

export function isOpaqueType(type) {
    return typeof type === "object" && type !== null && type.kind === "Opaque";
}

export function isNullableType(type) {
    return (
        typeof type === "object" && type !== null && type.kind === "Nullable"
    );
}

export function isNullishType(type) {
    return type === PrimitiveType.NULL || type === PrimitiveType.UNDEFINED;
}

export function typeofName(type) {
    if (isFnType(type) || isClassCtorType(type)) return "function";
    if (type === PrimitiveType.NUMBER) return "number";
    if (type === PrimitiveType.BIGINT) return "bigint";
    if (type === PrimitiveType.STRING) return "string";
    if (type === PrimitiveType.BOOLEAN) return "boolean";
    if (type === PrimitiveType.UNDEFINED || type === PrimitiveType.VOID)
        return "undefined";
    if (
        type &&
        typeof type === "object" &&
        (type.kind === "Fn" || type.kind === "ClassCtor")
    )
        return "function";
    return "object";
}

export function mapKeyKind(keyType) {
    if (keyType === PrimitiveType.NUMBER) return 0;
    if (keyType === PrimitiveType.STRING) return 1;
    if (keyType === PrimitiveType.BOOLEAN) return 2;
    throw new Error(`Unsupported Map/Set key type: ${JSON.stringify(keyType)}`);
}

export function toLlvmType(type) {
    if (isFnType(type)) return "{ ptr, ptr }";
    if (isNullableType(type)) {
        if (type.inner === PrimitiveType.VOID) return "i8";
        return `{ i8, ${toLlvmType(type.inner)} }`;
    }
    if (
        isArrayType(type) ||
        isTupleType(type) ||
        isObjectType(type) ||
        isClassType(type) ||
        isClassCtorType(type) ||
        isMapType(type) ||
        isSetType(type) ||
        isPromiseType(type) ||
        isOpaqueType(type)
    )
        return "ptr";
    switch (type) {
        case PrimitiveType.NUMBER:
            return "double";
        case PrimitiveType.BIGINT:
            return "ptr";
        case PrimitiveType.REGEXP:
            return "ptr";
        case PrimitiveType.BUFFER:
            return "ptr";
        case PrimitiveType.BOOLEAN:
            return "i1";
        case PrimitiveType.STRING:
            return "ptr";
        case PrimitiveType.VOID:
            return "void";
        case PrimitiveType.NULL:
        case PrimitiveType.UNDEFINED:
            return "i8";
        default:
            throw new Error(`Unknown type: ${JSON.stringify(type)}`);
    }
}

export function alignOf(type) {
    if (isNullableType(type)) return type.inner === PrimitiveType.VOID ? 1 : 8;
    if (
        isFnType(type) ||
        isArrayType(type) ||
        isTupleType(type) ||
        isObjectType(type) ||
        isClassType(type) ||
        isClassCtorType(type) ||
        isMapType(type) ||
        isSetType(type) ||
        isPromiseType(type) ||
        isOpaqueType(type)
    )
        return 8;
    switch (type) {
        case PrimitiveType.NUMBER:
            return 8;
        case PrimitiveType.STRING:
            return 8;
        case PrimitiveType.BOOLEAN:
        case PrimitiveType.NULL:
        case PrimitiveType.UNDEFINED:
            return 1;
        default:
            return 8;
    }
}

export function sizeOf(type) {
    if (isFnType(type)) return 16;
    if (isNullableType(type))
        return type.inner === PrimitiveType.VOID ? 8 : 8 + sizeOf(type.inner);
    return 8;
}

export function zeroValueOf(type) {
    if (isFnType(type) || isNullableType(type)) return "zeroinitializer";
    if (
        isArrayType(type) ||
        isTupleType(type) ||
        isObjectType(type) ||
        isClassType(type) ||
        isClassCtorType(type) ||
        isMapType(type) ||
        isSetType(type) ||
        isPromiseType(type) ||
        isOpaqueType(type)
    )
        return "null";
    switch (type) {
        case PrimitiveType.NUMBER:
            return "0.0";
        case PrimitiveType.BIGINT:
            return "null";
        case PrimitiveType.REGEXP:
            return "null";
        case PrimitiveType.BUFFER:
            return "null";
        case PrimitiveType.BOOLEAN:
            return "false";
        case PrimitiveType.STRING:
            return "null";
        case PrimitiveType.NULL:
            return "0";
        case PrimitiveType.UNDEFINED:
            return "2";
        default:
            throw new Error(`No zero value for type: ${JSON.stringify(type)}`);
    }
}

const classLayoutCache = new WeakMap();
const objectLayoutCache = new WeakMap();
const tupleLayoutCache = new WeakMap();

export function getTupleLayout(tupleType) {
    const cached = tupleLayoutCache.get(tupleType);
    if (cached) return cached;
    const fields = [];
    let offset = 0;
    for (let i = 0; i < tupleType.elems.length; i++) {
        const type = tupleType.elems[i];
        const sz = sizeOf(type);
        fields.push({
            index: i,
            type,
            offset,
            size: sz,
            llvmType: toLlvmType(type),
            align: alignOf(type),
        });
        offset += sz;
    }
    const layout = { fields, totalSize: offset > 0 ? offset : 8 };
    tupleLayoutCache.set(tupleType, layout);
    return layout;
}

export function getClassLayout(classInfo) {
    const cached = classLayoutCache.get(classInfo);
    if (cached) return cached;

    const chain = [];
    let cur = classInfo;
    while (cur !== null) {
        chain.unshift(cur);
        cur = cur.superClass;
    }

    const fieldMap = new Map();
    const insertionOrderKeys = [];
    let offset = 8; // bytes [0..7] store vtable ptr (offset 0 of vtable holds i64 classId)

    for (const cls of chain) {
        const ownKeys = [...cls.resolvedOwnFields.keys()];
        for (const key of ownKeys) {
            insertionOrderKeys.push(key);
        }
        const sortedOwnKeys = [...ownKeys].sort();
        for (const key of sortedOwnKeys) {
            const type = cls.resolvedOwnFields.get(key);
            const sz = sizeOf(type);
            fieldMap.set(key, {
                key,
                type,
                offset,
                size: sz,
                llvmType: toLlvmType(type),
                align: alignOf(type),
            });
            offset += sz;
        }
    }

    // Build inherited virtual method/getter/setter table preserving parent slot indices
    const vtableMethods = [];
    const vtableSlotMap = new Map();
    const addVtableEntries = (map, kind) => {
        for (const [name, mInfo] of map.entries()) {
            if (name.startsWith("#")) continue;
            const key = `${kind}:${name}`;
            if (vtableSlotMap.has(key)) {
                const idx = vtableSlotMap.get(key);
                vtableMethods[idx] = {
                    key,
                    kind,
                    name,
                    mInfo,
                    baseInfo: vtableMethods[idx].baseInfo,
                };
            } else {
                vtableSlotMap.set(key, vtableMethods.length);
                vtableMethods.push({
                    key,
                    kind,
                    name,
                    mInfo,
                    baseInfo: mInfo,
                });
            }
        }
    };
    for (const cls of chain) {
        addVtableEntries(cls.methods, "method");
        addVtableEntries(cls.getters, "getter");
        addVtableEntries(cls.setters, "setter");
    }

    const layout = {
        vtableName: `js_vtable_${safeLlvmIdent(classInfo.name)}`,
        vtableMethods,
        vtableSlotMap,
        fieldMap,
        insertionOrderKeys,
        totalSize: offset > 0 ? offset : 8,
    };
    classLayoutCache.set(classInfo, layout);
    return layout;
}

export function hasOverridingSubclass(classInfo, kind, name) {
    if (!classInfo || name.startsWith("#")) return false;
    const mapProp =
        kind === "getter"
            ? "getters"
            : kind === "setter"
              ? "setters"
              : "methods";
    const stack = [...(classInfo.subClasses ?? [])];
    while (stack.length > 0) {
        const sub = stack.pop();
        if (sub[mapProp]?.has(name)) return true;
        if (sub.subClasses) {
            for (const child of sub.subClasses) stack.push(child);
        }
    }
    return false;
}

export function getVirtualSlot(recvClassInfo, kind, name) {
    if (!recvClassInfo || !hasOverridingSubclass(recvClassInfo, kind, name)) {
        return null;
    }
    const layout = getClassLayout(recvClassInfo);
    const key = `${kind}:${name}`;
    if (!layout.vtableSlotMap.has(key)) return null;
    const slotIndex = layout.vtableSlotMap.get(key);
    return {
        slotIndex,
        byteOffset: 16 + slotIndex * 8,
        entry: layout.vtableMethods[slotIndex],
    };
}

export function getObjectLayout(objType) {
    const cached = objectLayoutCache.get(objType);
    if (cached) return cached;

    const sortedKeys = [...objType.fields.keys()].sort();
    const fieldMap = new Map();
    let offset = 0;

    for (const key of sortedKeys) {
        const type = objType.fields.get(key);
        const sz = sizeOf(type);
        fieldMap.set(key, {
            key,
            type,
            offset,
            size: sz,
            llvmType: toLlvmType(type),
            align: alignOf(type),
        });
        offset += sz;
    }

    const setterMap = new Map();
    if (objType.setters && objType.setters.size > 0) {
        for (const key of [...objType.setters.keys()].sort()) {
            const type = objType.setters.get(key);
            const sz = sizeOf(type);
            setterMap.set(key, {
                key,
                type,
                offset,
                size: sz,
                llvmType: toLlvmType(type),
                align: alignOf(type),
            });
            offset += sz;
        }
    }

    const layout = {
        fieldMap,
        setterMap,
        totalSize: offset > 0 ? offset : 8,
    };
    objectLayoutCache.set(objType, layout);
    return layout;
}

export function getStructLayout(type) {
    if (isClassType(type)) return getClassLayout(type.classInfo);
    return getObjectLayout(type);
}

export function formatDouble(value) {
    if (Number.isNaN(value)) return "0x7FF8000000000000";
    if (value === Number.POSITIVE_INFINITY) return "0x7FF0000000000000";
    if (value === Number.NEGATIVE_INFINITY) return "0xFFF0000000000000";
    if (Object.is(value, -0)) return "-0.0";
    if (Math.abs(value) > 1e100 || (value !== 0 && Math.abs(value) < 1e-100)) {
        const buf = new ArrayBuffer(8);
        new DataView(buf).setFloat64(0, value, false);
        const hi = new DataView(buf)
            .getUint32(0, false)
            .toString(16)
            .toUpperCase()
            .padStart(8, "0");
        const lo = new DataView(buf)
            .getUint32(4, false)
            .toString(16)
            .toUpperCase()
            .padStart(8, "0");
        return `0x${hi}${lo}`;
    }
    const str = String(value);
    if (str.includes("e") || str.includes("E")) {
        return str.includes(".") ? str : str.replace(/[eE]/, ".0e");
    }
    return str.includes(".") ? str : `${str}.0`;
}

export function encodeLlvmString(str) {
    const bytes = Buffer.from(str, "utf8");
    let escaped = "";
    for (const byte of bytes) {
        if (byte >= 0x20 && byte <= 0x7e && byte !== 0x22 && byte !== 0x5c) {
            escaped += String.fromCharCode(byte);
        } else {
            escaped += `\\${byte.toString(16).toUpperCase().padStart(2, "0")}`;
        }
    }
    return {
        length: bytes.length + 1,
        literal: `c"${escaped}\\00"`,
    };
}
