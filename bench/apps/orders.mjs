// The data of the bench applications: the same for every framework, in memory, so that the
// bench measures the profiler and the framework, not a database.
export const orders = Array.from({ length: 20 }, (_, index) => ({
  id: index + 1,
  customer: `customer ${index + 1}`,
  items: Array.from({ length: 3 }, (_, item) => ({ name: `item ${item + 1}`, price: item * 3 })),
}));

export const orderById = (id) => orders.find((order) => order.id === Number(id)) ?? null;

export function ready(framework, port) {
  process.stderr.write(`Bench app (${framework}) on http://localhost:${port}\n`);
}
