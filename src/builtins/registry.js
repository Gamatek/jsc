import {
    NODE_FS_EXPORTS,
    tryAnalyzeNodeFsCall,
    tryAnalyzeNodeFsConstantsMember,
} from "../analyzer/builtins/node-fs.js";
import {
    NODE_PATH_EXPORTS,
    tryAnalyzeNodePathCall,
    tryAnalyzeNodePathConstIdent,
    tryAnalyzeNodePathConstMember,
} from "../analyzer/builtins/node-path.js";
import {
    NODE_OS_EXPORTS,
    tryAnalyzeNodeOsCall,
    tryAnalyzeNodeOsConstIdent,
    tryAnalyzeNodeOsConstMember,
} from "../analyzer/builtins/node-os.js";
import {
    NODE_URL_EXPORTS,
    tryAnalyzeNodeUrlCall,
    tryAnalyzeNodeUrlMember,
    tryAnalyzeNodeUrlNew,
    tryAnalyzeNodeUrlOpaqueMethod,
} from "../analyzer/builtins/node-url.js";
import {
    NODE_BUFFER_EXPORTS,
    tryAnalyzeBlobMethodCall,
    tryAnalyzeNodeBufferCall,
    tryAnalyzeNodeBufferConstIdent,
    tryAnalyzeNodeBufferMember,
    tryAnalyzeNodeBufferNew,
} from "../analyzer/builtins/node-buffer.js";
import {
    NODE_EVENTS_EXPORTS,
    tryAnalyzeEventEmitterMethod,
    tryAnalyzeNodeEventsCall,
    tryAnalyzeNodeEventsConstIdent,
    tryAnalyzeNodeEventsConstMember,
    tryAnalyzeNodeEventsNew,
} from "../analyzer/builtins/node-events.js";
import {
    NODE_UTIL_EXPORTS,
    tryAnalyzeNodeUtilCall,
    tryAnalyzeNodeUtilMember,
    tryAnalyzeNodeUtilNew,
    tryAnalyzeTextCodecMethod,
} from "../analyzer/builtins/node-util.js";
import {
    NODE_CRYPTO_EXPORTS,
    tryAnalyzeNodeCryptoCall,
    tryAnalyzeNodeCryptoMember,
    tryAnalyzeNodeCryptoOpaqueMethod,
} from "../analyzer/builtins/node-crypto.js";
import {
    NODE_CHILD_PROCESS_EXPORTS,
    tryAnalyzeNodeChildProcessCall,
    tryAnalyzeNodeChildProcessMember,
    tryAnalyzeNodeChildProcessOpaqueMethod,
} from "../analyzer/builtins/node-child-process.js";
import {
    NODE_MODULE_EXPORTS,
    tryAnalyzeNodeModuleCall,
    tryAnalyzeNodeModuleIdent,
    tryAnalyzeNodeModuleMember,
} from "../analyzer/builtins/node-module.js";

import { emitBuiltinNodeFs } from "../codegen/calls/builtins-node-fs.js";
import { emitBuiltinNodePath } from "../codegen/calls/builtins-node-path.js";
import { emitBuiltinNodeOs } from "../codegen/calls/builtins-node-os.js";
import { emitBuiltinNodeUrl } from "../codegen/calls/builtins-node-url.js";
import { emitBuiltinNodeBuffer } from "../codegen/calls/builtins-node-buffer.js";
import { emitBuiltinNodeEvents } from "../codegen/calls/builtins-node-events.js";
import { emitBuiltinNodeUtil } from "../codegen/calls/builtins-node-util.js";
import { emitBuiltinNodeCrypto } from "../codegen/calls/builtins-node-crypto.js";
import { emitBuiltinNodeChildProcess } from "../codegen/calls/builtins-node-child-process.js";
import { emitBuiltinNodeModule } from "../codegen/calls/builtins-node-module.js";

