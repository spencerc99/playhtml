// ABOUTME: Compares playhtml client benchmark results (bundle size, render/traffic counts, per-capability scenarios, timings).
// ABOUTME: Writes a PR comment report and fails on regressions when --fail-on-regression is passed.

import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const REPORT_MARKER = "<!-- library-performance-report -->";

// Lower is better for every metric. The benchmark is deterministic, so thresholds
// only need to leave room for intentional growth, not for runner noise. A count
// whose baseline is 0 (renders that should never happen) is flagged at +1.
// Timings (`infoOnly`) are shown for context but never flagged: they run in
// jsdom and vary with the CI runner.
const count = (key, label) => ({
  key,
  label,
  unit: "",
  maxRelative: 0.1,
  minAbsolute: 1,
});
const bytes = (key, label) => ({
  key,
  label,
  unit: "B",
  maxRelative: 0.1,
  minAbsolute: 256,
});
// Server time a room stays awake. One keepalive more or less per hour moves
// this by about 10 s, so smaller shifts are left alone.
const seconds = (key, label) => ({
  key,
  label,
  unit: "s",
  maxRelative: 0.1,
  minAbsolute: 10,
});
const timing = (key, label) => ({ key, label, unit: "ms", infoOnly: true });

export const METRICS = [
  {
    key: "bundle_gz_kb",
    label: "Bundle size (gzip)",
    unit: "KB",
    // Ordinary feature work adds 1-2 KB gzip; flag only clearly larger jumps.
    maxRelative: 0.05,
    minAbsolute: 3,
  },
  count("stream_msgs", "can-play stream: messages"),
  bytes("stream_bytes", "can-play stream: bytes sent"),
  bytes("stream_doc_growth", "can-play stream: doc growth"),
  bytes("append_bytes", "List append: bytes sent"),
  bytes("append_doc_growth", "List append: doc growth"),
  bytes("edit_bytes", "List edit: bytes sent"),
  bytes("edit_doc_growth", "List edit: doc growth"),
  count("local_write_renders", "Own setData x50: updateElement calls"),
  count("fanout_renders", "100 remote updates: updateElement calls"),
  count("drag_msgs", "can-move 2s drag: messages"),
  bytes("drag_bytes", "can-move 2s drag: bytes sent"),
  count(
    "presence_unrelated_listener_calls",
    "20 cursors moving: unrelated presence listener calls",
  ),
  count("presence_dom_writes", "20 cursors moving: cursor DOM writes"),
  count("presence_msgs_sent", "Own cursor 5s: presence messages"),
  bytes("presence_bytes_sent", "Own cursor 5s: presence bytes"),
  count("idle_hour_msgs", "Idle tab 1h: messages"),
  seconds("idle_hour_room_awake_s", "Idle tab 1h: server time awake"),
  count("hidden_hour_msgs", "Background tab 1h: messages"),
  seconds("hidden_hour_room_awake_s", "Background tab 1h: server time awake"),
  count("init_1000_qsa_calls", "Init 1,000 elements: DOM scans"),
  count("init_1000_listeners", "Init 1,000 elements: event listeners"),
  count(
    "react_remote_own_renders",
    "React, 20 remote edits: edited card renders",
  ),
  count(
    "react_remote_unrelated_renders",
    "React, 20 remote edits: other component renders",
  ),
  count("react_local_own_renders", "React, 20 own edits: edited card renders"),
  count(
    "react_local_unrelated_renders",
    "React, 20 own edits: other component renders",
  ),
  count(
    "react_presence_card_renders",
    "React, 20 cursors moving: card renders",
  ),
  count(
    "react_presence_status_renders",
    'React, 20 cursors moving: usePresence("status") renders',
  ),
  timing("init_1000_ms", "Init 1,000 elements: time (median of 5)"),
  timing("react_mount_50_ms", "React, mount 50 cards: time (median of 5)"),
  count("snapshot_lookups", "Map lookups to read 1,000 records"),
  count("quiet_snapshots", "Snapshots for 20 writes without subscribers"),
  timing("sync_point_ms", "1,000 small page data writes"),
  timing("sync_local_ms", "200 records, 60 local edits through render"),
  timing("sync_remote_ms", "200 records, 60 incoming updates through render"),
  ...[10, 100, 1000].map((size) =>
    timing(
      `sync_map_${size}_ms`,
      `Page data, 20 edits in ${size.toLocaleString("en-US")} records`,
    ),
  ),
  timing("sync_quiet_ms", "1,000 records, 20 edits without subscribers"),
  timing("sync_hydrate_ms", "Load and read a 500-item document"),
  timing("sync_list_ms", "500 items, append, edit, reorder and reset"),
  count("visibility_500_scans", "500 peers, grid scans per move"),
  ...[20, 100, 500].map((size) =>
    timing(
      `visibility_${size}_ms`,
      `${size} peers, 10 pointer moves with distance filtering`,
    ),
  ),
  ...capability("can-mirror", [
    count(
      "mirror_init_presence_msgs",
      "Playground page load: presence messages",
    ),
    bytes(
      "mirror_playground_bytes",
      "Playground, one pass through every demo: bytes sent",
    ),
    bytes(
      "mirror_playground_doc_growth",
      "Playground, one pass through every demo: doc growth",
    ),
    count(
      "mirror_hover_presence_msgs",
      "Playground, hover each demo and focus one: presence messages",
    ),
    bytes("mirror_form_type_bytes", "50-field form, type 50 chars: bytes sent"),
    bytes(
      "mirror_form_type_doc_growth",
      "50-field form, type 50 chars: doc growth",
    ),
    bytes("mirror_list_append_bytes", "1,000-item list, add 10: bytes sent"),
    bytes(
      "mirror_list_bulk_bytes",
      "1,000-item list, add 500 at once: bytes sent",
    ),
    bytes("mirror_list_remove_bytes", "1,000-item list, remove 10: bytes sent"),
    count(
      "mirror_board_remote_dom_writes",
      "Board of 30 nested cards, someone else restyles it 20x: DOM writes",
    ),
    bytes(
      "mirror_board_card_type_bytes",
      "Board of 30 nested cards, type 20 chars in one card: bytes sent",
    ),
    bytes(
      "mirror_board_card_type_doc_growth",
      "Board of 30 nested cards, type 20 chars in one card: doc growth",
    ),
    timing(
      "mirror_list_edit_ms",
      "1,000-item list, add one item: time (median of 10)",
    ),
    timing(
      "mirror_list_bulk_ms",
      "1,000-item list, add 500 at once: time (median of 3)",
    ),
    timing(
      "mirror_board_remote_ms",
      "Board of 30 nested cards, apply one remote restyle: time (median of 20)",
    ),
  ]),
];

