import { PGlite } from "@electric-sql/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, test } from "vitest";
import type { Factory, LogFilter, TraceFilter } from "@/internal/types.js";
import { logFilter, traceFilter, transferFilter } from "./index.js";

const factory = {
  id: "factory-id",
  sourceId: "source-id",
  type: "log",
  chainId: 1,
  address: "0x0000000000000000000000000000000000000001",
  eventSelector: `0x${"1".repeat(64)}`,
  childAddressLocation: "topic1",
  fromBlock: 10,
  toBlock: 100,
} as Factory;

test("factory event filters compile to relational membership predicates", () => {
  const dialect = new PgDialect({ casing: "snake_case" });
  const log = dialect.sqlToQuery(
    logFilter({ address: factory, topic0: `0x${"2".repeat(64)}` } as LogFilter),
  );
  const trace = dialect.sqlToQuery(
    traceFilter({ toAddress: factory, includeReverted: false } as TraceFilter),
  );
  const transfer = dialect.sqlToQuery(
    transferFilter({ fromAddress: factory, includeReverted: true }),
  );

  for (const query of [log, trace, transfer]) {
    expect(query.sql).toMatch(/exists \(\s*select 1/);
    expect(query.sql).toContain('"ponder_sync"."factory_addresses"');
    expect(query.sql).toContain('"ponder_sync"."factories"');
    expect(query.sql).toContain('"factory_id"');
    expect(query.sql).toContain('"block_number" <=');
    expect(query.params).toContainEqual(
      expect.objectContaining({ fromBlock: 10, toBlock: 100 }),
    );
  }
  expect(log.sql).toContain('"topic0" =');
  expect(trace.sql).toContain('"error" is null');
});

test("membership predicate preserves identity, chain, discovery block, and duplicates", async () => {
  const db = new PGlite();
  await db.exec(`
    create table factories (id integer primary key, factory jsonb not null);
    create table factory_addresses (
      factory_id integer not null, chain_id bigint not null,
      block_number bigint not null, address text not null
    );
    create table events (id integer primary key, chain_id bigint, block_number bigint, address text, topic text);
    insert into factories values (1, '{"identity":"a"}'), (2, '{"identity":"b"}');
    insert into factory_addresses values
      (1, 1, 10, 'child'), (1, 1, 10, 'child'),
      (2, 1, 1, 'other-factory');
    insert into events values
      (1, 1, 9, 'child', 'keep'), (2, 1, 10, 'child', 'keep'),
      (3, 2, 10, 'child', 'keep'), (4, 1, 10, 'other-factory', 'keep'),
      (5, 1, 10, 'child', 'reject');
  `);
  const result = await db.query<{ id: number }>(`
    select e.id from events e where e.topic = 'keep' and exists (
      select 1 from factory_addresses fa join factories f on f.id = fa.factory_id
      where f.factory = '{"identity":"a"}'::jsonb
        and fa.chain_id = e.chain_id and fa.address = e.address
        and fa.block_number <= e.block_number
    ) order by e.id limit 10
  `);
  expect(result.rows).toEqual([{ id: 2 }]);
  await db.close();
});
