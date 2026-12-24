import fs from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { tokenize } from "./lexer.js";
import { parse } from "./parser.js";
import { walkAst } from "./ast-walk.js";
import { builtinRegistry } from "./builtins/registry.js";

const NODE_BUILTINS = new Set(builtinModules);
function makeVirtualBuiltin(desc) {
    const exports = new Map([["default", desc.defaultIdent]]);
    for (const name of desc.exports) {
        exports.set(name, `${desc.prefix}${name}`);
    }
    return {
        isBuiltin: true,
        absPath: desc.absPath,
        source: "",
        ast: { type: "Program", body: [] },
        imports: [],
        reExports: [],
        cjsDeps: new Map(),
        cjsHasModuleExports: false,
        exports,
        namespaces: new Map(),
    };
}
const MODULE_EXTENSIONS = [".js", ".mjs", ".cjs"];

export class ModuleError extends Error {
    constructor(message) {
        super(`Module error: ${message}`);
        this.name = "ModuleError";
    }
}

function isFile(filePath) {
    try {
        return fs.statSync(filePath).isFile();
    } catch {
        return false;
    }
}

function isDirectory(dirPath) {
    try {
        return fs.statSync(dirPath).isDirectory();
    } catch {
        return false;
    }
}

function readPackageJson(dirPath) {
    const pkgPath = path.join(dirPath, "package.json");
    if (!isFile(pkgPath)) return null;
    try {
        return JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    } catch {
        return null;
    }
}

function resolveFileOrDir(base) {
    if (isFile(base)) return base;
    for (const ext of MODULE_EXTENSIONS) {
        if (!base.endsWith(ext) && isFile(base + ext)) return base + ext;
    }
    if (isDirectory(base)) {
        const pkg = readPackageJson(base);
        if (pkg && typeof pkg.main === "string" && pkg.main.length > 0) {
            const mainResolved = resolveFileOrDir(path.resolve(base, pkg.main));
            if (mainResolved) return mainResolved;
        }
        for (const ext of MODULE_EXTENSIONS) {
            const idx = path.join(base, `index${ext}`);
            if (isFile(idx)) return idx;
        }
    }
    return null;
}

function splitPackageSpecifier(specifier) {
    if (!specifier || specifier.startsWith(".") || path.isAbsolute(specifier)) {
        return null;
    }
    const parts = specifier.split("/");
    if (specifier.startsWith("@")) {
        if (parts.length < 2) return null;
        const pkgName = `${parts[0]}/${parts[1]}`;
        const rest = parts.slice(2).join("/");
        return { pkgName, rest, subpath: rest ? `./${rest}` : "." };
    }
    const pkgName = parts[0];
    const rest = parts.slice(1).join("/");
    return { pkgName, rest, subpath: rest ? `./${rest}` : "." };
}

function pickExportTarget(target, preferRequire) {
    if (typeof target === "string") return target;
    if (Array.isArray(target)) {
        for (const entry of target) {
            const picked = pickExportTarget(entry, preferRequire);
            if (picked) return picked;
        }
        return null;
    }
    if (target && typeof target === "object") {
        const conditions = preferRequire
            ? ["require", "node", "default", "module", "import"]
            : ["import", "module", "node", "default", "require"];
        for (const cond of conditions) {
            if (Object.hasOwn(target, cond)) {
                const picked = pickExportTarget(target[cond], preferRequire);
                if (picked) return picked;
            }
        }
    }
    return null;
}

function resolvePackageExports(exportsField, subpath, preferRequire) {
    if (typeof exportsField === "string" || Array.isArray(exportsField)) {
        return subpath === "."
            ? pickExportTarget(exportsField, preferRequire)
            : null;
    }
    if (!exportsField || typeof exportsField !== "object") return null;

    const keys = Object.keys(exportsField);
    const hasSubpathKeys = keys.some((k) => k.startsWith("."));
    if (!hasSubpathKeys) {
        return subpath === "."
            ? pickExportTarget(exportsField, preferRequire)
            : null;
    }
    if (Object.hasOwn(exportsField, subpath)) {
        return pickExportTarget(exportsField[subpath], preferRequire);
    }

    // Wildcard pattern exports (e.g. "./*": "./src/*.js")
    for (const key of keys) {
        const starIdx = key.indexOf("*");
        if (starIdx === -1) continue;
        const prefix = key.slice(0, starIdx);
        const suffix = key.slice(starIdx + 1);
        if (
            subpath.startsWith(prefix) &&
            subpath.endsWith(suffix) &&
            subpath.length >= prefix.length + suffix.length
        ) {
            const matched = subpath.slice(
                prefix.length,
                subpath.length - suffix.length,
            );
            const rawTarget = pickExportTarget(
                exportsField[key],
                preferRequire,
            );
            if (rawTarget) return rawTarget.replaceAll("*", matched);
        }
    }
    return null;
}

