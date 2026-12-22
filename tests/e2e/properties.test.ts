import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, test } from "vite-plus/test";
import { WebSocket } from "ws";
import { baseUrl, runCli, startCli, startLocal, startRelay, tunnelDomain, uniqueName, waitFor, type Cli, type Local } from "../helpers/beam";

type Received = { method: string; url: string; headers: IncomingHttpHeaders; body: Buffer };
type Plan = { status: number; headers: [string, string][]; body: Buffer; length?: number; delayMs: number };
type Answer = { status: number; headers: IncomingHttpHeaders; body: Buffer };

const serverPort = new URL(baseUrl).port;
const requestDeadlineMs = 5_000;
const reserved = ["www", "mail", "beam", "api", "admin", "smtp", "mx", "ftp"];
const namePattern = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;
const plans = new Map<string, Plan>();
const received = new Map<string, Received>();
let local: Local;
let cli: Cli;
let name: string;

beforeAll(async () => {
  local = await startLocal();
  local.server.removeAllListeners("request");
  local.server.on("request", (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const id = String(request.headers["x-plan"]);
      received.set(id, { method: request.method ?? "", url: request.url ?? "", headers: request.headers, body: Buffer.concat(chunks) });
      const plan = plans.get(id);
      if (!plan) {
        response.statusCode = 404;
        response.end();
        return;
      }
      setTimeout(() => {
        response.statusCode = plan.status;
        for (const [header, value] of plan.headers) response.appendHeader(header, value);
        if (plan.length !== undefined) {
          response.setHeader("content-length", plan.length);
          response.end(plan.body);
          return;
        }
        const middle = Math.floor(plan.body.byteLength / 2);
        response.write(plan.body.subarray(0, middle));
        response.end(plan.body.subarray(middle));
      }, plan.delayMs);
    });
  });
  name = uniqueName("prop");
  cli = await startCli([String(local.port), "--name", name]);
});

afterAll(async () => {
  cli?.stop();
  await local?.close();
});

function send(host: string, path: string, init: { method: string; headers: OutgoingHttpHeaders; body?: Buffer; chunked?: boolean }): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: OutgoingHttpHeaders = { ...init.headers, host };
    if (init.body !== undefined && init.chunked) headers["transfer-encoding"] = "chunked";
    if (init.body !== undefined && !init.chunked) headers["content-length"] = String(init.body.byteLength);
    const request = httpRequest({ host: "127.0.0.1", port: serverPort, path, method: init.method, headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("end", () => {
        clearTimeout(deadline);
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) });
      });
      response.on("error", (error) => {
        clearTimeout(deadline);
        reject(error);
      });
    });
    const deadline = setTimeout(() => request.destroy(new Error(`${init.method} ${host}${path} did not finish in time`)), requestDeadlineMs);
    request.on("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    if (init.body !== undefined && init.chunked) {
      const middle = Math.floor(init.body.byteLength / 2);
      request.write(init.body.subarray(0, middle));
      request.write(init.body.subarray(middle));
    } else if (init.body !== undefined) {
      request.write(init.body);
    }
    request.end();
  });
}

function openSocket(url: string, protocols: string[], headers: Record<string, string>): WebSocket {
  return new WebSocket(url, protocols, { headers, handshakeTimeout: requestDeadlineMs });
}

function largeBytes(min: number, max: number): fc.Arbitrary<Buffer> {
  return fc.record({ length: fc.integer({ min, max }), seed: fc.integer({ min: 0, max: 255 }) }).map(({ length, seed }) => {
    const buffer = Buffer.alloc(length);
    for (let index = 0; index < length; index++) buffer[index] = (index * 31 + seed) % 256;
    return buffer;
  });
}

