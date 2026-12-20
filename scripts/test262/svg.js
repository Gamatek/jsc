import { squarify } from "./svg-treemap.js";
import {
    escXml,
    renderCellGrid,
    renderStackedBar,
    shortAreaName,
    truncateLabel,
} from "./svg-primitives.js";

const SVG_STYLE = `<style>
  text { font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  .fg { fill: #101411; }
  .muted { fill: #909692; }
  .tile-bg { fill: #F2F5F3; stroke: #E4EBE6; stroke-width: 1; }
  .bar-track { fill: #E4EBE6; }
  .cell-pass { fill: #08872B; }
  .cell-sem { fill: #C7A60B; }
  .cell-parse { fill: #B6BFB8; }
  .bar-gap { fill: #DA7210; }
  @media (prefers-color-scheme: dark) {
    .fg { fill: #F2F5F3; }
    .muted { fill: #909692; }
    .tile-bg { fill: #232925; fill-opacity: 0.75; stroke: #B6BFB8; stroke-opacity: 0.2; }
    .bar-track { fill: #232925; }
    .cell-pass { fill: #0FBF3E; }
    .cell-sem { fill: #C7A60B; }
    .cell-parse { fill: #909692; fill-opacity: 0.35; }
    .bar-gap { fill: #DA7210; }
  }
</style>`;

