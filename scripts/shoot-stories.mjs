#!/usr/bin/env node
/**
 * Capture Storybook stories as light/dark PNG pairs for design review (#1261).
 *
 * Design work is verified by looking, in BOTH themes — class-name assertions
 * are not evidence of appearance, and a single-theme review passes things that
 * are only wrong in the other mode (see #1244: the selection colour was fine
 * in light and muddy in dark).
 *
 * Usage:
 *   npm -w component run storybook          # in another shell, must be on :6006
 *   node scripts/shoot-stories.mjs                       # default story set
 *   node scripts/shoot-stories.mjs --out /tmp/before      # choose output dir
 *   node scripts/shoot-stories.mjs --id composed-datagrid--default
 *   node scripts/shoot-stories.mjs --docs                 # refresh the chart-page images (#1745)
 *   node scripts/shoot-stories.mjs --all Charts/          # every story under a title prefix (#2726)
 *                                                         # (--all alone: every story)
 *
 * Capture a "before" set, make the change, capture an "after" set, compare.
 */
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import { selectStories, folderName, rootClip } from "./lib/shoot-stories.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT = flag("out", "design-shots");
const BASE = flag("base", "http://localhost:6006/iframe.html");
const only = flag("id", null);
// --docs: one cropped light/dark pair per chart page, written to
// docs/public/charts/<page>-<theme>.png. The story ids are the docs pages'
// pictures; change one here and re-run to refresh after a chart's look changes.
// Not fully deterministic: iframe shows live example.com, and map and
// choropleth fetch basemap tiles at capture time. Run it online and look at
// those three images (and the whole set) before committing a refresh.
// The story root is captured whole, so a story's own height never crops it.
const docs = args.includes("--docs");
// --all [prefix]: every story whose title starts with the prefix, read from
// Storybook's index.json, one folder per title: <out>/<Title>/<story>-<theme>.png
const allAt = args.indexOf("--all");
const all = allAt !== -1;
const prefix =
  all && args[allAt + 1]?.startsWith("--") === false ? args[allAt + 1] : "";
const CONCURRENCY = 4;

/**
 * Default set: the surfaces that carry the most visual weight. AppShell first
 * because it is the closest thing to the real app in one frame.
 */
const SHOTS = [
  { id: "kit-sidebar--expanded", name: "appshell", h: 700 },
  { id: "composed-datagrid--with-pagination", name: "datagrid", h: 420 },
  { id: "charts-barchart--default", name: "barchart", h: 420 },
  { id: "charts-linechart--area", name: "linechart-area", h: 420 },
  { id: "charts-piechart--donut", name: "pie-donut", h: 420 },
  {
    id: "composed-dynamicconnectionfields--default",
    name: "connection-fields",
    h: 620,
  },
  { id: "composed-emptystate--with-action", name: "empty-state", h: 420 },
];

const DOCS_SHOTS = Object.entries({
  bar: "charts-barchart--grouped-bars",
  choropleth: "charts-choroplethchart--world-population",
  form: "composed-formwidget--default",
  gantt: "charts-ganttchart--with-categories",
  gauge: "charts-gaugechart--threshold-zones",
  graph: "charts-graphchart--default",
  iframe: "composed-iframewidget--default",
  json: "composed-jsonviewer--default",
  line: "charts-linechart--multiple-series",
  map: "charts-mapchart--default",
  markdown: "composed-markdownwidget--default",
  "param-select": "composed-paramselector--default",
  pie: "charts-piechart--donut",
  radar: "charts-radarchart--multi-series",
  sankey: "charts-sankeychart--default",
  "single-value": "charts-singlevaluechart--with-trend",
  sunburst: "charts-sunburstchart--default",
  table: "composed-datagrid--default",
}).map(([name, id]) => ({ id, name, w: 720, h: 1400 }));

const allShots = all
  ? selectStories(
      await (await fetch(new URL("index.json", BASE))).json(),
      prefix,
    ).map(({ id, title }) => ({
      id,
      name: id.split("--")[1],
      dir: folderName(title),
      h: 700,
    }))
  : [];

const shots = all
  ? allShots
  : docs
    ? DOCS_SHOTS
    : only
      ? [{ id: only, name: only, h: 700 }]
      : SHOTS;

const outDir = docs ? flag("out", "docs/public/charts") : OUT;
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();

async function rootBox(root) {
  const box = await root.boundingBox();
  const [sw, sh] = await root.evaluate((el) => [
    el.scrollWidth,
    el.scrollHeight,
  ]);
  return rootClip(box, sw, sh);
}

async function capture({ id, name, h, w = 1280, dir }, theme) {
  const page = await browser.newPage({
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
    colorScheme: theme,
  });
  await page.goto(`${BASE}?id=${id}&viewMode=story&globals=theme:${theme}`, {
    waitUntil: "networkidle",
  });
  // ECharts finishes its first paint after networkidle resolves. Docs mode
  // waits longer: the gauge animates for 1000 ms and the stories expose no
  // chart instance to await a "finished" event on.
  await page.waitForTimeout(docs ? 3000 : 1200);
  const folder = dir ? `${outDir}/${dir}` : outDir;
  mkdirSync(folder, { recursive: true });
  const path = `${folder}/${name}-${theme}.png`;
  // Every mode captures the story root, never the viewport, so a story taller
  // than the window is not cropped (#2726). --docs keeps its fixed picture
  // size and throws; the others grow the viewport to the story and recapture.
  const root = page.locator("#storybook-root");
  const scrollHeight = await root.evaluate((el) => el.scrollHeight);
  if (scrollHeight > h) {
    if (docs) throw new Error(`${name}: story is taller than ${h}px`);
    await page.setViewportSize({
      width: w,
      height: scrollHeight,
    });
    await page.waitForTimeout(500);
  }
  // Radix dialogs portal under <body>, outside the root: the root's box would
  // be only the trigger, so capture the whole page when one is open.
  const portalled = await page
    .locator(
      "body > :not(#storybook-root) :is([role=dialog], [role=alertdialog])",
    )
    .count();
  await (portalled
    ? page.screenshot({ path, fullPage: true })
    : page.screenshot({ path, fullPage: true, clip: await rootBox(root) }));
  await page.close();
  console.log(`captured ${dir ? `${dir}/` : ""}${name}-${theme}`);
}

const jobs = shots.flatMap((shot) => ["light", "dark"].map((t) => [shot, t]));
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) await capture(...job);
  }),
);

await browser.close();
console.log(`\nwrote ${shots.length * 2} screenshots to ${outDir}`);
