use anyhow::{Context, Result};
use clap::{Parser, Subcommand};

mod api;
mod background;
mod forward;
mod output;
mod running;

use running::Listed;

const NOTHING_RUNNING: &str = "No beams are running on this machine";

const EXAMPLES: &str = "Examples:
  beam 3000                      Give localhost:3000 a public URL until Ctrl+C
  beam 3000 --background         Print the public URL and return; stop it with beam stop 3000
  beam 3000 --background --json  The same, as {\"name\",\"url\",\"target\",\"pid\",\"log\",\"listening\"}
  beam 3000 --name app           Use a fixed URL like app.beam.stoff.dev
  beam 3000 -- npm run dev       Start the app, wait for the port, then share it; stopping beam stops the app
  beam ls                        List the beams running on this machine
  beam stop app                  Stop one by name, port or URL; beam stop --all stops every one

In the background, log is the file with your app's output and the requests; listening is false
while nothing answers on your port.
Restart your server whenever you like: the URL stays up and answers 502 until the port is back.
Once beam stops, the URL says \"This beam is offline\" right away (502, or 503 in a browser).
Running beam 3000 twice gives two URLs; beam stop 3000 stops both.
To move a URL to another port, run beam stop app and then beam 4000 --name app.
Your app sees Host: localhost:3000 and X-Forwarded-Host: app.beam.stoff.dev. If it only accepts
known hosts, pick a --name and allow that hostname before you start the app.
Uploads through the URL are limited to 100 MB each. More: https://beam.stoff.dev
Set BEAM_URL to use another server. Catching webhooks? Use hook: https://hook.stoff.dev";

#[derive(Parser)]
#[command(
    name = "beam",
    version,
    about = "Share local servers through public HTTPS URLs.",
    after_help = EXAMPLES,
    args_conflicts_with_subcommands = true,
    subcommand_negates_reqs = true
)]
struct Cli {
    #[command(subcommand)]
    command: Option<Task>,

    #[command(flatten)]
    share: Option<Share>,
}

#[derive(clap::Args)]
struct Share {
    #[arg(help = "Local port or URL to share")]
    target: String,

    #[arg(short, long, help = "Fixed name for the URL instead of a random one")]
    name: Option<String>,

    #[arg(
        short,
        long,
        help = "Return once the URL is public and keep sharing in the background"
    )]
    background: bool,

    #[arg(long, help = "Print one JSON object on stdout; requests go to stderr")]
    json: bool,

    #[arg(last = true, help = "Command to start before sharing, after --")]
    run: Vec<String>,
}

#[derive(Subcommand)]
enum Task {
    #[command(about = "List the beams running on this machine", alias = "list")]
    Ls {
        #[arg(long, help = "Print a JSON array")]
        json: bool,
    },
    #[command(about = "Stop a beam started on this machine")]
    Stop {
        #[arg(
            required_unless_present = "all",
            conflicts_with = "all",
            help = "Name, port or URL of the beam"
        )]
        beam: Option<String>,

        #[arg(long, help = "Stop every beam on this machine")]
        all: bool,
    },
}

fn main() {
    if let Err(error) = run(Cli::parse()) {
        eprintln!("beam: {error:#}");
        std::process::exit(1);
    }
}

fn run(cli: Cli) -> Result<()> {
    match (cli.command, cli.share) {
        (Some(Task::Ls { json }), _) => list(json),
        (Some(Task::Stop { beam, .. }), _) => stop(beam.as_deref()),
        (None, Some(share)) if share.background && !background::is_child() => {
            let beam = background::start()?;
            let stop = format!("beam stop {}", beam.name);
            output::started(beam, share.json, &stop)
        }
        (None, Some(options)) => runtime()?.block_on(share(options)),
        (None, None) => unreachable!("clap requires a target or a subcommand"),
    }
}

fn list(json: bool) -> Result<()> {
    let beams: Vec<_> = running::list()?.into_iter().map(Listed::from).collect();
    if json {
        println!("{}", serde_json::to_string(&beams)?);
        return Ok(());
    }
    if beams.is_empty() {
        output::note(NOTHING_RUNNING);
    }
    for Listed { beam, listening } in beams {
        let state = if listening {
            ""
        } else {
            ", nothing is listening there"
        };
        println!("{} → {} (pid {}{state})", beam.url, beam.target, beam.pid);
    }
    Ok(())
}

