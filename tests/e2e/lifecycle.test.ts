import { strict as assert } from "node:assert";
import { test } from "vite-plus/test";
import { runCli } from "../helpers/beam";

test("a mistyped command is refused instead of shared", async () => {
  const typo = await runCli(["status"]);
  assert.equal(typo.code, 1);
  assert.match(typo.output, /status is not a port or an address/);
});
