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

function makeBarClipId(prefix, x, y, w, h) {
    return `${prefix}_${Math.round(x * 10)}_${Math.round(y * 10)}_${Math.round(w * 10)}_${Math.round(h * 10)}`;
}

function renderClippedSegments(clipId, x, y, w, h, rx, segments) {
    const total = segments.reduce((sum, s) => sum + s.value, 0);
    if (total <= 0) return "";

    const parts = [
        `<clipPath id="${clipId}"><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}"/></clipPath>`,
        `<g clip-path="url(#${clipId})">`,
    ];

    let acc = 0;
    const active = segments.filter((s) => s.value > 0);
    for (let i = 0; i < active.length; i++) {
        const seg = active[i];
        const segX = x + (acc / total) * w;
        acc += seg.value;
        const segEnd = i === active.length - 1 ? x + w : x + (acc / total) * w;
        const segW = segEnd - segX;
        if (segW > 0) {
            parts.push(
                `<rect x="${segX.toFixed(2)}" y="${y.toFixed(1)}" width="${(segW + (i < active.length - 1 ? 0.3 : 0)).toFixed(2)}" height="${h.toFixed(1)}" class="${seg.cls}"/>`,
            );
        }
    }
    parts.push("</g>");
    return parts.join("");
}

export function renderCellGrid(
    x,
    y,
    w,
    h,
    passed,
    semantic,
    parse,
    oos = 0,
    impossible = 0,
) {
    const total = passed + semantic + parse + oos + impossible;
    if (total <= 0 || w < 3 || h < 3) return "";

    if (w < 18 || h < 14) {
        const clipId = makeBarClipId("tc", x, y, w, h);
        return renderClippedSegments(clipId, x, y, w, h, 1, [
            { cls: "cell-pass", value: passed },
            { cls: "cell-sem", value: semantic },
            { cls: "cell-parse", value: parse },
            { cls: "cell-oos", value: oos },
            { cls: "cell-imp", value: impossible },
        ]);
    }

    const maxCells = Math.min(
        total,
        169,
        Math.max(1, Math.floor((w * h) / 60)),
    );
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

    const passCount =
        passed > 0 ? Math.max(1, Math.round((passed / total) * slots)) : 0;
    const semCount =
        semantic > 0
            ? Math.min(
                  slots - passCount,
                  Math.max(1, Math.round((semantic / total) * slots)),
              )
            : 0;
    const parseCount =
        parse > 0
            ? Math.min(
                  slots - passCount - semCount,
                  Math.max(1, Math.round((parse / total) * slots)),
              )
            : 0;
    const oosCount =
        oos > 0
            ? Math.min(
                  slots - passCount - semCount - parseCount,
                  Math.max(1, Math.round((oos / total) * slots)),
              )
            : 0;

    const out = [];
    for (let i = 0; i < slots; i++) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        const cx = x + col * cellW + gap / 2;
        const cy = y + row * cellH + gap / 2;
        const cw = Math.max(0.8, cellW - gap);
        const ch = Math.max(0.8, cellH - gap);
        const cls =
            i < passCount
                ? "cell-pass"
                : i < passCount + semCount
                  ? "cell-sem"
                  : i < passCount + semCount + parseCount
                    ? "cell-parse"
                    : i < passCount + semCount + parseCount + oosCount
                      ? "cell-oos"
                      : "cell-imp";
        out.push(
            `<rect x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" width="${cw.toFixed(1)}" height="${ch.toFixed(1)}" rx="1" class="${cls}"/>`,
        );
    }
    return out.join("");
}

export function renderStackedBar(
    x,
    y,
    w,
    h,
    passed,
    semantic,
    parse,
    oos = 0,
    impossible = 0,
    rx = 2,
) {
    const total = passed + semantic + parse + oos + impossible;
    const track = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="${rx}" class="bar-track"/>`;
    if (total <= 0) return track;

    const clipId = makeBarClipId("bc", x, y, w, h);
    return (
        track +
        renderClippedSegments(clipId, x, y, w, h, rx, [
            { cls: "cell-pass", value: passed },
            { cls: "cell-sem", value: semantic },
            { cls: "cell-parse", value: parse },
            { cls: "cell-oos", value: oos },
            { cls: "cell-imp", value: impossible },
        ])
    );
}
