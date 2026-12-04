import assert from "node:assert/strict";
import { test } from "node:test";
import { drawBars } from "../components/gpu.ts";

// drawBars against a fake navigator.gpu: no GPU is needed to check what a
// stale (aborted) call may still do. Every adapter and device request can be
// held open, so a test can abort at each await.

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
function deferred<T>(): Deferred<T> {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// Everything the fakes are asked to do, in order, tagged with the device.
let log: string[] = [];

function fakeDevice(name: string, errorScope?: Promise<null>): GPUDevice {
  const noop = (): void => {};
  const device = {
    pushErrorScope: noop,
    popErrorScope: () => errorScope ?? Promise.resolve(null),
    createBuffer: () => ({}),
    queue: { writeBuffer: noop, submit: () => { log.push(`${name}.submit`); }, onSubmittedWorkDone: () => Promise.resolve() },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBindGroup: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ setPipeline: noop, setBindGroup: noop, draw: noop, end: noop }),
      finish: () => ({}),
    }),
    destroy: () => { log.push(`${name}.destroy`); },
    lost: new Promise(() => {}),
  };
  return device as unknown as GPUDevice;
}

// One adapter per drawBars call, handed out in the order the calls were
// prepared; each resolves its adapter and device when the test says so.
type Call = { adapter: Deferred<GPUAdapter | null>; device: Deferred<GPUDevice>; adapterRequested: boolean };
let calls: Call[] = [];
function nextCall(): Call {
  const call = { adapter: deferred<GPUAdapter | null>(), device: deferred<GPUDevice>(), adapterRequested: false };
  calls.push(call);
  return call;
}

function fakeCanvas(): HTMLCanvasElement & { configuredWith: GPUDevice[] } {
  const configuredWith: GPUDevice[] = [];
  const context = {
    configure: ({ device }: { device: GPUDevice }) => { log.push("canvas.configure"); configuredWith.push(device); },
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  const canvas = {
    width: 0,
    height: 0,
    parentElement: { clientWidth: 300 },
    getContext: (kind: string) => { log.push(`canvas.getContext(${kind})`); return context; },
    configuredWith,
  };
  return canvas as unknown as HTMLCanvasElement & { configuredWith: GPUDevice[] };
}

const gpu = {
  requestAdapter: () => {
    const call = calls.find((candidate) => !candidate.adapterRequested) ?? nextCall();
    call.adapterRequested = true;
    log.push("gpu.requestAdapter");
    return call.adapter.promise;
  },
  getPreferredCanvasFormat: () => "bgra8unorm",
};
Object.defineProperty(globalThis.navigator, "gpu", { value: gpu, configurable: true });
Object.assign(globalThis, {
  window: { devicePixelRatio: 1 },
  getComputedStyle: () => ({ color: "rgb(51, 102, 153)" }),
  GPUBufferUsage: { UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x8 },
});

// An adapter whose requestDevice is logged and answered by the call's deferred.
function adapterFor(call: Call): GPUAdapter {
  return { requestDevice: () => { log.push("adapter.requestDevice"); return call.device.promise; } } as unknown as GPUAdapter;
}

// Lets every pending promise callback run.
const settle = (): Promise<void> => new Promise((done) => { setImmediate(done); });

function reset(): void {
  log = [];
  calls = [];
}

test("a call that completes resolves with its device and draws once", async () => {
  reset();
  const canvas = fakeCanvas();
  const call = nextCall();
  const drawing = drawBars(canvas, [0, 160, 80], new AbortController().signal);
  await settle();
  call.adapter.resolve(adapterFor(call));
  await settle();
  const device = fakeDevice("a");
  call.device.resolve(device);
  assert.equal(await drawing, device);
  assert.deepEqual(log, ["gpu.requestAdapter", "adapter.requestDevice", "canvas.getContext(webgpu)", "canvas.configure", "a.submit"]);
  assert.deepEqual([canvas.width, canvas.height], [300, 160]);
});

test("aborted before it starts: rejects without asking for a GPU", async () => {
  reset();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(drawBars(fakeCanvas(), [1], controller.signal), { name: "AbortError" });
  assert.deepEqual(log, []);
});

test("aborted while the adapter is pending: no device is requested and the canvas is untouched", async () => {
  reset();
  const canvas = fakeCanvas();
  const call = nextCall();
  const controller = new AbortController();
  const drawing = drawBars(canvas, [1], controller.signal);
  await settle();
  controller.abort();
  call.adapter.resolve(adapterFor(call));
  await assert.rejects(drawing, { name: "AbortError" });
  assert.deepEqual(log, ["gpu.requestAdapter"]);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test("aborted while the device is pending: its own device is destroyed and the canvas is untouched", async () => {
  reset();
  const canvas = fakeCanvas();
  const call = nextCall();
  const controller = new AbortController();
  const drawing = drawBars(canvas, [1], controller.signal);
  call.adapter.resolve(adapterFor(call));
  await settle();
  controller.abort();
  call.device.resolve(fakeDevice("a"));
  await assert.rejects(drawing, { name: "AbortError" });
  assert.deepEqual(log, ["gpu.requestAdapter", "adapter.requestDevice", "a.destroy"]);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test("aborted while the frame is checked: rejects and destroys its device", async () => {
  reset();
  const canvas = fakeCanvas();
  const call = nextCall();
  const controller = new AbortController();
  const scope = deferred<null>();
  const drawing = drawBars(canvas, [1], controller.signal);
  call.adapter.resolve(adapterFor(call));
  await settle();
  call.device.resolve(fakeDevice("a", scope.promise));
  await settle();
  controller.abort();
  scope.resolve(null);
  await assert.rejects(drawing, { name: "AbortError" });
  assert.deepEqual(log.slice(-2), ["a.submit", "a.destroy"]);
});

test("a stale call racing a newer one on the same canvas never configures it and destroys only its own device", async () => {
  reset();
  const canvas = fakeCanvas();
  const stale = nextCall();
  const fresh = nextCall();
  const first = new AbortController();
  const older = drawBars(canvas, [1], first.signal);
  stale.adapter.resolve(adapterFor(stale));
  await settle();
  // The ref is detached while the first device is pending, and re-attached.
  first.abort();
  const newer = drawBars(canvas, [2], new AbortController().signal);
  fresh.adapter.resolve(adapterFor(fresh));
  await settle();
  const freshDevice = fakeDevice("fresh");
  fresh.device.resolve(freshDevice);
  assert.equal(await newer, freshDevice);
  // The stale device arrives last.
  stale.device.resolve(fakeDevice("stale"));
  await assert.rejects(older, { name: "AbortError" });
  assert.deepEqual(canvas.configuredWith, [freshDevice]);
  assert.ok(log.includes("stale.destroy"));
  assert.ok(!log.includes("fresh.destroy"));
  assert.ok(!log.includes("stale.submit"));
});
