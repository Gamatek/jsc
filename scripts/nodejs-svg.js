import fs from "node:fs";
import path from "node:path";
import { NODE_FS_EXPORTS } from "../src/analyzer/builtins/node-fs.js";
import { NODE_PATH_EXPORTS } from "../src/analyzer/builtins/node-path.js";
import { NODE_OS_EXPORTS } from "../src/analyzer/builtins/node-os.js";
import { NODE_URL_EXPORTS } from "../src/analyzer/builtins/node-url.js";
import { NODE_BUFFER_EXPORTS } from "../src/analyzer/builtins/node-buffer.js";
import { NODE_EVENTS_EXPORTS } from "../src/analyzer/builtins/node-events.js";
import { NODE_UTIL_EXPORTS } from "../src/analyzer/builtins/node-util.js";
import { squarify } from "./test262/svg-treemap.js";
import {
    escXml,
    renderCellGrid,
    renderStackedBar,
    truncateLabel,
} from "./test262/svg-primitives.js";

const TARGET_NODE_VERSION = "v24.24.0 LTS";

// Registry of jsc-implemented built-in module exports.
// Add new modules here as their C99 runtime & analyzer bindings land.
const IMPLEMENTED_MODULES = new Map([
    ["fs", new Set(NODE_FS_EXPORTS)],
    ["path", new Set(NODE_PATH_EXPORTS)],
    ["os", new Set(NODE_OS_EXPORTS)],
    ["url", new Set(NODE_URL_EXPORTS)],
    ["buffer", new Set(NODE_BUFFER_EXPORTS)],
    ["events", new Set(NODE_EVENTS_EXPORTS)],
    ["util", new Set(NODE_UTIL_EXPORTS)],
]);

// Modules intentionally outside jsc's static AOT target (require V8/JIT/REPL internals).
const OUT_OF_SCOPE_MODULES = new Set([
    "vm",
    "repl",
    "inspector",
    "v8",
    "domain",
    "trace_events",
]);

const TRACKED_MODULES = [
    // Core runtime & API essentials
    "fs",
    "path",
    "process",
    "os",
    "buffer",
    "url",
    "events",
    "util",
    "console",
    "timers",
    "querystring",
    "assert",
    // Networking & security
    "http",
    "https",
    "http2",
    "net",
    "tls",
    "dns",
    "dgram",
    "crypto",
    "zlib",
    "stream",
    "string_decoder",
    // Concurrency, CLI & tooling
    "child_process",
    "readline",
    "tty",
    "worker_threads",
    "perf_hooks",
    "diagnostics_channel",
    "async_hooks",
    "module",
    "sqlite",
    "cluster",
    "wasi",
    "punycode",
    // Out-of-scope / V8 / dynamic internals
    "vm",
    "repl",
    "inspector",
    "v8",
    "domain",
    "trace_events",
];

const SVG_STYLE = `<style>
  text { font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .fg { fill: #101411; }
  .muted { fill: #909692; }
  .tile-bg { fill: #F2F5F3; stroke: #E4EBE6; stroke-width: 1; }
  .bar-track { fill: #E4EBE6; }
  .cell-pass { fill: #08872B; }
  .cell-sem { fill: #C79A0B; }
  .cell-parse { fill: #D64545; }
  .cell-oos { fill: #C2C8CE; }
  .cell-imp { fill: #8250DF; }
  @media (prefers-color-scheme: dark) {
    .fg { fill: #F2F5F3; }
    .muted { fill: #909692; }
    .tile-bg { fill: #232925; fill-opacity: 0.75; stroke: #B6BFB8; stroke-opacity: 0.2; }
    .bar-track { fill: #232925; }
    .cell-pass { fill: #1CC84C; }
    .cell-sem { fill: #DBB01C; }
    .cell-parse { fill: #E35D5D; }
    .cell-oos { fill: #484F58; }
    .cell-imp { fill: #A371F7; }
  }
</style>`;

async function collectModuleStats() {
    const items = [];
    let corePassed = 0;
    let coreTotal = 0;
    let impTotal = 0;
    let modulesStarted = 0;

    for (const name of TRACKED_MODULES) {
        let keys = [];
        try {
            const ns = await import(`node:${name}`);
            keys = Object.keys(ns).filter(
                (k) => k !== "default" && !k.startsWith("_"),
            );
        } catch {
            continue;
        }
        const total = keys.length;
        if (total === 0) continue;

        const isImp = OUT_OF_SCOPE_MODULES.has(name);
        const implSet = IMPLEMENTED_MODULES.get(name);
        const passed = implSet
            ? keys.filter((k) => implSet.has(k)).length
            : 0;
        const unimpl = isImp ? 0 : total - passed;
        const imp = isImp ? total : 0;

        if (!isImp) {
            corePassed += passed;
            coreTotal += total;
            if (passed > 0) modulesStarted++;
        } else {
            impTotal += total;
        }

        items.push({
            name: `node:${name}`,
            shortName: name,
            label: name,
            value: total,
            passed,
            oos: unimpl,
            imp,
            total,
            isImp,
            rate: isImp ? -1 : passed / total,
            implExports: implSet ? [...implSet] : [],
        });
    }

    return { items, corePassed, coreTotal, impTotal, modulesStarted };
}

