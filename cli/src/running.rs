use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const KEEP_CRASHED: Duration = Duration::from_secs(24 * 60 * 60);
const STOP_WAIT: Duration = Duration::from_secs(10);

#[derive(Clone, Serialize, Deserialize)]
pub struct Beam {
    pub name: String,
    pub url: String,
    pub target: String,
    pub pid: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log: Option<PathBuf>,
}

#[derive(Serialize)]
pub struct Listed {
    #[serde(flatten)]
    pub beam: Beam,
    pub listening: bool,
}

impl From<Beam> for Listed {
    fn from(beam: Beam) -> Self {
        let listening = beam.listening();
        Self { beam, listening }
    }
}

impl Beam {
    fn listening(&self) -> bool {
        let addresses = reqwest::Url::parse(&self.target)
            .ok()
            .and_then(|url| url.socket_addrs(|| None).ok());
        addresses.into_iter().flatten().any(|address| {
            std::net::TcpStream::connect_timeout(&address, Duration::from_secs(1)).is_ok()
        })
    }

    fn matches(&self, wanted: &str) -> bool {
        let wanted = without_scheme(wanted.trim_end_matches('/'));
        let target = without_scheme(&self.target);
        wanted == self.name
            || wanted == without_scheme(&self.url)
            || wanted == target
            || target.ends_with(&format!(":{wanted}"))
    }
}

fn without_scheme(url: &str) -> &str {
    url.split_once("://").map_or(url, |(_, rest)| rest)
}

#[derive(Serialize, Deserialize)]
struct Entry {
    #[serde(flatten)]
    beam: Beam,
    key: String,
}

pub struct Record {
    path: PathBuf,
    file: File,
}

impl Record {
    pub async fn create(beam: &Beam, key: &str) -> Result<Self> {
        let folder = folder()?;
        std::fs::create_dir_all(&folder)
            .with_context(|| format!("could not create {}", folder.display()))?;
        forget_old(&folder);
        let path = entry_path(&beam.name)?;
        let mut file = lock(&path).await?;
        file.set_len(0)?;
        let entry = Entry {
            beam: beam.clone(),
            key: key.to_string(),
        };
        file.write_all(serde_json::to_string(&entry)?.as_bytes())?;
        Ok(Self { path, file })
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
        let _ = self.file.unlock();
        let _ = log_path(std::process::id()).map(std::fs::remove_file);
    }
}

pub fn crashed_key(name: &str) -> Option<String> {
    let path = entry_path(name).ok()?;
    if is_running(&path) {
        return None;
    }
    read(&path).map(|entry| entry.key)
}

fn entry_path(name: &str) -> Result<PathBuf> {
    Ok(folder()?.join(format!("{name}.{}.json", crate::api::server_host())))
}

fn forget_old(folder: &Path) {
    let old = |path: &Path| {
        let changed = path.metadata().and_then(|metadata| metadata.modified());
        changed.is_ok_and(|changed| changed.elapsed().is_ok_and(|age| age > KEEP_CRASHED))
    };
    let running = list().unwrap_or_default();
    let in_use = |path: &Path| {
        is_running(path) || running.iter().any(|beam| beam.log.as_deref() == Some(path))
    };
    for file in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = file.path();
        if old(&path) && !in_use(&path) {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub fn list() -> Result<Vec<Beam>> {
    Ok(entries()?.into_iter().map(|(_, beam)| beam).collect())
}

pub fn stop(wanted: Option<&str>) -> Result<Vec<Beam>> {
    let running = entries()?;
    let (chosen, others): (Vec<_>, Vec<_>) = running
        .into_iter()
        .partition(|(_, beam)| wanted.is_none_or(|wanted| beam.matches(wanted)));
    if let (true, Some(wanted)) = (chosen.is_empty(), wanted) {
        let names: Vec<_> = others.iter().map(|(_, beam)| beam.name.as_str()).collect();
        if names.is_empty() {
            bail!("no beam is running on this machine");
        }
        bail!(
            "no running beam matches {wanted}; running: {}",
            names.join(", ")
        );
    }
    for (_, beam) in &chosen {
        terminate(beam.pid)?;
    }
    let deadline = Instant::now() + STOP_WAIT;
    for (path, beam) in &chosen {
        while holder(path) == Some(beam.pid) {
            if Instant::now() > deadline {
                bail!("{} did not stop (pid {})", beam.name, beam.pid);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
    Ok(chosen.into_iter().map(|(_, beam)| beam).collect())
}

pub fn find(pid: u32) -> Result<Option<Beam>> {
    Ok(list()?.into_iter().find(|beam| beam.pid == pid))
}

pub fn log_path(pid: u32) -> Result<PathBuf> {
    Ok(folder()?.join(format!("{pid}.log")))
}

pub fn folder() -> Result<PathBuf> {
    let set = |name: &str| std::env::var_os(name).filter(|value| !value.is_empty());
    let state = set("XDG_STATE_HOME")
        .or_else(|| set("LOCALAPPDATA"))
        .map(PathBuf::from)
        .or_else(|| set("HOME").map(|home| Path::new(&home).join(".local/state")))
        .ok_or_else(|| anyhow!("set HOME so beam can keep track of running beams"))?;
    Ok(state.join("beam"))
}

fn entries() -> Result<Vec<(PathBuf, Beam)>> {
    let mut entries = Vec::new();
    let Ok(files) = std::fs::read_dir(folder()?) else {
        return Ok(entries);
    };
    for path in files.flatten().map(|file| file.path()) {
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
            && is_running(&path)
        {
            if let Some(entry) = read(&path) {
                entries.push((path, entry.beam));
            }
        }
    }
    entries.sort_by(|(left, _), (right, _)| left.cmp(right));
    Ok(entries)
}

fn open(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
        .open(path)
        .with_context(|| format!("could not open {}", path.display()))
}

async fn lock(path: &Path) -> Result<File> {
    let deadline = Instant::now() + STOP_WAIT;
    loop {
        let file = open(path)?;
        if file.try_lock().is_ok() {
            return Ok(file);
        }
        if Instant::now() > deadline {
            bail!("an earlier beam still holds {}", path.display());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn holder(path: &Path) -> Option<u32> {
    let running = is_running(path);
    read(path).filter(|_| running).map(|entry| entry.beam.pid)
}

fn read(path: &Path) -> Option<Entry> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn is_running(path: &Path) -> bool {
    let locked = File::open(path).map(|file| file.try_lock_shared());
    matches!(locked, Ok(Err(std::fs::TryLockError::WouldBlock)))
}

#[cfg(unix)]
pub fn terminate(pid: u32) -> Result<()> {
    if unsafe { libc::kill(pid as i32, libc::SIGTERM) } != 0 {
        bail!(
            "could not stop pid {pid}: {}",
            std::io::Error::last_os_error()
        );
    }
    Ok(())
}

#[cfg(not(unix))]
pub fn terminate(pid: u32) -> Result<()> {
    let status = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdout(std::process::Stdio::null())
        .status()?;
    if !status.success() {
        bail!("could not stop pid {pid}");
    }
    Ok(())
}