const BUILTIN_MODULES = [
    {
        id: "fs",
        absPath: "node:fs",
        defaultIdent: "__node_fs",
        prefix: "__node_fs__",
        exports: NODE_FS_EXPORTS,
        runtimeFiles: ["fs.c"],
        tryAnalyzeMember: tryAnalyzeNodeFsConstantsMember,
        tryAnalyzeCall: tryAnalyzeNodeFsCall,
        emitBuiltin: emitBuiltinNodeFs,
    },
    {
        id: "path",
        absPath: "node:path",
        defaultIdent: "__node_path",
        prefix: "__node_path__",
        exports: NODE_PATH_EXPORTS,
        runtimeFiles: ["path.c"],
        aliases: [
            {
                specifier: "path/posix",
                absPath: "node:path/posix",
                defaultIdent: "__node_path_posix",
                prefix: "__node_path_posix__",
            },
            {
                specifier: "path/win32",
                absPath: "node:path/win32",
                defaultIdent: "__node_path_win32",
                prefix: "__node_path_win32__",
            },
        ],
        tryAnalyzeIdent: tryAnalyzeNodePathConstIdent,
        tryAnalyzeMember: tryAnalyzeNodePathConstMember,
        tryAnalyzeCall: tryAnalyzeNodePathCall,
        emitBuiltin: emitBuiltinNodePath,
    },
    {
        id: "os",
        absPath: "node:os",
        defaultIdent: "__node_os",
        prefix: "__node_os__",
        exports: NODE_OS_EXPORTS,
        runtimeFiles: ["os.c"],
        tryAnalyzeIdent: tryAnalyzeNodeOsConstIdent,
        tryAnalyzeMember: tryAnalyzeNodeOsConstMember,
        tryAnalyzeCall: tryAnalyzeNodeOsCall,
        emitBuiltin: emitBuiltinNodeOs,
    },
    {
        id: "url",
        absPath: "node:url",
        defaultIdent: "__node_url",
        prefix: "__node_url__",
        exports: NODE_URL_EXPORTS,
        runtimeFiles: ["url.c"],
        opaqueTypes: ["URLSearchParams", "URLPattern"],
        tryAnalyzeMember: tryAnalyzeNodeUrlMember,
        tryAnalyzeNew: tryAnalyzeNodeUrlNew,
        tryAnalyzeCall: tryAnalyzeNodeUrlCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeNodeUrlOpaqueMethod,
        emitBuiltin: emitBuiltinNodeUrl,
    },
    {
        id: "buffer",
        absPath: "node:buffer",
        defaultIdent: "__node_buffer",
        prefix: "__node_buffer__",
        exports: NODE_BUFFER_EXPORTS,
        runtimeFiles: ["buffer.c"],
        opaqueTypes: ["Blob", "File"],
        tryAnalyzeIdent: tryAnalyzeNodeBufferConstIdent,
        tryAnalyzeMember: tryAnalyzeNodeBufferMember,
        tryAnalyzeNew: tryAnalyzeNodeBufferNew,
        tryAnalyzeCall: tryAnalyzeNodeBufferCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeBlobMethodCall,
        emitBuiltin: emitBuiltinNodeBuffer,
    },
    {
        id: "events",
        absPath: "node:events",
        defaultIdent: "__node_events",
        prefix: "__node_events__",
        exports: NODE_EVENTS_EXPORTS,
        runtimeFiles: ["events.c"],
        opaqueTypes: ["EventEmitter"],
        tryAnalyzeIdent: tryAnalyzeNodeEventsConstIdent,
        tryAnalyzeMember: tryAnalyzeNodeEventsConstMember,
        tryAnalyzeNew: tryAnalyzeNodeEventsNew,
        tryAnalyzeCall: tryAnalyzeNodeEventsCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeEventEmitterMethod,
        emitBuiltin: emitBuiltinNodeEvents,
    },
    {
        id: "util",
        absPath: "node:util",
        defaultIdent: "__node_util",
        prefix: "__node_util__",
        exports: NODE_UTIL_EXPORTS,
        runtimeFiles: ["util.c"],
        opaqueTypes: ["TextEncoder", "TextDecoder"],
        tryAnalyzeMember: tryAnalyzeNodeUtilMember,
        tryAnalyzeNew: tryAnalyzeNodeUtilNew,
        tryAnalyzeCall: tryAnalyzeNodeUtilCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeTextCodecMethod,
        emitBuiltin: emitBuiltinNodeUtil,
    },
    {
        id: "crypto",
        absPath: "node:crypto",
        defaultIdent: "__node_crypto",
        prefix: "__node_crypto__",
        exports: NODE_CRYPTO_EXPORTS,
        runtimeFiles: ["crypto.c"],
        opaqueTypes: ["Hash", "Hmac", "Cipheriv", "Decipheriv"],
        tryAnalyzeMember: tryAnalyzeNodeCryptoMember,
        tryAnalyzeCall: tryAnalyzeNodeCryptoCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeNodeCryptoOpaqueMethod,
        emitBuiltin: emitBuiltinNodeCrypto,
    },
    {
        id: "child_process",
        absPath: "node:child_process",
        defaultIdent: "__node_child_process",
        prefix: "__node_child_process__",
        exports: NODE_CHILD_PROCESS_EXPORTS,
        runtimeFiles: ["child_process.c"],
        opaqueTypes: ["ChildProcess", "ChildStream"],
        tryAnalyzeMember: tryAnalyzeNodeChildProcessMember,
        tryAnalyzeCall: tryAnalyzeNodeChildProcessCall,
        tryAnalyzeOpaqueMethod: tryAnalyzeNodeChildProcessOpaqueMethod,
        emitBuiltin: emitBuiltinNodeChildProcess,
    },
    {
        id: "module",
        absPath: "node:module",
        defaultIdent: "__node_module",
        prefix: "__node_module__",
        exports: NODE_MODULE_EXPORTS,
        runtimeFiles: ["module.c"],
        tryAnalyzeIdent: tryAnalyzeNodeModuleIdent,
        tryAnalyzeMember: tryAnalyzeNodeModuleMember,
        tryAnalyzeCall: tryAnalyzeNodeModuleCall,
        emitBuiltin: emitBuiltinNodeModule,
    },
];