function resolveImportPath(
    fromFile,
    specifier,
    { preferRequire = false } = {},
) {
    if (specifier.startsWith("node:")) {
        const bare = specifier.slice(5);
        if (builtinRegistry.resolveModule(bare)) {
            return `node:${bare}`;
        }
        throw new ModuleError(
            `Node.js built-in module '${specifier}' is not supported yet (imported from '${fromFile}')`,
        );
    }

    if (
        specifier.startsWith("./") ||
        specifier.startsWith("../") ||
        path.isAbsolute(specifier)
    ) {
        const base = path.resolve(path.dirname(fromFile), specifier);
        const resolved = resolveFileOrDir(base);
        if (resolved) return resolved;
        throw new ModuleError(
            `Cannot resolve module '${specifier}' from '${fromFile}'`,
        );
    }

    const pkgSpec = splitPackageSpecifier(specifier);
    if (pkgSpec) {
        const { pkgName, rest, subpath } = pkgSpec;
        let curDir = path.dirname(path.resolve(fromFile));
        while (true) {
            const pkgDir = path.join(curDir, "node_modules", pkgName);
            if (isDirectory(pkgDir)) {
                const pkg = readPackageJson(pkgDir);
                if (pkg && pkg.exports !== undefined && pkg.exports !== null) {
                    const target = resolvePackageExports(
                        pkg.exports,
                        subpath,
                        preferRequire,
                    );
                    if (target) {
                        const resolved = resolveFileOrDir(
                            path.resolve(pkgDir, target),
                        );
                        if (resolved) return resolved;
                    }
                    throw new ModuleError(
                        `Package subpath '${subpath}' is not exported by '${pkgName}' (imported from '${fromFile}')`,
                    );
                }
                if (subpath === ".") {
                    if (
                        pkg &&
                        !preferRequire &&
                        typeof pkg.module === "string" &&
                        pkg.module.length > 0
                    ) {
                        const modResolved = resolveFileOrDir(
                            path.resolve(pkgDir, pkg.module),
                        );
                        if (modResolved) return modResolved;
                    }
                    const resolved = resolveFileOrDir(pkgDir);
                    if (resolved) return resolved;
                } else {
                    const resolved = resolveFileOrDir(
                        path.resolve(pkgDir, rest),
                    );
                    if (resolved) return resolved;
                }
            }
            const parent = path.dirname(curDir);
            if (parent === curDir) break;
            curDir = parent;
        }
    }

    if (builtinRegistry.resolveModule(specifier)) {
        return `node:${specifier}`;
    }

    if (NODE_BUILTINS.has(specifier)) {
        throw new ModuleError(
            `Node.js built-in module '${specifier}' is not supported yet (imported from '${fromFile}')`,
        );
    }

    throw new ModuleError(
        `Cannot resolve module '${specifier}' from '${fromFile}'`,
    );
}

function collectDeclaredNames(stmt, targetSet) {
    if (
        stmt.type === "VarDecl" ||
        stmt.type === "FunctionDecl" ||
        stmt.type === "ClassDecl"
    ) {
        if (stmt.name) targetSet.add(stmt.name);
    } else if (stmt.type === "DestructureDecl") {
        for (const inner of stmt.statements) {
            if (inner.type === "VarDecl") targetSet.add(inner.name);
        }
    }
}

function isStaticRequireCall(node) {
    return (
        node &&
        node.type === "CallExpr" &&
        node.callee &&
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        node.args.length === 1 &&
        node.args[0].type === "StringLiteral" &&
        node.args[0].value.length > 0
    );
}

function scanModuleSyntax(root, reqOut, state) {
    walkAst(root, (node) => {
        if (node.type === "ImportMetaExpr") {
            state.hasImportMeta = true;
            return false;
        }
        if (isStaticRequireCall(node)) {
            reqOut.add(node.args[0].value);
            return false;
        }
    });
}

function isCjsExportsMember(expr) {
    if (!expr || expr.type !== "MemberAssignExpr") return null;
    if (expr.operator !== "=") return null;
    if (expr.object.type === "Identifier" && expr.object.name === "exports") {
        return expr.property;
    }
    if (
        expr.object.type === "MemberExpr" &&
        expr.object.object.type === "Identifier" &&
        expr.object.object.name === "module" &&
        expr.object.property === "exports"
    ) {
        return expr.property;
    }
    return null;
}

function isModuleExportsAssign(expr) {
    return (
        expr &&
        expr.type === "MemberAssignExpr" &&
        expr.operator === "=" &&
        expr.object.type === "Identifier" &&
        expr.object.name === "module" &&
        expr.property === "exports"
    );
}

function buildImportMetaLiteral(absPath, line, col) {
    const dir = path.dirname(absPath);
    const url = pathToFileURL(absPath).href;
    return {
        type: "ObjectLiteral",
        properties: [
            {
                spread: false,
                kind: "init",
                key: "dirname",
                computedKey: null,
                value: { type: "StringLiteral", value: dir, line, col },
                line,
                col,
            },
            {
                spread: false,
                kind: "init",
                key: "filename",
                computedKey: null,
                value: { type: "StringLiteral", value: absPath, line, col },
                line,
                col,
            },
            {
                spread: false,
                kind: "init",
                key: "url",
                computedKey: null,
                value: { type: "StringLiteral", value: url, line, col },
                line,
                col,
            },
        ],
        line,
        col,
    };
}

