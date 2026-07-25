import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const children = 100_000;
const events = 500_000;
const runs = 7;

const elapsed = async (fn: () => Promise<unknown>) => {
  const start = performance.now();
  await fn();
  return performance.now() - start;
};
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

await db.exec(`
  create table factories (id integer primary key, factory jsonb not null);
  create table factory_addresses (
    id bigint generated always as identity primary key, factory_id integer not null,
    chain_id bigint not null, block_number bigint not null, address text not null
  );
  create table events (
    id bigint primary key, chain_id bigint not null, block_number bigint not null,
    address text not null, topic0 text not null
  );
  insert into factories values (1, '{"identity":"target"}'), (2, '{"identity":"other"}');
  insert into factory_addresses (factory_id, chain_id, block_number, address)
  select 1, 1, (n % 9000) + 1, 'child-' || n from generate_series(1, ${children}) n;
  insert into events
  select n, 1, (n % 10000) + 1,
    case when n % 100 = 0 then 'child-' || ((n % ${children}) + 1) else 'unrelated-' || n end,
    case when n % 10 = 0 then 'target-topic' else 'other-topic' end
  from generate_series(1, ${events}) n;
  create index events_order on events (chain_id, block_number, id);
  create index factory_membership on factory_addresses (factory_id, chain_id, address, block_number);
  analyze;
`);

const broadTimes: number[] = [];
const existsTimes: number[] = [];
const membership = new Map<string, number>();
for (const row of (
  await db.query<{ address: string; block_number: bigint }>(
    "select address, block_number from factory_addresses where factory_id = 1",
  )
).rows) membership.set(row.address, Number(row.block_number));

for (let run = 0; run < runs + 1; run++) {
  const queryMs = await elapsed(() => db.query(`
    select e.address, e.block_number from events e
    where e.chain_id = 1 and e.topic0 = 'target-topic' and exists (
      select 1 from factory_addresses fa join factories f on f.id = fa.factory_id
      where f.factory = '{"identity":"target"}'::jsonb
        and fa.chain_id = e.chain_id and fa.address = e.address
        and fa.block_number <= e.block_number
    ) order by e.block_number, e.id limit 100000
  `));
  if (run > 0) {
    existsTimes.push(queryMs);
  }
}

// PGlite does not expose query duration, so measure broad SQL + JS together.
broadTimes.length = 0;
for (let run = 0; run < runs; run++)
  broadTimes.push(
    await elapsed(async () => {
      const result = await db.query<{ address: string; block_number: bigint }>(`
        select address, block_number from events where chain_id = 1 and topic0 = 'target-topic'
        order by block_number, id limit 100000
      `);
      result.rows.filter((event) => {
        const discovered = membership.get(event.address);
        return discovered !== undefined && discovered <= Number(event.block_number);
      });
    }),
  );

const insertWithoutIndex = await elapsed(() =>
  db.exec(`create table write_no_index as select * from factory_addresses where false;
    insert into write_no_index select * from factory_addresses;`),
);
await db.exec(`create table write_with_index as select * from factory_addresses where false;
  create index write_composite on write_with_index (factory_id, chain_id, address, block_number);`);
const insertWithIndex = await elapsed(() =>
  db.exec("insert into write_with_index select * from factory_addresses"),
);

console.table({
  broad_sql_plus_js_ms: median(broadTimes).toFixed(2),
  exists_composite_index_ms: median(existsTimes).toFixed(2),
  speedup: `${(median(broadTimes) / median(existsTimes)).toFixed(2)}x`,
  insert_100k_without_index_ms: insertWithoutIndex.toFixed(2),
  insert_100k_with_index_ms: insertWithIndex.toFixed(2),
  insert_overhead: `${((insertWithIndex / insertWithoutIndex - 1) * 100).toFixed(1)}%`,
});
await db.close();
