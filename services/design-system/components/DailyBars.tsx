import { barGap, barSlot, chartHeight } from "../src/scale.ts";

export const chartLabel = "Bar chart of daily payout; the daily breakdown table lists the figures";

// The fallback: server-rendered SVG of the integer bar heights. It needs no
// JavaScript and no WebGPU. Every coordinate is an integer in viewBox units;
// the box is stretched to the chart's CSS size. It holds no text nodes, so
// the page's visible words (parity) are unchanged; it is labelled instead.
export function DailyBars({ heights, hidden }: { heights: readonly number[]; hidden?: boolean }) {
  const width = Math.max(heights.length, 1) * barSlot;
  return (
    <svg role="img" aria-label={chartLabel} viewBox={`0 0 ${width} ${chartHeight}`} preserveAspectRatio="none" fill="currentColor" style={hidden ? { display: "none" } : undefined}>
      {heights.map((height, index) => (
        <rect key={index} x={index * barSlot + barGap} y={chartHeight - height} width={barSlot - 2 * barGap} height={height} />
      ))}
    </svg>
  );
}
