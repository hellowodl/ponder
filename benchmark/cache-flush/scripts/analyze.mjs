import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const [coldPath, warmPath, outputDirectory] = process.argv.slice(2);
if (!coldPath || !warmPath || !outputDirectory) {
  throw new Error("Usage: node analyze.mjs <cold.json> <warm.json> <output-directory>");
}

const cold = JSON.parse(await readFile(coldPath, "utf8"));
const warm = JSON.parse(await readFile(warmPath, "utf8"));
await mkdir(outputDirectory, { recursive: true });

function parseTimestamp(line) {
  const raw = line.split(" ", 1)[0];
  return Date.parse(raw.replace(/\.(\d{3})\d+Z$/, ".$1Z"));
}

async function readInstrumentation(runPath, mode) {
  const runDirectory = dirname(runPath);
  const ponderLog = await readFile(join(runDirectory, `${mode}.log`), "utf8");
  const postgresLog = await readFile(join(runDirectory, `${mode}-postgres.log`), "utf8");
  const ponderEntries = ponderLog
    .split("\n")
    .map((line) => {
      const start = line.indexOf("{");
      if (start === -1) return undefined;
      try { return JSON.parse(line.slice(start)); } catch { return undefined; }
    })
    .filter(Boolean);
  const flushes = ponderEntries.filter((entry) => entry.msg === "Wrote database rows" && entry.table === "event_record");
  const batches = ponderEntries.filter((entry) => entry.msg === "Indexed block range" && entry.event_count > 0);
  if (flushes.length === 0 || batches.length === 0) {
    throw new Error(`Missing historical batch instrumentation for ${mode}`);
  }

  const statements = postgresLog
    .split("\n")
    .map((line) => {
      const match = line.match(/duration: ([0-9.]+) ms\s+statement: (.*)$/i);
      return match ? { time: parseTimestamp(line), duration: Number(match[1]), statement: match[2] } : undefined;
    })
    .filter(Boolean);
  const nearestBefore = (anchor, candidates) =>
    candidates
      .filter((entry) => entry.time <= anchor + 5 && entry.time >= anchor - 100)
      .sort((left, right) => right.time - left.time)[0];
  const copyStatements = statements.filter((entry) => entry.statement.startsWith('COPY "benchmark"."event_record" FROM STDIN'));
  const commitStatements = statements.filter((entry) => entry.statement.toLowerCase() === "commit");
  const copies = flushes.map((entry) => nearestBefore(entry.time, copyStatements)).filter(Boolean);
  const commits = batches.map((entry) => nearestBefore(entry.time, commitStatements)).filter(Boolean);
  if (copies.length !== batches.length || commits.length !== batches.length) {
    throw new Error(`${mode} instrumentation mismatch: ${batches.length} batches, ${copies.length} COPY statements, ${commits.length} commits`);
  }
  return {
    batch_count: batches.length,
    batch_wall_ms: batches.reduce((total, entry) => total + entry.duration, 0),
    db_copy_ms: copies.reduce((total, entry) => total + entry.duration, 0),
    db_commit_ms: commits.reduce((total, entry) => total + entry.duration, 0),
  };
}

const instrumentation = {
  cold: await readInstrumentation(coldPath, "cold"),
  warm: await readInstrumentation(warmPath, "warm"),
};

const number = (value) => Math.round(value * 100) / 100;
const percent = (value) => `${(value * 100).toFixed(1)}%`;
const ms = (value) => `${number(value).toLocaleString("en-US")} ms`;

