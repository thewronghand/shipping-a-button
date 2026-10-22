import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

interface Guard {
  memory: WebAssembly.Memory;
  malloc(size: number): number;
  proxy_on_context_create(context: number, parent: number): void;
  proxy_on_new_connection(context: number): number;
  proxy_on_downstream_data(context: number, size: number, end: number): number;
  proxy_on_delete(context: number): void;
}

function guard(status: { get?: number; set?: number; close?: number } = {}): { exchange: (context: number, bytes: Buffer, action?: number) => Buffer; open: (context: number) => void; close: (context: number) => void; closed: number[] } {
  const manifest = readFileSync(new URL("../infra/k8s/20-mesh.yaml", import.meta.url), "utf8");
  const payload = /inline_bytes: "([A-Za-z0-9+/=]+)" # http1-guard/.exec(manifest)?.[1];
  assert.ok(payload, "Missing embedded network guard");
  const module = new WebAssembly.Module(Buffer.from(payload, "base64"));
  assert.deepEqual(WebAssembly.Module.imports(module).map((entry) => entry.name).sort(), ["proxy_close_stream", "proxy_get_buffer_bytes", "proxy_set_buffer_bytes"]);
  let wasm: Guard;
  let buffer: Buffer = Buffer.alloc(0);
  let context = 0;
  const closed: number[] = [];
  const instance = new WebAssembly.Instance(module, { env: {
    proxy_get_buffer_bytes: (kind: number, start: number, max: number, data: number, size: number): number => {
      assert.equal(kind, 2);
      if (status.get) return status.get;
      const bytes = buffer.subarray(start, start + max);
      const pointer = wasm.malloc(bytes.length);
      new Uint8Array(wasm.memory.buffer).set(bytes, pointer);
      const memory = new DataView(wasm.memory.buffer);
      memory.setUint32(data, pointer, true);
      memory.setUint32(size, bytes.length, true);
      return 0;
    },
    proxy_set_buffer_bytes: (kind: number, start: number, size: number, data: number, length: number): number => {
      assert.equal(kind, 2);
      assert.equal(start, 0);
      assert.equal(size, buffer.length);
      if (status.set) return status.set;
      buffer = Buffer.from(new Uint8Array(wasm.memory.buffer, data, length));
      return 0;
    },
    proxy_close_stream: (kind: number): number => {
      assert.equal(kind, 2);
      closed.push(context);
      return status.close ?? 0;
    },
  } });
  wasm = instance.exports as unknown as Guard;
  wasm.proxy_on_context_create(1, 0);
  return {
    open: (context) => { wasm.proxy_on_context_create(context, 1); assert.equal(wasm.proxy_on_new_connection(context), 0); },
    close: (context) => wasm.proxy_on_delete(context),
    exchange: (current, bytes, action = 0) => {
      context = current;
      buffer = bytes;
      assert.equal(wasm.proxy_on_downstream_data(context, bytes.length, 0), action, "Continue to HCM unless closing a failed connection");
      return buffer;
    },
    closed,
  };
}

test("embedded Wasm preserves 1.0/1.1 and rejects every other single-digit HTTP version before routing", () => {
  const filter = guard();
  let context = 2;
  for (const target of ["/api/periods.json", "/m/M001/2026-07.html", "/m/M001/2026-07.csv"]) {
    for (let major = 0; major <= 9; major++) for (let minor = 0; minor <= 9; minor++) {
      const bytes = Buffer.from(`GET ${target} HTTP/${major}.${minor}\r\nHost: example\r\n\r\n`);
      filter.open(context);
      assert.deepEqual(filter.exchange(context, bytes), major === 1 && minor <= 1 ? bytes : Buffer.from("\0\r\n\r\n"), `${target} HTTP/${major}.${minor}`);
      filter.close(context++);
    }
  }
});

