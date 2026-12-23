<div align="center">

<img src="public/apple-touch-icon.png" width="72" height="72" alt="beam">

# beam

**Share local servers through public HTTPS URLs.**

[![Deploy](https://github.com/Stoffbergie/beam/actions/workflows/deploy.yml/badge.svg)](https://github.com/Stoffbergie/beam/actions/workflows/deploy.yml)
[![Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-111?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Homebrew](https://img.shields.io/badge/brew-stoffbergie%2Ftap%2Fbeam-111?logo=homebrew&logoColor=white)](#install)
[![License: MIT](https://img.shields.io/badge/license-MIT-111)](./LICENSE)

[Website](https://beam.stoff.dev) · [How it works](#how-it-works) · [Issues](https://github.com/Stoffbergie/beam/issues)

</div>

---

Run one command and your local server has a public https URL. Show a teammate your work in progress, test on your phone, or point an OAuth callback at it.

<img src="docs/demo.svg" alt="beam 3000 shares localhost:3000, then curl fetches it through the public URL">

Catching or replaying webhooks? That's [hook](https://github.com/Stoffbergie/hook).

## Features

- **One command.** `beam 3000` gives localhost:3000 a public URL. Add `-- npm run dev` and beam starts the app and waits for the port first.
- **Hot reload works.** WebSockets pass straight through, so dev servers behave like they do locally.
- **Streams both ways.** Large uploads and downloads stream instead of buffering.
- **Reconnects on its own.** Laptop sleeps, Wi-Fi drops, beam picks up the same URL where it left off.

## Install

```sh
brew install stoffbergie/tap/beam
```

Without Homebrew, on any Linux or macOS, x86_64 or ARM64:

```sh
curl -fsSL https://beam.stoff.dev/install.sh | sh
```

It installs to `~/.local/bin`; for another folder end the command with `| BEAM_INSTALL_DIR=/usr/local/bin sh`. The [releases](https://github.com/Stoffbergie/beam/releases/latest) hold the same archives. On Linux the `musl` ones run anywhere and the `gnu` ones need glibc 2.39 or newer.

## Use

| Do this                     | With                                |
| --------------------------- | ----------------------------------- |
| Share localhost:3000        | `beam 3000`                         |
| Start an app and share it   | `beam 3000 -- npm run dev`          |
| Pick an available URL       | `beam 3000 --name app`              |
| Share another local address | `beam 127.0.0.1:8080`               |
| Share in the background     | `beam 3000 --background`            |
| Get the URL in a script     | `beam 3000 --background --json`     |
| See what is running         | `beam ls`                           |
| Stop a beam                 | `beam stop app` or `beam stop 3000` |

## Security

Anyone can start a beam without an account or token setup. Anyone with its URL can access your local server. An active beam cannot be replaced by someone else. If its connection drops, its name is held for 30 seconds so beam can reconnect; stopping beam frees the name at once. Nothing is stored: requests pass straight through to your machine, and a URL shows an offline page as soon as beam stops.

## Limits

| Item          | Limit                         |
| ------------- | ----------------------------- |
| Response wait | 100 seconds                   |
| One upload    | 100 MB                        |
| Lifetime      | While the beam CLI is running |

## How it works

```mermaid
sequenceDiagram
    participant Visitor as "Browser or webhook"
    participant Beam as "Worker + Durable Object"
    participant CLI as "beam CLI"
    participant App as "localhost:3000"

    CLI->>Beam: "WebSocket (automatic connection key)"
    Visitor->>Beam: "GET https://app.beam.stoff.dev/"
    Beam->>CLI: "request + body"
    CLI->>App: "GET /"
    App-->>CLI: "response"
    CLI-->>Beam: "status, headers, body"
    Beam-->>Visitor: "response"
```

One Cloudflare Worker serves the website and every `*.beam.stoff.dev` URL. Each beam is a Durable Object that relays traffic to the CLI over one WebSocket. The CLI is a small Rust binary that forwards each request to your local server and streams the response back.

## Development

Requires [Vite+](https://viteplus.dev) and Rust.

```sh
vp install
vp dev
cargo run --manifest-path cli/Cargo.toml -- --help
```

| Command        | What it does                                                           |
| -------------- | ---------------------------------------------------------------------- |
| `vp dev`       | Run the Worker locally                                                 |
| `vp run check` | Format, lint and type-check both halves, then run the end-to-end tests |
| `vp test`      | End-to-end tests with the real Worker, the real CLI and local servers  |
| `vp build`     | Build the Worker for deployment                                        |

Pushing to `main` runs the checks, deploys to Cloudflare and smoke-tests production. Pushing a `v*` tag builds the CLI for macOS, Linux and Windows, and the Homebrew tap picks up the new release within the hour.

## License

[MIT](./LICENSE) © Dirk Beukes
