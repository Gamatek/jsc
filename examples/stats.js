function roundTo(value, decimals = 2) {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}

function summarize(values) {
    const sorted = values.slice().sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((acc, v) => acc + v, 0);
    const mean = sum / n;

    const mid = Math.floor(n / 2);
    const median =
        n % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];

    const variance = sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);

    return {
        count: n,
        min: sorted[0],
        max: sorted[n - 1],
        mean: roundTo(mean),
        median: roundTo(median),
        stdDev: roundTo(stdDev),
    };
}

const dataset = [12, 45, 7, 23, 56, 89, 34, 19, 45, 67];
const report = summarize(dataset);

console.log("Dataset:", dataset.join(", "));
console.log("Summary:", JSON.stringify(report));
