import { reservedNames } from "./names";

const SOURCE_URL = "https://github.com/Stoffbergie/beam";
const TAGLINE = "Share local servers through public HTTPS URLs.";
const HTML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

const STYLE = `
:root{--bg:#fafafa;--fg:#171717;--muted:#737373;--line:#e5e5e5;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0a0a0a;--fg:#ededed;--muted:#8f8f8f;--line:#262626}}
*{box-sizing:border-box;margin:0;padding:0}
html{background:var(--bg);color:var(--fg);font:14px/1.7 ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;-webkit-text-size-adjust:100%}
body{max-width:52rem;margin:0 auto;padding:14vh 1.5rem 6rem}
a{color:inherit;text-decoration-color:var(--muted);text-underline-offset:3px}
header{margin-bottom:3.5rem;display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:.5rem 1.5rem}
header .brand{display:flex;align-items:baseline;gap:.5rem;color:var(--muted);white-space:nowrap}
header .brand a{text-decoration:none}
header .brand .current{color:var(--fg);font-weight:600}
header nav{color:var(--muted);white-space:nowrap}
h1{font-size:1rem;font-weight:600;overflow-wrap:anywhere}
h2{margin:3rem 0 .75rem;color:var(--muted);font-size:.75rem;font-weight:400;letter-spacing:.08em;text-transform:uppercase}
p{color:var(--muted)}
dt,code{font:inherit;overflow-wrap:anywhere;user-select:all}
footer{margin-top:4rem}
.commands{display:grid;grid-template-columns:minmax(0,1fr) 14.5rem;gap:.8rem 2rem}
.commands dd{margin:0;color:var(--muted)}
details{margin-top:2.5rem}
summary{color:var(--muted);cursor:pointer}
details p{margin-top:2rem}
@media(max-width:600px){.commands{grid-template-columns:1fr;gap:0}.commands dd{margin-bottom:1rem}}
:focus-visible{outline:2px solid var(--fg);outline-offset:3px}
`;

type Row = [command: string, label: string, description: string];
type Section = { title: string; rows: Row[] };

const AUTOMATION_GUIDANCE =
  "Agents and automation: run beam 3000 --background --json. It returns once the URL is public and prints one JSON object with url, name, target, pid, log and listening. log is the file with your app's output and the requests; listening is false while nothing answers on your port. Stop it with beam stop 3000. No account or setup. Anyone with the URL can reach that local server while beam runs, so share only what you mean to and stop it when done. To catch or replay webhooks, use hook.stoff.dev instead.";

function usage(origin: string, domain: string): Section[] {
  return [
    {
      title: "Install",
      rows: [
        ["brew install stoffbergie/tap/beam", "With Homebrew", "macOS or Linux with Homebrew."],
        [`curl -fsSL ${origin}/install.sh | sh`, "Without Homebrew", "Any Linux or macOS, x86_64 or ARM64. Installs to ~/.local/bin; for another folder use | BEAM_INSTALL_DIR=/usr/local/bin sh."]
      ]
    },
    {
      title: "Use",
      rows: [
        ["beam 3000", "Share a port", `Give localhost:3000 a public https URL on ${domain} until Ctrl+C. WebSockets and streaming work, so hot reload does too.`],
        [
          "beam 3000 -- npm run dev",
          "Start and share",
          "Start the command, wait for the port to open, then share it. beam does not set PORT, and it refuses a port that something else already uses. Stopping beam stops the app."
        ],
        ["beam 3000 --name app", "Pick the URL", `Use https://app.${domain} instead of a random name, if it is free.`],
        ["beam 3000 --background", "Keep it running", "Return once the URL is public and keep sharing. Works with --name, --json and -- too."],
        ["beam ls", "See what runs", "List the beams running on this machine with their URLs, also as --json."],
        ["beam stop app", "Stop one", "Stop a beam by name, port or URL, and the app it started. beam stop --all stops every one."]
      ]
    },
    {
      title: "More",
      rows: [["beam http://127.0.0.1:8080", "Share any local URL", "Share a host and port other than localhost, or a local https server."]]
    }
  ];
}