function summarize(run) {
  const metric = run.final;
  const measuredInstrumentation = instrumentation[run.mode];
  const persistence = metric.flush_ms + metric.finalize_ms + metric.commit_ms;
  const measured = measuredInstrumentation.batch_wall_ms;
  const overlappable = Math.max(0, measured - persistence);
  const batches = Math.max(1, measuredInstrumentation.batch_count);
  const indexPerBatch = overlappable / batches;
  const persistencePerBatch = persistence / batches;
  const projected =
    indexPerBatch +
    persistencePerBatch +
    (batches - 1) * Math.max(indexPerBatch, persistencePerBatch);
  return {
    mode: run.mode,
    events: metric.event_count,
    wall_ms: run.wall_ms,
    extract_ms: metric.extract_ms,
    index_ms: metric.index_ms,
    other_transform_ms: Math.max(0, overlappable - metric.index_ms),
    flush_ms: metric.flush_ms,
    copy_path_ms: metric.copy_path_ms,
    db_copy_ms: measuredInstrumentation.db_copy_ms,
    flush_overhead_ms: Math.max(0, metric.flush_ms - metric.copy_path_ms),
    finalize_ms: metric.finalize_ms,
    commit_ms: metric.commit_ms,
    db_commit_ms: measuredInstrumentation.db_commit_ms,
    persistence_ms: persistence,
    overlappable_ms: overlappable,
    persistence_share: measured === 0 ? 0 : persistence / measured,
    copy_count: metric.copy_count,
    batch_count: measuredInstrumentation.batch_count,
    batch_wall_ms: measuredInstrumentation.batch_wall_ms,
    projected_pipeline_ms: projected,
    projected_speedup: projected === 0 ? 1 : measured / projected,
    projected_saved_ms: Math.max(0, measured - projected),
    peak_rss_bytes: Math.max(...run.samples.map((sample) => sample.resident_memory_bytes)),
  };
}

const summaries = [summarize(cold), summarize(warm)];
const warmSummary = summaries[1];

