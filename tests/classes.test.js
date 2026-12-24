import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SemanticError } from "../src/analyzer.js";
import { analyzeSource, compareWithNode, hasToolchain } from "./helpers.js";

describe("classes", () => {
    test("rejects using 'this' outside a class", () => {
        assert.throws(() => analyzeSource("console.log(this);"), SemanticError);
    });

    test("rejects accessing a non-existent field on an instance", () => {
        assert.throws(
            () =>
                analyzeSource(`
                class Box { constructor(v) { this.v = v; } }
                const b = new Box(1);
                console.log(b.missing);
            `),
            SemanticError,
        );
    });

    test("inheritance, super(), super.method(), defaults, and arrows capturing 'this'", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Animal {
                constructor(name, energy = 10) {
                    this.name = name;
                    this.energy = energy;
                }
                speak() {
                    return \`\${this.name} makes a sound\`;
                }
                eat(amount) {
                    this.energy += amount;
                    return this.energy;
                }
            }

            class Dog extends Animal {
                constructor(name, breed) {
                    super(name, 20);
                    this.breed = breed;
                }
                speak() {
                    return \`\${super.speak()} (Woof! \${this.breed})\`;
                }
                makeGreeter() {
                    return (prefix) => \`\${prefix} \${this.name} the \${this.breed}\`;
                }
            }

            const a = new Animal("Cat");
            console.log(a.speak(), a.eat(5));
            console.log(a);

            const d = new Dog("Rex", "Husky");
            console.log(d.speak());
            console.log(d.eat(7));
            console.log(d);

            const greet = d.makeGreeter();
            console.log(greet("Good boy,"));

            function getEnergy(entity) {
                return entity.energy;
            }
            console.log(new Dog("Max", "Beagle").speak());
            console.log(getEnergy(d));
        `);
    });

    test("rejects accessing a #private field outside its class", () => {
        assert.throws(
            () =>
                analyzeSource(`
                class Vault {
                    #pin = 1234;
                }
                const v = new Vault();
                console.log(v.#pin);
            `),
            SemanticError,
        );
    });

    test("static fields/methods, instance fields, #private members, and get/set", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Counter {
                static totalCreated = 0;
                static #secretOffset = 100;
                count = 0;
                #label;

                constructor(label, start = 0) {
                    this.#label = label;
                    this.count = start;
                    Counter.totalCreated += 1;
                }

                static nextId() {
                    return Counter.#secretOffset + Counter.totalCreated;
                }

                #format(val) {
                    return \`\${this.#label}=\${val}\`;
                }

                get value() {
                    return this.count;
                }

                set value(v) {
                    this.count = v < 0 ? 0 : v;
                }

                inc() {
                    this.count++;
                    return this.#format(this.count);
                }
            }

            const c1 = new Counter("A", 5);
            const c2 = new Counter("B");
            console.log(c1.inc(), c2.inc());
            console.log(c1.value, Counter.totalCreated, Counter.nextId());
            c1.value = -10;
            console.log(c1.value);
            c1.value = 42;
            console.log(c1.value);
        `);
    });

    test("instanceof on classes, inheritance, polymorphism, nullables, and built-ins", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Animal {
                constructor(name) { this.name = name; }
            }
            class Dog extends Animal {
                constructor(name) { super(name); }
            }
            class Puppy extends Dog {
                constructor(name) { super(name); }
            }
            class Cat extends Animal {
                constructor(name) { super(name); }
            }

            function describe(a) {
                return [
                    a instanceof Animal,
                    a instanceof Dog,
                    a instanceof Puppy,
                    a instanceof Cat,
                ];
            }

            console.log("animal:", describe(new Animal("A")));
            console.log("dog:", describe(new Dog("D")));
            console.log("puppy:", describe(new Puppy("P")));
            console.log("cat:", describe(new Cat("C")));

            let maybeDog = null;
            console.log("null:", maybeDog instanceof Dog, null instanceof Dog, undefined instanceof Animal);
            maybeDog = new Dog("Rex");
            console.log("set:", maybeDog instanceof Dog, maybeDog instanceof Animal, maybeDog instanceof Cat);

            const m = new Map();
            m.set("k", 1);
            const s = new Set();
            s.add(1);
            console.log("builtins:", [1, 2] instanceof Array, m instanceof Map, s instanceof Set, Promise.resolve(1) instanceof Promise);
            console.log("prims:", 42 instanceof Array, "hi" instanceof Dog);

            try {
                throw new RangeError("bad index");
            } catch (e) {
                console.log("err:", e instanceof Error, e instanceof RangeError, e instanceof TypeError);
            }
        `);
    });

    test("class expressions (anonymous, named, extends, static, inline new)", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            const Point = class {
                constructor(x, y) {
                    this.x = x;
                    this.y = y;
                }
                sum() {
                    return this.x + this.y;
                }
            };

            const Animal = class NamedAnimal {
                static count = 0;
                constructor(name) {
                    this.name = name;
                    Animal.count += 1;
                }
                speak() {
                    return this.name;
                }
            };

            const Dog = class extends Animal {
                constructor(name, breed) {
                    super(name);
                    this.breed = breed;
                }
                speak() {
                    return \`\${super.speak()}(\${this.breed})\`;
                }
            };

            const p = new Point(10, 32);
            const d = new Dog("Rex", "Husky");
            const inlineVal = new (class {
                constructor(v) { this.v = v; }
                dbl() { return this.v * 2; }
            })(21).dbl();

            console.log(typeof Point, p.sum(), d.speak(), Animal.count, inlineVal);
            console.log(d instanceof Dog, d instanceof Animal, p instanceof Point);
        `);
    });

    test("static blocks, static get/set, static this, and string/keyword/computed member names", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Config {
                static base = 10;
                static doubled = 0;
                static {
                    this.doubled = this.base * 2;
                }
                static get total() {
                    return this.base + this.doubled;
                }
                static set total(v) {
                    this.base = v;
                }
                static read() {
                    return this.total;
                }
                ["answer"] = 42;
                "greet"(who) {
                    return \`hi \${who}\`;
                }
                default() {
                    return "kw-ok";
                }
                get ["doubleAnswer"]() {
                    return this.answer * 2;
                }
            }

            console.log(Config.doubled, Config.total, Config.read());
            Config.total = 50;
            console.log(Config.base, Config.total);

            const cfg = new Config();
            console.log(cfg.answer, cfg.doubleAnswer, cfg.greet("jsc"), cfg.default());
        `);
    });

    test("duplicate getters, static/instance methods as values, and nested classes", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Dup {
                get val() { return "first"; }
                get ["val"]() { return "second"; }
            }
            console.log(new Dup().val);

            class FnHost {
                static #secret(x) { return x * 3; }
                static get helper() { return this.#secret; }
                #inc(n) { return n + 1; }
                get incFn() { return this.#inc; }
            }
            console.log(FnHost.helper(7), new FnHost().incFn(9));

            function makeVal(n) {
                class Inner {
                    constructor(v) { this.v = v; }
                    dbl() { return this.v * 2; }
                }
                return new Inner(n).dbl();
            }
            console.log(makeVal(21));
        `);
    });

    test("private field nullish assignment and contextual await class names", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Holder {
                #val = null;
                fill() {
                    return this.#val ??= 42;
                }
                read() {
                    return this.#val;
                }
            }
            const h = new Holder();
            console.log("filled:", h.fill(), h.read());

            const AwaitCls = class await {
                constructor(n) { this.n = n; }
            };
            console.log("cls:", new AwaitCls(7).n);

            class ComputedCtor {
                constructor(v) { this.v = v; }
                ["constructor"]() { return this.v * 10; }
            }
            console.log("computed ctor:", new ComputedCtor(3).constructor());
        `);
    });

    test("polymorphic vtable dispatch across inheritance, arrays, ternaries, getters/setters, and bound methods", {
        skip: !hasToolchain,
    }, () => {
        compareWithNode(`
            class Animal {
                constructor(name) {
                    this.name = name;
                    this._energy = 10;
                }
                speak() {
                    return this.name + ":sound";
                }
                greet(prefix) {
                    return prefix + " " + this.speak();
                }
                get kind() {
                    return "animal";
                }
                set energy(v) {
                    this._energy = v;
                }
                get energy() {
                    return this._energy;
                }
            }

            class Dog extends Animal {
                constructor(name, breed) {
                    super(name);
                    this.breed = breed;
                }
                speak() {
                    return this.name + ":woof(" + this.breed + ")";
                }
                get kind() {
                    return "dog";
                }
                set energy(v) {
                    this._energy = v * 2;
                }
                get energy() {
                    return this._energy;
                }
            }

            class Puppy extends Dog {
                constructor(name, breed) {
                    super(name, breed);
                }
                speak() {
                    return super.speak() + "!";
                }
            }

            class Cat extends Animal {
                constructor(name) {
                    super(name);
                }
                speak() {
                    return this.name + ":meow";
                }
                get kind() {
                    return "cat";
                }
            }

            const animals = [
                new Animal("A"),
                new Dog("Rex", "Husky"),
                new Puppy("Pip", "Corgi"),
                new Cat("Mimi"),
            ];
            console.log("map:", animals.map((a) => a.speak()).join(" | "));
            console.log("greet:", animals.map((a) => a.greet("hi")).join(" | "));
            console.log("kinds:", animals.map((a) => a.kind).join(","));

            for (const a of animals) {
                a.energy = 5;
            }
            console.log("energies:", animals.map((a) => a.energy).join(","));

            // Subclass-first & sibling-only arrays infer common base class
            const subFirst = [new Dog("D1", "Lab"), new Animal("A1")];
            console.log("subFirst:", subFirst.map((a) => a.speak()).join(","));
            const siblings = [new Dog("D2", "Pug"), new Cat("C2")];
            console.log("siblings:", siblings.map((a) => a.speak()).join(","));

            // Ternary common ancestor + instanceof via vtable
            const pick = (flag) => (flag ? new Dog("T1", "Boxer") : new Cat("T2"));
            const p1 = pick(true);
            const p2 = pick(false);
            console.log("tern:", p1.speak(), p2.speak());
            console.log("iof:", p1 instanceof Dog, p1 instanceof Animal, p1 instanceof Cat, p2 instanceof Cat, p2 instanceof Animal);
        `);
    });
});
