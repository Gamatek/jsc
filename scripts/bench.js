import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compileFile, detectToolchain } from "../src/compiler.js";

const BENCHMARKS = [
    {
        name: "fib(38)",
        code: `
            function fib(n) {
                if (n <= 1) return n;
                return fib(n - 1) + fib(n - 2);
            }
            console.log(fib(38));
        `,
    },
    {
        name: "dijkstra(600)",
        code: `
            const INF = 1000000000;
            const n = 600;
            const graph = new Array(n * n).fill(0);
            let seed = 12345;
            for (let i = 0; i < n; i++) {
                for (let j = i + 1; j < n; j++) {
                    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
                    if ((seed % 5) === 0) {
                        const w = (seed % 99) + 1;
                        graph[i * n + j] = w;
                        graph[j * n + i] = w;
                    }
                }
            }
            const dist = new Array(n).fill(INF);
            const visited = new Array(n).fill(false);
            dist[0] = 0;
            for (let step = 0; step < n; step++) {
                let u = -1;
                let best = INF;
                for (let i = 0; i < n; i++) {
                    if (!visited[i] && dist[i] < best) {
                        best = dist[i];
                        u = i;
                    }
                }
                if (u === -1) break;
                visited[u] = true;
                for (let v = 0; v < n; v++) {
                    const w = graph[u * n + v];
                    if (!visited[v] && w > 0 && dist[u] + w < dist[v]) {
                        dist[v] = dist[u] + w;
                    }
                }
            }
            let sum = 0;
            for (let i = 0; i < n; i++) {
                if (dist[i] < INF) sum += dist[i];
            }
            console.log(sum);
        `,
    },
    {
        name: "bitwise(30M)",
        code: `
            let h = 216613626;
            for (let i = 0; i < 30000000; i++) {
                h = ((h ^ i) * 16777619) | 0;
                h = (h ^ (h >>> 13)) | 0;
            }
            console.log(h);
        `,
    },
    {
        name: "hof(1M map/filter/reduce)",
        code: `
            const n = 1000000;
            const arr = new Array(n).fill(0);
            for (let i = 0; i < n; i++) arr[i] = i;
            const total = arr
                .map(x => x * 3 + 1)
                .filter(x => (x & 1) === 0)
                .reduce((acc, v) => acc + v, 0);
            console.log(total);
        `,
    },
    {
        name: "sort(100k)",
        code: `
            const n = 100000;
            const arr = new Array(n).fill(0);
            let s = 42;
            for (let i = 0; i < n; i++) {
                s = (s * 1664525 + 1013904223) & 0x7fffffff;
                arr[i] = s;
            }
            arr.sort((a, b) => a - b);
            console.log(arr[0], arr[n - 1]);
        `,
    },
    {
        name: "alloc+join(100k)",
        code: `
            const items = [];
            for (let i = 0; i < 100000; i++) {
                const o = { a: i, b: i * 2 };
                items.push(o.a + o.b);
            }
            const joined = items.join(",");
            console.log(joined.length);
        `,
    },
];

function timeRun(cmd, args, runs = 3) {
    let best = Infinity;
    let output = "";
    for (let i = 0; i < runs; i++) {
        const t0 = performance.now();
        const res = spawnSync(cmd, args, { encoding: "utf8" });
        const dt = performance.now() - t0;
        if (res.status !== 0) {
            throw new Error(`Command failed (${cmd}): ${res.stderr}`);
        }
        output = res.stdout.trim();
        if (dt < best) best = dt;
    }
    return { ms: best, output };
}

if (!detectToolchain()) {
    console.error("No toolchain (zig/clang) found.");
    process.exit(1);
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "jsc-bench-"));
console.log(
    `${"Benchmark".padEnd(28)} ${"jsc (-O3)".padStart(12)} ${"Node.js".padStart(12)} ${"Speedup".padStart(10)}`,
);
console.log("-".repeat(66));

try {
    for (const b of BENCHMARKS) {
        const jsFile = path.join(
            tempDir,
            `${b.name.replace(/[^a-z0-9]/gi, "_")}.js`,
        );
        const outFile = path.join(
            tempDir,
            `${b.name.replace(/[^a-z0-9]/gi, "_")}_bin`,
        );
        fs.writeFileSync(jsFile, b.code, "utf8");

        const compiled = compileFile({
            inputPath: jsFile,
            outputPath: outFile,
            optLevel: "O3",
            strip: true,
            nativeCpu: true,
            fastInt: true,
            noCache: true,
        });
        const jscRes = timeRun(compiled.outputPath, []);
        const nodeRes = timeRun(process.execPath, [jsFile]);

        if (jscRes.output !== nodeRes.output) {
            throw new Error(
                `Output mismatch on ${b.name}: jsc=${jscRes.output} vs node=${nodeRes.output}`,
            );
        }

        const ratio = nodeRes.ms / jscRes.ms;
        console.log(
            `${b.name.padEnd(28)} ${(jscRes.ms.toFixed(1) + " ms").padStart(12)} ${(nodeRes.ms.toFixed(1) + " ms").padStart(12)} ${(ratio.toFixed(2) + "x").padStart(10)}`,
        );
    }
} finally {
    try {
        fs.rmSync(tempDir, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 50,
        });
    } catch {
        // ignore
    }
}
