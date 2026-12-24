export function worstRatio(row, side) {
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

export function squarify(items, x, y, w, h) {
    const valid = items
        .filter((it) => it.value > 0)
        .sort((a, b) => b.value - a.value);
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
            if (
                worstRatio(candidate, shortSide) <= worstRatio(row, shortSide)
            ) {
                row.push(nodes[idx++]);
            } else {
                break;
            }
        }
        layoutRow(row);
    }

    return rects;
}
