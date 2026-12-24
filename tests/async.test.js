import { describe, test } from "node:test";
import { compareWithNode, hasToolchain } from "./helpers.js";

describe("async, promises & event loop", () => {
    test("setTimeout, clearTimeout, and microtask-before-timer ordering", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            console.log("1: sync start");

            setTimeout(() => { console.log("5: timer 60ms"); }, 60);
            setTimeout(() => { console.log("4: timer 15ms"); }, 15);

            const cancelled = setTimeout(() => { console.log("NEVER"); }, 5);
            clearTimeout(cancelled);

            Promise.resolve("3: microtask").then(msg => {
                console.log(msg);
            });

            console.log("2: sync end");
        `);
    });

    test("Promise chaining, flattening, 2-arg then, timers, and catch recovery", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            Promise.resolve(10)
                .then(x => x * 2)
                .then(x => Promise.resolve(x + 22))
                .then(v => console.log("chained:", v));

            const delayed = new Promise((resolve, reject) => {
                setTimeout(() => { resolve("from timer"); }, 10);
            });
            delayed.then(msg => console.log("delayed:", msg));

            Promise.reject(new Error("initial fail"))
                .catch(e => {
                    console.log("caught1:", e.message);
                    return 99;
                })
                .then(v => console.log("recovered:", v));

            Promise.resolve(5)
                .then(x => {
                    if (x > 0) throw new Error("boom in then");
                    return x;
                })
                .catch(e => {
                    console.log("caught2:", e.message);
                    return -1;
                })
                .then(v => console.log("after throw:", v));

            Promise.reject(new Error("two-arg-err")).then(
                () => console.log("never"),
                e => console.log("handled in 2nd arg:", e.message)
            );

            Promise.resolve(7)
                .then(v => v * 6, () => -1)
                .then(res => console.log("2-arg fulfilled:", res));
        `);
    });

    test("async functions, async arrows, async class methods, await loops, and top-level await", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(
            `
            function delayValue(val, ms) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve(val), ms);
                });
            }

            async function compute(x) {
                const a = await delayValue(x * 2, 10);
                const b = await delayValue(a + 10, 10);
                return b;
            }

            const asyncDouble = async x => (await delayValue(x, 5)) * 2;

            async function mayFail(flag) {
                await delayValue(1, 5);
                if (flag) throw new Error("async failure!");
                return "all good";
            }

            class Api {
                constructor(prefix) { this.prefix = prefix; }
                async fetchItem(id) {
                    const v = await delayValue(id * 10, 5);
                    return \`\${this.prefix}:\${v}\`;
                }
            }

            const plain = await 42;
            console.log("plain:", plain);

            const r = await compute(15);
            console.log("compute:", r);

            const d = await asyncDouble(21);
            console.log("asyncDouble:", d);

            const collected = [];
            for (let i = 1; i <= 3; i++) {
                collected.push(await delayValue(i * 10, 5));
            }
            console.log("loop:", collected);

            const api = new Api("item");
            console.log("api:", await api.fetchItem(7));

            try {
                console.log("ok:", await mayFail(false));
                console.log("fail:", await mayFail(true));
            } catch (e) {
                console.log("caught await error:", e.message);
            } finally {
                console.log("async finally done");
            }

            const recovered = await mayFail(true).catch(e => \`recovered:\${e.message}\`);
            console.log(recovered);
        `,
            { esm: true },
        );
    });

    test("Promise.all preserves order, handles sync values, and propagates rejection", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(
            `
            function later(v, ms) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve(v), ms);
                });
            }

            const results = await Promise.all([later(1, 20), later(2, 5), later(3, 12)]);
            console.log("ordered:", results);

            const resolved = await Promise.all([Promise.resolve("a"), Promise.resolve("b")]);
            console.log("sync:", resolved);

            let rejectedMsg = "";
            try {
                await Promise.all([later(10, 15), Promise.reject(new Error("boom")), later(30, 5)]);
            } catch (e) {
                rejectedMsg = e.message;
            }
            console.log("rejected:", rejectedMsg);
        `,
            { esm: true },
        );
    });

    test("Promise.race settles with the first fulfilled or rejected promise", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(
            `
            function later(v, ms) {
                return new Promise((resolve) => {
                    setTimeout(() => resolve(v), ms);
                });
            }

            const winner = await Promise.race([later("slow", 40), later("fast", 5)]);
            console.log("winner:", winner);

            let err = "";
            try {
                await Promise.race([later("late", 40), Promise.reject(new Error("first-err"))]);
            } catch (e) {
                err = e.message;
            }
            console.log("race err:", err);
        `,
            { esm: true },
        );
    });
});
