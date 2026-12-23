Contract notes for this repo:

- beam is one Cloudflare Worker, one Durable Object per beam, and a Rust CLI. Keep it that way: no accounts and nothing stored. Webhook catching and replay live in Stoffbergie/hook.
- beam.stoff.dev serves the homepage and the CLI's `/<name>/connect` WebSocket. Every `<name>.beam.stoff.dev` URL is routed to the Durable Object named after it. The managed certificate for the beam.stoff.dev custom domain also covers `*.beam.stoff.dev`; removing that custom domain would remove the wildcard certificate too.
- Anyone can connect without an account or token setup. The CLI generates a fresh connection key per run so another client cannot replace an active beam; reconnects reuse that key. Stopping the CLI (Ctrl+C or SIGTERM) closes the tunnel with code 1000, which frees the name at once. After any other close the Durable Object holds the name for 30 seconds for that key only; other keys get 409 with `Retry-After`. The hold is in memory, so a restart of the Durable Object (a deploy) drops it. The CLI sends a WebSocket protocol ping every 15 seconds, which Cloudflare answers, and reconnects with the same key after 40 seconds without any frame. The CLI picks a random name unless given `--name`, and the Durable Object sends the public URL in a `hello` frame.
- Every running CLI keeps a locked file in `$XDG_STATE_HOME/beam` (`~/.local/state/beam`) with its URL, target, process id and connection key. `beam ls` and `beam stop` read those. The lock says the beam is alive, never the process id. An unlocked file is a crashed beam: the next run with that name reuses its key, so it gets past the 30-second hold.
- An app started with `--` has a guard shell that waits on a pipe from beam and stops the app's process group when beam is killed outright.
- With nothing connected, a beam URL answers 503 with an offline page for browsers and 502 text otherwise. Durable Objects from the old recording version clear their storage when their alarm fires.
- The CLI and the Durable Object speak JSON control frames plus binary frames of `[type u8][stream id u32 BE][payload]`: 1 request body, 2 response body, 3 WebSocket message. Change both sides together.
- In the Durable Object, streams must be read and written in the request context that created them. Response bodies are pull-based streams fed from an in-memory queue, and sockets that carry binary set `binaryType = "arraybuffer"`.
- The usage rows and facts in `src/pages.ts` are the documentation: the homepage, its hidden descriptions for agents, `/llms.txt` and the text that curl gets come from them. Keep them in step with the CLI's `--help`.
- Tunnel hosts never see beam's own files: the Worker runs before the assets in `public/`, and only beam.stoff.dev falls back to them. `public/install.sh` is the installer.
- Pages are monospace, monotone and framework-free, with system fonts only, matching keep.stoff.dev and reach.stoff.dev.
- Tests are end-to-end in `tests/e2e` against the real Worker with the real CLI and real local servers. Cover user workflows, not internals.
- `tests/e2e/properties.test.ts` holds fast-check properties run the same way: tunnel round trips, concurrency, WebSocket messages, name and host rules, takeover refusal, the hold after a dropped connection and `--` arguments. A fixed bug that generated inputs can reach gets a property there; a visitor disconnecting is checked on production instead, because the local harness does not pass client aborts to the Durable Object.

## CI runs on Jog

Jobs whose `runs-on` is `jog`, `jog-4vcpu`, `jog-8vcpu`, `jog-16vcpu`, or `jog-32vcpu` run on Jog (`https://usejog.com`), not on GitHub-hosted machines.
Keep them on Jog: never switch a failing job back to `ubuntu-latest` to make it pass.
If a job fails because a tool is missing, add a step that installs it.
Sizes, prices, and preinstalled tools: https://usejog.com/llms.txt
