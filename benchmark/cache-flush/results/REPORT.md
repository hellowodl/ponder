# Cache flush/COPY benchmark results

This report is generated from one cold sync and one warm sync of 60,000 locally generated events. Anvil, PostgreSQL, and Ponder ran as separate containers on a private Compose network. PostgreSQL and Ponder were each limited to 2 vCPU and 4 GiB RAM; Anvil was limited to 2 vCPU and 2 GiB RAM.

## Exact measurements

| Run | Wall | Index | Flush | COPY path | PostgreSQL COPY | Commit wall | PostgreSQL COMMIT | Persistence share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| cold | 4,018.5 ms | 214.24 ms | 424.54 ms | 326.85 ms | 241.46 ms | 1.17 ms | 0.24 ms | 65.8% |
| warm | 1,560.6 ms | 204.16 ms | 433.47 ms | 315.14 ms | 231.58 ms | 1.27 ms | 0.23 ms | 67.7% |

![Measured historical transform time](measured-breakdown.svg)

The cold run starts with an empty database and fills both the application schema and `ponder_sync`. The warm run drops only `benchmark`, preserves `ponder_sync`, and replays the same events. `Flush` is `ponder_historical_transform_duration{step="load"}`; `COPY path` is `ponder_indexing_cache_query_duration_sum{method="flush"}`; and `Commit wall` is `ponder_historical_transform_duration{step="commit"}`. These are Ponder wall-clock metrics in milliseconds. PostgreSQL COPY and COMMIT are independently summed from `log_min_duration_statement=0` server logs for the 10 measured batches. The COPY-path metric includes row serialization and the driver call, while PostgreSQL COPY isolates server execution.

## Parallel next-batch projection

The warm run completed 10 flush batches. If indexing batch N+1 begins when batch N starts flushing, using an immutable read-only view of N's pre-flush store, the ideal double-buffered makespan is 460.27 ms versus 648.9 ms for the measured serial transform. That is a projected 1.41× speedup and 188.64 ms saved (29.1%).

![Warm-sync scaling projection](projected-scaling.svg)

The projection is a two-stage pipeline: indexing is one serial stage, and flush + finalize + commit is the other. Throughput therefore converges to the slower stage as batch count grows. It assumes no CPU, memory-bandwidth, or PostgreSQL contention and does not validate the snapshot/rollback semantics required by a production implementation; it is an upper bound, not a measured implementation result.

## Progress over time

![Measured warm-sync progress](warm-progress.svg)

Raw samples and container logs are intentionally kept under ignored `results/runs/`. The committed `summary.csv` contains the exact values used for these charts.
