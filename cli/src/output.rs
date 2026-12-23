use crate::running::{Beam, Listed};
use std::borrow::Cow;
use std::fmt::{self, Display};
use std::io::IsTerminal;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::Duration;

static COLOR: LazyLock<bool> = LazyLock::new(|| {
    std::io::stdout().is_terminal()
        && std::env::var_os("NO_COLOR").is_none()
        && !std::env::var("TERM").is_ok_and(|term| term == "dumb")
});

static REQUESTS_TO_STDERR: AtomicBool = AtomicBool::new(false);

pub fn dim(text: &str) -> Cow<'_, str> {
    if *COLOR {
        Cow::Owned(format!("\x1b[90m{text}\x1b[0m"))
    } else {
        Cow::Borrowed(text)
    }
}

pub fn note(message: &str) {
    eprintln!("{}", dim(message));
}

pub fn started(beam: Beam, json: bool, stop: &str) -> anyhow::Result<()> {
    let started = Listed::from(beam);
    let target = started.beam.target.trim_start_matches("http://");
    if json {
        REQUESTS_TO_STDERR.store(true, Ordering::Relaxed);
        println!("{}", serde_json::to_string(&started)?);
    } else {
        println!("{} → {target}", started.beam.url);
    }
    if !started.listening {
        note(&format!(
            "Nothing is listening on {target}. Check that your app is running; visitors get a 502 until it answers"
        ));
    }
    if json {
        return Ok(());
    }
    if let Some(log) = &started.beam.log {
        note(&format!("App output and requests: {}", log.display()));
    }
    note(&format!("Stop anytime: {stop}"));
    Ok(())
}

pub fn request(method: &str, path: &str, status: u16, detail: impl Display) {
    let line = if *COLOR {
        format!("{method:<7} {status:<4} {path} \x1b[90m{detail}\x1b[0m")
    } else {
        format!("{method:<7} {status:<4} {path} {detail}")
    };
    if REQUESTS_TO_STDERR.load(Ordering::Relaxed) {
        eprintln!("{line}");
    } else {
        println!("{line}");
    }
}

struct Elapsed(Duration);

impl Display for Elapsed {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let millis = self.0.as_millis();
        if millis < 1000 {
            write!(formatter, "{millis}ms")
        } else {
            write!(formatter, "{:.1}s", self.0.as_secs_f64())
        }
    }
}

pub fn duration(elapsed: Duration) -> impl Display {
    Elapsed(elapsed)
}