function generateNodeSVG({
    items,
    corePassed,
    coreTotal,
    impTotal,
    modulesStarted,
}) {
    const W = 980;
    const pct = coreTotal > 0 ? (corePassed / coreTotal) * 100 : 0;
    const dateStr = new Date().toISOString().slice(0, 10);
    const inScopeModules = items.filter((m) => !m.isImp).length;

    const sortedList = [...items].sort((a, b) => {
        if (a.isImp !== b.isImp) return a.isImp ? 1 : -1;
        const ra = a.total > 0 ? a.passed / a.total : 0;
        const rb = b.total > 0 ? b.passed / b.total : 0;
        return rb !== ra
            ? rb - ra
            : b.total !== a.total
              ? b.total - a.total
              : a.name.localeCompare(b.name);
    });

    const headerCenterY = 11;
    const globalBarY = 26;
    const treemapY = 48;
    const treemapH = 340;
    const rects = squarify(items, 0, treemapY, W, treemapH);

    const listTitleY = treemapY + treemapH + 28;
    const listStartY = listTitleY + 18;
    const rowH = 20;
    const rowsPerCol = Math.ceil(sortedList.length / 2);
    const listEndY = listStartY + rowsPerCol * rowH;

    const implModules = items.filter((m) => m.implExports.length > 0);
    const implTitleY = listEndY + 26;
    const implStartY = implTitleY + 18;
    const implRowH = 22;
    const H = implStartY + Math.max(1, implModules.length) * implRowH + 18;

    const parts = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Node.js built-in module progress">`,
        SVG_STYLE,
        `<text x="0" y="${headerCenterY + 4}" font-size="14" font-weight="700" class="fg">Node.js ${escXml(TARGET_NODE_VERSION)}</text>`,
        `<text x="195" y="${headerCenterY + 4}" font-size="13" font-weight="600" class="mono cell-pass">${pct.toFixed(1)}%</text>`,
        `<text x="246" y="${headerCenterY + 4}" font-size="11.5" class="mono muted">${corePassed} / ${coreTotal} exports (${modulesStarted}/${inScopeModules} modules)</text>`,
    ];

    const legendItems = [
        { cls: "cell-pass", label: `Implemented (${corePassed})` },
        {
            cls: "cell-oos",
            label: `Unimplemented (${coreTotal - corePassed})`,
        },
        { cls: "cell-imp", label: `AOT impossible (${impTotal})` },
    ];
    let lx = W - 82;
    for (let i = legendItems.length - 1; i >= 0; i--) {
        const it = legendItems[i];
        const estW = it.label.length * 5.9 + 18;
        lx -= estW;
        parts.push(
            `<rect x="${lx.toFixed(1)}" y="${headerCenterY - 4}" width="8" height="8" rx="1.5" class="${it.cls}"/>`,
        );
        parts.push(
            `<text x="${(lx + 12).toFixed(1)}" y="${headerCenterY + 3.5}" font-size="10.5" class="muted">${escXml(it.label)}</text>`,
        );
    }
    parts.push(
        `<text x="${W}" y="${headerCenterY + 3.5}" text-anchor="end" font-size="10.5" class="mono muted">${dateStr}</text>`,
    );

    parts.push(
        renderStackedBar(
            0,
            globalBarY,
            W,
            10,
            corePassed,
            0,
            0,
            coreTotal - corePassed,
            impTotal,
            3,
        ),
    );

    // Treemap tiles
    for (const r of rects) {
        const pad = 1.5;
        const tx = r.x + pad;
        const ty = r.y + pad;
        const tw = Math.max(0, r.w - pad * 2);
        const th = Math.max(0, r.h - pad * 2);
        if (tw < 2 || th < 2) continue;

        const tooltip = r.isImp
            ? `${r.name}: ${r.total} exports (out-of-scope / dynamic V8 API)`
            : `${r.name}: ${r.passed}/${r.total} exports implemented (${((r.passed / r.total) * 100).toFixed(1)}%)`;

        parts.push(`<g><title>${escXml(tooltip)}</title>`);
        parts.push(
            `<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw.toFixed(1)}" height="${th.toFixed(1)}" rx="3" class="tile-bg"/>`,
        );

        const showHeader = tw >= 44 && th >= 26;
        const innerPad = tw >= 32 && th >= 28 ? 5 : 2;
        const headerH = showHeader ? 16 : 0;
        if (showHeader) {
            const label = truncateLabel(r.label, tw - 12, 6.2);
            if (label) {
                parts.push(
                    `<text x="${(tx + 6).toFixed(1)}" y="${(ty + 13).toFixed(1)}" font-size="10.5" font-weight="600" class="fg">${escXml(label)}</text>`,
                );
            }
            if (tw >= 92 && !r.isImp) {
                parts.push(
                    `<text x="${(tx + tw - 6).toFixed(1)}" y="${(ty + 13).toFixed(1)}" text-anchor="end" font-size="9.5" class="mono muted">${r.passed}/${r.total}</text>`,
                );
            }
        }

        const gx = tx + innerPad;
        const gy = ty + headerH + (showHeader ? 2 : innerPad);
        const gw = Math.max(0, tw - innerPad * 2);
        const gh = Math.max(0, th - headerH - innerPad - (showHeader ? 2 : innerPad));
        if (gw >= 4 && gh >= 4) {
            parts.push(renderCellGrid(gx, gy, gw, gh, r.passed, 0, 0, r.oos, r.imp));
        }
        parts.push("</g>");
    }

    // 2-column module list
    parts.push(
        `<text x="0" y="${listTitleY}" font-size="12" font-weight="600" class="fg">Modules (${items.length})</text>`,
    );
    const colGap = 28;
    const colW = (W - colGap) / 2;
    const labelW = 148;
    const countW = 54;
    const barW = colW - labelW - countW - 8;

    for (let i = 0; i < sortedList.length; i++) {
        const m = sortedList[i];
        const col = Math.floor(i / rowsPerCol);
        const row = i % rowsPerCol;
        const x = col * (colW + colGap);
        const y = listStartY + row * rowH;

        parts.push(
            `<text x="${x.toFixed(1)}" y="${y + 11}" font-size="11" class="mono ${m.passed > 0 ? "fg" : "muted"}">${escXml(m.name)}</text>`,
        );
        parts.push(
            renderStackedBar(
                x + labelW,
                y + 3,
                barW,
                9,
                m.passed,
                0,
                0,
                m.oos,
                m.imp,
                2.5,
            ),
        );
        const countLabel = m.isImp ? "n/a" : `${m.passed}/${m.total}`;
        parts.push(
            `<text x="${(x + colW).toFixed(1)}" y="${y + 11}" text-anchor="end" font-size="10.5" class="mono muted">${countLabel}</text>`,
        );
    }

    // Implemented API summary
    parts.push(
        `<text x="0" y="${implTitleY}" font-size="12" font-weight="600" class="fg">Implemented APIs</text>`,
    );
    if (implModules.length === 0) {
        parts.push(
            `<text x="0" y="${implStartY + 12}" font-size="11" class="muted">None yet.</text>`,
        );
    } else {
        for (let i = 0; i < implModules.length; i++) {
            const m = implModules[i];
            const y = implStartY + i * implRowH + 12;
            const exportsStr = truncateLabel(m.implExports.join(", "), W - 110, 5.7);
            parts.push(
                `<text x="0" y="${y}" font-size="11" font-weight="600" class="mono cell-pass">${escXml(m.name)}</text>`,
            );
            parts.push(
                `<text x="90" y="${y}" font-size="10.5" class="mono muted">${escXml(exportsStr)}</text>`,
            );
        }
    }

    parts.push("</svg>\n");
    return parts.join("\n");
}

function parseOutPath(args) {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--svg" && args[i + 1]) return args[i + 1];
    }
    return "assets/nodejs.svg";
}

async function main() {
    const outPath = parseOutPath(process.argv.slice(2));
    const stats = await collectModuleStats();
    const svg = generateNodeSVG(stats);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, svg, "utf8");

    const pct =
        stats.coreTotal > 0 ? (stats.corePassed / stats.coreTotal) * 100 : 0;
    const inScope = stats.items.filter((m) => !m.isImp).length;
    console.log(`Node.js ${TARGET_NODE_VERSION} progress:`);
    console.log(
        `  Exports: ${stats.corePassed} / ${stats.coreTotal} (${pct.toFixed(1)}%)`,
    );
    console.log(`  Modules: ${stats.modulesStarted} / ${inScope} started`);
    console.log(`  AOT impossible: ${stats.impTotal} exports`);
    console.log(`SVG dashboard saved to: ${outPath}`);
}

main();
