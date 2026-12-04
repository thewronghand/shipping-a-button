"use client";
import { useCallback, useState } from "react";
import { DailyBars, chartLabel } from "./DailyBars.tsx";
import { drawBars } from "./gpu.ts";

// The daily payout chart. The server renders the SVG fallback with the canvas
// hidden; in the browser a WebGPU frame is drawn into the hidden canvas and
// only after it succeeded are the two swapped. Without JavaScript, without
// WebGPU, or on any failure, the SVG stays. The canvas carries the SVG's role
// and label, so the chart reads the same whichever is shown.
//
// No effect hook: the work starts in a ref callback, whose returned cleanup
// destroys the device. `heights` comes from the server and keeps its identity
// across client renders, so the callback is stable and the `setDrawn` render
// does not detach and re-attach the canvas.
export function DailyChart({ heights }: { heights: readonly number[] }) {
  const [drawn, setDrawn] = useState(false);
  const attach = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas === null) return;
    // The ref may be detached (unmount, Strict Mode, new heights) while
    // drawBars is still awaiting the adapter, the device or the GPU. Aborting
    // makes that call stop at its next await, destroy its own device and leave
    // the canvas to the call that replaced it; a device that still arrives
    // afterwards is destroyed instead of shown.
    const controller = new AbortController();
    const { signal } = controller;
    let device: GPUDevice | undefined;
    drawBars(canvas, heights, signal).then((ready) => {
      if (signal.aborted) { ready.destroy(); return; }
      device = ready;
      setDrawn(true);
      // A device lost later (driver reset, GPU process crash) brings back
      // the SVG; our own destroy() in the cleanup also resolves this, after
      // the signal was aborted.
      void ready.lost.then(() => { if (!signal.aborted) setDrawn(false); });
    }, () => { /* No WebGPU, a failed frame or an aborted call: the SVG stays. */ });
    return () => {
      controller.abort();
      device?.destroy();
      setDrawn(false);
    };
  }, [heights]);
  return (
    <div className="chart">
      <DailyBars heights={heights} hidden={drawn} />
      <canvas ref={attach} hidden={!drawn} role="img" aria-label={chartLabel} />
    </div>
  );
}
