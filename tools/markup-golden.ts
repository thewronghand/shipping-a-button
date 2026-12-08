// Chapter 5 (S-06, D1): the markup contract. From Chapter 5 the HTML inside
// portal-next's three Suspense holes (summary, daily table, counter) is
// rendered by rust/portal-leptos with Leptos. The design system stays React
// (Storybook keeps only the React components), so one design system has two
// renderers. This module renders every fixture with the real React
// components (services/design-system's DataTable and Counter, through
// react-dom/server), composed exactly as portal-next's holes composed them
// before Chapter 5; tools/contract-golden.ts writes the result to
// testdata/contract/markup.json, and rust/portal-leptos's contract test
// renders the same fixtures and compares bytes. A class name or markup change
// on either side fails one of the two tests until both renderers agree.
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { parseJson } from "../services/kernel/src/json.ts";
import { commify } from "../services/kernel/src/presentation.ts";

const services = new URL("../services/", import.meta.url);
// The design system's own React and react-dom (its dependency and dev
// dependency), so the components and the renderer share one React.
const designSystem = createRequire(new URL("design-system/package.json", services));

interface TypeScript {
  transpileModule(source: string, options: { fileName: string; compilerOptions: Record<string, unknown> }): { outputText: string };
  JsxEmit: { ReactJSX: number };
  ModuleKind: { ESNext: number };
  ScriptTarget: { ES2022: number };
}
const ts = createRequire(new URL("package.json", services))("typescript") as TypeScript;