function getImportMetaValue(absPath, prop) {
    if (prop === "dirname") return path.dirname(absPath);
    if (prop === "filename") return absPath;
    if (prop === "url") return pathToFileURL(absPath).href;
    return null;
}

function renameStatementList(stmts, renameMap, shadowed, nsMap, modulePath) {
    if (stmts.length === 0) return stmts;
    const localShadowed = new Set(shadowed);
    for (const s of stmts) {
        collectDeclaredNames(s, localShadowed);
    }
    return stmts.map((s) =>
        renameNode(s, renameMap, localShadowed, nsMap, modulePath),
    );
}

function renameNode(
    node,
    renameMap,
    shadowed,
    nsMap = null,
    modulePath = null,
) {
    if (node === null || node === undefined || typeof node !== "object") {
        return node;
    }

    const r = (child, s = shadowed) =>
        renameNode(child, renameMap, s, nsMap, modulePath);
    const rList = (list, s = shadowed) =>
        renameStatementList(list, renameMap, s, nsMap, modulePath);

    switch (node.type) {
        case "ImportMetaExpr": {
            if (!modulePath) return node;
            return buildImportMetaLiteral(modulePath, node.line, node.col);
        }
        case "Identifier": {
            if (!shadowed.has(node.name) && renameMap.has(node.name)) {
                return { ...node, name: renameMap.get(node.name) };
            }
            return node;
        }

        case "AssignExpr": {
            const name =
                !shadowed.has(node.name) && renameMap.has(node.name)
                    ? renameMap.get(node.name)
                    : node.name;
            return { ...node, name, value: r(node.value) };
        }

        case "DestructureAssignExpr": {
            const renameTarget = (t) => {
                if (!t) return t;
                switch (t.type) {
                    case "IdentTarget": {
                        const name =
                            !shadowed.has(t.name) && renameMap.has(t.name)
                                ? renameMap.get(t.name)
                                : t.name;
                        return { ...t, name };
                    }
                    case "MemberTarget":
                        return { ...t, object: r(t.object) };
                    case "IndexTarget":
                        return { ...t, object: r(t.object), index: r(t.index) };
                    case "DefaultTarget":
                        return {
                            ...t,
                            target: renameTarget(t.target),
                            defaultValue: r(t.defaultValue),
                        };
                    case "RestTarget":
                        return { ...t, target: renameTarget(t.target) };
                    case "ArrayAssignPattern":
                        return { ...t, elements: t.elements.map(renameTarget) };
                    case "ObjectAssignPattern":
                        return {
                            ...t,
                            properties: t.properties.map((p) => ({
                                ...p,
                                target: renameTarget(p.target),
                            })),
                        };
                    default:
                        return t;
                }
            };
            return {
                ...node,
                pattern: renameTarget(node.pattern),
                value: r(node.value),
            };
        }

        case "UpdateExpr": {
            const name =
                !shadowed.has(node.name) && renameMap.has(node.name)
                    ? renameMap.get(node.name)
                    : node.name;
            return { ...node, name };
        }

        case "NewExpr": {
            let className = node.className;
            if (className && className.includes(".") && nsMap) {
                const dotIdx = className.indexOf(".");
                const nsName = className.slice(0, dotIdx);
                const prop = className.slice(dotIdx + 1);
                if (!shadowed.has(nsName) && nsMap.has(nsName)) {
                    const nsExports = nsMap.get(nsName);
                    if (!nsExports.has(prop)) {
                        throw new ModuleError(
                            `Namespace '${nsName}' does not export '${prop}'`,
                        );
                    }
                    className = nsExports.get(prop);
                }
            } else if (
                className &&
                !shadowed.has(className) &&
                renameMap.has(className)
            ) {
                className = renameMap.get(className);
            }
            return {
                ...node,
                className,
                classExpr: node.classExpr ? r(node.classExpr) : null,
                args: node.args.map((a) => r(a)),
            };
        }

        case "VarDecl":
            return {
                ...node,
                init: r(node.init),
            };

        case "DestructureDecl":
            return {
                ...node,
                statements: node.statements.map((s) => r(s)),
            };

        case "BlockStmt":
            return {
                ...node,
                body: rList(node.body),
            };

        case "FunctionDecl":
        case "FunctionExpr": {
            const fnShadowed = new Set(shadowed);
            if (node.type === "FunctionExpr" && node.name)
                fnShadowed.add(node.name);
            for (const p of node.params) fnShadowed.add(p);
            if (node.restParam) fnShadowed.add(node.restParam);
            const paramDefaults = (node.paramDefaults ?? []).map((d) => r(d));
            return {
                ...node,
                paramDefaults,
                body: {
                    ...node.body,
                    body: rList(node.body.body, fnShadowed),
                },
            };
        }

        case "ClassDecl":
        case "ClassExpr": {
            const superClass =
                node.superClass &&
                !shadowed.has(node.superClass) &&
                renameMap.has(node.superClass)
                    ? renameMap.get(node.superClass)
                    : node.superClass;

            const renameMethod = (m) => {
                if (!m) return null;
                const mShadowed = new Set(shadowed);
                for (const p of m.params) mShadowed.add(p);
                if (m.restParam) mShadowed.add(m.restParam);
                return {
                    ...m,
                    paramDefaults: (m.paramDefaults ?? []).map((d) => r(d)),
                    body: {
                        ...m.body,
                        body: rList(m.body.body, mShadowed),
                    },
                };
            };

            const renameField = (f) => ({ ...f, init: r(f.init) });

            return {
                ...node,
                superClass,
                constructorMethod: renameMethod(node.constructorMethod),
                methods: node.methods.map(renameMethod),
                staticMethods: (node.staticMethods ?? []).map(renameMethod),
                instanceFields: (node.instanceFields ?? []).map(renameField),
                staticFields: (node.staticFields ?? []).map(renameField),
                getters: (node.getters ?? []).map(renameMethod),
                setters: (node.setters ?? []).map(renameMethod),
                staticGetters: (node.staticGetters ?? []).map(renameMethod),
                staticSetters: (node.staticSetters ?? []).map(renameMethod),
                staticBlocks: (node.staticBlocks ?? []).map((b) => r(b)),
            };
        }

        case "IfStmt":
            return {
                ...node,
                test: r(node.test),
                consequent: r(node.consequent),
                alternate: r(node.alternate),
            };

        case "WhileStmt":
            return {
                ...node,
                test: r(node.test),
                body: r(node.body),
            };

        case "DoWhileStmt":
            return {
                ...node,
                body: r(node.body),
                test: r(node.test),
            };

        case "ForStmt": {
            const forShadowed = new Set(shadowed);
            if (node.init) collectDeclaredNames(node.init, forShadowed);
            return {
                ...node,
                init: r(node.init, forShadowed),
                test: r(node.test, forShadowed),
                update: r(node.update, forShadowed),
                body: r(node.body, forShadowed),
            };
        }

        case "ForOfStmt": {
            const forShadowed = new Set(shadowed);
            forShadowed.add(node.name);
            return {
                ...node,
                iterable: r(node.iterable),
                body: r(node.body, forShadowed),
            };
        }

        case "SwitchStmt": {
            const switchShadowed = new Set(shadowed);
            for (const c of node.cases) {
                for (const s of c.consequent)
                    collectDeclaredNames(s, switchShadowed);
            }
            return {
                ...node,
                discriminant: r(node.discriminant),
                cases: node.cases.map((c) => ({
                    ...c,
                    test: r(c.test),
                    consequent: c.consequent.map((s) =>
                        renameNode(
                            s,
                            renameMap,
                            switchShadowed,
                            nsMap,
                            modulePath,
                        ),
                    ),
                })),
            };
        }

        case "TryStmt": {
            const catchShadowed = new Set(shadowed);
            if (node.catchParam) catchShadowed.add(node.catchParam);
            return {
                ...node,
                block: r(node.block),
                handler: node.handler
                    ? {
                          ...node.handler,
                          body: rList(node.handler.body, catchShadowed),
                      }
                    : null,
                finalizer: r(node.finalizer),
            };
        }

        case "LabeledStmt":
            return { ...node, body: r(node.body) };

        case "ThrowStmt":
        case "ReturnStmt":
            return { ...node, argument: r(node.argument) };

        case "ExprStmt":
            return { ...node, expression: r(node.expression) };

        case "BinaryExpr":
            return {
                ...node,
                left: r(node.left),
                right: r(node.right),
            };

        case "AwaitExpr":
        case "UnaryExpr":
            return { ...node, argument: r(node.argument) };

        case "TernaryExpr":
            return {
                ...node,
                test: r(node.test),
                consequent: r(node.consequent),
                alternate: r(node.alternate),
            };

        case "CallExpr":
            if (
                isStaticRequireCall(node) &&
                !shadowed.has("require") &&
                nsMap &&
                nsMap.has(`__req:${node.args[0].value}`)
            ) {
                const target = nsMap.get(`__req:${node.args[0].value}`);
                if (typeof target === "string") {
                    return {
                        type: "Identifier",
                        name: target,
                        line: node.line,
                        col: node.col,
                    };
                }
            }
            return {
                ...node,
                callee: r(node.callee),
                args: node.args.map((a) => r(a)),
            };

        case "ObjectRestExpr":
            return { ...node, object: r(node.object) };

        case "MemberExpr": {
            if (modulePath && node.object.type === "ImportMetaExpr") {
                const metaVal = getImportMetaValue(modulePath, node.property);
                if (metaVal !== null) {
                    return {
                        type: "StringLiteral",
                        value: metaVal,
                        line: node.line,
                        col: node.col,
                    };
                }
            }
            if (
                isStaticRequireCall(node.object) &&
                !shadowed.has("require") &&
                nsMap &&
                nsMap.has(`__req:${node.object.args[0].value}`)
            ) {
                const target = nsMap.get(`__req:${node.object.args[0].value}`);
                if (target instanceof Map) {
                    if (!target.has(node.property)) {
                        throw new ModuleError(
                            `Module '${node.object.args[0].value}' does not export '${node.property}'`,
                        );
                    }
                    return {
                        type: "Identifier",
                        name: target.get(node.property),
                        line: node.line,
                        col: node.col,
                    };
                }
            }
            if (
                nsMap &&
                node.object.type === "Identifier" &&
                !shadowed.has(node.object.name) &&
                nsMap.has(node.object.name)
            ) {
                const nsExports = nsMap.get(node.object.name);
                if (!nsExports.has(node.property)) {
                    throw new ModuleError(
                        `Namespace '${node.object.name}' does not export '${node.property}'`,
                    );
                }
                return {
                    type: "Identifier",
                    name: nsExports.get(node.property),
                    line: node.line,
                    col: node.col,
                };
            }
            return { ...node, object: r(node.object) };
        }

        case "MemberAssignExpr":
            return {
                ...node,
                object: r(node.object),
                value: r(node.value),
            };

        case "MemberUpdateExpr":
            return { ...node, object: r(node.object) };

        case "IndexExpr":
            return {
                ...node,
                object: r(node.object),
                index: r(node.index),
            };

        case "IndexAssignExpr":
            return {
                ...node,
                object: r(node.object),
                index: r(node.index),
                value: r(node.value),
            };

        case "IndexUpdateExpr":
            return {
                ...node,
                object: r(node.object),
                index: r(node.index),
            };

        case "OptionalChainExpr":
            return {
                ...node,
                base: r(node.base),
                steps: node.steps.map((st) => {
                    if (st.kind === "call") {
                        return { ...st, args: st.args.map((a) => r(a)) };
                    }
                    if (st.kind === "index") {
                        return { ...st, index: r(st.index) };
                    }
                    return st;
                }),
            };

        case "ArrayLiteral":
            return {
                ...node,
                elements: node.elements.map((e) => r(e)),
            };

        case "SpreadElement":
            return { ...node, argument: r(node.argument) };

        case "ObjectLiteral":
            return {
                ...node,
                properties: node.properties.map((p) =>
                    p.spread
                        ? { ...p, argument: r(p.argument) }
                        : {
                              ...p,
                              computedKey: p.computedKey
                                  ? r(p.computedKey)
                                  : null,
                              value: r(p.value),
                          },
                ),
            };

        case "SequenceExpr":
        case "TemplateLiteral":
            return {
                ...node,
                expressions: node.expressions.map((e) => r(e)),
            };

        default:
            return node;
    }
}

