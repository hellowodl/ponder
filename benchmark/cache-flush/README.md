# Cache flush/COPY benchmark

This benchmark creates an isolated Anvil container, deploys `EventStorm`, emits 60,000 events by default, and measures a resource-limited Ponder/PostgreSQL cold sync and warm sync. The warm sync drops only the `benchmark` application schema, preserving `ponder_sync`.

## Run

Docker and direnv must be installed on the host. The Nix flake supplies Node.js 24, pnpm, Forge, and Anvil.

```sh
cd benchmark/cache-flush
direnv allow
./run.sh
```

Without direnv:

```sh
nix develop
./run.sh
```

Override the workload with `EVENT_COUNT` and `EMIT_BATCH_SIZE`. For example:

```sh
EVENT_COUNT=120000 EMIT_BATCH_SIZE=3000 ./run.sh
```

Set `SKIP_BUILD=1` to reuse an already-built benchmark image while iterating on the host-side collector or analyzer.

The script resets only the Compose volume owned by `ponder-cache-flush-benchmark`, starts the Anvil and PostgreSQL containers, generates the chain history, mines 64 empty confirmation blocks so Ponder uses historical indexing, builds Ponder from this checkout, and runs both syncs. Ponder reaches Anvil and PostgreSQL only through the private Compose network; host networking is not used. PostgreSQL and Ponder are each constrained to 2 vCPU, 4 GiB RAM, and 256 processes. Anvil is constrained to 2 vCPU, 2 GiB RAM, and 256 processes. Raw metrics and logs are written to ignored `results/runs/`; the analyzer writes the committed report, CSV, JSON, and SVG charts under `results/`.

## Metrics

The collector scrapes Ponder's `/metrics` endpoint every 100 ms and records:

- total indexing wall time: `ponder_historical_transform_duration{step="index"}`;
- cache flush wall time: `ponder_historical_transform_duration{step="load"}`;
- COPY-path time: `ponder_indexing_cache_query_duration_sum{method="flush"}`;
- checkpoint finalization: `ponder_historical_transform_duration{step="finalize"}`;
- transaction commit: `ponder_historical_transform_duration{step="commit"}`.

Ponder's internal timers report milliseconds. COPY-path time includes row serialization and the driver COPY call; it is not PostgreSQL server-only execution time.

The parallel projection models indexing and persistence as a two-stage, double-buffered pipeline. It assumes the next indexing batch can read an immutable snapshot of the pre-flush in-memory store and that overlapping the stages causes no contention. The projection is therefore an upper bound for the proposed architecture.
