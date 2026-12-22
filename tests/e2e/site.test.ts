import { strict as assert } from "node:assert";
import { test } from "vite-plus/test";
import { baseUrl, traffic } from "../helpers/beam";

test("browsers get the homepage and curl gets usage text", async () => {
  const page = await fetch(baseUrl, { headers: { Accept: "text/html" } });
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  const html = await page.text();
  assert.match(html, /<h1>Share local servers through public HTTPS URLs\.<\/h1>/);
  assert.match(html, /<p hidden id="automation">Agents and automation:/);
  assert.ok(html.indexOf("beam 3000") < html.indexOf("<details>"), "everyday commands come before the hidden details");
  assert.doesNotMatch(html, /owner token|beam config/);

  const text = await (await fetch(baseUrl)).text();
  assert.match(text, /^beam: Share local servers through public HTTPS URLs\.\n\nAgents and automation:/);
  assert.match(text, /beam 3000 -- npm run dev/);
});

test("automation gets the guide wherever it looks for it", async () => {
  const guide = await (await fetch(baseUrl)).text();
  const negotiated = await fetch(baseUrl, { headers: { Accept: "text/markdown, text/html;q=0.9" } });
  assert.equal(await negotiated.text(), guide);
  assert.equal(await (await fetch(`${baseUrl}/llms.txt`)).text(), guide);
  assert.match(await (await fetch(`${baseUrl}/nope`)).text(), /llms\.txt/);
  assert.match(await (await fetch(`${baseUrl}/install.sh`)).text(), /^#!\/bin\/sh/);
});

test("a shared app serves its own icons, not beam's", async () => {
  const icon = await fetch(`${baseUrl}/favicon.png`);
  assert.equal(icon.headers.get("content-type"), "image/png");
  assert.equal((await traffic("nobody", "/favicon.png")).text, "This beam is offline\n");
});
