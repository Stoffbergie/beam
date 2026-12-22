import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vite-plus/test";
import { runCli, startCli, startLocal, traffic, uniqueName, waitFor } from "../helpers/beam";

type Started = { name: string; url: string; target: string; pid: number; log: string; listening: boolean };

const home = () => mkdtempSync(join(tmpdir(), "beam-home-"));
const answers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false
  );

test("a background beam returns JSON once the URL works, is listed, and stops by port", async () => {
  const local = await startLocal();
  const options = { home: home() };
  const name = uniqueName("bg");
  try {
    const started = await runCli([String(local.port), "--name", name, "--background", "--json"], options);
    assert.equal(started.code, 0, started.output);
    const beam = JSON.parse(started.output) as Started;
    assert.equal(beam.url, `https://${name}.beam.test`);
    assert.equal(beam.listening, true);
    assert.equal((await traffic(name, "/")).status, 200);

    const listed = JSON.parse((await runCli(["ls", "--json"], options)).output) as Started[];
    assert.deepEqual(listed, [beam]);

    const stopped = await runCli(["stop", String(local.port)], options);
    assert.equal(stopped.output, `Stopped ${beam.url}\n`);
    assert.equal((await traffic(name, "/")).status, 502);
    assert.equal((await runCli(["ls", "--json"], options)).output, "[]\n");
    const plain = await runCli([String(local.port), "--name", name, "--background"], options);
    assert.match(plain.output, new RegExp(`Stop anytime: beam stop ${name}\\n`));
    assert.equal((await runCli(["stop", `localhost:${local.port}`], options)).code, 0);
    const again = await runCli(["stop", name], options);
    assert.equal(again.code, 1);
    assert.match(again.output, /no beam is running/);
  } finally {
    await runCli(["stop", "--all"], options);
    await local.close();
  }
});

test("a background beam that cannot start reports why and leaves nothing running", async () => {
  const options = { home: home() };
  const reserved = await runCli(["3000", "--name", "admin", "--background"], options);
  assert.equal(reserved.code, 1);
  assert.match(reserved.output, /^beam: that name is reserved/);
  const crashed = await runCli(["3999", "--background", "--", "node", "-e", "console.error('no database'); process.exit(3)"], options);
  assert.equal(crashed.code, 1);
  assert.match(crashed.output, /no database[\s\S]*before port 3999 opened/);
  assert.equal((await runCli(["ls", "--json"], options)).output, "[]\n");
});

test("sharing a port nobody listens on says so", async () => {
  const local = await startLocal();
  await local.close();
  const cli = await startCli([String(local.port)]);
  try {
    await waitFor(
      () => (cli.output().includes(`Nothing is listening on localhost:${local.port}.`) ? true : undefined),
      () => cli.output()
    );
  } finally {
    cli.stop();
  }
});

test("killing beam outright still stops the app it started", async () => {
  const probe = await startLocal();
  await probe.close();
  const line = `node -e "require('http').createServer((q, r) => r.end('app')).listen(${probe.port}, '127.0.0.1')"`;
  const cli = await startCli([String(probe.port), "--", line]);
  assert.equal(await answers(probe.port), true);
  cli.process.kill("SIGKILL");
  await waitFor(
    async () => ((await answers(probe.port)) ? undefined : true),
    () => "the app outlived beam"
  );
});

test("a command is not started when something else holds its port, and that something is not shared", async () => {
  const other = await startLocal();
  const options = { home: home() };
  try {
    const refused = await runCli([String(other.port), "--background", "--", "node", "-e", "setInterval(() => {}, 1000)"], options);
    assert.equal(refused.code, 1);
    assert.match(refused.output, new RegExp(`^beam: port ${other.port} is already in use`));
    assert.equal((await runCli(["ls", "--json"], options)).output, "[]\n");
    assert.equal(other.received.length, 0);
  } finally {
    await other.close();
  }
});

test("a background beam says where the app's output goes", async () => {
  const probe = await startLocal();
  await probe.close();
  const options = { home: home() };
  const app = `console.log("login code 1234"); require("http").createServer((q, r) => r.end("app")).listen(${probe.port}, "127.0.0.1")`;
  const started = await runCli([String(probe.port), "--background", "--json", "--", "node", "-e", app], options);
  try {
    const { log } = JSON.parse(started.output) as Started;
    assert.match(readFileSync(log, "utf8"), /login code 1234/);
  } finally {
    await runCli(["stop", "--all"], options);
  }
});

const slowApp = (port: number) => `process.on("SIGTERM", () => setTimeout(() => process.exit(), 1500)); require("http").createServer((q, r) => r.end("app")).listen(${port}, "127.0.0.1")`;

test("beam stop returns once an app started through npm has really stopped", async () => {
  const probe = await startLocal();
  await probe.close();
  const project = home();
  writeFileSync(join(project, "app.js"), slowApp(probe.port));
  writeFileSync(join(project, "package.json"), JSON.stringify({ scripts: { dev: "node app.js" } }));
  const options = { home: home() };
  try {
    for (const round of ["first", "second"]) {
      const started = await runCli([String(probe.port), "--background", "--", "npm", "--prefix", project, "run", "dev"], options);
      assert.equal(started.code, 0, `${round}: ${started.output}`);
      assert.equal((await runCli(["stop", "--all"], options)).code, 0);
      assert.equal(await answers(probe.port), false);
    }
  } finally {
    await runCli(["stop", "--all"], options);
  }
});

test("a name can move to another port while its old app is still shutting down", async () => {
  const [probe, next] = [await startLocal(), await startLocal()];
  await probe.close();
  const options = { home: home() };
  const name = uniqueName("move");
  try {
    await runCli([String(probe.port), "--name", name, "--background", "--", "node", "-e", slowApp(probe.port)], options);
    const stopping = runCli(["stop", name], options);
    await waitFor(
      async () => ((await traffic(name, "/")).status === 502 ? true : undefined),
      () => "the old beam stayed online"
    );
    const moved = await runCli([String(next.port), "--name", name, "--background", "--json"], options);
    assert.equal(moved.code, 0, moved.output);
    assert.match((await stopping).output, /^Stopped /);
    assert.equal((await traffic(name, "/")).status, 200);
    const listed = JSON.parse((await runCli(["ls", "--json"], options)).output) as Started[];
    assert.deepEqual(listed, [JSON.parse(moved.output)]);
  } finally {
    await runCli(["stop", "--all"], options);
    await next.close();
  }
});

test("a mistyped command is refused instead of shared", async () => {
  const typo = await runCli(["status"]);
  assert.equal(typo.code, 1);
  assert.match(typo.output, /status is not a port or an address/);
  assert.equal((await runCli(["help"])).code, 0);
});

test("after a crash the same command gets its name straight back, and others wait", async () => {
  const local = await startLocal();
  const owner = { home: home() };
  const name = uniqueName("crash");
  const share = [String(local.port), "--name", name, "--background", "--json"];
  try {
    const first = JSON.parse((await runCli(share, owner)).output) as Started;
    process.kill(first.pid, "SIGKILL");
    await waitFor(
      async () => ((await traffic(name, "/")).status === 502 ? true : undefined),
      () => "the crashed beam stayed online"
    );
    assert.equal((await runCli(["ls", "--json"], owner)).output, "[]\n");
    assert.match((await runCli(share)).output, /held for its owner/);
    const second = await runCli(share, owner);
    assert.equal(second.code, 0, second.output);
    assert.equal((await traffic(name, "/")).status, 200);
  } finally {
    await runCli(["stop", "--all"], owner);
    await local.close();
  }
});