test("embedded Wasm handles every request split, isolated connections, one-byte chunks and an incomplete head", () => {
  const filter = guard();
  const bad = Buffer.from("GET /m/M001/2026-07.csv HTTP/1.2\r\nHost: example\r\n\r\n");
  const lineEnd = bad.indexOf("\n") + 1;
  for (let split = 1; split < lineEnd; split++) {
    filter.open(2);
    filter.open(3);
    assert.deepEqual(filter.exchange(2, bad.subarray(0, split)), bad.subarray(0, split));
    const good = Buffer.from("GET /api/periods.json HTTP/1.0\r\n\r\n");
    for (const byte of good) assert.deepEqual(filter.exchange(3, Buffer.from([byte])), Buffer.from([byte]));
    assert.deepEqual(filter.exchange(2, bad.subarray(split)), Buffer.from("\0\r\n\r\n"));
    filter.close(2); filter.close(3);
  }
});

test("embedded Wasm rejects a leading empty line, including a fragmented CRLF, before any version can bypass inspection", () => {
  const filter = guard();
  for (const target of ["/api/periods.json", "/m/M001/2026-07.html", "/m/M001/2026-07.csv"]) {
    for (const version of ["1.0", "1.1", "2.0"]) for (const newline of ["\n", "\r\n"]) {
      const bytes = Buffer.from(`${newline}GET ${target} HTTP/${version}\r\nHost: example\r\n\r\n`);
      filter.open(2);
      assert.deepEqual(filter.exchange(2, bytes), Buffer.from("\0\r\n\r\n"));
      filter.close(2);
      if (newline === "\r\n") {
        filter.open(2);
        assert.deepEqual(filter.exchange(2, bytes.subarray(0, 1)), Buffer.from("\r"));
        assert.deepEqual(filter.exchange(2, bytes.subarray(1)), Buffer.from("\0\r\n\r\n"));
        filter.close(2);
      }
    }
  }
});

test("embedded Wasm isolates host failures to the current connection and ignores missing or deleted contexts", () => {
  const bad = Buffer.from("GET /m/M001/2026-07.csv HTTP/2.0\r\nHost: example\r\n\r\n");
  const good = Buffer.from("GET /api/periods.json HTTP/1.1\r\nHost: example\r\n\r\n");
  for (const operation of ["get", "set"] as const) for (const failure of [1, 2, 3, 4, 6, 7, 8, 10, 12]) for (const close of [0, 10]) for (const prefix of ["", "\r\n"]) {
    const status = { [operation]: failure, close };
    const filter = guard(status);
    filter.open(2); filter.open(3);
    filter.exchange(2, Buffer.concat([Buffer.from(prefix), bad]), 1);
    assert.deepEqual(filter.closed, [2]);
    status[operation] = 0;
    assert.deepEqual(filter.exchange(2, good, 1), good, "A failed connection must remain paused even if closure failed");
    assert.deepEqual(filter.closed, [2]);
    assert.deepEqual(filter.exchange(3, good), good, "Other connections must survive without a VM trap");
    filter.close(2); filter.close(3);
  }
  const filter = guard({ get: 10, set: 10 });
  assert.deepEqual(filter.exchange(99, bad), bad);
  filter.open(2); filter.close(2);
  assert.deepEqual(filter.exchange(2, bad), bad);
  assert.deepEqual(filter.closed, []);
});

test("embedded Wasm enforces the raw 8192-byte head without counting body/pipeline bytes or changing C-14 version-less input", () => {
  const filter = guard();
  for (const size of [8_191, 8_192, 8_193, 8_194, 12_000, 32_768]) {
    const prefix = "GET /m/M001/2026-07.csv HTTP/1.1\r\nHost: example\r\nX-Pad: ";
    const bytes = Buffer.from(prefix + "x".repeat(size - prefix.length - 4) + "\r\n\r\n");
    filter.open(2);
    const split = 8_190;
    assert.deepEqual(filter.exchange(2, bytes.subarray(0, split)), bytes.subarray(0, split));
    assert.deepEqual(filter.exchange(2, bytes.subarray(split)), size <= 8_192 ? bytes.subarray(split) : Buffer.from("\0\r\n\r\n"), String(size));
    filter.close(2);
  }
  for (const bytes of [Buffer.from("GET /m/M001/2026-07.csv\r\n\r\n"), Buffer.from("GET / HTTP/1.1\r\nHost: example\r\n\r\n" + "x".repeat(40_000))]) {
    filter.open(2);
    assert.deepEqual(filter.exchange(2, bytes), bytes);
    filter.close(2);
  }
});
