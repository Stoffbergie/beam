import { strict as assert } from "node:assert";
import { test } from "vite-plus/test";
import { runCli, startCli, startLocal, waitFor } from "../helpers/beam";

const answers = (port: number) =>
  fetch(`http://127.0.0.1:${port}/`).then(
    () => true,
    () => false
  );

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

test("a mistyped command is refused instead of shared", async () => {
  const typo = await runCli(["status"]);
  assert.equal(typo.code, 1);
  assert.match(typo.output, /status is not a port or an address/);
  assert.equal((await runCli(["help"])).code, 0);
});
