import type { Transaction } from "./figures.ts";
import { identifier, integer, money, object, string } from "./validation.ts";
import { parseJson } from "./json.ts";

export const topics = {
  nodes: "hierarchy.nodes.v1",
  edges: "hierarchy.edges.v1",
  transactions: "ledger.transactions.v1",
  pressed: "interaction.button-pressed.v1",
  "page-viewed": "interaction.page-viewed.v1",
  "period-selected": "interaction.period-selected.v1",
  "button-hovered": "interaction.button-hovered.v1",
} as const;

export const inputCounts = { [topics.nodes]: 27, [topics.edges]: 24, [topics.transactions]: 116_796 } as const;
export type Topic = typeof topics[keyof typeof topics];
export const beaconTypes = ["page-viewed", "period-selected", "button-hovered"] as const;
export type BeaconType = typeof beaconTypes[number];

interface Envelope { schema_version: 1; event_id: string }
export type NodeEvent = Envelope & (
  | { type: "DistributorRegistered"; distributor_id: string; name: string }
  | { type: "AgencyRegistered"; agency_id: string; name: string }
  | { type: "MerchantRegistered"; merchant_id: string; name: string; fee_bp: number }
);
export type EdgeEvent = Envelope & { type: "EdgeAdded"; parent_id: string; child_id: string };
export type TransactionEvent = Envelope & Transaction & { type: "TransactionRecorded" };
export type ButtonPressed = Envelope & {
  type: "ButtonPressed"; merchant_id: string; period: string; occurred_at: string;
};
export type BeaconEvent = Envelope & {
  type: "PageViewed" | "PeriodSelected" | "ButtonHovered";
  merchant_id?: string; period?: string; occurred_at: string;
};
export type Event = NodeEvent | EdgeEvent | TransactionEvent | ButtonPressed | BeaconEvent;

export function isBeaconType(value: string): value is BeaconType {
  return beaconTypes.some((type) => type === value);
}

export const beaconEventTypes = {
  "page-viewed": "PageViewed", "period-selected": "PeriodSelected", "button-hovered": "ButtonHovered",
} as const;

export function decodeEvent(topic: string, text: string): Event {
  const value = object(parseJson(text));
  if (value.schema_version !== 1) throw new Error("Unsupported event schema");
  const base = { schema_version: 1 as const, event_id: string(value.event_id) };
  if (topic === topics.nodes) {
    const name = string(value.name);
    switch (value.type) {
      case "DistributorRegistered": return { ...base, type: value.type, name, distributor_id: identifier(value.distributor_id, /^D\d{2}$/) };
      case "AgencyRegistered": return { ...base, type: value.type, name, agency_id: identifier(value.agency_id, /^A\d{2}$/) };
      case "MerchantRegistered": return { ...base, type: value.type, name, merchant_id: identifier(value.merchant_id, /^M\d{3}$/), fee_bp: integer(value.fee_bp) };
    }
  }
  if (topic === topics.edges && value.type === "EdgeAdded") {
    const parent_id = identifier(value.parent_id, /^(?:D|A)\d{2}$/);
    const child_id = identifier(value.child_id, /^(?:A\d{2}|M\d{3})$/);
    if (!((parent_id[0] === "D" && child_id[0] === "A") || (parent_id[0] === "A" && child_id[0] === "M"))) throw new Error("Invalid hierarchy edge");
    return { ...base, type: value.type, parent_id, child_id };
  }
  if (topic === topics.transactions && value.type === "TransactionRecorded") {
    const method = value.method;
    const status = value.status;
    if (method !== "card" && method !== "transfer" && method !== "easypay") throw new Error("Invalid method");
    if (status !== "approved" && status !== "cancelled") throw new Error("Invalid status");
    return { ...base, type: value.type,
      tx_id: identifier(value.tx_id, /^T\d{7}$/), merchant_id: identifier(value.merchant_id, /^M\d{3}$/),
      date: identifier(value.date, /^\d{4}-\d{2}-\d{2}$/), time: identifier(value.time, /^\d{2}:\d{2}:\d{2}$/),
      method, status, amount: money(value.amount),
    };
  }
  if (topic === topics.pressed && value.type === "ButtonPressed") {
    return { ...base, type: value.type, merchant_id: identifier(value.merchant_id, /^M\d{3}$/),
      period: identifier(value.period, /^\d{4}-\d{2}$/), occurred_at: string(value.occurred_at) };
  }
  for (const type of beaconTypes) {
    if (topic === topics[type] && value.type === beaconEventTypes[type]) {
      return { ...base, type: beaconEventTypes[type], occurred_at: string(value.occurred_at),
        ...(value.merchant_id === undefined ? {} : { merchant_id: identifier(value.merchant_id, /^M\d{3}$/) }),
        ...(value.period === undefined ? {} : { period: identifier(value.period, /^\d{4}-\d{2}$/) }),
      };
    }
  }
  throw new Error(`Unexpected event ${String(value.type)} on ${topic}`);
}
