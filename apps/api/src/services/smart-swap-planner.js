// Each edge is a consenting student moving from their current group to a desired
// group. A cycle rotates existing schedules, preserving every slot's occupancy.
// Iterative DFS avoids a call-stack limit on long chains.
export function planSmartSwaps(requests) {
  const remaining = new Map(requests.map(request => [String(request._id), request]));
  const cycles = [];
  while (remaining.size) {
    const graph = new Map();
    for (const request of remaining.values()) {
      const source = JSON.stringify([request.cohort, request.currentGroup]);
      if (!graph.has(source)) graph.set(source, []);
      for (const group of request.desiredGroups) {
        if (group !== request.currentGroup) graph.get(source).push({ request, target: JSON.stringify([request.cohort, group]) });
      }
    }
    const color = new Map(), parent = new Map();
    let cycle;
    for (const root of graph.keys()) {
      if (color.has(root)) continue;
      color.set(root, 1);
      const stack = [{ node: root, index: 0 }];
      while (stack.length && !cycle) {
        const frame = stack[stack.length - 1];
        const edges = graph.get(frame.node) || [];
        if (frame.index === edges.length) { color.set(frame.node, 2); stack.pop(); continue; }
        const edge = edges[frame.index++];
        if (color.get(edge.target) === 1) {
          cycle = [edge.request];
          let node = frame.node;
          while (node !== edge.target) {
            const previous = parent.get(node);
            cycle.push(previous.edge.request);
            node = previous.source;
          }
          cycle.reverse();
          break;
        }
        if (!color.has(edge.target)) {
          parent.set(edge.target, { source: frame.node, edge });
          color.set(edge.target, 1);
          stack.push({ node: edge.target, index: 0 });
        }
      }
      if (cycle) break;
    }
    if (!cycle) break;
    cycles.push(cycle);
    for (const request of cycle) remaining.delete(String(request._id));
  }
  return cycles;
}