fn stop(wanted: Option<&str>) -> Result<()> {
    let stopped = running::stop(wanted)?;
    if stopped.is_empty() {
        output::note(NOTHING_RUNNING);
    }
    for beam in stopped {
        println!("Stopped {}", beam.url);
    }
    Ok(())
}

fn runtime() -> Result<tokio::runtime::Runtime> {
    let mut runtime = tokio::runtime::Builder::new_multi_thread();
    if std::env::var_os("TOKIO_WORKER_THREADS").is_none() {
        let available = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1);
        runtime.worker_threads(available.min(2));
    }
    Ok(runtime.enable_all().build()?)
}

async fn share(options: Share) -> Result<()> {
    let target = forward::Target::parse(&options.target)?;
    let name = match options.name {
        Some(name) => name,
        None => api::random_name()?,
    };
    let token = match running::crashed_key(&name) {
        Some(key) => key,
        None => api::connection_token()?,
    };
    let mut app = None;
    if !options.run.is_empty() {
        forward::refuse_taken_port(&target).await?;
        output::note(&format!("Starting {}", options.run.join(" ")));
        let mut started = App::start(&options.run)?;
        if let Err(error) = forward::wait_for_port(&target, &mut started.process).await {
            started.stop().await;
            return Err(error);
        }
        app = Some(started);
    }

    let mut announced = forward::Announced::new(options.json);
    let interrupted = tokio::sync::Notify::new();
    let result = until_interrupted(
        forward::run(&name, &token, target, &mut announced, &interrupted),
        &interrupted,
    )
    .await;
    if let Some(mut app) = app {
        app.stop().await;
    }
    announced.finish();
    result
}

async fn until_interrupted(
    task: impl std::future::Future<Output = Result<()>>,
    stop: &tokio::sync::Notify,
) -> Result<()> {
    let mut task = std::pin::pin!(task);
    tokio::select! {
        result = &mut task => return result,
        _ = tokio::signal::ctrl_c() => {}
        _ = terminated() => {}
    }
    stop.notify_one();
    let _ = tokio::time::timeout(forward::CLOSE_WAIT, task).await;
    Ok(())
}

#[cfg(unix)]
async fn terminated() {
    use tokio::signal::unix::{signal, SignalKind};
    match signal(SignalKind::terminate()) {
        Ok(mut terminate) => {
            terminate.recv().await;
        }
        Err(_) => std::future::pending().await,
    }
}

#[cfg(not(unix))]
async fn terminated() {
    std::future::pending().await
}

fn command(run: &[String]) -> tokio::process::Command {
    let mut process = match run {
        [line] if cfg!(windows) => {
            let mut process = tokio::process::Command::new("cmd");
            process.arg("/C").arg(line);
            process
        }
        [line] => {
            let mut process = tokio::process::Command::new("sh");
            process.arg("-c").arg(line);
            process
        }
        [program, args @ ..] => {
            let mut process = tokio::process::Command::new(program);
            process.args(args);
            process
        }
        [] => unreachable!("command is only built when one was given"),
    };
    process
        .env_remove(background::CHILD)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    process.process_group(0);
    process
}

struct App {
    process: tokio::process::Child,
    #[cfg(unix)]
    guard: tokio::process::Child,
}

impl App {
    fn start(run: &[String]) -> Result<Self> {
        let process = command(run).spawn()?;
        #[cfg(unix)]
        let guard = guard(process.id().context("the command exited at once")?)?;
        Ok(Self {
            process,
            #[cfg(unix)]
            guard,
        })
    }

    async fn stop(&mut self) {
        #[cfg(unix)]
        if let Some(id) = self.process.id() {
            let group = -(id as i32);
            unsafe { libc::kill(group, libc::SIGTERM) };
            let whole_group_exits = async {
                let _ = self.process.wait().await;
                while unsafe { libc::kill(group, 0) } == 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            };
            let limit = std::time::Duration::from_secs(3);
            if tokio::time::timeout(limit, whole_group_exits)
                .await
                .is_err()
            {
                unsafe { libc::kill(group, libc::SIGKILL) };
            }
        }
        let _ = self.process.kill().await;
        #[cfg(unix)]
        let _ = self.guard.kill().await;
    }
}

#[cfg(unix)]
fn guard(app: u32) -> Result<tokio::process::Child> {
    let mut shell = tokio::process::Command::new("sh");
    shell
        .args(["-c", "cat; kill -TERM \"-$0\""])
        .arg(app.to_string())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .process_group(0);
    Ok(shell.spawn()?)
}
