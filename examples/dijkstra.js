const INF = 1000000000;

function addEdge(graph, size, u, v, w) {
    graph[u * size + v] = w;
    graph[v * size + u] = w;
}

function dijkstra(graph, size, start) {
    const dist = new Array(size).fill(INF);
    const visited = new Array(size).fill(false);
    dist[start] = 0;

    for (let step = 0; step < size; step++) {
        let u = -1;
        let best = INF;
        for (let i = 0; i < size; i++) {
            if (!visited[i] && dist[i] < best) {
                best = dist[i];
                u = i;
            }
        }
        if (u === -1) break;
        visited[u] = true;

        for (let v = 0; v < size; v++) {
            const w = graph[u * size + v];
            if (!visited[v] && w > 0 && dist[u] + w < dist[v]) {
                dist[v] = dist[u] + w;
            }
        }
    }

    return dist;
}

const n = 6;
const graph = new Array(n * n).fill(0);
addEdge(graph, n, 0, 1, 4);
addEdge(graph, n, 0, 2, 2);
addEdge(graph, n, 1, 2, 1);
addEdge(graph, n, 1, 3, 5);
addEdge(graph, n, 2, 3, 8);
addEdge(graph, n, 2, 4, 10);
addEdge(graph, n, 3, 4, 2);
addEdge(graph, n, 3, 5, 6);
addEdge(graph, n, 4, 5, 3);

const dist = dijkstra(graph, n, 0);
console.log("Shortest paths from node 0:");
for (let i = 0; i < dist.length; i++) {
    console.log(`  0 -> ${i}: ${dist[i]}`);
}
