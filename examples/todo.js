class Task {
    static nextId = 1;
    #done = false;

    constructor(title) {
        this.id = Task.nextId;
        Task.nextId += 1;
        this.title = title;
    }

    get done() {
        return this.#done;
    }

    set done(value) {
        this.#done = value;
    }

    toggle() {
        this.#done = !this.#done;
    }

    format() {
        const mark = this.#done ? "x" : " ";
        return `[${mark}] #${this.id} ${this.title}`;
    }
}

class TodoList {
    #tasks = [];

    add(title) {
        const task = new Task(title);
        this.#tasks.push(task);
        return task.id;
    }

    complete(id) {
        for (const task of this.#tasks) {
            if (task.id === id) {
                task.done = true;
                return true;
            }
        }
        return false;
    }

    pendingCount() {
        return this.#tasks.filter((t) => !t.done).length;
    }

    print() {
        for (const task of this.#tasks) {
            console.log(task.format());
        }
        console.log(`Pending: ${this.pendingCount()} / ${this.#tasks.length}`);
    }
}

const list = new TodoList();
const id1 = list.add("Build lexer & parser");
list.add("Add type inference");
list.add("Emit LLVM IR");
list.complete(id1);
list.print();
