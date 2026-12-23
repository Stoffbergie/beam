use crate::running::{self, Beam};
use anyhow::{bail, Context, Result};
use std::fs::File;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const START_LIMIT: Duration = Duration::from_secs(90);
pub const CHILD: &str = "BEAM_BACKGROUND";

pub fn is_child() -> bool {
    std::env::var_os(CHILD).is_some()
}

pub fn log() -> Option<PathBuf> {
    is_child().then(|| running::log_path(std::process::id()).ok())?
}

pub fn start() -> Result<Beam> {
    let folder = running::folder()?;
    std::fs::create_dir_all(&folder)
        .with_context(|| format!("could not create {}", folder.display()))?;
    let starting = folder.join(format!("starting-{}.log", std::process::id()));
    let log = File::create(&starting)?;
    let mut command = Command::new(std::env::current_exe()?);
    command
        .args(std::env::args_os().skip(1))
        .env(CHILD, "1")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    detach(&mut command);
    let mut child = command.spawn()?;
    let path = running::log_path(child.id())?;
    std::fs::rename(&starting, &path)?;

    let started = Instant::now();
    loop {
        if let Some(beam) = running::find(child.id())? {
            return Ok(beam);
        }
        if child.try_wait()?.is_some() {
            let output = std::fs::read_to_string(&path).unwrap_or_default();
            let _ = std::fs::remove_file(&path);
            bail!("{}", output.trim().trim_start_matches("beam: "));
        }
        if started.elapsed() > START_LIMIT {
            running::terminate(child.id())?;
            bail!(
                "no connection after {} seconds; see {}",
                START_LIMIT.as_secs(),
                path.display()
            );
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(unix)]
fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
}

#[cfg(windows)]
fn detach(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
    command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}