function breakdownSvg() {
  const width = 920;
  const height = 310;
  const left = 120;
  const chartWidth = 740;
  const max = Math.max(...summaries.map((run) => run.batch_wall_ms));
  const colors = {
    index_ms: "#6366f1",
    other_transform_ms: "#a5b4fc",
    copy_path_ms: "#f59e0b",
    flush_overhead_ms: "#fcd34d",
    finalize_ms: "#10b981",
    commit_ms: "#ef4444",
  };
  const labels = {
    index_ms: "Index",
    other_transform_ms: "Other transform",
    copy_path_ms: "COPY path",
    flush_overhead_ms: "Flush overhead",
    finalize_ms: "Finalize",
    commit_ms: "Commit",
  };
  const keys = Object.keys(colors);
  let body = "";
  summaries.forEach((run, row) => {
    const y = 65 + row * 74;
    body += `<text x="20" y="${y + 24}" font-size="16">${run.mode}</text>`;
    let x = left;
    for (const key of keys) {
      const segmentWidth = max === 0 ? 0 : (run[key] / max) * chartWidth;
      body += `<rect x="${x}" y="${y}" width="${segmentWidth}" height="36" fill="${colors[key]}"><title>${labels[key]}: ${ms(run[key])}</title></rect>`;
      x += segmentWidth;
    }
    body += `<text x="${Math.min(x + 8, width - 70)}" y="${y + 24}" font-size="13">${ms(run.batch_wall_ms)}</text>`;
  });
  let legendX = 20;
  keys.forEach((key) => {
    body += `<rect x="${legendX}" y="245" width="14" height="14" fill="${colors[key]}"/><text x="${legendX + 20}" y="257" font-size="12">${labels[key]}</text>`;
    legendX += 125;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/><text x="20" y="30" font-size="20" font-weight="600">Measured historical transform time</text>${body}<text x="20" y="292" font-size="11" fill="#52525b">COPY path is Ponder's cache flush query histogram; flush overhead is total flush minus that path.</text></svg>\n`;
}

function scalingSvg() {
  const width = 920;
  const height = 470;
  const left = 78;
  const top = 45;
  const chartWidth = 800;
  const chartHeight = 350;
  const measuredBatches = Math.max(1, warmSummary.batch_count);
  const maxBatches = Math.max(20, measuredBatches * 3);
  const indexPerBatch = warmSummary.overlappable_ms / measuredBatches;
  const persistencePerBatch = warmSummary.persistence_ms / measuredBatches;
  const serial = (batches) => batches * (indexPerBatch + persistencePerBatch);
  const pipeline = (batches) =>
    indexPerBatch + persistencePerBatch + (batches - 1) * Math.max(indexPerBatch, persistencePerBatch);
  const maxY = serial(maxBatches);
  const points = (fn) =>
    Array.from({ length: maxBatches }, (_, index) => {
      const batches = index + 1;
      const x = left + ((batches - 1) / (maxBatches - 1)) * chartWidth;
      const y = top + chartHeight - (fn(batches) / maxY) * chartHeight;
      return `${x},${y}`;
    }).join(" ");
  let grid = "";
  for (let tick = 0; tick <= 5; tick++) {
    const y = top + chartHeight - (tick / 5) * chartHeight;
    grid += `<line x1="${left}" y1="${y}" x2="${left + chartWidth}" y2="${y}" stroke="#e4e4e7"/><text x="8" y="${y + 4}" font-size="11">${ms((maxY * tick) / 5)}</text>`;
  }
  const markerX = left + ((measuredBatches - 1) / (maxBatches - 1)) * chartWidth;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/><text x="20" y="25" font-size="20" font-weight="600">Warm-sync scaling projection</text>${grid}<line x1="${left}" y1="${top + chartHeight}" x2="${left + chartWidth}" y2="${top + chartHeight}" stroke="#18181b"/><polyline points="${points(serial)}" fill="none" stroke="#ef4444" stroke-width="3"/><polyline points="${points(pipeline)}" fill="none" stroke="#2563eb" stroke-width="3"/><line x1="${markerX}" y1="${top}" x2="${markerX}" y2="${top + chartHeight}" stroke="#71717a" stroke-dasharray="5 5"/><text x="${markerX + 6}" y="${top + 15}" font-size="11">measured batch count (${measuredBatches})</text><text x="${left}" y="440" font-size="12" fill="#ef4444">— Current serial execution</text><text x="${left + 220}" y="440" font-size="12" fill="#2563eb">— Ideal double-buffered pipeline</text><text x="${left + 600}" y="420" font-size="11">Batches →</text></svg>\n`;
}

function timelineSvg() {
  const samples = warm.samples.filter((sample) => sample.event_count > 0);
  const width = 920;
  const height = 420;
  const left = 72;
  const top = 42;
  const chartWidth = 810;
  const chartHeight = 310;
  const maxX = Math.max(1, ...samples.map((sample) => sample.elapsed_ms));
  const maxY = Math.max(1, ...samples.map((sample) => sample.event_count));
  const points = samples
    .map((sample) => `${left + (sample.elapsed_ms / maxX) * chartWidth},${top + chartHeight - (sample.event_count / maxY) * chartHeight}`)
    .join(" ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/><text x="20" y="25" font-size="20" font-weight="600">Measured warm-sync progress</text><line x1="${left}" y1="${top}" x2="${left}" y2="${top + chartHeight}" stroke="#18181b"/><line x1="${left}" y1="${top + chartHeight}" x2="${left + chartWidth}" y2="${top + chartHeight}" stroke="#18181b"/><polyline points="${points}" fill="none" stroke="#6366f1" stroke-width="3"/><text x="8" y="${top + 8}" font-size="11">${maxY.toLocaleString()} events</text><text x="${left + chartWidth - 80}" y="${top + chartHeight + 28}" font-size="11">${ms(maxX)}</text><text x="${left + chartWidth / 2}" y="395" font-size="12">Elapsed wall time</text></svg>\n`;
}

const csvColumns = [
  "mode", "events", "wall_ms", "extract_ms", "index_ms", "other_transform_ms", "flush_ms", "copy_path_ms", "db_copy_ms",
  "flush_overhead_ms", "finalize_ms", "commit_ms", "db_commit_ms", "persistence_ms", "overlappable_ms", "persistence_share",
  "copy_count", "batch_count", "batch_wall_ms", "projected_pipeline_ms", "projected_speedup", "projected_saved_ms", "peak_rss_bytes",
];
const csv = [
  csvColumns.join(","),
  ...summaries.map((run) =>
    csvColumns
      .map((column) => typeof run[column] === "number" ? number(run[column]) : run[column])
      .join(","),
  ),
].join("\n");

const report = `# Cache flush/COPY benchmark results

This report is generated from one cold sync and one warm sync of ${warmSummary.events.toLocaleString("en-US")} locally generated events. Anvil, PostgreSQL, and Ponder ran as separate containers on a private Compose network. PostgreSQL and Ponder were each limited to 2 vCPU and 4 GiB RAM; Anvil was limited to 2 vCPU and 2 GiB RAM.

## Exact measurements

| Run | Wall | Index | Flush | COPY path | PostgreSQL COPY | Commit wall | PostgreSQL COMMIT | Persistence share |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
${summaries.map((run) => `| ${run.mode} | ${ms(run.wall_ms)} | ${ms(run.index_ms)} | ${ms(run.flush_ms)} | ${ms(run.copy_path_ms)} | ${ms(run.db_copy_ms)} | ${ms(run.commit_ms)} | ${ms(run.db_commit_ms)} | ${percent(run.persistence_share)} |`).join("\n")}

![Measured historical transform time](measured-breakdown.svg)

The cold run starts with an empty database and fills both the application schema and \`ponder_sync\`. The warm run drops only \`benchmark\`, preserves \`ponder_sync\`, and replays the same events. \`Flush\` is \`ponder_historical_transform_duration{step="load"}\`; \`COPY path\` is \`ponder_indexing_cache_query_duration_sum{method="flush"}\`; and \`Commit wall\` is \`ponder_historical_transform_duration{step="commit"}\`. These are Ponder wall-clock metrics in milliseconds. PostgreSQL COPY and COMMIT are independently summed from \`log_min_duration_statement=0\` server logs for the ${warmSummary.batch_count} measured batches. The COPY-path metric includes row serialization and the driver call, while PostgreSQL COPY isolates server execution.

## Parallel next-batch projection

The warm run completed ${warmSummary.batch_count} flush batches. If indexing batch N+1 begins when batch N starts flushing, using an immutable read-only view of N's pre-flush store, the ideal double-buffered makespan is ${ms(warmSummary.projected_pipeline_ms)} versus ${ms(warmSummary.batch_wall_ms)} for the measured serial transform. That is a projected ${warmSummary.projected_speedup.toFixed(2)}× speedup and ${ms(warmSummary.projected_saved_ms)} saved (${percent(warmSummary.projected_saved_ms / warmSummary.batch_wall_ms)}).

![Warm-sync scaling projection](projected-scaling.svg)

The projection is a two-stage pipeline: indexing is one serial stage, and flush + finalize + commit is the other. Throughput therefore converges to the slower stage as batch count grows. It assumes no CPU, memory-bandwidth, or PostgreSQL contention and does not validate the snapshot/rollback semantics required by a production implementation; it is an upper bound, not a measured implementation result.

## Progress over time

![Measured warm-sync progress](warm-progress.svg)

Raw samples and container logs are intentionally kept under ignored \`results/runs/\`. The committed \`summary.csv\` contains the exact values used for these charts.
`;

await Promise.all([
  writeFile(join(outputDirectory, "summary.json"), `${JSON.stringify({ cold: summaries[0], warm: summaries[1] }, null, 2)}\n`),
  writeFile(join(outputDirectory, "summary.csv"), `${csv}\n`),
  writeFile(join(outputDirectory, "REPORT.md"), report),
  writeFile(join(outputDirectory, "measured-breakdown.svg"), breakdownSvg()),
  writeFile(join(outputDirectory, "projected-scaling.svg"), scalingSvg()),
  writeFile(join(outputDirectory, "warm-progress.svg"), timelineSvg()),
]);

console.log(`Warm persistence share: ${percent(warmSummary.persistence_share)}`);
console.log(`Ideal warm pipeline speedup: ${warmSummary.projected_speedup.toFixed(2)}x`);