function facts(domain: string): string[] {
  return [
    'A URL works while beam is running. Once beam stops, it says "This beam is offline" right away, with a 502 for tools and a 503 for browsers.',
    "You can restart your server at any time: the URL stays, and visitors get a 502 until the port is back.",
    `If your app only accepts known hosts, pick the name first and allow app.${domain} before you start the app. Your app sees Host: localhost:3000 and X-Forwarded-Host: app.${domain}.`,
    "One upload can be up to 100 MB, and a request waits up to 100 seconds for your server to answer.",
    `Names are 1-32 lowercase letters, digits and dashes. Reserved: ${reservedNames.join(", ")}.`,
    "A name in use is refused. If beam crashes, run it again on the same machine with the same --name, even one beam picked for you, and it gets its URL straight back. For anyone else the name stays held for 30 seconds. beam stop frees it at once.",
    "To move a URL to another port, run beam stop app and then beam 4000 --name app. Visitors notice for about a second."
  ];
}

export function homeText(origin: string, domain: string): string {
  const lines = [`beam: ${TAGLINE}`, "", AUTOMATION_GUIDANCE, ""];
  for (const section of usage(origin, domain)) {
    lines.push(section.title.toUpperCase());
    const width = Math.max(...section.rows.map(([command]) => command.length));
    for (const [command, , description] of section.rows) lines.push(`  ${command.padEnd(width)}  # ${description}`);
    lines.push("");
  }
  lines.push("GOOD TO KNOW", ...facts(domain).map((fact) => `  - ${fact}`), "");
  return lines.join("\n");
}

export function homePage(origin: string, domain: string): string {
  const sections = usage(origin, domain).map((section) => {
    const rows = section.rows.map(([command, label, description]) => `<dt>${escapeHtml(command)}</dt><dd>${escapeHtml(label)}<span hidden> ${escapeHtml(description)}</span></dd>`).join("");
    return `<h2>${section.title}</h2><dl class="commands">${rows}</dl>`;
  });
  return layout(
    `beam · ${TAGLINE}`,
    `<h1>${TAGLINE}</h1>
<p hidden id="automation">${escapeHtml(AUTOMATION_GUIDANCE)}</p>
${sections.slice(0, 2).join("")}
<details><summary>More options</summary>${sections.slice(2).join("")}${facts(domain)
      .map((fact) => `<p>${escapeHtml(fact)}</p>`)
      .join("")}</details>
<footer><p><a href="${SOURCE_URL}">Source</a> · <a href="/llms.txt">Agent guide</a></p></footer>
<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: "beam", url: `${origin}/`, description: TAGLINE })}</script>`,
    {
      description: TAGLINE,
      url: `${origin}/`,
      image: `${origin}/social/beam.png`,
      index: true
    }
  );
}

export function offlinePage(host: string): string {
  const home = host.slice(host.indexOf(".") + 1);
  return layout(`${host} · beam`, `<h1>This beam is offline</h1>\n<p>Nothing is forwarding to it right now. Try again in a moment.</p>`, {
    description: "This beam is offline.",
    assets: `https://${home}`
  });
}

export const notFoundPage = layout("Not found · beam", `<h1>Not found</h1>\n<p>Nothing is beaming here.</p>`, { description: "Nothing is beaming here." });

function layout(title: string, body: string, metadata: { description: string; assets?: string; url?: string; image?: string; index?: boolean }): string {
  const social =
    metadata.url && metadata.image
      ? `<link rel="canonical" href="${escapeHtml(metadata.url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="beam">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(metadata.description)}">
<meta property="og:url" content="${escapeHtml(metadata.url)}">
<meta property="og:image" content="${escapeHtml(metadata.image)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${escapeHtml(TAGLINE)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(metadata.description)}">
<meta name="twitter:image" content="${escapeHtml(metadata.image)}">`
      : "";
  return `<!doctype html>
<html lang="en" prefix="og: https://ogp.me/ns#">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(metadata.description)}">
<meta name="robots" content="${metadata.index ? "index, follow" : "noindex, nofollow"}">
${social}
<link rel="icon" href="${metadata.assets ?? ""}/favicon.png" type="image/png">
<link rel="apple-touch-icon" href="${metadata.assets ?? ""}/apple-touch-icon.png">
<style>${STYLE}</style>
</head>
<body>
<header><div class="brand"><a href="https://stoff.dev">stoff.dev</a><span>/</span><a class="current" href="${metadata.assets ? `${metadata.assets}/` : "/"}">beam</a></div><nav aria-label="Other tools"><a href="https://keep.stoff.dev">keep</a> · <a href="https://site.stoff.dev">site</a> · <a href="https://hook.stoff.dev">hook</a> · <a href="https://reach.stoff.dev">reach</a></nav></header>
<main>
${body}
</main>
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ENTITIES[character]);
}