const tokenName = fc.stringMatching(/^[a-z][a-z0-9-]{0,12}$/).map((value) => `x-p-${value}`);
const headerValue = fc.stringMatching(/^[!-~]([ -~]{0,40}[!-~])?$/);
const pathText = fc.stringMatching(/^(\/[A-Za-z0-9._~!$&'()*+,;=:@-]{0,12}){1,4}(\?[A-Za-z0-9._~=&-]{1,20})?$/);
const bytes = fc.oneof(
  fc.uint8Array({ maxLength: 64 }).map((array) => Buffer.from(array)),
  largeBytes(65_000, 70_000)
);
const bodylessStatuses = new Set([204, 205, 304]);

const exchange = fc.record({
  method: fc.constantFrom("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "PROPFIND", "PURGE"),
  path: pathText,
  requestHeaders: fc.uniqueArray(fc.tuple(tokenName, headerValue), { maxLength: 6, selector: ([header]) => header }),
  repeatedRequestHeader: fc.tuple(headerValue, headerValue),
  requestBody: fc.option(bytes, { nil: undefined }),
  chunked: fc.boolean(),
  status: fc.oneof(fc.constantFrom(200, 201, 204, 205, 206, 301, 302, 304, 400, 404, 418, 500, 503), fc.integer({ min: 200, max: 599 })),
  responseHeaders: fc.array(
    fc.tuple(
      tokenName.map((header) => header.toUpperCase()),
      headerValue
    ),
    { maxLength: 6 }
  ),
  repeatedResponseHeader: fc.tuple(headerValue, headerValue),
  responseBody: bytes,
  chunkedResponse: fc.boolean(),
  delayMs: fc.integer({ min: 0, max: 30 })
});

type Exchange = typeof exchange extends fc.Arbitrary<infer Sample> ? Sample : never;

function expectedHeaders(headers: [string, string][]): Map<string, string> {
  const joined = new Map<string, string>();
  for (const [header, value] of headers) {
    const key = header.toLowerCase();
    const previous = joined.get(key);
    joined.set(key, previous === undefined ? value : `${previous}, ${value}`);
  }
  return joined;
}

async function roundTrip(sample: Exchange, host = `${name}.${tunnelDomain}`): Promise<void> {
  const id = uniqueName("plan");
  const canHaveBody = sample.method !== "GET" && sample.method !== "HEAD";
  const requestBody = canHaveBody ? sample.requestBody : undefined;
  const responseHasBody = !bodylessStatuses.has(sample.status) && sample.method !== "HEAD";
  const responseBody = responseHasBody ? sample.responseBody : Buffer.alloc(0);
  const fixedLength = !bodylessStatuses.has(sample.status) && !sample.chunkedResponse;
  const length = fixedLength ? sample.responseBody.byteLength : undefined;
  const responseHeaders: [string, string][] = [...sample.responseHeaders, ["X-Repeated", sample.repeatedResponseHeader[0]], ["x-REPEATED", sample.repeatedResponseHeader[1]]];
  plans.set(id, { status: sample.status, headers: responseHeaders, body: responseBody, length, delayMs: sample.delayMs });
  const headers: OutgoingHttpHeaders = { "x-plan": id, "X-Repeated": sample.repeatedRequestHeader };
  for (const [header, value] of sample.requestHeaders) headers[header] = value;
  try {
    const answer = await send(host, sample.path, { method: sample.method, headers, body: requestBody, chunked: sample.chunked });
    const seen = received.get(id);
    assert.ok(seen, `local server never saw ${sample.method} ${sample.path}`);
    assert.equal(seen.method, sample.method);
    const normalised = new URL(`http://beam.test${sample.path}`);
    assert.equal(seen.url, normalised.pathname + normalised.search);
    for (const [header, value] of sample.requestHeaders) assert.equal(seen.headers[header], value, header);
    assert.equal(seen.headers["x-repeated"], sample.repeatedRequestHeader.join(", "));
    assert.ok(seen.body.equals(requestBody ?? Buffer.alloc(0)), "request body changed in the tunnel");
    assert.equal(answer.status, sample.status);
    for (const [header, value] of expectedHeaders(responseHeaders)) assert.equal(answer.headers[header], value, header);
    if (responseHasBody && length !== undefined) assert.equal(answer.headers["content-length"], String(length), `${sample.method} ${sample.status} lost its content length`);
    assert.ok(answer.body.equals(responseBody), `response body changed: ${answer.body.byteLength} bytes, expected ${responseBody.byteLength}`);
  } finally {
    plans.delete(id);
    received.delete(id);
  }
}

test("requests and responses cross the tunnel byte for byte", async () => {
  await fc.assert(
    fc.asyncProperty(exchange, (sample) => roundTrip(sample)),
    { numRuns: 60 }
  );
});

test("concurrent requests never receive each other's responses", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(exchange, { minLength: 2, maxLength: 12 }), async (samples) => {
      await Promise.all(samples.map((sample) => roundTrip(sample)));
    }),
    { numRuns: 8 }
  );
});

test("WebSocket messages arrive in order and intact", async () => {
  const message = fc.oneof(
    fc.string({ maxLength: 2000, unit: "binary" }).map((text) => ({ binary: false, data: Buffer.from(text) })),
    fc.uint8Array({ maxLength: 64 }).map((array) => ({ binary: true, data: Buffer.from(array) })),
    largeBytes(250_000, 300_000).map((data) => ({ binary: true, data }))
  );
  await fc.assert(
    fc.asyncProperty(fc.array(message, { minLength: 1, maxLength: 8 }), async (messages) => {
      const socket = openSocket(`ws://127.0.0.1:${serverPort}/socket`, [], { host: `${name}.${tunnelDomain}` });
      try {
        await new Promise((resolve, reject) => {
          socket.once("open", resolve);
          socket.once("error", reject);
        });
        const replies: { binary: boolean; data: Buffer }[] = [];
        socket.on("message", (data, binary) => replies.push({ binary, data: Buffer.from(data as Buffer) }));
        for (const sample of messages) socket.send(sample.data, { binary: sample.binary });
        await waitFor(
          () => (replies.length === messages.length ? true : undefined),
          () => `got ${replies.length} of ${messages.length} replies`
        );
        messages.forEach((sample, index) => {
          const expected = sample.binary ? sample.data : Buffer.concat([Buffer.from("echo:"), sample.data]);
          assert.equal(replies[index].binary, sample.binary);
          assert.ok(replies[index].data.equals(expected), `message ${index} changed`);
        });
      } finally {
        socket.terminate();
      }
    }),
    { numRuns: 15 }
  );
});

const validLabel = fc.stringMatching(namePattern).filter((label) => !reserved.includes(label));

test("connect accepts exactly the names the rules allow", async () => {
  const anyLabel = fc.oneof(validLabel, fc.constantFrom(...reserved), fc.stringMatching(/^[a-z0-9]{30,34}$/), fc.string({ maxLength: 40 }), fc.stringMatching(/^[a-zA-Z0-9-]{0,40}$/));
  await fc.assert(
    fc.asyncProperty(anyLabel, async (label) => {
      if (label === "" || label === "." || label === ".." || label.includes("/")) return;
      const answer = await send(tunnelDomain, `/${encodeURIComponent(label)}/connect`, { method: "GET", headers: {} });
      const detail = `${JSON.stringify(label)} answered ${answer.status} ${answer.body.toString()}`;
      if (reserved.includes(label)) assert.equal(answer.status, 422, detail);
      else if (namePattern.test(label)) assert.equal(answer.status, 426, detail);
      else assert.ok(answer.status === 400 && answer.body.toString().startsWith("Names use"), detail);
    }),
    { numRuns: 120 }
  );
});

test("any host under the tunnel domain reaches its beam, never the homepage", async () => {
  const dots = fc.integer({ min: 0, max: 2 }).map((count) => ".".repeat(count));
  await fc.assert(
    fc.asyncProperty(validLabel, fc.option(validLabel, { nil: undefined }), dots, async (label, extra, trailing) => {
      const host = extra === undefined ? `${label}.${tunnelDomain}${trailing}` : `${extra}.${label}.${tunnelDomain}${trailing}`;
      const answer = await send(host, "/", { method: "GET", headers: {} });
      assert.doesNotMatch(answer.body.toString(), /^beam: /, `${host} served the homepage`);
      if (extra === undefined) assert.equal(answer.status, 502, `${host} answered ${answer.status}`);
      else assert.equal(answer.status, 404, `${host} answered ${answer.status}`);
    }),
    { numRuns: 60 }
  );
  await fc.assert(
    fc.asyncProperty(exchange, fc.integer({ min: 1, max: 2 }), (sample, count) => roundTrip(sample, `${name}.${tunnelDomain}${".".repeat(count)}`)),
    { numRuns: 10 }
  );
});

test("no other CLI can take a beam that is in use", async () => {
  const outsider = await runCli([String(local.port), "--name", name]);
  assert.equal(outsider.code, 1);
  assert.match(outsider.output, /already in use/);
  await fc.assert(
    fc.asyncProperty(fc.stringMatching(/^[a-f0-9]{64}$/), fc.constantFrom("", "beam"), async (token, protocol) => {
      const socket = openSocket(`ws://127.0.0.1:${serverPort}/${name}/connect`, protocol ? [protocol] : [], { authorization: `Bearer ${token}` });
      const status = await new Promise<number>((resolve) => {
        socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
        socket.once("open", () => resolve(101));
        socket.once("error", () => resolve(0));
      });
      socket.terminate();
      assert.equal(status, 409);
    }),
    { numRuns: 20 }
  );
  const stillMine: Exchange = {
    method: "GET",
    path: "/still-mine",
    requestHeaders: [],
    repeatedRequestHeader: ["a", "b"],
    requestBody: undefined,
    chunked: false,
    status: 200,
    responseHeaders: [],
    repeatedResponseHeader: ["a", "b"],
    responseBody: Buffer.from("mine"),
    chunkedResponse: false,
    delayMs: 0
  };
  await roundTrip(stillMine);
});

test("a dropped beam stays with its owner until it reconnects", async () => {
  const owned = await startLocal();
  const relay = await startRelay();
  const victim = uniqueName("held");
  const owner = await startCli([String(owned.port), "--name", victim], { baseUrl: relay.url });
  try {
    relay.refuseNew(true);
    relay.connections[0].upstream.terminate();
    await waitFor(
      async () => ((await send(`${victim}.${tunnelDomain}`, "/", { method: "GET", headers: {} })).status === 502 ? true : undefined),
      () => "The dropped beam did not go offline"
    );
    const stranger = await runCli([String(local.port), "--name", victim]);
    assert.equal(stranger.code, 1);
    assert.match(stranger.output, /held for its owner to reconnect; try again in ([1-9]|[12]\d|30) seconds/);
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[a-f0-9]{64}$/), async (token) => {
        const socket = openSocket(`ws://127.0.0.1:${serverPort}/${victim}/connect`, [], { authorization: `Bearer ${token}` });
        const refusal = await new Promise<{ status: number; retryAfter: number }>((resolve) => {
          socket.once("unexpected-response", (_request, response) => resolve({ status: response.statusCode ?? 0, retryAfter: Number(response.headers["retry-after"]) }));
          socket.once("open", () => resolve({ status: 101, retryAfter: 0 }));
          socket.once("error", () => resolve({ status: 0, retryAfter: 0 }));
        });
        socket.terminate();
        assert.equal(refusal.status, 409);
        assert.ok(refusal.retryAfter >= 1 && refusal.retryAfter <= 30, `Retry-After ${refusal.retryAfter}`);
      }),
      { numRuns: 20 }
    );
    relay.refuseNew(false);
    const answer = await waitFor(
      async () => {
        const reply = await send(`${victim}.${tunnelDomain}`, "/", { method: "GET", headers: {} });
        return reply.status === 200 ? reply : undefined;
      },
      () => `The owner did not get its beam back\n${owner.output()}`,
      20_000
    );
    assert.equal(JSON.parse(answer.body.toString()).host, `localhost:${owned.port}`);
  } finally {
    owner.stop();
    await relay.close();
    await owned.close();
  }
}, 40_000);