// Node strips TypeScript types but has no JSX transform: the components'
// .tsx files are transpiled by the workspace's TypeScript as they load.
registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith("file:") || !url.endsWith(".tsx")) return nextLoad(url, context);
    const source = readFileSync(new URL(url), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: fileURLToPath(url),
      compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

// React's element type stays opaque here: tools/ has no React types.
type Element = { readonly $$typeof: symbol };
type Component<P> = (props: P) => Element;
interface Column { label: string; numeric?: boolean }
interface Row { key: string; cells: readonly string[] }
const { createElement } = designSystem("react") as { createElement: (type: unknown, props: object | null, ...children: unknown[]) => Element };
const { renderToString } = designSystem("react-dom/server") as { renderToString: (element: Element) => string };
// A computed specifier keeps the .tsx files out of tools/' typecheck project,
// which has no JSX settings; the components' own project checks them.
const component = async <P,>(file: string, name: string): Promise<Component<P>> => {
  const module = await import(new URL(`design-system/components/${file}`, services).href) as Record<string, unknown>;
  if (typeof module[name] !== "function") throw new Error(`${file} exports no ${name}`);
  return module[name] as Component<P>;
};
const DataTable = await component<{ columns: readonly Column[]; rows: readonly Row[] }>("DataTable.tsx", "DataTable");
const Counter = await component<{ children: unknown }>("basics.tsx", "Counter");

// What settlement and counter answer (testdata/contract/figures.json), as
// parseJson reads it: money as BigInt.
interface Summary { merchant_id: string; period: string; transactions: number; amount: bigint; fee: bigint; payout: bigint }
interface Day { date: string; settlement_date: string; transactions: number; amount: bigint; fee: bigint; payout: bigint }
interface CounterBody { total: number; by_merchant: Record<string, number> }

// portal-next's holes before Chapter 5 (services/portal-next/app/m/[mid]/
// [period]/page.tsx at 29d8726), React elements unchanged; JSX spelled out as
// createElement calls.
const summaryColumns: Column[] = [
  { label: "Transactions", numeric: true }, { label: "Amount (KRW)", numeric: true },
  { label: "Fees (KRW)", numeric: true }, { label: "Expected payout (KRW)", numeric: true },
];
const dailyColumns: Column[] = [
  { label: "Date" }, { label: "Settles on" }, { label: "Transactions", numeric: true },
  { label: "Amount", numeric: true }, { label: "Fees", numeric: true }, { label: "Payout", numeric: true },
];
const summaryHole = (s: Summary): Element =>
  createElement(DataTable, { columns: summaryColumns, rows: [{ key: "total", cells: [commify(s.transactions), commify(s.amount), commify(s.fee), commify(s.payout)] }] });
const dailyTable = (days: readonly Day[]): Element => createElement(DataTable, {
  columns: dailyColumns,
  rows: days.map((d) => ({ key: d.date, cells: [d.date, d.settlement_date, commify(d.transactions), commify(d.amount), commify(d.fee), commify(d.payout)] })),
});
const counterHole = (counter: CounterBody, merchantId: string, clock: string): Element => {
  const mine = counter.by_merchant[merchantId] ?? 0;
  return createElement(Counter, null,
    "This button has been pressed ", createElement("strong", null, commify(mine)), " times for this merchant,\n",
    createElement("strong", null, commify(counter.total)), " times in total. ", createElement("small", null, `(Counted from the event log at ${clock}.)`));
};

// Real data: settlement's answers for three merchant x period pages are
// Chapter 0's API files (parity holds settlement to them), read from the
// seeded build (`perl baseline/button.pl build`, or //:baseline_fixtures).
const api = new URL("../baseline/out/api/m/", import.meta.url);
const real = (merchantId: string, period: string): { summary: Summary; days: Day[] } => ({
  summary: parseJson(readFileSync(new URL(`${merchantId}/${period}/summary.json`, api), "utf8")) as Summary,
  days: parseJson(readFileSync(new URL(`${merchantId}/${period}/daily.json`, api), "utf8")) as Day[],
});
const pages = [["M001", "2026-07"], ["M009", "2026-08"], ["M018", "2026-09"]] as const;

// Shapes the data does not hold but settlement's contract admits: no
// transactions at all, a day of zeros, and money beyond 2^53 (the figures of
// portal-next's next-render test, which serves these fragments).
const beyond: Day[] = [
  { date: "2026-07-01", settlement_date: "2026-07-03", transactions: 2, amount: 3_000n, fee: 45n, payout: 2_955n },
  { date: "2026-07-02", settlement_date: "2026-07-06", transactions: 1, amount: 9_007_199_254_740_993n, fee: 135_107_988_821_114n, payout: 8_872_091_265_919_879n },
  { date: "2026-07-03", settlement_date: "2026-07-07", transactions: 1, amount: 1_000n, fee: 15n, payout: 985n },
];
const zeroDay: Day = { date: "2026-07-31", settlement_date: "2026-08-04", transactions: 0, amount: 0n, fee: 0n, payout: 0n };
const zeroSummary: Summary = { merchant_id: "M002", period: "2026-07", transactions: 0, amount: 0n, fee: 0n, payout: 0n };
const beyondSummary: Summary = { merchant_id: "M001", period: "2026-07", transactions: 4, amount: 9_007_199_254_744_993n, fee: 135_107_988_821_174n, payout: 8_872_091_265_923_819n };
const i64Max: Summary = { merchant_id: "M003", period: "2026-08", transactions: 4_294_967_296, amount: 9_223_372_036_854_775_807n, fee: 1n, payout: 9_223_372_036_854_775_806n };
const clock = "2026-12-08 06:21:48 UTC";

// The design system's DataTable on its own: text React escapes (it escapes
// `"` and `'` in text as well, Leptos only `& < >`), an empty cell, a table
// without rows, and the row whose cells do not match the columns, which
// DataTable refuses to render.
const special = `& < > " ' <!> &amp;  ·› 한 😀`;
const tables: { name: string; columns: Column[]; rows: Row[] }[] = [
  { name: "escaping", columns: [{ label: special, numeric: true }, { label: "plain" }], rows: [{ key: "a", cells: [special, "1 & 2 < 3 > 0"] }, { key: "b", cells: ["'quoted'", "\"double\""] }] },
  { name: "empty-cell", columns: [{ label: "A" }, { label: "B", numeric: true }], rows: [{ key: "e", cells: ["", ""] }] },
  { name: "no-rows", columns: [{ label: "Only" }], rows: [] },
  { name: "cells-do-not-match", columns: [{ label: "A" }, { label: "B" }], rows: [{ key: "short", cells: ["1"] }] },
];

const counters: { name: string; merchant_id: string; counter: CounterBody }[] = [
  { name: "pressed", merchant_id: "M001", counter: { total: 1234, by_merchant: { M001: 7 } } },
  { name: "never-pressed", merchant_id: "M005", counter: { total: 1_234_567, by_merchant: { M001: 1_000, M018: 1_234_567 } } },
  { name: "nothing-pressed", merchant_id: "M018", counter: { total: 0, by_merchant: {} } },
];

const render = (element: Element): { html: string } | { error: string } => {
  try { return { html: renderToString(element) }; }
  catch (error: unknown) { return { error: error instanceof Error ? error.message : String(error) }; }
};

export function markupGolden(): unknown {
  return {
    tables: tables.map(({ name, columns, rows }) => ({ name, columns, rows, ...render(createElement(DataTable, { columns, rows })) })),
    summaries: [
      ...pages.map(([merchantId, period]) => ({ name: `${merchantId}-${period}`, summary: real(merchantId, period).summary })),
      { name: "zero", summary: zeroSummary },
      { name: "beyond-2^53", summary: beyondSummary },
      { name: "i64-max", summary: i64Max },
    ].map(({ name, summary }) => ({ name, summary, ...render(summaryHole(summary)) })),
    dailies: [
      ...pages.map(([merchantId, period]) => ({ name: `${merchantId}-${period}`, days: real(merchantId, period).days })),
      { name: "no-days", days: [] },
      { name: "zero-day", days: [zeroDay] },
      { name: "beyond-2^53", days: beyond },
    ].map(({ name, days }) => ({ name, days, ...render(dailyTable(days)) })),
    counters: counters.map(({ name, merchant_id, counter }) => ({ name, merchant_id, counter, clock, ...render(counterHole(counter, merchant_id, clock)) })),
  };
}
