import { strict as assert } from "node:assert";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vite-plus/test";
import { runCli, startCli, startLocal, waitFor } from "../helpers/beam";

const home = () => mkdtempSync(join(tmpdir(), "beam-home-"));
const answers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false
  );

test("a background beam that cannot start reports why and leaves nothing running", async () => {
  const options = { home: home() };
  const reserved = await runCli(["3000", "--name", "admin", "--background"], options);
  assert.equal(reserved.code, 1);
  assert.match(reserved.output, /^beam: that name is reserved/);
  const crashed = await runCli(["3999", "--background", "--", "node", "-e", "console.error('no database'); process.exit(3)"], options);
  assert.equal(crashed.code, 1);
  assert.match(crashed.output, /no database[\s\S]*before port 3999 opened/);
  assert.match((await runCli(["ls"], options)).output, /No beams are running/);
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

test("a mistyped command is refused instead of shared", async () => {
  const typo = await runCli(["status"]);
  assert.equal(typo.code, 1);
  assert.match(typo.output, /status is not a port or an address/);
  assert.equal((await runCli(["help"])).code, 0);
});
