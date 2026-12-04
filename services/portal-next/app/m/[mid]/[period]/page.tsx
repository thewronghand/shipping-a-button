import { Fragment, Suspense } from "react";
import type { Counter as CounterFigures, Day, Summary } from "@acme/kernel";
import { getJson, utcTimestamp } from "@acme/kernel/http";
import { commify, percent } from "@acme/kernel/presentation";
import { Button, Counter, Crumb, DailyChart, DataTable, Heading, Nav } from "@acme/design-system/components";
import { barHeights } from "@acme/design-system/scale";
import { Beacon } from "../../../beacon.tsx";
import { admitted, hole } from "../../../request.ts";

type Period = Awaited<ReturnType<typeof admitted<"period">>>;
const path = ({ data }: Period): string => `/internal/m/${data.merchant.merchant_id}/${data.period}`;

const summaryColumns = [
  { label: "Transactions", numeric: true }, { label: "Amount (KRW)", numeric: true },
  { label: "Fees (KRW)", numeric: true }, { label: "Expected payout (KRW)", numeric: true },
];
const dailyColumns = [
  { label: "Date" }, { label: "Settles on" }, { label: "Transactions", numeric: true },
  { label: "Amount", numeric: true }, { label: "Fees", numeric: true }, { label: "Payout", numeric: true },
];

async function SummaryHole({ context }: { context: Period }) {
  const s = await hole(context, () => getJson<Summary>(context.origins.settlement, path(context) + "/summary"));
  return <DataTable columns={summaryColumns} rows={[{ key: "total", cells: [commify(s.transactions), commify(s.amount), commify(s.fee), commify(s.payout)] }]} />;
}

// FR-2's table and, beside it, the payout chart. Payouts are scaled to
// integer pixel heights here on the server; only those reach the client.
async function DailyHole({ context }: { context: Period }) {
  const days = await hole(context, () => getJson<Day[]>(context.origins.settlement, path(context) + "/daily"));
  return (
    <>
      <DailyChart heights={barHeights(days.map((d) => d.payout))} />
      <DataTable columns={dailyColumns} rows={days.map((d) => ({
        key: d.date,
        cells: [d.date, d.settlement_date, commify(d.transactions), commify(d.amount), commify(d.fee), commify(d.payout)],
      }))} />
    </>
  );
}

async function CounterHole({ context }: { context: Period }) {
  const counter = await hole(context, () => getJson<CounterFigures>(context.origins.counter, "/internal/counter"));
  const mine = counter.by_merchant[context.data.merchant.merchant_id] ?? 0;
  return (
    <Counter>
      This button has been pressed <strong>{commify(mine)}</strong>{" times for this merchant,\n"}
      <strong>{commify(counter.total)}</strong>{" times in total. "}<small>{`(Counted from the event log at ${utcTimestamp()}.)`}</small>
    </Counter>
  );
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
