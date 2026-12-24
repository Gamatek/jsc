const sample =
    "jsc compiles js to native code and jsc uses llvm ir and jsc is fast fast";

const counts = new Map();
const uniqueWords = [];

for (const raw of sample.toLowerCase().split(" ")) {
    const word = raw.trim();
    if (word.length === 0) continue;

    if (!counts.has(word)) {
        uniqueWords.push(word);
        counts.set(word, 1);
    } else {
        counts.set(word, counts.get(word) + 1);
    }
}

const ranked = uniqueWords.map((w) => ({ word: w, count: counts.get(w) }));
ranked.sort((a, b) => b.count - a.count);

console.log(`Unique words: ${counts.size}`);
for (const entry of ranked.slice(0, 4)) {
    const { word, count } = entry;
    console.log(`${word}: ${count}`);
}
