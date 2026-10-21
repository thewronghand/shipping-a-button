import { integer } from "./validation.ts";

export interface Merchant {
  merchant_id: string;
  merchant_name: string;
  agency_id: string;
  agency_name: string;
  distributor_id: string;
  distributor_name: string;
  fee_bp: number;
}

export type PublicMerchant = Omit<Merchant, "fee_bp">;

export interface Transaction {
  tx_id: string;
  merchant_id: string;
  date: string;
  time: string;
  method: "card" | "transfer" | "easypay";
  status: "approved" | "cancelled";
  amount: number;
}

export interface Summary {
  transactions: number;
  amount: number;
  fee: number;
  payout: number;
}

export interface Day extends Summary {
  date: string;
  settlement_date: string;
}

export interface Counter {
  total: number;
  by_merchant: Record<string, number>;
}

export function csvRows(text: string, columns: readonly string[]): string[][] {
  const lines = (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
  if (lines.shift() !== columns.join(",")) throw new Error("Unexpected CSV header");
  return lines.map((line) => {
    const cells = line.split(",");
    if (cells.length !== columns.length || /[\r"]/.test(line)) throw new Error("Invalid fixture CSV row");
    return cells;
  });
}

export function parseMerchants(text: string): Merchant[] {
  return csvRows(text, ["merchant_id", "merchant_name", "agency_id", "agency_name", "distributor_id", "distributor_name", "fee_bp"])
    .map(([merchant_id, merchant_name, agency_id, agency_name, distributor_id, distributor_name, fee_bp]) => ({
      merchant_id, merchant_name, agency_id, agency_name, distributor_id, distributor_name,
      fee_bp: integer(Number(fee_bp)),
    })).sort((a, b) => a.merchant_id.localeCompare(b.merchant_id));
}

export function parseTransactions(text: string): Transaction[] {
  return csvRows(text, ["tx_id", "merchant_id", "date", "time", "method", "status", "amount"])
    .map(([tx_id, merchant_id, date, time, method, status, amount]) => {
      if (method !== "card" && method !== "transfer" && method !== "easypay") throw new Error("Invalid method");
      if (status !== "approved" && status !== "cancelled") throw new Error("Invalid status");
      return { tx_id, merchant_id, date, time, method, status, amount: integer(Number(amount)) };
    });
}

export function feeFor(amount: number, bp: number): number {
  integer(amount);
  integer(bp);
  const product = integer(amount * bp);
  // The checked product, remainder and difference are exact integers below 2^53.
  // The dividend is divisible by 10,000, so the resulting quotient is exact too.
  return (product - product % 10_000) / 10_000;
}

export function settlementDate(date: string): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 2);
  return value.toISOString().slice(0, 10);
}

export function periodOf(date: string): string { return date.slice(0, 7); }

export function summarize(days: readonly Day[]): Summary {
  const total: Summary = { transactions: 0, amount: 0, fee: 0, payout: 0 };
  for (const day of days) {
    total.transactions += day.transactions;
    total.amount += day.amount;
    total.fee += day.fee;
    total.payout += day.payout;
  }
  for (const value of Object.values(total)) integer(value);
  return total;
}

export function statementCsv(days: readonly Day[]): string {
  const total = summarize(days);
  return "date,settlement_date,transactions,amount,fee,payout\n"
    + days.map((d) => `${d.date},${d.settlement_date},${d.transactions},${d.amount},${d.fee},${d.payout}\n`).join("")
    + `TOTAL,,${total.transactions},${total.amount},${total.fee},${total.payout}\n`;
}

export function publicMerchant({ fee_bp: _fee, ...merchant }: Merchant): PublicMerchant { return merchant; }

export class Figures {
  private rates = new Map<string, number>();
  private pending = new Map<string, Transaction[]>();
  private daily = new Map<string, Map<string, Day>>();
  private months = new Set<string>();

  registerMerchant(merchant_id: string, fee_bp: number): void {
    const previous = this.rates.get(merchant_id);
    if (previous !== undefined && previous !== fee_bp) throw new Error("Fee changes require a new event schema");
    this.rates.set(merchant_id, integer(fee_bp));
    const waiting = this.pending.get(merchant_id) ?? [];
    this.pending.delete(merchant_id);
    for (const transaction of waiting) this.record(transaction);
  }

  record(transaction: Transaction): void {
    if (transaction.status !== "approved") return;
    const bp = this.rates.get(transaction.merchant_id);
    if (bp === undefined) {
      const waiting = this.pending.get(transaction.merchant_id) ?? [];
      waiting.push(transaction);
      this.pending.set(transaction.merchant_id, waiting);
      return;
    }
    const days = this.daily.get(transaction.merchant_id) ?? new Map<string, Day>();
    this.daily.set(transaction.merchant_id, days);
    const day = days.get(transaction.date) ?? {
      date: transaction.date, settlement_date: settlementDate(transaction.date),
      transactions: 0, amount: 0, fee: 0, payout: 0,
    };
    days.set(transaction.date, day);
    const fee = feeFor(transaction.amount, bp);
    day.transactions++;
    day.amount += transaction.amount;
    day.fee += fee;
    day.payout += transaction.amount - fee;
    this.months.add(periodOf(transaction.date));
  }

  get complete(): boolean { return this.pending.size === 0; }
  hasMerchant(mid: string): boolean { return this.rates.has(mid); }
  get merchantCount(): number { return this.rates.size; }
  periods(): string[] { return [...this.months].sort(); }
  days(mid: string, period: string): Day[] {
    return [...(this.daily.get(mid)?.values() ?? [])]
      .filter((day) => periodOf(day.date) === period).sort((a, b) => a.date.localeCompare(b.date));
  }
}
