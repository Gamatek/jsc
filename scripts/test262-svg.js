function escXml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function truncateLabel(text, maxWidth, charWidth = 6.1) {
    const maxChars = Math.floor(maxWidth / charWidth);
    if (maxChars <= 2) return "";
    if (text.length <= maxChars) return text;
    return text.slice(0, maxChars - 1) + "\u2026";
}

function shortAreaName(name) {
    return name
        .replace(/^expressions\//, "expr/")
        .replace(/^statements\//, "stmt/")
        .replace(/^module-code\//, "mod/")
        .replace(/^literals\//, "lit/")
        .replace(/^block-scope\//, "blk/")
        .replace(/^destructuring\//, "dstr/")
        .replace(/^computed-property-names\//, "cpn/");
}

function worstRatio(row, side) {
    if (row.length === 0 || side <= 0) return Infinity;
    let sum = 0;
    let minA = Infinity;
    let maxA = 0;
    for (const item of row) {
        sum += item.area;
        if (item.area < minA) minA = item.area;
        if (item.area > maxA) maxA = item.area;
    }
    if (sum <= 0 || minA <= 0) return Infinity;
    const s2 = side * side;
    const sum2 = sum * sum;
    return Math.max((s2 * maxA) / sum2, sum2 / (s2 * minA));
}

function squarify(items, x, y, w, h) {
    const valid = items.filter((it) => it.value > 0).sort((a, b) => b.value - a.value);
    const totalVal = valid.reduce((acc, it) => acc + it.value, 0);
    if (valid.length === 0 || totalVal <= 0 || w <= 0 || h <= 0) return [];

    const scale = (w * h) / totalVal;
    const nodes = valid.map((it) => ({ ...it, area: it.value * scale }));
    const rects = [];

    let cx = x;
    let cy = y;
    let cw = w;
    let ch = h;
    let idx = 0;

    function layoutRow(row) {
        const rowArea = row.reduce((acc, r) => acc + r.area, 0);
        if (cw >= ch) {
            const stripW = ch > 0 ? rowArea / ch : 0;
            let ry = cy;
            for (const r of row) {
                const rh = stripW > 0 ? r.area / stripW : 0;
                rects.push({ ...r, x: cx, y: ry, w: stripW, h: rh });
                ry += rh;
            }
            cx += stripW;
            cw = Math.max(0, cw - stripW);
        } else {
            const stripH = cw > 0 ? rowArea / cw : 0;
            let rx = cx;
            for (const r of row) {
                const rw = stripH > 0 ? r.area / stripH : 0;
                rects.push({ ...r, x: rx, y: cy, w: rw, h: stripH });
                rx += rw;
            }
            cy += stripH;
            ch = Math.max(0, ch - stripH);
        }
    }

    while (idx < nodes.length) {
        const row = [nodes[idx++]];
        const shortSide = Math.min(cw, ch);
        while (idx < nodes.length) {
            const candidate = [...row, nodes[idx]];
            if (worstRatio(candidate, shortSide) <= worstRatio(row, shortSide)) {
                row.push(nodes[idx++]);
            } else {
                break;
            }
        }
        layoutRow(row);
    }

    return rects;
}

function renderCellGrid(x, y, w, h, passed, semantic, parse) {
    const total = passed + semantic + parse;
    if (total <= 0 || w < 3 || h < 3) return "";

    if (w < 18 || h < 14) {
        const pw = (passed / total) * w;
        const sw = (semantic / total) * w;
        const parts = [`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1" class="cell-parse"/>`];
        if (pw > 0.2) {
            parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pw.toFixed(1)}" height="${h.toFixed(1)}" rx="1" class="cell-pass"/>`);
        }
        if (sw > 0.2) {
            parts.push(`<rect x="${(x + pw).toFixed(1)}" y="${y.toFixed(1)}" width="${sw.toFixed(1)}" height="${h.toFixed(1)}" class="cell-sem"/>`);
        }
        return parts.join("");
    }

    const maxCells = Math.min(total, 169, Math.max(1, Math.floor((w * h) / 60)));
    const targetArea = (w * h) / Math.max(1, maxCells);
    let cell = Math.max(4, Math.floor(Math.sqrt(targetArea)));
    let cols = Math.max(1, Math.floor(w / cell));
    let rows = Math.max(1, Math.floor(h / cell));

    while (cols * rows > maxCells && cell < Math.max(w, h)) {
        cell++;
        cols = Math.max(1, Math.floor(w / cell));
        rows = Math.max(1, Math.floor(h / cell));
    }

    const slots = cols * rows;
    const cellW = w / cols;
    const cellH = h / rows;
    const gap = cellW >= 6 && cellH >= 6 ? 1.1 : 0.4;

    const passCount = passed > 0 ? Math.max(1, Math.round((passed / total) * slots)) : 0;
    const semCount = semantic > 0
        ? Math.min(slots - passCount, Math.max(1, Math.round((semantic / total) * slots)))
        : 0;

    const out = [];
    for (let i = 0; i < slots; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = x + col * cellW + gap / 2;
        const cy = y + row * cellH + gap / 2;
        const cw = Math.max(0.8, cellW - gap);
        const ch = Math.max(0.8, cellH - gap);
        const cls = i < passCount ? "cell-pass" : i < passCount + semCount ? "cell-sem" : "cell-parse";
        out.push(`<rect x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" rx="1" class="${cls}"/>`);
    }
    return out.join("");
}

function renderStackedBar(x, y, w, h, passed, semantic, parse, rx = 2) {
    const total = passed + semantic + parse;
    const parts = [`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="bar-track"/>`];
    if (total <= 0) return parts.join("");

    const pw = (passed / total) * w;
    const sw = (semantic / total) * w;
    const rw = (parse / total) * w;

    if (rw > 0.3) {
        parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="cell-parse"/>`);
    }
    if (pw > 0.3) {
        parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pw.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="cell-pass"/>`);
    }
    if (sw > 0.3) {
        parts.push(`<rect x="${(x + pw).toFixed(1)}" y="${y.toFixed(1)}" width="${sw.toFixed(1)}" height="${h.toFixed(1)}" class="cell-sem"/>`);
    }
    return parts.join("");
}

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
    const corePct = coreExecuted > 0 ? ((corePassed / coreExecuted) * 100) : 0;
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

    const sortedList = [...coreFolders].sort((a, b) => {
        if (b.rate !== a.rate) return b.rate - a.rate;
        if (b.total !== a.total) return b.total - a.total;
        return a.name.localeCompare(b.name);
    });

    const topGaps = [...corePatternCounts.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 15)
        .map(([label, info]) => ({ label, count: info.count }));
    const maxGap = topGaps.length > 0 ? topGaps[0].count : 1;

    // Layout (zero outer padding)
    const headerCenterY = 11;
    const globalBarY = 26;
    const treemapY = 48;
    const treemapH = 380;
    const rects = squarify(coreFolders, 0, treemapY, W, treemapH);

    const foldersTitleY = treemapY + treemapH + 28;
    const foldersStartY = foldersTitleY + 18;
    const folderRowH = 20;
    const folderCols = 2;
    const folderRowsPerCol = Math.ceil(sortedList.length / folderCols);
    const foldersEndY = foldersStartY + folderRowsPerCol * folderRowH;

    const gapsTitleY = foldersEndY + 28;
    const gapsStartY = gapsTitleY + 18;
    const gapRowH = 21;
    const gapsEndY = gapsStartY + topGaps.length * gapRowH;

    const H = gapsEndY + 22;

    const parts = [];
    parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="test262 progress">`);
    parts.push(`<style>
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
</style>`);

    // 1. Header: title + dynamically right-aligned legend + global stacked bar
    parts.push(`<text x="0" y="${headerCenterY}" dominant-baseline="central" font-size="14" font-weight="600" class="fg">test262 Core JS \u00b7 ${corePct.toFixed(1)}% (${corePassed} / ${coreExecuted})</text>`);

    const legendItems = [
        { cls: "cell-pass", label: `pass (${corePassed})` },
        { cls: "cell-sem", label: `semantic (${totalSem})` },
        { cls: "cell-parse", label: `parse (${totalParse})` },
    ];
    let cursorX = W;
    for (let i = legendItems.length - 1; i >= 0; i--) {
        const item = legendItems[i];
        const estTextW = item.label.length * 6.6;
        const swatchX = cursorX - estTextW - 15;
        parts.push(`<text x="${cursorX.toFixed(1)}" y="${headerCenterY}" text-anchor="end" dominant-baseline="central" font-size="11" class="muted mono">${escXml(item.label)}</text>`);
        parts.push(`<rect x="${swatchX.toFixed(1)}" y="${headerCenterY - 5}" width="10" height="10" rx="2" class="${item.cls}"/>`);
        cursorX = swatchX - 18;
    }

    parts.push(renderStackedBar(0, globalBarY, W, 10, corePassed, totalSem, totalParse, 3));

    // 2. Squarified Treemap with AnyPS5-style cell grids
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
            if (label) {
                parts.push(`<text x="${(tx + 3.5).toFixed(1)}" y="${(ty + 11).toFixed(1)}" font-size="9.5" font-weight="600" class="fg mono">${escXml(label)}</text>`);
            }
        }

        const gx = tx + 2.5;
        const gy = ty + labelH + 2.5;
        const gw = Math.max(0, tw - 5);
        const gh = Math.max(0, th - labelH - 5);
        parts.push(renderCellGrid(gx, gy, gw, gh, r.passed, r.semantic, r.parse));
        parts.push(`</g>`);
    }

    // 3. ALL Core JS subfolders in 2 balanced horizontal bar columns (nothing truncated)
    parts.push(`<text x="0" y="${foldersTitleY}" font-size="13" font-weight="600" class="fg">All Core JS subfolders (${sortedList.length})</text>`);

    const colGap = 32;
    const colW = (W - colGap) / 2;
    const labelW = 200;
    const countW = 72;
    const barW = colW - labelW - countW;

    for (let i = 0; i < sortedList.length; i++) {
        const f = sortedList[i];
        const col = Math.floor(i / folderRowsPerCol);
        const row = i % folderRowsPerCol;
        const bx = col * (colW + colGap);
        const ry = foldersStartY + row * folderRowH;
        const label = truncateLabel(f.label, labelW - 8, 6.2);
        const rate = (f.rate * 100).toFixed(1);
        const tip = `${f.name}: ${f.passed}/${f.total} (${rate}%) \u2014 semantic: ${f.semantic}, parse: ${f.parse}`;

        parts.push(`<g><title>${escXml(tip)}</title>`);
        parts.push(`<text x="${bx}" y="${ry + 4}" dominant-baseline="central" font-size="10.5" class="muted mono">${escXml(label)}</text>`);
        parts.push(renderStackedBar(bx + labelW, ry - 1, barW, 10, f.passed, f.semantic, f.parse, 2));
        parts.push(`<text x="${bx + colW}" y="${ry + 4}" text-anchor="end" dominant-baseline="central" font-size="10.5" class="fg mono">${f.passed}/${f.total}</text>`);
        parts.push(`</g>`);
    }

    // 4. Top Core JS gaps (15 rows, full width)
    parts.push(`<text x="0" y="${gapsTitleY}" font-size="13" font-weight="600" class="fg">Top Core JS gaps (${coreFailed})</text>`);
    const gLabelW = 360;
    const gCountW = 54;
    const gBarW = W - gLabelW - gCountW;

    for (let i = 0; i < topGaps.length; i++) {
        const g = topGaps[i];
        const ry = gapsStartY + i * gapRowH;
        const bw = Math.max(2, (g.count / maxGap) * gBarW);
        const label = truncateLabel(g.label, gLabelW - 12, 6.3);
        parts.push(`<g><title>${escXml(g.label)}: ${g.count}</title>`);
        parts.push(`<text x="0" y="${ry + 4}" dominant-baseline="central" font-size="10.5" class="muted mono">${escXml(label)}</text>`);
        parts.push(`<rect x="${gLabelW}" y="${ry - 1}" width="${gBarW}" height="10" rx="2" class="bar-track"/>`);
        parts.push(`<rect x="${gLabelW}" y="${ry - 1}" width="${bw.toFixed(1)}" height="10" rx="2" class="bar-gap"/>`);
        parts.push(`<text x="${W}" y="${ry + 4}" text-anchor="end" dominant-baseline="central" font-size="10.5" font-weight="600" class="fg mono">${g.count}</text>`);
        parts.push(`</g>`);
    }

    // Footer
    const footer = `${subpath} \u00b7 raw ${passed}/${executed} \u00b7 out-of-scope ${outOfScopeCount} \u00b7 skipped ${skipped} \u00b7 updated ${dateStr}`;
    parts.push(`<text x="${W}" y="${H - 4}" text-anchor="end" font-size="9.5" class="muted mono">${escXml(footer)}</text>`);
    parts.push(`</svg>\n`);
    return parts.join("\n");
}
