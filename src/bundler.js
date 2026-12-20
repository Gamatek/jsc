import fs from "node:fs";
import path from "node:path";
import { tokenize } from "./lexer.js";
import { parse } from "./parser.js";

export class ModuleError extends Error {
    constructor(message) {
        super(`Module error: ${message}`);
        this.name = "ModuleError";
    }
}

function resolveImportPath(fromFile, specifier) {
    if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        throw new ModuleError(`Only relative ES module imports are supported (got '${specifier}' in '${fromFile}')`);
    }
    const base = path.resolve(path.dirname(fromFile), specifier);
    if (fs.existsSync(base) && fs.statSync(base).isFile()) {
        return base;
    }
    if (!base.endsWith(".js") && fs.existsSync(`${base}.js`)) {
        return `${base}.js`;
    }
    throw new ModuleError(`Cannot resolve module '${specifier}' from '${fromFile}'`);
}

function collectDeclaredNames(stmt, targetSet) {
    if (stmt.type === "VarDecl" || stmt.type === "FunctionDecl" || stmt.type === "ClassDecl") {
        if (stmt.name) targetSet.add(stmt.name);
    } else if (stmt.type === "DestructureDecl") {
        for (const inner of stmt.statements) {
            if (inner.type === "VarDecl") targetSet.add(inner.name);
        }
    }
}

function renameStatementList(stmts, renameMap, shadowed) {
    // Collect block-level declarations that shadow outer module bindings
    const localShadowed = new Set(shadowed);
    for (const s of stmts) {
        collectDeclaredNames(s, localShadowed);
    }
    return stmts.map((s) => renameNode(s, renameMap, localShadowed));
}

