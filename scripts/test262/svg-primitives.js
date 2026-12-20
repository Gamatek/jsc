export function escXml(str) {
    return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function truncateLabel(text, maxWidth, charWidth = 6.1) {
    const maxChars = Math.floor(maxWidth / charWidth);
    if (maxChars <= 2) return "";
    if (text.length <= maxChars) return text;
    return text.slice(0, maxChars - 1) + "\u2026";
}

export function shortAreaName(name) {
    return name
        .replace(/^expressions\//, "expr/")
        .replace(/^statements\//, "stmt/")
        .replace(/^module-code\//, "mod/")
        .replace(/^literals\//, "lit/")
        .replace(/^block-scope\//, "blk/")
        .replace(/^destructuring\//, "dstr/")
        .replace(/^computed-property-names\//, "cpn/");
}

export function renderCellGrid(x, y, w, h, passed, semantic, parse) {
    const total = passed + semantic + parse;
    if (total <= 0 || w < 3 || h < 3) return "";

    if (w < 18 || h < 14) {
        const pw = (passed / total) * w;
        const sw = (semantic / total) * w;
        const parts = [`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="1" class="cell-parse"/>`];
        if (pw > 0.2) parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pw.toFixed(1)}" height="${h.toFixed(1)}" rx="1" class="cell-pass"/>`);
        if (sw > 0.2) parts.push(`<rect x="${(x + pw).toFixed(1)}" y="${y.toFixed(1)}" width="${sw.toFixed(1)}" height="${h.toFixed(1)}" class="cell-sem"/>`);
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

export function renderStackedBar(x, y, w, h, passed, semantic, parse, rx = 2) {
    const total = passed + semantic + parse;
    const parts = [`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="bar-track"/>`];
    if (total <= 0) return parts.join("");

    const pw = (passed / total) * w;
    const sw = (semantic / total) * w;
    const rw = (parse / total) * w;

    if (rw > 0.3) parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="cell-parse"/>`);
    if (pw > 0.3) parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${pw.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="cell-pass"/>`);
    if (sw > 0.3) parts.push(`<rect x="${(x + pw).toFixed(1)}" y="${y.toFixed(1)}" width="${sw.toFixed(1)}" height="${h.toFixed(1)}" class="cell-sem"/>`);
    return parts.join("");
}
