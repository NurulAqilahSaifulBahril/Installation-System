// The order of the Delivery Schedule's tables, shared by the Scheduling system and Inventory
// Management.

// Tables of one day that carry the same customer (a load split over two lorries) are shown next to
// each other. The group sits where its last table was, so the other tables move up past it and the
// group keeps its own order.
export function keepSharedCustomersTogether<T>(
  tables: T[],
  dateOf: (table: T) => string,
  jobIdsOf: (table: T) => string[],
): T[] {
  const parent = tables.map((_, index) => index);
  const root = (index: number): number => (parent[index] === index ? index : root(parent[index]));
  const firstWith = new Map<string, number>();
  tables.forEach((table, index) => {
    for (const jobId of jobIdsOf(table)) {
      const key = `${dateOf(table)}|${jobId}`;
      const other = firstWith.get(key);
      if (other === undefined) firstWith.set(key, index);
      else parent[root(index)] = root(other);
    }
  });
  const groups = new Map<number, T[]>();
  const lastAt = new Map<number, number>();
  tables.forEach((table, index) => {
    const group = root(index);
    groups.set(group, [...(groups.get(group) ?? []), table]);
    lastAt.set(group, index);
  });
  return tables.flatMap((_, index) => {
    const group = root(index);
    return lastAt.get(group) === index ? groups.get(group)! : [];
  });
}

// The table ↑ (step -1) or ↓ (step 1) moves a customer to: the next one that does not already
// carry them, so a split customer's neighbouring table is stepped over. Undefined at the end.
export function tableBeside<T>(
  tables: T[],
  from: number,
  step: -1 | 1,
  holdsCustomer: (table: T) => boolean,
): T | undefined {
  if (from < 0) return undefined;
  let index = from + step;
  while (tables[index] && holdsCustomer(tables[index])) index += step;
  return tables[index];
}
