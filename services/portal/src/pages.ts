import type { Counter, Day, Merchant, Summary } from "@acme/kernel";

const style = `body { font-family: Georgia, "Times New Roman", serif; max-width: 860px; margin: 2em auto; padding: 0 1em; color: #111; background: #fdfcf8; }
h1 { font-size: 1.6em; margin-bottom: 0; }
.crumb { color: #666; margin-top: .2em; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid #999; padding: .3em .6em; }
th { background: #eee; text-align: left; }
td.n { text-align: right; font-family: "Courier New", monospace; }
nav a { margin-right: .8em; }
.button { display: inline-block; padding: .6em 1.2em; background: #003399; color: #fff; text-decoration: none; border: 2px outset #6699ff; font-weight: bold; }
.counter { border: 1px dashed #999; padding: .6em 1em; margin: 1em 0; background: #fffbe6; }
footer { color: #888; font-size: .85em; margin-top: 3em; }
`;

export const beaconScript = `<script>
(() => {
  const merchant = /^\\/m\\/(M\\d{3})(?:\\/|$)/.exec(location.pathname);
  const match = /^\\/m\\/(M\\d{3})\\/(\\d{4}-\\d{2})\\.html$/.exec(location.pathname);
  const context = { ...(merchant ? { merchant_id: merchant[1] } : {}), ...(match ? { period: match[2] } : {}) };
  const send = (type, extra = {}) => navigator.sendBeacon('/i/' + type,
    new Blob([JSON.stringify({ ...context, ...extra })], { type: 'application/json' }));
  send('page-viewed');
  document.querySelectorAll('nav a').forEach((link) => {
    const period = /^(\\d{4}-\\d{2})\\.html$/.exec(link.getAttribute('href') || '');
    if (period) link.addEventListener('click', () => send('period-selected', { period: period[1] }));
  });
  const button = document.querySelector('.button');
  if (button) button.addEventListener('mouseenter', () => send('button-hovered'));
})();
</script>
`;

export function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
const commify = (value: number): string => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const percent = (bp: number): string => `${(bp - bp % 100) / 100}.${String(bp % 100).padStart(2, "0")}`;

function document(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${style}</style>
</head>
<body>
${body}<footer>Acme Payments merchant portal &middot; fictional data &middot; Chapter 1: services, graphs and a service mesh.</footer>
${beaconScript}</body>
</html>
`;
}

export function indexPage(merchants: readonly Merchant[]): string {
  const rows = merchants.map((m) => `<tr><td><a href="m/${escapeHtml(m.merchant_id)}/">${escapeHtml(m.merchant_name)}</a></td><td>${escapeHtml(m.agency_name)}</td><td>${escapeHtml(m.distributor_name)}</td></tr>\n`).join("");
  return document("Acme Payments — Merchant Portal", `<h1>Acme Payments — Merchant Portal</h1>
<p class="crumb">Select your merchant account.</p>
<table>
<tr><th>Merchant</th><th>Agency</th><th>Distributor</th></tr>
${rows}</table>
`);
}

export function redirectPage(target: string): string {
  const escaped = escapeHtml(target);
  return `<!DOCTYPE html>\n<meta charset="utf-8">\n<meta http-equiv="refresh" content="0; url=${escaped}">\n<a href="${escaped}">Continue</a>\n${beaconScript}`;
}

export function periodPage(merchant: Merchant, period: string, periods: readonly string[], days: readonly Day[], summary: Summary, counter: Counter, countedAt: string): string {
  const mid = escapeHtml(merchant.merchant_id);
  const month = escapeHtml(period);
  const nav = periods.map((p) => p === period ? `<strong>${escapeHtml(p)}</strong> ` : `<a href="${escapeHtml(p)}.html">${escapeHtml(p)}</a>`).join("");
  const rows = days.map((d) => `<tr><td>${escapeHtml(d.date)}</td><td>${escapeHtml(d.settlement_date)}</td><td class="n">${commify(d.transactions)}</td><td class="n">${commify(d.amount)}</td><td class="n">${commify(d.fee)}</td><td class="n">${commify(d.payout)}</td></tr>\n`).join("");
  return document(`${merchant.merchant_name} — Settlement ${period}`, `<h1>${escapeHtml(merchant.merchant_name)}</h1>
<p class="crumb">${escapeHtml(merchant.distributor_name)} &rsaquo; ${escapeHtml(merchant.agency_name)} &rsaquo; ${mid} &middot; fee rate ${percent(merchant.fee_bp)}%</p>
<nav>Period: ${nav} &middot; <a href="../../">all merchants</a></nav>

<h2>Settlement summary — ${month}</h2>
<table>
<tr><th>Transactions</th><th>Amount (KRW)</th><th>Fees (KRW)</th><th>Expected payout (KRW)</th></tr>
<tr><td class="n">${commify(summary.transactions)}</td><td class="n">${commify(summary.amount)}</td><td class="n">${commify(summary.fee)}</td><td class="n">${commify(summary.payout)}</td></tr>
</table>

<p><a class="button" href="${month}.csv" download="acme-statement-${mid}-${month}.csv">Download settlement statement (CSV)</a></p>

<div class="counter">This button has been pressed <strong>${commify(counter.by_merchant[merchant.merchant_id] ?? 0)}</strong> times for this merchant,
<strong>${commify(counter.total)}</strong> times in total. <small>(Counted from the event log at ${escapeHtml(countedAt)}.)</small></div>

<h2>Daily breakdown</h2>
<table>
<tr><th>Date</th><th>Settles on</th><th>Transactions</th><th>Amount</th><th>Fees</th><th>Payout</th></tr>
${rows}</table>
`);
}