export function generateTest262SVG({
    subpath,
    corePassed,
    coreFailed,
    coreExecuted,
    passed = corePassed,
    executed = coreExecuted,
    skipped = 0,
    outOfScopeCount = 0,
    bucketStats,
    corePatternCounts,
}) {
    const W = 980;
    const corePct = coreExecuted > 0 ? (corePassed / coreExecuted) * 100 : 0;
    const dateStr = new Date().toISOString().slice(0, 10);

    const coreFolders = [];
    let totalSem = 0;
    let totalParse = 0;

    for (const [name, s] of bucketStats.entries()) {
        const exec = s.corePassed + s.coreFailed;
        if (exec === 0) continue;
        const parseCount = s.coreParse + s.coreOther;
        totalSem += s.coreSemantic;
        totalParse += parseCount;
        coreFolders.push({
            name,
            label: shortAreaName(name),
            value: exec,
            passed: s.corePassed,
            semantic: s.coreSemantic,
            parse: parseCount,
            total: exec,
            rate: s.corePassed / exec,
        });
    }

    const sortedList = [...coreFolders].sort((a, b) => (
        b.rate !== a.rate ? b.rate - a.rate
            : b.total !== a.total ? b.total - a.total
                : a.name.localeCompare(b.name)
    ));

    const topGaps = [...corePatternCounts.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 15)
        .map(([label, info]) => ({ label, count: info.count }));
    const maxGap = topGaps.length > 0 ? topGaps[0].count : 1;

    const headerCenterY = 11;
    const globalBarY = 26;
    const treemapY = 48;
    const treemapH = 380;
    const rects = squarify(coreFolders, 0, treemapY, W, treemapH);

    const foldersTitleY = treemapY + treemapH + 28;
    const foldersStartY = foldersTitleY + 18;
    const folderRowH = 20;
    const folderRowsPerCol = Math.ceil(sortedList.length / 2);
    const foldersEndY = foldersStartY + folderRowsPerCol * folderRowH;

    const gapsTitleY = foldersEndY + 28;
    const gapsStartY = gapsTitleY + 18;
    const gapRowH = 21;
    const H = gapsStartY + topGaps.length * gapRowH + 22;

    const parts = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="test262 progress">`,
        SVG_STYLE,
        `<text x="0" y="${headerCenterY}" dominant-baseline="central" font-size="14" font-weight="600" class="fg">test262 Core JS \u00b7 ${corePct.toFixed(1)}% (${corePassed} / ${coreExecuted})</text>`,
    ];

    const legendItems = [
        { cls: "cell-pass", label: `pass (${corePassed})` },
        { cls: "cell-sem", label: `semantic (${totalSem})` },
        { cls: "cell-parse", label: `parse (${totalParse})` },
    ];
    let cursorX = W;
    for (let i = legendItems.length - 1; i >= 0; i--) {
        const item = legendItems[i];
        const swatchX = cursorX - item.label.length * 6.6 - 15;
        parts.push(`<text x="${cursorX.toFixed(1)}" y="${headerCenterY}" text-anchor="end" dominant-baseline="central" font-size="11" class="muted mono">${escXml(item.label)}</text>`);
        parts.push(`<rect x="${swatchX.toFixed(1)}" y="${headerCenterY - 5}" width="10" height="10" rx="2" class="${item.cls}"/>`);
        cursorX = swatchX - 18;
    }

    parts.push(renderStackedBar(0, globalBarY, W, 10, corePassed, totalSem, totalParse, 3));

    for (const r of rects) {
        const tx = r.x + 1;
        const ty = r.y + 1;
        const tw = Math.max(0, r.w - 2);
        const th = Math.max(0, r.h - 2);
        if (tw < 2 || th < 2) continue;

        const rate = ((r.passed / r.value) * 100).toFixed(1);
        const tip = `${r.name}: ${r.passed}/${r.value} (${rate}%) \u2014 semantic: ${r.semantic}, parse: ${r.parse}`;
        parts.push(`<g><title>${escXml(tip)}</title>`);
        parts.push(`<rect x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" width="${tw.toFixed(1)}" height="${th.toFixed(1)}" rx="2" class="tile-bg"/>`);

        const showLabel = tw >= 36 && th >= 22;
        const labelH = showLabel ? 14 : 0;
        if (showLabel) {
            const label = truncateLabel(r.label, tw - 6, 5.7);
            if (label) parts.push(`<text x="${(tx + 3.5).toFixed(1)}" y="${(ty + 11).toFixed(1)}" font-size="9.5" font-weight="600" class="fg mono">${escXml(label)}</text>`);
        }

        parts.push(renderCellGrid(tx + 2.5, ty + labelH + 2.5, Math.max(0, tw - 5), Math.max(0, th - labelH - 5), r.passed, r.semantic, r.parse));
        parts.push(`</g>`);
    }

    parts.push(`<text x="0" y="${foldersTitleY}" font-size="13" font-weight="600" class="fg">All Core JS subfolders (${sortedList.length})</text>`);
    const colGap = 32;
    const colW = (W - colGap) / 2;
    const labelW = 200;
    const countW = 72;
    const barW = colW - labelW - countW;

    for (let i = 0; i < sortedList.length; i++) {
        const f = sortedList[i];
        const bx = Math.floor(i / folderRowsPerCol) * (colW + colGap);
        const ry = foldersStartY + (i % folderRowsPerCol) * folderRowH;
        const rate = (f.rate * 100).toFixed(1);
        const tip = `${f.name}: ${f.passed}/${f.total} (${rate}%) \u2014 semantic: ${f.semantic}, parse: ${f.parse}`;

        parts.push(`<g><title>${escXml(tip)}</title>`);
        parts.push(`<text x="${bx}" y="${ry + 4}" dominant-baseline="central" font-size="10.5" class="muted mono">${escXml(truncateLabel(f.label, labelW - 8, 6.2))}</text>`);
        parts.push(renderStackedBar(bx + labelW, ry - 1, barW, 10, f.passed, f.semantic, f.parse, 2));
        parts.push(`<text x="${bx + colW}" y="${ry + 4}" text-anchor="end" dominant-baseline="central" font-size="10.5" class="fg mono">${f.passed}/${f.total}</text>`);
        parts.push(`</g>`);
    }

    parts.push(`<text x="0" y="${gapsTitleY}" font-size="13" font-weight="600" class="fg">Top Core JS gaps (${coreFailed})</text>`);
    const gLabelW = 360;
    const gBarW = W - gLabelW - 54;

    for (let i = 0; i < topGaps.length; i++) {
        const g = topGaps[i];
        const ry = gapsStartY + i * gapRowH;
        const bw = Math.max(2, (g.count / maxGap) * gBarW);
        parts.push(`<g><title>${escXml(g.label)}: ${g.count}</title>`);
        parts.push(`<text x="0" y="${ry + 4}" dominant-baseline="central" font-size="10.5" class="muted mono">${escXml(truncateLabel(g.label, gLabelW - 12, 6.3))}</text>`);
        parts.push(`<rect x="${gLabelW}" y="${ry - 1}" width="${gBarW}" height="10" rx="2" class="bar-track"/>`);
        parts.push(`<rect x="${gLabelW}" y="${ry - 1}" width="${bw.toFixed(1)}" height="10" rx="2" class="bar-gap"/>`);
        parts.push(`<text x="${W}" y="${ry + 4}" text-anchor="end" dominant-baseline="central" font-size="10.5" font-weight="600" class="fg mono">${g.count}</text>`);
        parts.push(`</g>`);
    }

    const footer = `${subpath} \u00b7 raw ${passed}/${executed} \u00b7 out-of-scope ${outOfScopeCount} \u00b7 skipped ${skipped} \u00b7 updated ${dateStr}`;
    parts.push(`<text x="${W}" y="${H - 4}" text-anchor="end" font-size="9.5" class="muted mono">${escXml(footer)}</text>`);
    parts.push(`</svg>\n`);
    return parts.join("\n");
}
