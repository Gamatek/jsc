function delay(value, ms) {
    return new Promise((resolve) => {
        setTimeout(() => resolve(value), ms);
    });
}

async function fetchScore(user, ms) {
    const points = await delay(user.length * 10, ms);
    if (points === 0) {
        throw new Error("Empty username");
    }
    return points;
}

async function main() {
    console.log("Starting...");

    const names = ["Ada", "Grace", "Linus"];
    let total = 0;

    for (const name of names) {
        const score = await fetchScore(name, 10);
        console.log(`${name}: ${score}`);
        total += score;
    }

    try {
        await fetchScore("", 5);
    } catch (err) {
        console.log("Recovered from error:", err.message);
    } finally {
        console.log(`Total score: ${total}`);
    }
}

main();
