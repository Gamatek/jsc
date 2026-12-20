function fibRecursive(n) {
    if (n <= 1) return n;
    return fibRecursive(n - 1) + fibRecursive(n - 2);
}

function fibIterative(n) {
    if (n <= 1) return n;
    let prev = 0;
    let curr = 1;
    for (let i = 2; i <= n; i++) {
        const next = prev + curr;
        prev = curr;
        curr = next;
    }
    return curr;
}

console.log("Fibonacci (0..15):");
for (let i = 0; i <= 15; i++) {
    console.log(`fib(${i}) = ${fibIterative(i)} (rec: ${fibRecursive(i)})`);
}
