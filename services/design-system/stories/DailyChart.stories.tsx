import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { DailyBars, DailyChart } from "../components/index.ts";
import { barHeights } from "../src/scale.ts";

// Fictional payouts (KRW) for fifteen days, scaled the way the portal scales
// them on the server: BigInt in, integer pixel heights out.
const payouts = [
  2_955n, 985n, 4_120n, 0n, 3_310n, 7_800n, 6_015n, 1_240n, 5_555n, 8_872n,
  2_001n, 9_007n, 4_444n, 3_900n, 7_120n,
];
const heights = barHeights(payouts);

const meta: Meta<typeof DailyChart> = { title: "Portal/DailyChart", component: DailyChart, args: { heights } };
export default meta;
type Story = StoryObj<typeof DailyChart>;

// The client component: WebGPU where the browser has it, else the SVG.
export const WebGPU: Story = {};

// Exactly the server's no-JavaScript markup: the SVG, never the canvas.
export const Fallback: Story = {
  render: ({ heights: bars }) => <div className="chart"><DailyBars heights={bars} /></div>,
};

export const AllZero: Story = { args: { heights: barHeights([0n, 0n, 0n]) } };

export const Empty: Story = { args: { heights: [] } };