function shiftLine(obj, lineOffset, seen) {
    if (!obj || typeof obj !== "object" || seen.has(obj)) return;
    seen.add(obj);
    if (typeof obj.line === "number" && obj.line >= 1) {
        obj.line += lineOffset;
    }
}

function shiftNodeLines(root, lineOffset, seen = new WeakSet()) {
    walkAst(root, (node) => {
        if (seen.has(node)) return false;
        seen.add(node);
        if (typeof node.line === "number" && node.line >= 1) {
            node.line += lineOffset;
        }
        if (
            node.type === "ObjectLiteral" ||
            node.type === "ObjectAssignPattern"
        ) {
            for (const prop of node.properties)
                shiftLine(prop, lineOffset, seen);
        } else if (node.type === "SwitchStmt") {
            for (const c of node.cases) shiftLine(c, lineOffset, seen);
        } else if (node.type === "ClassDecl" || node.type === "ClassExpr") {
            const entries = [
                node.constructorMethod,
                ...(node.methods ?? []),
                ...(node.staticMethods ?? []),
                ...(node.getters ?? []),
                ...(node.setters ?? []),
                ...(node.staticGetters ?? []),
                ...(node.staticSetters ?? []),
                ...(node.instanceFields ?? []),
                ...(node.staticFields ?? []),
            ];
            for (const entry of entries) shiftLine(entry, lineOffset, seen);
        }
    });
    return root;
}

