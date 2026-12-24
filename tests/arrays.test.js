import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SemanticError } from "../src/analyzer.js";
import { analyzeSource, compareWithNode, hasToolchain } from "./helpers.js";

describe("arrays", () => {
    test("rejects heterogeneous array mutations and invalid tuple indexing", () => {
        assert.throws(
            () => analyzeSource('let a = [1, 2]; a.push("two");'),
            SemanticError,
        );
        assert.throws(
            () =>
                analyzeSource(
                    'const t = [1, "two"]; let i = 0; const x = t[i];',
                ),
            SemanticError,
        );
        assert.throws(
            () => analyzeSource('const t = [1, "two"]; const x = t[2];'),
            SemanticError,
        );
        assert.throws(
            () => analyzeSource('const t = [1, "two"]; t[0] = "nope";'),
            SemanticError,
        );
    });

    test("heterogeneous tuples (indexing, destructuring, mutation, JSON, console.log)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const H264_LEVEL_LIMITS = [
                ["4.1", 8_192, 245_760],
                ["5.1", 36_864, 983_040],
            ];
            console.log(H264_LEVEL_LIMITS);
            console.log(JSON.stringify(H264_LEVEL_LIMITS));
            console.log(H264_LEVEL_LIMITS.length, H264_LEVEL_LIMITS[0].length, Array.isArray(H264_LEVEL_LIMITS[0]));
            console.log(H264_LEVEL_LIMITS[0][0], H264_LEVEL_LIMITS[0][1], H264_LEVEL_LIMITS[1][2]);

            for (const [level, maxFs, maxMbps] of H264_LEVEL_LIMITS) {
                console.log(level, maxFs, maxMbps);
            }

            const row = ["4.1", 8192, 245760];
            row[1] += 8;
            row[2]++;
            console.log(row[0], row[1], row[2], row);

            const [name, count, ok] = ["jsc", 42, true];
            console.log(name, count, ok);
        `);
    });

    test("literals, empty inference, indexing, push/pop/slice/reverse/join, and 2D matrices", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const nums = [10, 20, 30];
            console.log(nums, nums.length, nums[0], nums[2]);

            nums[1] = 25;
            nums[2] += 5;
            nums[0]++;
            console.log(nums);

            const dyn = [];
            dyn.push(1);
            dyn.push(2, 3, 4);
            console.log(dyn, dyn.pop(), dyn);

            console.log(dyn.includes(2), dyn.includes(99), dyn.indexOf(3), dyn.indexOf(99));
            console.log(dyn.slice(1), dyn.slice(0, 2), dyn.slice(-2));
            console.log(dyn.reverse());
            console.log(dyn.join(), dyn.join(" - "));

            const words = ["hello", "from", "jsc"];
            console.log(words, words.join(" "), words.includes("jsc"), words.indexOf("from"));

            const matrix = [[1, 2], [3, 4]];
            matrix[1][0] = 99;
            console.log(matrix, matrix[1][0]);
        `);
    });

    test("for...of, forEach, map, and filter with closures", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const items = [1, 2, 3, 4, 5, 6];
            let sum = 0;
            for (const n of items) {
                if (n === 2) continue;
                if (n === 6) break;
                sum += n;
            }
            console.log("for-of sum:", sum);

            const factor = 10;
            const doubled = items.map(x => x * factor);
            const evens = items.filter(x => x % 2 === 0);
            const labels = evens.map((x, idx) => \`#\${idx}=\${x}\`);

            console.log(doubled);
            console.log(evens);
            console.log(labels);

            let acc = 0;
            evens.forEach((v, i) => {
                acc += v + i;
                console.log("forEach", i, v);
            });
            console.log("acc:", acc);
        `);
    });

    test("shift, unshift, reduce, some, every, and sort", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const arr = [3, 4];
            console.log(arr.unshift(1, 2), arr);
            console.log(arr.shift(), arr);

            const total = arr.reduce((acc, n) => acc + n, 0);
            const indexed = arr.reduce((acc, n, i) => acc + n * (i + 1), 0);
            console.log(total, indexed);

            console.log(
                arr.some(x => x > 3),
                arr.some(x => x > 10),
                arr.every(x => x > 0),
                arr.every(x => x > 2)
            );

            const unsorted = [42, 7, 19, 1, 100, 7, -5, 3];
            unsorted.sort((a, b) => a - b);
            console.log(unsorted.join(", "));

            const people = [
                { name: "Charlie", age: 35 },
                { name: "Alice", age: 22 },
                { name: "Bob", age: 29 },
            ];
            people.sort((a, b) => a.age - b.age);
            console.log(people.map(p => p.name).join(", "));
        `);
    });

    test("destructuring (holes, rest) and spread", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            function makePair() {
                console.log("evaluated once");
                return [10, 20, 30, 40];
            }
            const [first, , third, ...rest] = makePair();
            console.log(first, third, rest);

            const a = [1, 2];
            const b = [4, 5];
            const merged = [0, ...a, 3, ...b, 6];
            console.log(merged.join(", "), merged.length);
        `);
    });

    test("new Array(n), fill(null), concat, Array.isArray, and Array.from", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const a = new Array(4).fill(0);
            a[1] = 10;
            console.log(a);

            const b = new Array(1, 2, 3);
            console.log(b, b.concat([4, 5]));
            console.log(Array.isArray(a), Array.isArray(42), Array.isArray("hi"));

            // 2D nullable matrix (QRCode pattern!)
            const grid = Array.from({ length: 3 }, () => new Array(3).fill(null));
            grid[0][0] = true;
            grid[1][2] = false;
            console.log(grid[0][0], grid[0][1], grid[1][2]);

            const nums = Array.from({ length: 5 }, (_, i) => i * 2);
            console.log(nums);
            const copy = Array.from(nums, x => x + 1);
            console.log(copy);

            // Sized new Array(n) with function parameter (deferred mode inference)
            function makeFilled(n, val) {
                return new Array(n).fill(val);
            }
            function wrapOne(x) {
                return new Array(x);
            }
            console.log(makeFilled(5, 7), makeFilled(3, 9));
            console.log(wrapOne("only"));
        `);
    });

    test("sparse array literals with holes", { skip: !hasToolchain }, () => {
        compareWithNode(`
            const onlyHole = [,];
            console.log("len:", onlyHole.length, "undef:", onlyHole[0] === undefined);

            const mixed = [1, , 3];
            console.log("mixed:", mixed.length, mixed[0], mixed[1] === undefined, mixed[2]);

            mixed[1] ??= 99;
            mixed[0] ??= 88;
            console.log("nullish assign:", mixed[0], mixed[1], mixed[2]);
        `);
    });
});
