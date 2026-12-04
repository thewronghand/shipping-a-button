"use client";
import { useCallback, useState } from "react";
import { DailyBars } from "./DailyBars.tsx";
import { drawBars } from "./gpu.ts";

// The daily payout chart. The server renders the SVG fallback with the canvas
// hidden; in the browser a WebGPU frame is drawn into the hidden canvas and
// only after it succeeded are the two swapped. Without JavaScript, without
// WebGPU, or on any failure, the SVG stays.
//
// No effect hook: the work starts in a ref callback, whose returned cleanup
// destroys the device. `heights` comes from the server and keeps its identity
// across client renders, so the callback is stable and the `setDrawn` render
// does not detach and re-attach the canvas.
export function DailyChart({ heights }: { heights: readonly number[] }) {
  const [drawn, setDrawn] = useState(false);
  const attach = useCallback((canvas: HTMLCanvasElement | null) => {
    if (canvas === null) return;
    // The ref may be detached (unmount, Strict Mode, new heights) while the
    // adapter or device request is pending: `live` turns false and a device
    // that arrives afterwards is destroyed instead of shown.
    let live = true;
    let device: GPUDevice | undefined;
    drawBars(canvas, heights).then((ready) => {
      if (!live) { ready.destroy(); return; }
      device = ready;
      setDrawn(true);
      // A device lost later (driver reset, GPU process crash) brings back
      // the SVG; our own destroy() in the cleanup also resolves this, after
      // `live` is false.
      void ready.lost.then(() => { if (live) setDrawn(false); });
    }, () => { /* No WebGPU or a failed frame: the SVG stays. */ });
    return () => {
      live = false;
      device?.destroy();
      setDrawn(false);
    };
  }, [heights]);
  return (
    <div className="chart">
      <DailyBars heights={heights} hidden={drawn} />
      <canvas ref={attach} hidden={!drawn} />
    </div>
  );
}
