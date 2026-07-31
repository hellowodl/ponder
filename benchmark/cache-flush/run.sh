#!/usr/bin/env bash
set -euo pipefail

BENCHMARK_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPOSITORY_ROOT="$(cd "$BENCHMARK_DIR/../.." && pwd)"
DATA_DIR="$BENCHMARK_DIR/.data"
RUNS_DIR="$BENCHMARK_DIR/results/runs"
RPC_URL="http://127.0.0.1:${ANVIL_PORT:-8545}"
PRIVATE_KEY="${PRIVATE_KEY:-ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80}"
EVENT_COUNT="${EVENT_COUNT:-60000}"
EMIT_BATCH_SIZE="${EMIT_BATCH_SIZE:-3000}"
export EVENT_COUNT

COMPOSE=(docker compose --project-directory "$BENCHMARK_DIR" -f "$BENCHMARK_DIR/docker-compose.yml")

cleanup() {
  "${COMPOSE[@]}" stop ponder postgres anvil >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

for command in cast docker forge node pnpm; do
  command -v "$command" >/dev/null || {
    echo "Missing $command. Enter the environment with 'direnv allow' or 'nix develop'." >&2
    exit 1
  }
done

mkdir -p "$DATA_DIR" "$RUNS_DIR"
printf 'PONDER_CONTRACT_ADDRESS=0x0000000000000000000000000000000000000000\nPONDER_END_BLOCK=0\n' >"$DATA_DIR/benchmark.env"
"${COMPOSE[@]}" down --volumes --remove-orphans

"${COMPOSE[@]}" up -d anvil postgres

for _ in $(seq 1 100); do
  if cast block-number --rpc-url "$RPC_URL" >/dev/null 2>&1; then break; fi
  sleep 0.1
done
cast block-number --rpc-url "$RPC_URL" >/dev/null
sleep 0.2
cast block-number --rpc-url "$RPC_URL" >/dev/null

forge build --root "$BENCHMARK_DIR"
forge create \
  --root "$BENCHMARK_DIR" \
  --rpc-url "$RPC_URL" \
  --private-key "$PRIVATE_KEY" \
  --broadcast \
  --json \
  contracts/EventStorm.sol:EventStorm \
  >"$DATA_DIR/deploy.json"

CONTRACT_ADDRESS="$(node -e 'const fs=require("node:fs"); const value=JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(value.deployedTo)' "$DATA_DIR/deploy.json")"

echo "Generating $EVENT_COUNT events in batches of $EMIT_BATCH_SIZE..."
for ((offset = 0; offset < EVENT_COUNT; offset += EMIT_BATCH_SIZE)); do
  count=$EMIT_BATCH_SIZE
  if ((offset + count > EVENT_COUNT)); then count=$((EVENT_COUNT - offset)); fi
  cast send \
    --rpc-url "$RPC_URL" \
    --private-key "$PRIVATE_KEY" \
    --gas-limit 30000000 \
    "$CONTRACT_ADDRESS" \
    "emitEvents(uint256,uint256)" \
    "$offset" \
    "$count" \
    >/dev/null
done

END_BLOCK="$(cast block-number --rpc-url "$RPC_URL")"
cast rpc --rpc-url "$RPC_URL" anvil_mine 0x40 >/dev/null
printf 'PONDER_CONTRACT_ADDRESS=%s\nPONDER_END_BLOCK=%s\n' "$CONTRACT_ADDRESS" "$END_BLOCK" >"$DATA_DIR/benchmark.env"
"${COMPOSE[@]}" logs --timestamps --no-color --no-log-prefix anvil >"$DATA_DIR/anvil.log"

if [[ "${SKIP_BUILD:-0}" != "1" ]]; then
  "${COMPOSE[@]}" build ponder
fi

run_ponder() {
  local mode=$1
  local started_at
  started_at="$(date --iso-8601=seconds)"
  "${COMPOSE[@]}" up -d --force-recreate ponder
  node "$BENCHMARK_DIR/scripts/collect-run.mjs" "$mode" "$RUNS_DIR/$mode.json"
  "${COMPOSE[@]}" logs --since "$started_at" --timestamps --no-color --no-log-prefix ponder >"$RUNS_DIR/$mode.log"
  "${COMPOSE[@]}" logs --since "$started_at" --timestamps --no-color --no-log-prefix postgres >"$RUNS_DIR/$mode-postgres.log"
  "${COMPOSE[@]}" stop ponder
}

run_ponder cold

"${COMPOSE[@]}" exec -T postgres \
  psql -v ON_ERROR_STOP=1 -U ponder -d ponder \
  -c 'DROP SCHEMA IF EXISTS "benchmark" CASCADE'

run_ponder warm
node "$BENCHMARK_DIR/scripts/analyze.mjs" \
  "$RUNS_DIR/cold.json" \
  "$RUNS_DIR/warm.json" \
  "$BENCHMARK_DIR/results"

echo "Benchmark complete: $BENCHMARK_DIR/results/REPORT.md"
