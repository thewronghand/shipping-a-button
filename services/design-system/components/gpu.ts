/// <reference types="@webgpu/types" />
import { barGap, barSlot, chartHeight } from "../src/scale.ts";

// One instanced quad per bar. Heights arrive as u32 pixel counts computed on
// the server; f32 appears only to place vertices in clip space.
const shader = /* wgsl */ `
struct Params { count: u32, height: u32, slot: u32, gap: u32, color: vec4f }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> heights: array<u32>;

const corners = array(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1));

@vertex fn vertex(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> @builtin(position) vec4f {
  let corner = corners[v];
  let left = f32(i * params.slot + params.gap);
  let right = f32((i + 1u) * params.slot - params.gap);
  let x = mix(left, right, corner.x) / f32(params.count * params.slot);
  let y = corner.y * f32(heights[i]) / f32(params.height);
  return vec4f(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0);
}

@fragment fn fragment() -> @location(0) vec4f {
  return vec4f(params.color.rgb * params.color.a, params.color.a);
}
`;

// `rgb(r, g, b)` or `rgba(r, g, b, a)` from getComputedStyle, as 0..1 floats.
function cssColor(value: string): [number, number, number, number] {
  const parts = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(value);
  if (parts === null) throw new Error(`Unsupported bar color ${value}`);
  return [Number(parts[1]) / 255, Number(parts[2]) / 255, Number(parts[3]) / 255, parts[4] === undefined ? 1 : Number(parts[4])];
}

// Draws the bars into `canvas` and resolves with the device once the first
// frame was submitted without a validation or out-of-memory error. Any
// failure rejects (with the device destroyed), and the caller keeps the SVG.
// The canvas may be hidden: its size is taken from its parent box.
//
// `signal` is aborted when the caller no longer wants this frame (the canvas
// was detached, or a newer call took over). It is checked after every await:
// an aborted call rejects, destroys only the device it requested and, once
// aborted, never sizes, configures or draws into the canvas, so it cannot
// race a newer call on the same canvas.
export async function drawBars(canvas: HTMLCanvasElement, heights: readonly number[], signal: AbortSignal): Promise<GPUDevice> {
  signal.throwIfAborted();
  if (!("gpu" in navigator) || navigator.gpu === undefined) throw new Error("WebGPU is not available");
  const adapter = await navigator.gpu.requestAdapter();
  signal.throwIfAborted();
  if (adapter === null) throw new Error("No WebGPU adapter");
  const device = await adapter.requestDevice();
  try {
    signal.throwIfAborted();
    const box = canvas.parentElement ?? canvas;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(box.clientWidth * ratio));
    canvas.height = Math.max(1, Math.round(chartHeight * ratio));
    const context = canvas.getContext("webgpu");
    if (context === null) throw new Error("No WebGPU canvas context");
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: "premultiplied" });

    device.pushErrorScope("out-of-memory");
    device.pushErrorScope("validation");
    const count = heights.length;
    const params = new ArrayBuffer(32);
    new Uint32Array(params, 0, 4).set([Math.max(count, 1), chartHeight, barSlot, barGap]);
    new Float32Array(params, 16, 4).set(cssColor(getComputedStyle(canvas).color));
    const uniform = device.createBuffer({ size: params.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(uniform, 0, params);
    // A zero-sized storage binding is invalid; an empty chart binds one 0.
    const values = new Uint32Array(Math.max(count, 1));
    values.set(heights);
    const storage = device.createBuffer({ size: values.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(storage, 0, values);

    const module = device.createShaderModule({ code: shader });
    const pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vertex" },
      fragment: { module, entryPoint: "fragment", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniform } }, { binding: 1, resource: { buffer: storage } }],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: "clear", storeOp: "store" }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(6, count);
    pass.end();
    device.queue.submit([encoder.finish()]);

    const validation = await device.popErrorScope();
    const memory = await device.popErrorScope();
    signal.throwIfAborted();
    if (validation !== null) throw new Error(`WebGPU validation: ${validation.message}`);
    if (memory !== null) throw new Error(`WebGPU memory: ${memory.message}`);
    await device.queue.onSubmittedWorkDone();
    signal.throwIfAborted();
    return device;
  } catch (error: unknown) {
    device.destroy();
    throw error;
  }
}
