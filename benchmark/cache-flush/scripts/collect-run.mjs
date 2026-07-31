import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const [mode, outputPath] = process.argv.slice(2);
if (!mode || !outputPath) {
  throw new Error("Usage: node collect-run.mjs <cold|warm> <output.json>");
}

const port = process.env.PONDER_PORT ?? "42069";
const baseUrl = `http://127.0.0.1:${port}`;
const expectedEvents = Number(process.env.EVENT_COUNT ?? "60000");
const startedAt = performance.now();
const timeoutAt = Date.now() + Number(process.env.RUN_TIMEOUT_MS ?? "600000");
const samples = [];
let lastFingerprint = "";

function parsePrometheus(text) {
  const metrics = [];
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+([^\s]+)$/);
    if (!match) continue;
    const labels = {};
    for (const label of match[2]?.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:\\.|[^"])*)"/g) ?? []) {
      labels[label[1]] = label[2].replaceAll('\\"', '"').replaceAll("\\\\", "\\");
    }
    metrics.push({ name: match[1], labels, value: Number(match[3]) });
  }
  return metrics;
}

function sum(metrics, name, labels = {}) {
  return metrics
    .filter((metric) =>
      metric.name === name &&
      Object.entries(labels).every(([key, value]) => metric.labels[key] === value),
    )
    .reduce((total, metric) => total + metric.value, 0);
}

function snapshot(metrics) {
  return {
    elapsed_ms: Math.round((performance.now() - startedAt) * 10) / 10,
    event_count: sum(metrics, "ponder_indexing_completed_events"),
    extract_ms: sum(metrics, "ponder_historical_extract_duration"),
    index_ms: sum(metrics, "ponder_historical_transform_duration", { step: "index" }),
    flush_ms: sum(metrics, "ponder_historical_transform_duration", { step: "load" }),
    finalize_ms: sum(metrics, "ponder_historical_transform_duration", { step: "finalize" }),
    commit_ms: sum(metrics, "ponder_historical_transform_duration", { step: "commit" }),
    copy_path_ms: sum(metrics, "ponder_indexing_cache_query_duration_sum", { method: "flush" }),
    copy_count: sum(metrics, "ponder_indexing_cache_query_duration_count", { method: "flush" }),
    cpu_seconds: sum(metrics, "process_cpu_seconds_total"),
    resident_memory_bytes: sum(metrics, "process_resident_memory_bytes"),
  };
}

async function scrape() {
  const response = await fetch(`${baseUrl}/metrics`, { signal: AbortSignal.timeout(2_000) });
  if (!response.ok) throw new Error(`Metrics returned HTTP ${response.status}`);
  const raw = await response.text();
  return {
    value: snapshot(parsePrometheus(raw)),
    raw_metric_lines: raw
      .split("\n")
      .filter((line) =>
        line.startsWith("ponder_historical_") ||
        line.startsWith("ponder_indexing_cache_query_duration"),
      ),
  };
}

while (Date.now() < timeoutAt) {
  try {
    const current = (await scrape()).value;
    const fingerprint = [
      current.event_count,
      current.index_ms,
      current.flush_ms,
      current.commit_ms,
    ].join(":");
    if (fingerprint !== lastFingerprint) {
      samples.push(current);
      lastFingerprint = fingerprint;
    }

    const ready = await fetch(`${baseUrl}/ready`, { signal: AbortSignal.timeout(2_000) });
    if (ready.ok && current.event_count >= expectedEvents) {
      const finalScrape = await scrape();
      const final = finalScrape.value;
      if (samples.at(-1)?.elapsed_ms !== final.elapsed_ms) samples.push(final);
      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(
        outputPath,
        `${JSON.stringify({ mode, expected_events: expectedEvents, wall_ms: final.elapsed_ms, final, samples, raw_metric_lines: finalScrape.raw_metric_lines }, null, 2)}\n`,
      );
      console.log(`${mode}: ${final.event_count} events ready in ${final.elapsed_ms.toFixed(1)}ms`);
      process.exit(0);
    }
  } catch {
    // The container is expected to refuse connections during startup.
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
}

throw new Error(`${mode} run did not become ready within the timeout`);
