import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareWithNode, compileAndRun, hasToolchain } from "./helpers.js";

describe("RegExp", () => {
    test("literals, constructor, flags, properties, test, exec, and String integration", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const re = /foo(\\d+)/gi;
            console.log("meta:", re.source, re.flags, re.global, re.ignoreCase, re.multiline, re.sticky);
            console.log("typeof:", typeof re, typeof RegExp, re instanceof RegExp);
            console.log("str:", String(re));

            console.log("exec1:", JSON.stringify(re.exec("xx Foo12 yy FOO345")), "li:", re.lastIndex);
            console.log("exec2:", JSON.stringify(re.exec("xx Foo12 yy FOO345")), "li:", re.lastIndex);
            console.log("exec3:", re.exec("xx Foo12 yy FOO345") === null, "li:", re.lastIndex);

            re.lastIndex = 0;
            console.log("test:", /abc/i.test("xAByz"), /abc/i.test("xABcyz"));

            const dyn = new RegExp("(\\\\w+)=(\\\\d+)", "g");
            console.log("dyn:", dyn.test("a=1 b=2"), dyn.lastIndex);
            console.log("call:", RegExp("^hi$", "i").test("HI"));

            console.log("search:", "hello 123 world".search(/\\d+/), "nope".search(/\\d+/));
            console.log("match g:", "a1 b22 c333".match(/\\d+/g));
            console.log("match 1:", JSON.stringify("id=42".match(/id=(\\d+)/)));
            console.log("match none:", "abc".match(/\\d+/) === null);

            console.log("replace:", "a1 b2 c3".replace(/\\d+/, "#"));
            console.log("replace g:", "a1 b2 c3".replace(/(\\d+)/g, "[$1]"));
            console.log("replaceAll:", "foo bar foo".replaceAll(/foo/g, "baz"));
            console.log("replace $&:", "cat".replace(/a/, "($&)"));

            console.log("split:", "a, b;  c".split(/[,;]\\s*/));
            console.log("classes:", /[a-z0-9_]+/.test("ok_9"), /[^0-9]+/.test("12345"));
            console.log("quant:", /a{2,4}/.test("a"), /a{2,4}/.test("aaa"), JSON.stringify(/a+?/.exec("aaaa")));
            console.log("lookahead:", /foo(?=bar)/.test("foobar"), /foo(?=bar)/.test("foobaz"), /foo(?!bar)/.test("foobaz"));
            console.log("bound:", /\\bcat\\b/.test("concat"), /\\bcat\\b/.test("a cat!"));
            console.log("multiline:", /^b/m.test("a\\nb"), /^b/.test("a\\nb"));
            console.log("dotAll:", /a.b/s.test("a\\nb"), /a.b/.test("a\\nb"));
            console.log("backref:", /(\\w+)-\\1/.test("ha-ha"), /(\\w+)-\\1/.test("ha-ho"));
            console.log("alt:", /^(yes|no)$/.test("no"), /^(yes|no)$/.test("maybe"));
            console.log("sticky:", /^x/.test("x"), /b/y.test("ab"));
        `);
    });

    test("handles invalid regex flags and syntax", {
        skip: !hasToolchain,
    }, () => {
        assert.throws(() => compileAndRun("const r = /abc/gg;"));
        assert.throws(() => compileAndRun("const r = /abc/z;"));
        const res = compileAndRun('const r = new RegExp("[unclosed");');
        assert.notEqual(res.status, 0);
        assert.match(res.stderr, /SyntaxError|regular expression/);
    });

    test("handles long quantified matches without stack overflow", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const longA = "a".repeat(10000);
            console.log("long:", /a+/.test(longA), /^a+$/.test(longA), /a+b/.test(longA));
        `);
    });
});
