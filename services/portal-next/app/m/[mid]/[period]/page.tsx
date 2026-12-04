import { Fragment, Suspense } from "react";
import type { Counter, Day, Summary } from "@acme/kernel";
import { getJson, utcTimestamp } from "@acme/kernel/http";
import { commify, percent } from "@acme/kernel/presentation";
import { Beacon } from "../../../beacon.tsx";
import { admitted, hole } from "../../../request.ts";

type Period = Awaited<ReturnType<typeof admitted<"period">>>;
const path = ({ data }: Period): string => `/internal/m/${data.merchant.merchant_id}/${data.period}`;

async function SummaryHole({ context }: { context: Period }) {
  const s = await hole(context, () => getJson<Summary>(context.origins.settlement, path(context) + "/summary"));
  return (
    <table>
      <tbody>
        <tr><th>Transactions</th><th>Amount (KRW)</th><th>Fees (KRW)</th><th>Expected payout (KRW)</th></tr>
        <tr><td className="n">{commify(s.transactions)}</td><td className="n">{commify(s.amount)}</td><td className="n">{commify(s.fee)}</td><td className="n">{commify(s.payout)}</td></tr>
      </tbody>
    </table>
  );
}

async function DailyHole({ context }: { context: Period }) {
  const days = await hole(context, () => getJson<Day[]>(context.origins.settlement, path(context) + "/daily"));
  return (
    <table>
      <tbody>
        <tr><th>Date</th><th>Settles on</th><th>Transactions</th><th>Amount</th><th>Fees</th><th>Payout</th></tr>
        {days.map((d) => (
          <tr key={d.date}><td>{d.date}</td><td>{d.settlement_date}</td><td className="n">{commify(d.transactions)}</td><td className="n">{commify(d.amount)}</td><td className="n">{commify(d.fee)}</td><td className="n">{commify(d.payout)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

async function CounterHole({ context }: { context: Period }) {
  const counter = await hole(context, () => getJson<Counter>(context.origins.counter, "/internal/counter"));
  const mine = counter.by_merchant[context.data.merchant.merchant_id] ?? 0;
  return (
    <div className="counter">
      This button has been pressed <strong>{commify(mine)}</strong>{" times for this merchant,\n"}
      <strong>{commify(counter.total)}</strong>{" times in total. "}<small>{`(Counted from the event log at ${utcTimestamp()}.)`}</small>
    </div>
  );
}

export default async function PeriodPage() {
  const context = await admitted("period");
  const { merchant, period, periods } = context.data;
  const mid = merchant.merchant_id;
  return (
    <>
      <title>{`${merchant.merchant_name} — Settlement ${period}`}</title>
      <h1>{merchant.merchant_name}</h1>
      <p className="crumb">{`${merchant.distributor_name} › ${merchant.agency_name} › ${mid} · fee rate ${percent(merchant.fee_bp)}%`}</p>
      <nav>
        {"Period: "}
        {periods.map((p) => p === period
          ? <Fragment key={p}><strong>{p}</strong>{" "}</Fragment>
          : <a key={p} href={`${p}.html`}>{p}</a>)}
        {" · "}<a href="../../">all merchants</a>
      </nav>

      <h2>{`Settlement summary — ${period}`}</h2>
      <Suspense fallback={null}><SummaryHole context={context} /></Suspense>

      <p><a className="button" href={`${period}.csv`} download={`acme-statement-${mid}-${period}.csv`}>Download settlement statement (CSV)</a></p>

      <Suspense fallback={null}><CounterHole context={context} /></Suspense>

      <h2>Daily breakdown</h2>
      <Suspense fallback={null}><DailyHole context={context} /></Suspense>
      <Beacon />
    </>
  );
}
