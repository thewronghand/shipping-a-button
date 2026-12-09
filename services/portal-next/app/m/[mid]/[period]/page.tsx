import { Fragment, Suspense } from "react";
import type { Day } from "@acme/kernel";
import { getJson } from "@acme/kernel/http";
import { percent } from "@acme/kernel/presentation";
import { Button, Crumb, DailyChart, Heading, Nav } from "@acme/design-system/components";
import { barHeights } from "@acme/design-system/scale";
import { Beacon } from "../../../beacon.tsx";
import { admitted, hole } from "../../../request.ts";

type Period = Awaited<ReturnType<typeof admitted<"period">>>;

// Chapter 5 (D1): portal-leptos renders the three holes' markup with Leptos
// SSR from the same settlement and counter reads, and the markup contract
// (testdata/contract/markup.json) pins it to what the design system's
// DataTable and Counter rendered here. A failed read is the hole's failure
// as before (README C-15).
interface Rendered { html: string }
const fragment = (context: Period, name: "summary" | "daily" | "counter") =>
  `/internal/m/${context.data.merchant.merchant_id}/${context.data.period}/${name}`;

// The fragment goes in as it is; `display: contents` keeps the wrapper out of
// the layout.
function Markup({ html }: Rendered) {
  return <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: html }} />;
}

async function SummaryHole({ context }: { context: Period }) {
  const { html } = await hole(context, () => getJson<Rendered>(context.origins.leptos, fragment(context, "summary")));
  return <Markup html={html} />;
}

// FR-2's table and, beside it, the payout chart, which stays a React client
// component (D1). Payouts are scaled to integer pixel heights here on the
// server; only those reach the client.
async function DailyHole({ context }: { context: Period }) {
  const { html, days } = await hole(context, () => getJson<Rendered & { days: Pick<Day, "payout">[] }>(context.origins.leptos, fragment(context, "daily")));
  return (
    <>
      <DailyChart heights={barHeights(days.map((d) => d.payout))} />
      <Markup html={html} />
    </>
  );
}

async function CounterHole({ context }: { context: Period }) {
  const { html } = await hole(context, () => getJson<Rendered>(context.origins.leptos, fragment(context, "counter")));
  return <Markup html={html} />;
}

export default async function PeriodPage() {
  const context = await admitted("period");
  const { merchant, period, periods } = context.data;
  const mid = merchant.merchant_id;
  return (
    <>
      <title>{`${merchant.merchant_name} — Settlement ${period}`}</title>
      <Heading level={1}>{merchant.merchant_name}</Heading>
      <Crumb>{`${merchant.distributor_name} › ${merchant.agency_name} › ${mid} · fee rate ${percent(merchant.fee_bp)}%`}</Crumb>
      <Nav>
        {"Period: "}
        {periods.map((p) => p === period
          ? <Fragment key={p}><strong>{p}</strong>{" "}</Fragment>
          : <a key={p} href={`${p}.html`}>{p}</a>)}
        {" · "}<a href="../../">all merchants</a>
      </Nav>

      <Heading level={2}>{`Settlement summary — ${period}`}</Heading>
      <Suspense fallback={null}><SummaryHole context={context} /></Suspense>

      <p><Button href={`${period}.csv`} download={`acme-statement-${mid}-${period}.csv`}>Download settlement statement (CSV)</Button></p>

      <Suspense fallback={null}><CounterHole context={context} /></Suspense>

      <Heading level={2}>Daily breakdown</Heading>
      <Suspense fallback={null}><DailyHole context={context} /></Suspense>
      <Beacon />
    </>
  );
}
