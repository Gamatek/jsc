import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const PLUGIN_PREFIX = "jsc-";

function pathEntries() {
    const raw = process.env.PATH || "";
    return raw.split(path.delimiter).filter(Boolean);
}

function isExecutableFile(fullPath) {
    try {
        const stat = fs.statSync(fullPath);
        if (!stat.isFile()) return false;
        if (process.platform === "win32") return true;
        fs.accessSync(fullPath, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

export function findExternalPlugin(commandName) {
    const candidates =
        process.platform === "win32"
            ? [
                  `${PLUGIN_PREFIX}${commandName}.exe`,
                  `${PLUGIN_PREFIX}${commandName}.cmd`,
                  `${PLUGIN_PREFIX}${commandName}.bat`,
                  `${PLUGIN_PREFIX}${commandName}`,
              ]
            : [`${PLUGIN_PREFIX}${commandName}`];

    for (const dir of pathEntries()) {
        for (const file of candidates) {
            const full = path.join(dir, file);
            if (isExecutableFile(full)) {
                return full;
            }
        }
    }
    return null;
}

export function listExternalPlugins() {
    const found = new Map();
    for (const dir of pathEntries()) {
        let entries;
        try {
            entries = fs.readdirSync(dir);
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (!entry.startsWith(PLUGIN_PREFIX)) continue;
            const full = path.join(dir, entry);
            if (!isExecutableFile(full)) continue;
            const stripped = entry
                .slice(PLUGIN_PREFIX.length)
                .replace(/\.(exe|cmd|bat)$/i, "");
            if (stripped && !found.has(stripped)) {
                found.set(stripped, full);
            }
        }
    }
    return [...found.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export function runExternalPlugin(pluginPath, args) {
    const useShell =
        process.platform === "win32" && /\.(cmd|bat)$/i.test(pluginPath);
    const res = spawnSync(pluginPath, args, {
        stdio: "inherit",
        shell: useShell,
    });
    return res.status ?? 1;
}