// Per-capability metrics come from packages/playhtml/bench/capabilities/ and
// get their own section of the report. To add a capability, add a
// <capability>.perf.ts there and list its metrics here.
function capability(name, metrics) {
  return metrics.map((metric) => ({ ...metric, capability: name }));
}

export const CAPABILITIES = [
  ...new Set(METRICS.map((metric) => metric.capability).filter(Boolean)),
];

function parseArgs(argv) {
  const args = { failOnRegression: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--base") args.basePath = argv[++i];
    else if (arg === "--head") args.headPath = argv[++i];
    else if (arg === "--out-dir") args.outDir = argv[++i];
    else if (arg === "--fail-on-regression") args.failOnRegression = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!args.basePath || !args.headPath) {
    throw new Error("Pass --base /path/to/base.json --head /path/to/head.json");
  }
  args.outDir = resolve(args.outDir ?? dirname(resolve(args.headPath)));
  return args;
}

const isMeasured = (value) =>
  typeof value === "number" && Number.isFinite(value);

function compareMetric(metric, base, head) {
  // A tracked metric the PR stopped emitting fails the check so coverage can't
  // silently drop. One that only base lacks is new in this PR and passes.
  if (!isMeasured(head) || !isMeasured(base)) {
    return {
      ...metric,
      base,
      head,
      delta: null,
      relative: null,
      status: isMeasured(head) || metric.infoOnly ? "new" : "missing",
    };
  }
  const delta = head - base;
  if (metric.infoOnly) {
    const relative = base === 0 ? 0 : delta / base;
    return { ...metric, base, head, delta, relative, status: "info" };
  }
  const relative =
    base === 0 ? (delta === 0 ? 0 : Number.POSITIVE_INFINITY) : delta / base;
  const beyond =
    Math.abs(relative) > metric.maxRelative &&
    Math.abs(delta) >= metric.minAbsolute;
  let status = "ok";
  if (beyond && delta > 0) status = "regression";
  else if (beyond && delta < 0) status = "improved";
  return { ...metric, base, head, delta, relative, status };
}

export function compareResults(base, head, options = {}) {
  const metrics = METRICS.map((metric) =>
    compareMetric(metric, base[metric.key], head[metric.key]),
  );
  return {
    metrics,
    regressions: metrics.filter((metric) => metric.status === "regression"),
    missing: metrics.filter((metric) => metric.status === "missing"),
    enforced: Boolean(options.failOnRegression),
  };
}

function formatValue(metric, value) {
  if (!isMeasured(value)) return "n/a";
  const rounded =
    metric.unit === "KB" || metric.unit === "ms"
      ? value.toFixed(1)
      : String(Math.round(value));
  return metric.unit ? `${rounded} ${metric.unit}` : rounded;
}

function formatChange(metric) {
  if (metric.delta === null) return "n/a";
  if (metric.delta === 0) return "no change";
  const sign = metric.delta > 0 ? "+" : "-";
  const percent = Number.isFinite(metric.relative)
    ? `${sign}${Math.abs(metric.relative * 100).toFixed(1)}%`
    : "new";
  return `${percent} (${sign}${formatValue(metric, Math.abs(metric.delta))})`;
}

function formatThreshold(metric) {
  if (metric.infoOnly) return "info only";
  const absolute = metric.unit
    ? `${metric.minAbsolute} ${metric.unit}`
    : String(metric.minAbsolute);
  return `>${(metric.maxRelative * 100).toFixed(0)}% and >=${absolute}`;
}

