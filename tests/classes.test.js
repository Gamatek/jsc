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
            () => analyzeSource(`
                class Box { constructor(v) { this.v = v; } }
                const b = new Box(1);
                console.log(b.missing);
            `),
            SemanticError
        );
    });

    test("inheritance, super(), super.method(), defaults, and arrows capturing 'this'", { skip: !hasToolchain }, () => {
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
            () => analyzeSource(`
                class Vault {
                    #pin = 1234;
                }
                const v = new Vault();
                console.log(v.#pin);
            `),
            SemanticError
        );
    });

    test("static fields/methods, instance fields, #private members, and get/set", { skip: !hasToolchain }, () => {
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

    test("instanceof on classes, inheritance, polymorphism, nullables, and built-ins", { skip: !hasToolchain }, () => {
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
});