function renameNode(node, renameMap, shadowed) {
    if (node === null || node === undefined || typeof node !== "object") {
        return node;
    }

    switch (node.type) {
        case "Identifier": {
            if (!shadowed.has(node.name) && renameMap.has(node.name)) {
                return { ...node, name: renameMap.get(node.name) };
            }
            return node;
        }

        case "AssignExpr": {
            const name = !shadowed.has(node.name) && renameMap.has(node.name)
                ? renameMap.get(node.name)
                : node.name;
            return { ...node, name, value: renameNode(node.value, renameMap, shadowed) };
        }

        case "UpdateExpr": {
            const name = !shadowed.has(node.name) && renameMap.has(node.name)
                ? renameMap.get(node.name)
                : node.name;
            return { ...node, name };
        }

        case "NewExpr": {
            const className = node.className && !shadowed.has(node.className) && renameMap.has(node.className)
                ? renameMap.get(node.className)
                : node.className;
            return {
                ...node,
                className,
                classExpr: node.classExpr ? renameNode(node.classExpr, renameMap, shadowed) : null,
                args: node.args.map((a) => renameNode(a, renameMap, shadowed)),
            };
        }

        case "VarDecl":
            return {
                ...node,
                init: renameNode(node.init, renameMap, shadowed),
            };

        case "DestructureDecl":
            return {
                ...node,
                statements: node.statements.map((s) => renameNode(s, renameMap, shadowed)),
            };

        case "BlockStmt":
            return {
                ...node,
                body: renameStatementList(node.body, renameMap, shadowed),
            };

        case "FunctionDecl":
        case "FunctionExpr": {
            const fnShadowed = new Set(shadowed);
            for (const p of node.params) fnShadowed.add(p);
            const paramDefaults = (node.paramDefaults ?? []).map((d) => renameNode(d, renameMap, shadowed));
            return {
                ...node,
                paramDefaults,
                body: {
                    ...node.body,
                    body: renameStatementList(node.body.body, renameMap, fnShadowed),
                },
            };
        }

        case "ClassDecl":
        case "ClassExpr": {
            const superClass = node.superClass && !shadowed.has(node.superClass) && renameMap.has(node.superClass)
                ? renameMap.get(node.superClass)
                : node.superClass;

            const renameMethod = (m) => {
                if (!m) return null;
                const mShadowed = new Set(shadowed);
                for (const p of m.params) mShadowed.add(p);
                return {
                    ...m,
                    paramDefaults: (m.paramDefaults ?? []).map((d) => renameNode(d, renameMap, shadowed)),
                    body: {
                        ...m.body,
                        body: renameStatementList(m.body.body, renameMap, mShadowed),
                    },
                };
            };

            const renameField = (f) => ({ ...f, init: renameNode(f.init, renameMap, shadowed) });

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
            };
        }

        case "IfStmt":
            return {
                ...node,
                test: renameNode(node.test, renameMap, shadowed),
                consequent: renameNode(node.consequent, renameMap, shadowed),
                alternate: renameNode(node.alternate, renameMap, shadowed),
            };

        case "WhileStmt":
            return {
                ...node,
                test: renameNode(node.test, renameMap, shadowed),
                body: renameNode(node.body, renameMap, shadowed),
            };

        case "DoWhileStmt":
            return {
                ...node,
                body: renameNode(node.body, renameMap, shadowed),
                test: renameNode(node.test, renameMap, shadowed),
            };

        case "ForStmt": {
            const forShadowed = new Set(shadowed);
            if (node.init && node.init.type === "VarDecl") {
                forShadowed.add(node.init.name);
            }
            return {
                ...node,
                init: renameNode(node.init, renameMap, forShadowed),
                test: renameNode(node.test, renameMap, forShadowed),
                update: renameNode(node.update, renameMap, forShadowed),
                body: renameNode(node.body, renameMap, forShadowed),
            };
        }

        case "ForOfStmt": {
            const forShadowed = new Set(shadowed);
            forShadowed.add(node.name);
            return {
                ...node,
                iterable: renameNode(node.iterable, renameMap, shadowed),
                body: renameNode(node.body, renameMap, forShadowed),
            };
        }

        case "SwitchStmt":
            return {
                ...node,
                discriminant: renameNode(node.discriminant, renameMap, shadowed),
                cases: node.cases.map((c) => ({
                    ...c,
                    test: renameNode(c.test, renameMap, shadowed),
                    consequent: renameStatementList(c.consequent, renameMap, shadowed),
                })),
            };

        case "TryStmt": {
            const catchShadowed = new Set(shadowed);
            if (node.catchParam) catchShadowed.add(node.catchParam);
            return {
                ...node,
                block: renameNode(node.block, renameMap, shadowed),
                handler: node.handler ? {
                    ...node.handler,
                    body: renameStatementList(node.handler.body, renameMap, catchShadowed),
                } : null,
                finalizer: renameNode(node.finalizer, renameMap, shadowed),
            };
        }

        case "LabeledStmt":
            return { ...node, body: renameNode(node.body, renameMap, shadowed) };

        case "ThrowStmt":
        case "ReturnStmt":
            return { ...node, argument: renameNode(node.argument, renameMap, shadowed) };

        case "ExprStmt":
            return { ...node, expression: renameNode(node.expression, renameMap, shadowed) };

        case "BinaryExpr":
            return {
                ...node,
                left: renameNode(node.left, renameMap, shadowed),
                right: renameNode(node.right, renameMap, shadowed),
            };

        case "AwaitExpr":
        case "UnaryExpr":
            return { ...node, argument: renameNode(node.argument, renameMap, shadowed) };

        case "TernaryExpr":
            return {
                ...node,
                test: renameNode(node.test, renameMap, shadowed),
                consequent: renameNode(node.consequent, renameMap, shadowed),
                alternate: renameNode(node.alternate, renameMap, shadowed),
            };

        case "CallExpr":
            return {
                ...node,
                callee: renameNode(node.callee, renameMap, shadowed),
                args: node.args.map((a) => renameNode(a, renameMap, shadowed)),
            };

        case "MemberExpr":
            return { ...node, object: renameNode(node.object, renameMap, shadowed) };

        case "MemberAssignExpr":
            return {
                ...node,
                object: renameNode(node.object, renameMap, shadowed),
                value: renameNode(node.value, renameMap, shadowed),
            };

        case "MemberUpdateExpr":
            return { ...node, object: renameNode(node.object, renameMap, shadowed) };

        case "IndexExpr":
            return {
                ...node,
                object: renameNode(node.object, renameMap, shadowed),
                index: renameNode(node.index, renameMap, shadowed),
            };

        case "IndexAssignExpr":
            return {
                ...node,
                object: renameNode(node.object, renameMap, shadowed),
                index: renameNode(node.index, renameMap, shadowed),
                value: renameNode(node.value, renameMap, shadowed),
            };

        case "IndexUpdateExpr":
            return {
                ...node,
                object: renameNode(node.object, renameMap, shadowed),
                index: renameNode(node.index, renameMap, shadowed),
            };

        case "OptionalChainExpr":
            return {
                ...node,
                base: renameNode(node.base, renameMap, shadowed),
                steps: node.steps.map((st) => {
                    if (st.kind === "call") {
                        return { ...st, args: st.args.map((a) => renameNode(a, renameMap, shadowed)) };
                    }
                    if (st.kind === "index") {
                        return { ...st, index: renameNode(st.index, renameMap, shadowed) };
                    }
                    return st;
                }),
            };

        case "ArrayLiteral":
            return {
                ...node,
                elements: node.elements.map((e) => renameNode(e, renameMap, shadowed)),
            };

        case "SpreadElement":
            return { ...node, argument: renameNode(node.argument, renameMap, shadowed) };

        case "ObjectLiteral":
            return {
                ...node,
                properties: node.properties.map((p) =>
                    p.spread
                        ? { ...p, argument: renameNode(p.argument, renameMap, shadowed) }
                        : { ...p, value: renameNode(p.value, renameMap, shadowed) }
                ),
            };

        case "SequenceExpr":
        case "TemplateLiteral":
            return {
                ...node,
                expressions: node.expressions.map((e) => renameNode(e, renameMap, shadowed)),
            };

        default:
            return node;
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
        if (visiting.has(absPath)) {
            throw new ModuleError(`Circular module dependency detected involving '${absPath}'`);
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
            ast,
            imports: [],
            exports: new Map(), // exportedName -> mangledGlobalName
        };

        // Resolve dependencies first (DFS post-order)
        for (const stmt of ast.body) {
            if (stmt.type === "ImportDecl") {
                const depPath = resolveImportPath(absPath, stmt.source);
                const depMod = loadModule(depPath);
                mod.imports.push({ stmt, depMod });
            }
        }

        visiting.delete(absPath);
        modules.set(absPath, mod);
        ordered.push(mod);
        return mod;
    }

    loadModule(absEntry);

    // Fast path: single file with no imports or exports
    if (ordered.length === 1) {
        const only = ordered[0];
        const hasModSyntax = only.ast.body.some(
            (s) => s.type === "ImportDecl" || s.type === "ExportDecl"
        );
        if (!hasModSyntax) {
            only.ast.moduleCount = 1;
            only.ast.moduleFiles = [only.absPath];
            return only.ast;
        }
    }

    const mergedBody = [];

    for (const mod of ordered) {
        const prefix = `__m${mod.id}_`;
        const renameMap = new Map();

        // 1. Bind imported symbols from dependencies
        for (const { stmt, depMod } of mod.imports) {
            if (stmt.defaultImport !== null) {
                if (!depMod.exports.has("default")) {
                    throw new ModuleError(
                        `Module '${stmt.source}' does not have a default export (imported by '${mod.absPath}')`
                    );
                }
                renameMap.set(stmt.defaultImport, depMod.exports.get("default"));
            }
            for (const spec of stmt.namedImports) {
                if (!depMod.exports.has(spec.imported)) {
                    throw new ModuleError(
                        `Module '${stmt.source}' does not export '${spec.imported}' (imported by '${mod.absPath}')`
                    );
                }
                renameMap.set(spec.local, depMod.exports.get(spec.imported));
            }
        }

        // 2. Collect all top-level declarations in this module & assign mangled names
        const rawStmts = [];
        for (const stmt of mod.ast.body) {
            if (stmt.type === "ImportDecl") continue;

            if (stmt.type === "ExportDecl") {
                if (stmt.isDefault) {
                    const decl = stmt.declaration;
                    if (decl.type === "FunctionDecl") {
                        const mangled = decl.name ? `${prefix}${decl.name}` : `${prefix}default`;
                        if (decl.name) renameMap.set(decl.name, mangled);
                        mod.exports.set("default", mangled);
                        rawStmts.push({ ...decl, name: mangled });
                    } else if (decl.type === "ClassDecl") {
                        const mangled = `${prefix}${decl.name}`;
                        renameMap.set(decl.name, mangled);
                        mod.exports.set("default", mangled);
                        rawStmts.push({ ...decl, name: mangled, displayName: decl.name });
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
                        const mangled = `${prefix}${inner.name}`;
                        renameMap.set(inner.name, mangled);
                        if (!inner.name.startsWith("__destr_")) {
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
                    rawStmts.push({ ...decl, name: mangled, displayName: decl.name });
                }
                continue;
            }

            // Non-exported top-level declaration
            if (stmt.type === "VarDecl") {
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({ ...stmt, name: mangled });
            } else if (stmt.type === "DestructureDecl") {
                const renamedInner = stmt.statements.map((inner) => {
                    const mangled = `${prefix}${inner.name}`;
                    renameMap.set(inner.name, mangled);
                    return { ...inner, name: mangled };
                });
                rawStmts.push({ ...stmt, statements: renamedInner });
            } else if (stmt.type === "FunctionDecl") {
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({ ...stmt, name: mangled });
            } else if (stmt.type === "ClassDecl") {
                const mangled = `${prefix}${stmt.name}`;
                renameMap.set(stmt.name, mangled);
                rawStmts.push({ ...stmt, name: mangled, displayName: stmt.name });
            } else {
                rawStmts.push(stmt);
            }
        }

        // 3. Process `export { a, b as c };` lists now that all local names are in renameMap
        for (const stmt of mod.ast.body) {
            if (stmt.type === "ExportDecl" && stmt.specifiers !== null) {
                for (const spec of stmt.specifiers) {
                    if (!renameMap.has(spec.local)) {
                        throw new ModuleError(
                            `Cannot export undeclared identifier '${spec.local}' in '${mod.absPath}'`
                        );
                    }
                    mod.exports.set(spec.exported, renameMap.get(spec.local));
                }
            }
        }

        // 4. Alpha-rename all references inside the module's statements
        const emptyShadowed = new Set();
        for (const stmt of rawStmts) {
            mergedBody.push(renameNode(stmt, renameMap, emptyShadowed));
        }
    }

    return {
        type: "Program",
        body: mergedBody,
        moduleCount: ordered.length,
        moduleFiles: ordered.map((m) => m.absPath),
    };
}