/**
 * Remaps a compiler error's virtual bundled line number back to its originating module.
 * Mutates `err` in place when a matching module range is found.
 * @param {Error & { line?: number, filePath?: string, source?: string }} err
 * @param {Array<{ filePath: string, source: string, startLine: number, endLine: number, lineOffset: number }> | null} sourceMap
 */
export function remapModuleError(err, sourceMap) {
    if (!err || typeof err !== "object" || !Array.isArray(sourceMap)) return;
    if (typeof err.line !== "number" || err.line < 1) return;
    const entry = sourceMap.find(
        (m) => err.line >= m.startLine && err.line <= m.endLine,
    );
    if (!entry) return;
    err.filePath = entry.filePath;
    err.source = entry.source;
    err.line -= entry.lineOffset;
    if (typeof err.message === "string") {
        err.message = err.message.replace(
            /^((?:Lexical|Syntax|Semantic) error \()\d+(:)/,
            `$1${err.line}$2`,
        );
    }
}

/**
 * Loads an entry .js file and recursively links all relative ES module imports
 * into a single unified Program AST in topological execution order.
 * @param {string} entryPath
 * @returns {{ type: "Program", body: Array<object> }}
 */
export function bundleEntryFile(entryPath) {
    const absEntry = path.resolve(entryPath);
    const modules = new Map();
    const visiting = new Set();
    const ordered = [];
    let nextModId = 0;

    function loadModule(absPath) {
        if (modules.has(absPath)) {
            return modules.get(absPath);
        }
        if (absPath.startsWith("node:")) {
            const bare = absPath.slice(5);
            const desc = builtinRegistry.resolveModule(bare);
            if (desc) {
                const mod = { id: nextModId++, ...makeVirtualBuiltin(desc) };
                modules.set(absPath, mod);
                ordered.push(mod);
                return mod;
            }
        }
        if (visiting.has(absPath)) {
            const stack = [...visiting];
            const startIdx = stack.indexOf(absPath);
            const cwd = process.cwd();
            const cycle = [...stack.slice(startIdx), absPath].map((p) => {
                const rel = path.relative(cwd, p);
                return rel && !rel.startsWith("..") ? rel : p;
            });
            throw new ModuleError(
                `Circular module dependency detected:\n  ${cycle.join(" -> ")}`,
            );
        }
        visiting.add(absPath);

        const source = fs.readFileSync(absPath, "utf8");
        let ast;
        try {
            ast = parse(tokenize(source));
        } catch (err) {
            if (err && typeof err === "object") {
                if (!err.source) err.source = source;
                if (!err.filePath) err.filePath = absPath;
            }
            throw err;
        }

        const mod = {
            id: nextModId++,
            absPath,
            source,
            ast,
            imports: [],
            reExports: [],
            cjsDeps: new Map(), // specifier -> depMod
            cjsHasModuleExports: false,
            exports: new Map(), // exportedName -> mangledGlobalName
            namespaces: new Map(), // exportedNsName -> Map<name, mangled>
        };

        // Resolve dependencies first (DFS post-order)
        for (const stmt of ast.body) {
            if (stmt.type === "ImportDecl") {
                const depPath = resolveImportPath(absPath, stmt.source);
                const depMod = loadModule(depPath);
                mod.imports.push({ stmt, depMod });
            } else if (stmt.type === "ExportDecl" && stmt.source) {
                const depPath = resolveImportPath(absPath, stmt.source);
                const depMod = loadModule(depPath);
                mod.reExports.push({ stmt, depMod });
            }
        }

        const reqSpecs = new Set();
        const scanState = { hasImportMeta: false };
        scanModuleSyntax(ast, reqSpecs, scanState);
        mod.hasImportMeta = scanState.hasImportMeta;
        for (const spec of reqSpecs) {
            const depPath = resolveImportPath(absPath, spec, {
                preferRequire: true,
            });
            const depMod = loadModule(depPath);
            mod.cjsDeps.set(spec, depMod);
        }

        visiting.delete(absPath);
        modules.set(absPath, mod);
        ordered.push(mod);
        return mod;
    }

    loadModule(absEntry);

    // Fast path: single file with no imports, exports, CJS, or import.meta
    if (ordered.length === 1) {
        const only = ordered[0];
        const hasModSyntax =
            only.cjsDeps.size > 0 ||
            only.hasImportMeta ||
            only.ast.body.some(
                (s) =>
                    s.type === "ImportDecl" ||
                    s.type === "ExportDecl" ||
                    (s.type === "ExprStmt" &&
                        (isModuleExportsAssign(s.expression) ||
                            isCjsExportsMember(s.expression) !== null)),
            );
        if (!hasModSyntax) {
            only.ast.moduleCount = 1;
            only.ast.moduleFiles = [only.absPath];
            return only.ast;
        }
    }

    const mergedBody = [];
    const moduleSourceMap = [];
    let nextLineOffset = 0;

    for (const mod of ordered) {
        if (mod.isBuiltin) continue;
        const lineCount = mod.source.split(/\r\n|\r|\n|\u2028|\u2029/).length;
        const lineOffset = nextLineOffset;
        moduleSourceMap.push({
            filePath: mod.absPath,
            source: mod.source,
            startLine: lineOffset + 1,
            endLine: lineOffset + lineCount,
            lineOffset,
        });
        nextLineOffset += lineCount;

        const prefix = `__m${mod.id}_`;
        const renameMap = new Map();
        const nsMap = new Map();

        // 1. Bind imported symbols from dependencies (ESM)
        for (const { stmt, depMod } of mod.imports) {
            if (stmt.defaultImport !== null) {
                if (!depMod.exports.has("default")) {
                    throw new ModuleError(
                        `Module '${stmt.source}' does not have a default export (imported by '${mod.absPath}')`,
                    );
                }
                renameMap.set(
                    stmt.defaultImport,
                    depMod.exports.get("default"),
                );
            }
            if (stmt.namespaceImport !== null) {
                nsMap.set(stmt.namespaceImport, depMod.exports);
            }
            for (const spec of stmt.namedImports) {
                if (depMod.namespaces.has(spec.imported)) {
                    nsMap.set(spec.local, depMod.namespaces.get(spec.imported));
                    continue;
                }
                if (!depMod.exports.has(spec.imported)) {
                    throw new ModuleError(
                        `Module '${stmt.source}' does not export '${spec.imported}' (imported by '${mod.absPath}')`,
                    );
                }
                renameMap.set(spec.local, depMod.exports.get(spec.imported));
            }
        }

        // Bind static require() targets in nsMap for inline call replacement
        for (const [spec, depMod] of mod.cjsDeps.entries()) {
            if (depMod.cjsHasModuleExports && depMod.exports.has("default")) {
                nsMap.set(`__req:${spec}`, depMod.exports.get("default"));
            } else {
                nsMap.set(`__req:${spec}`, depMod.exports);
            }
        }

        // 2. Process re-exports: `export * [as ns] from` and `export { ... } from`
        for (const { stmt, depMod } of mod.reExports) {
            if (stmt.exportAll) {
                if (stmt.exportAllAs) {
                    mod.namespaces.set(stmt.exportAllAs, depMod.exports);
                } else {
                    for (const [k, v] of depMod.exports.entries()) {
                        if (k !== "default") mod.exports.set(k, v);
                    }
                }
                continue;
            }
            for (const spec of stmt.specifiers) {
                if (!depMod.exports.has(spec.local)) {
                    throw new ModuleError(
                        `Module '${stmt.source}' does not export '${spec.local}' (re-exported by '${mod.absPath}')`,
                    );
                }
                mod.exports.set(spec.exported, depMod.exports.get(spec.local));
            }
        }

        // 3. Collect all top-level declarations in this module & assign mangled names
        const rawStmts = [];
        const processVarDeclForRequire = (vDecl) => {
            if (vDecl.init && isStaticRequireCall(vDecl.init)) {
                const spec = vDecl.init.args[0].value;
                const depMod = mod.cjsDeps.get(spec);
                if (
                    depMod.cjsHasModuleExports &&
                    depMod.exports.has("default")
                ) {
                    renameMap.set(vDecl.name, depMod.exports.get("default"));
                    return true;
                }
                nsMap.set(vDecl.name, depMod.exports);
                return true;
            }
            if (
                vDecl.init &&
                vDecl.init.type === "MemberExpr" &&
                vDecl.init.object.type === "Identifier" &&
                nsMap.has(vDecl.init.object.name)
            ) {
                const target = nsMap.get(vDecl.init.object.name);
                if (target instanceof Map && target.has(vDecl.init.property)) {
                    const mapped = target.get(vDecl.init.property);
                    if (mapped.startsWith("__node_")) {
                        renameMap.set(vDecl.name, mapped);
                        return true;
                    }
                }
            }
            return false;
        };

        for (const stmt of mod.ast.body) {
            if (stmt.type === "ImportDecl") continue;

            if (stmt.type === "ExprStmt") {
                const expr = stmt.expression;
                if (isModuleExportsAssign(expr)) {
                    mod.cjsHasModuleExports = true;
                    const val = expr.value;
                    if (val.type === "ObjectLiteral") {
                        const cjsObjMangled = `${prefix}cjs_exports`;
                        mod.exports.set("default", cjsObjMangled);
                        const rebuiltProps = [];
                        for (const prop of val.properties) {
                            if (prop.spread) {
                                rebuiltProps.push(prop);
                                continue;
                            }
                            if (
                                prop.value.type === "Identifier" &&
                                renameMap.has(prop.value.name)
                            ) {
                                mod.exports.set(
                                    prop.key,
                                    renameMap.get(prop.value.name),
                                );
                                rebuiltProps.push(prop);
                            } else {
                                const pm = `${prefix}cjs_${prop.key}`;
                                mod.exports.set(prop.key, pm);
                                rawStmts.push({
                                    type: "VarDecl",
                                    kind: "const",
                                    name: pm,
                                    init: prop.value,
                                    line: prop.line,
                                    col: prop.col,
                                });
                                rebuiltProps.push({
                                    ...prop,
                                    value: {
                                        type: "Identifier",
                                        name: pm,
                                        line: prop.line,
                                        col: prop.col,
                                    },
                                });
                            }
                        }
                        rawStmts.push({
                            type: "VarDecl",
                            kind: "const",
                            name: cjsObjMangled,
                            init: { ...val, properties: rebuiltProps },
                            line: stmt.line,
                            col: stmt.col,
                        });
                    } else {
                        const cjsMangled = `${prefix}cjs_exports`;
                        mod.exports.set("default", cjsMangled);
                        rawStmts.push({
                            type: "VarDecl",
                            kind: "const",
                            name: cjsMangled,
                            init: val,
                            line: stmt.line,
                            col: stmt.col,
                        });
                    }
                    continue;
                }

                const cjsKey = isCjsExportsMember(expr);
                if (cjsKey !== null) {
                    const mangled = `${prefix}exp_${cjsKey}`;
                    mod.exports.set(cjsKey, mangled);
                    rawStmts.push({
                        type: "VarDecl",
                        kind: "const",
                        name: mangled,
                        init: expr.value,
                        line: stmt.line,
                        col: stmt.col,
                    });
                    continue;
                }
            }

            if (stmt.type === "ExportDecl") {
                if (stmt.source) continue; // handled in reExports

                if (stmt.isDefault) {
                    const decl = stmt.declaration;
                    if (decl.type === "FunctionDecl") {
                        const mangled = decl.name
                            ? `${prefix}${decl.name}`
                            : `${prefix}default`;
                        if (decl.name) renameMap.set(decl.name, mangled);
                        mod.exports.set("default", mangled);
                        rawStmts.push({ ...decl, name: mangled });
                    } else if (decl.type === "ClassDecl") {
                        const mangled = decl.name
                            ? `${prefix}${decl.name}`
                            : `${prefix}default`;
                        if (decl.name) renameMap.set(decl.name, mangled);
                        mod.exports.set("default", mangled);
                        rawStmts.push({
                            ...decl,
                            name: mangled,
                            displayName: decl.name ?? "default",
                        });
                    } else {
                        const mangled = `${prefix}default`;
                        mod.exports.set("default", mangled);
                        rawStmts.push({
                            type: "VarDecl",
                            kind: "const",
                            name: mangled,
                            init: decl,
                            line: stmt.line,
                            col: stmt.col,
                        });
                    }
                    continue;
                }

                if (stmt.specifiers !== null) {
                    // Handled after all top-level declarations are collected
                    continue;
                }

                const decl = stmt.declaration;
                if (decl.type === "VarDecl") {
                    const mangled = `${prefix}${decl.name}`;
                    renameMap.set(decl.name, mangled);
                    mod.exports.set(decl.name, mangled);
                    rawStmts.push({ ...decl, name: mangled });
                } else if (decl.type === "DestructureDecl") {
                    const renamedInner = decl.statements.map((inner) => {
                        if (
                            inner.type === "VarDecl" &&
                            processVarDeclForRequire(inner)
                        ) {
                            return { ...inner, name: `${prefix}${inner.name}` };
                        }
                        const mangled = `${prefix}${inner.name}`;
                        renameMap.set(inner.name, mangled);
                        if (
                            !inner.name.startsWith("__destr_") &&
                            !inner.name.startsWith("__def_")
                        ) {
                            mod.exports.set(inner.name, mangled);
                        }
                        return { ...inner, name: mangled };
                    });
                    rawStmts.push({ ...decl, statements: renamedInner });
                } else if (decl.type === "FunctionDecl") {
                    const mangled = `${prefix}${decl.name}`;
                    renameMap.set(decl.name, mangled);
                    mod.exports.set(decl.name, mangled);
                    rawStmts.push({ ...decl, name: mangled });
                } else if (decl.type === "ClassDecl") {
                    const mangled = `${prefix}${decl.name}`;
                    renameMap.set(decl.name, mangled);
                    mod.exports.set(decl.name, mangled);
                    rawStmts.push({
                        ...decl,
                        name: mangled,
                        displayName: decl.name,
                    });
                }
                continue;
            }

            // Non-exported top-level declaration
            if (stmt.type === "VarDecl") {
                if (processVarDeclForRequire(stmt)) continue;
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({ ...stmt, name: mangled });
            } else if (stmt.type === "DestructureDecl") {
                const kept = [];
                for (const inner of stmt.statements) {
                    if (
                        inner.type === "VarDecl" &&
                        processVarDeclForRequire(inner)
                    )
                        continue;
                    const mangled = `${prefix}${inner.name}`;
                    renameMap.set(inner.name, mangled);
                    kept.push({ ...inner, name: mangled });
                }
                if (kept.length > 0)
                    rawStmts.push({ ...stmt, statements: kept });
            } else if (stmt.type === "FunctionDecl") {
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({ ...stmt, name: mangled });
            } else if (stmt.type === "ClassDecl") {
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({
                    ...stmt,
                    name: mangled,
                    displayName: stmt.name,
                });
            } else {
                rawStmts.push(stmt);
            }
        }

        // 4. Process `export { a, b as c };` lists now that all local names are in renameMap
        for (const stmt of mod.ast.body) {
            if (
                stmt.type === "ExportDecl" &&
                stmt.specifiers !== null &&
                !stmt.source
            ) {
                for (const spec of stmt.specifiers) {
                    if (!renameMap.has(spec.local)) {
                        throw new ModuleError(
                            `Cannot export undeclared identifier '${spec.local}' in '${mod.absPath}'`,
                        );
                    }
                    mod.exports.set(spec.exported, renameMap.get(spec.local));
                }
            }
        }

        // 5. Alpha-rename all references inside the module's statements
        const emptyShadowed = new Set();
        const lineSeen = lineOffset > 0 ? new WeakSet() : null;
        for (const stmt of rawStmts) {
            const renamed = renameNode(
                stmt,
                renameMap,
                emptyShadowed,
                nsMap,
                mod.absPath,
            );
            if (lineOffset > 0) shiftNodeLines(renamed, lineOffset, lineSeen);
            mergedBody.push(renamed);
        }
    }

    return {
        type: "Program",
        body: mergedBody,
        moduleCount: ordered.length,
        moduleFiles: ordered.map((m) => m.absPath),
        moduleSourceMap,
    };
}