export function createBuiltinRegistry(modules) {
    const byId = new Map();
    const bySpecifier = new Map();
    const byOpaqueType = new Map();

    for (const mod of modules) {
        byId.set(mod.id, mod);
        bySpecifier.set(mod.id, {
            id: mod.id,
            absPath: mod.absPath,
            defaultIdent: mod.defaultIdent,
            prefix: mod.prefix,
            exports: mod.exports,
            runtimeFiles: mod.runtimeFiles ?? [],
        });
        for (const alias of mod.aliases ?? []) {
            bySpecifier.set(alias.specifier, {
                id: mod.id,
                absPath: alias.absPath,
                defaultIdent: alias.defaultIdent,
                prefix: alias.prefix,
                exports: mod.exports,
                runtimeFiles: mod.runtimeFiles ?? [],
            });
        }
        for (const opaqueName of mod.opaqueTypes ?? []) {
            byOpaqueType.set(opaqueName, mod);
        }
    }

    return {
        modules,

        resolveModule(specifier) {
            return bySpecifier.get(specifier) ?? null;
        },

        getImplementedModules() {
            const map = new Map();
            for (const mod of modules) {
                map.set(mod.id, new Set(mod.exports));
            }
            return map;
        },

        tryAnalyzeIdent(ctx, expr) {
            for (const mod of modules) {
                if (!mod.tryAnalyzeIdent) continue;
                const res = mod.tryAnalyzeIdent(ctx, expr);
                if (res !== null) return res;
            }
            return null;
        },

        tryAnalyzeMember(ctx, expr, objType = null) {
            if (objType && objType.kind === "Opaque") {
                const mod = byOpaqueType.get(objType.name);
                if (mod?.tryAnalyzeMember) {
                    return mod.tryAnalyzeMember(ctx, expr, objType);
                }
                return null;
            }
            for (const mod of modules) {
                if (!mod.tryAnalyzeMember) continue;
                const res = mod.tryAnalyzeMember(ctx, expr, null);
                if (res !== null) return res;
            }
            return null;
        },

        tryAnalyzeNew(ctx, expr, scope) {
            for (const mod of modules) {
                if (!mod.tryAnalyzeNew) continue;
                const res = mod.tryAnalyzeNew(ctx, expr, scope);
                if (res !== null) return res;
            }
            return null;
        },

        tryAnalyzeCall(ctx, expr, scope) {
            for (const mod of modules) {
                if (!mod.tryAnalyzeCall) continue;
                const res = mod.tryAnalyzeCall(ctx, expr, scope);
                if (res !== null) return res;
            }
            return null;
        },

        tryAnalyzeOpaqueMethod(ctx, expr, opaqueType, scope) {
            const mod = byOpaqueType.get(opaqueType.name);
            if (!mod?.tryAnalyzeOpaqueMethod) return null;
            return mod.tryAnalyzeOpaqueMethod(ctx, expr, opaqueType, scope);
        },

        emitBuiltin(fn, expr, helpers = {}) {
            const mod = byId.get(expr.builtin?.mod);
            if (!mod) {
                throw new Error(
                    `Unknown builtin module '${expr.builtin?.mod}' in codegen`,
                );
            }
            return mod.emitBuiltin(fn, expr, helpers);
        },
    };
}

export const builtinRegistry = createBuiltinRegistry(BUILTIN_MODULES);
