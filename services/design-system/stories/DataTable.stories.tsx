import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { DataTable } from "../components/index.ts";

const meta: Meta<typeof DataTable> = { title: "Portal/DataTable", component: DataTable };
export default meta;
type Story = StoryObj<typeof DataTable>;

export const Summary: Story = {
  args: {
    columns: [{ label: "Transactions", numeric: true }, { label: "Amount (KRW)", numeric: true }, { label: "Fees (KRW)", numeric: true }, { label: "Expected payout (KRW)", numeric: true }],
    rows: [{ key: "total", cells: ["4", "9,007,199,254,744,993", "135,107,988,821,174", "8,872,091,265,923,819"] }],
  },
};

export const Daily: Story = {
  args: {
    columns: [{ label: "Date" }, { label: "Settles on" }, { label: "Transactions", numeric: true }, { label: "Amount", numeric: true }, { label: "Fees", numeric: true }, { label: "Payout", numeric: true }],
    rows: [
      { key: "2026-07-01", cells: ["2026-07-01", "2026-07-03", "2", "3,000", "45", "2,955"] },
      { key: "2026-07-02", cells: ["2026-07-02", "2026-07-06", "1", "1,000", "15", "985"] },
    ],
  },
};

export const Merchants: Story = {
  args: {
    columns: [{ label: "Merchant" }, { label: "Agency" }, { label: "Distributor" }],
    rows: [{ key: "M001", cells: [<a key="link" href="#m/M001/">Example Merchant</a>, "Example Agency", "Example Distributor"] }],
  },
};