export function failureCount(comparison) {
  return comparison.regressions.length + comparison.missing.length;
}

function resultLine(comparison) {
  const count = failureCount(comparison);
  if (count === 0) return "**Result:** no regressions flagged.";
  const parts = [];
  if (comparison.regressions.length > 0) {
    const n = comparison.regressions.length;
    parts.push(`${n} metric${n === 1 ? "" : "s"} flagged`);
  }
  if (comparison.missing.length > 0) {
    const names = comparison.missing
      .map((metric) => `\`${metric.key}\``)
      .join(", ");
    parts.push(`the benchmark no longer reports ${names}`);
  }
  const flagged = parts.join("; ");
  return comparison.enforced
    ? `**Result:** ${flagged}. This check fails until the regression is fixed.`
    : `**Result:** ${flagged} (report-only, the check still passes).`;
}

function metricRow(metric) {
  const status = metric.status === "regression" ? "**flagged**" : metric.status;
  return `| ${metric.label} | ${formatValue(metric, metric.base)} | ${formatValue(
    metric,
    metric.head,
  )} | ${formatChange(metric)} | ${formatThreshold(metric)} | ${status} |`;
}

const TABLE_HEADER = [
  "| Metric | main | This PR | Change | Flag if | Status |",
  "| --- | ---: | ---: | ---: | --- | --- |",
];

function group(metric) {
  if (metric.capability) return metric.capability;
  const key = metric.key;
  if (/^(visibility|presence|drag)_/.test(key)) return "Cursors and dragging";
  if (/^(react|init)_/.test(key) || key === "bundle_gz_kb")
    return "Startup and React";
  if (/^(idle|hidden)_/.test(key)) return "Idle tabs";
  if (/^(sync_|quiet_|snapshot_)/.test(key)) return "Shared data";
  return "Traffic and renders";
}

export function formatMarkdownReport(comparison) {
  const lines = [
    REPORT_MARKER,
    "# Library Performance Report",
    "",
    resultLine(comparison),
    "",
  ];
  const values = new Map(comparison.metrics.map((m) => [m.key, m.head]));
  for (const [label, small, large, factor] of [
    [
      "per record from 100 to 1,000 records",
      "sync_map_100_ms",
      "sync_map_1000_ms",
      10,
    ],
    [
      "per peer from 100 to 500 cursors",
      "visibility_100_ms",
      "visibility_500_ms",
      5,
    ],
  ]) {
    const ratio = values.get(large) / (factor * values.get(small));
    if (values.get(small) >= 1 && ratio > 2) {
      lines.push(
        `**Scaling** · Time ${label} grew ${ratio.toFixed(1)}× (informational).`,
        "",
      );
    }
  }
  const groups = new Map();
  for (const metric of comparison.metrics) {
    const name = group(metric);
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(metric);
  }
  const improved = comparison.metrics.filter((m) => m.status === "improved");
  const flags = [...comparison.regressions, ...comparison.missing];
  for (const m of [...flags, ...improved.slice(0, 3)]) {
    lines.push(
      `- **${m.status}** ${m.label} · ${formatValue(m, m.base)} → ${formatValue(m, m.head)}`,
    );
  }
  if (improved.length > 3)
    lines.push(
      `- Additional improvements in the tables below · ${improved.length - 3}`,
    );
  if (flags.length || improved.length) lines.push("");
  // Large timing shifts are worth investigating but never fail CI.
  const timings = comparison.metrics
    .filter(
      (m) =>
        m.status === "info" &&
        Math.abs(m.relative) >= 0.3 &&
        Math.abs(m.delta) >= 5,
    )
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 3);
  if (timings.length) {
    lines.push("**Largest timing changes** (informational)", "");
    for (const m of timings) lines.push(`- ${m.label} · ${formatChange(m)}`);
    lines.push("");
  }
  lines.push(
    "Lower is better. Timings are informational. Counts and sizes use the thresholds below.",
  );
  for (const [name, metrics] of groups) {
    const issues = metrics.filter((m) => flags.includes(m)).length;
    const suffix = issues ? ` · ${issues} flagged` : "";
    lines.push(
      "",
      `<details><summary>${name} (${metrics.length})${suffix}</summary>`,
      "",
      ...TABLE_HEADER,
      ...metrics.map(metricRow),
      "",
      "</details>",
    );
  }
  return `${lines.join("\n")}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const base = JSON.parse(await readFile(args.basePath, "utf8"));
  const head = JSON.parse(await readFile(args.headPath, "utf8"));
  const comparison = compareResults(base, head, args);
  const markdown = formatMarkdownReport(comparison);

  await mkdir(args.outDir, { recursive: true });
  await writeFile(
    resolve(args.outDir, "comparison.json"),
    `${JSON.stringify(comparison, null, 2)}\n`,
  );
  await writeFile(resolve(args.outDir, "report.md"), markdown);
  console.log(markdown);

  if (args.failOnRegression && failureCount(comparison) > 0) {
    process.exitCode = 1;
  }
}

const executedPath = process.argv[1]
  ? pathToFileURL(resolve(process.argv[1])).href
  : "";
if (import.meta.url === executedPath) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