test("the command after -- gets its arguments exactly as typed", async () => {
  const character = fc.constantFrom("a", "Z", " ", "'", '"', "\\", "$", "`", ";", "*", "&", "|", "-", "é", "😀", "\t");
  await fc.assert(
    fc.asyncProperty(fc.array(fc.string({ unit: character, maxLength: 12 }), { minLength: 1, maxLength: 4 }), async (args) => {
      const probe = await startLocal();
      const port = probe.port;
      await probe.close();
      const runName = uniqueName("args");
      const folder = mkdtempSync(join(tmpdir(), "beam-args-"));
      const script = join(folder, "server.cjs");
      writeFileSync(script, `require('http').createServer((q, r) => r.end(JSON.stringify(process.argv.slice(2)))).listen(${port}, '127.0.0.1')`);
      let runCliProcess: Cli | undefined;
      try {
        runCliProcess = await startCli([String(port), "--name", runName, "--", "node", script, ...args]);
        const answer = await send(`${runName}.${tunnelDomain}`, "/", { method: "GET", headers: {} });
        assert.deepEqual(JSON.parse(answer.body.toString()), args);
      } finally {
        try {
          const started = runCliProcess;
          if (started) {
            started.stop();
            await waitFor(
              () => (started.process.exitCode !== null || started.process.signalCode !== null ? true : undefined),
              () => "CLI did not exit"
            );
          }
        } finally {
          rmSync(folder, { recursive: true, force: true });
        }
      }
    }),
    { numRuns: 3 }
  );
}, 60_000);
