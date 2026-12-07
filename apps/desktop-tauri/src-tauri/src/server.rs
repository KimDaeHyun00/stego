use serde_json::json;
use std::env;
use std::ffi::OsString;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::bootstrap::{current_desktop_bootstrap_token, current_time_ms, random_hex};
use crate::process_job::{JobObject, assign_kill_on_close};

pub const READINESS_TIMEOUT: Duration = Duration::from_secs(90);
pub const READINESS_INTERVAL: Duration = Duration::from_millis(150);

const ENV_NODE: &str = "STEGO_TAURI_NODE";
const ENV_REPO_ROOT: &str = "STEGO_TAURI_REPO_ROOT";
const ENV_SERVER_ENTRY: &str = "STEGO_TAURI_SERVER_ENTRY";
const ENV_HOME: &str = "STEGO_TAURI_HOME";
const ENV_PROVIDER_CWD: &str = "STEGO_TAURI_PROVIDER_CWD";

// These variables win over the bootstrap envelope in the server CLI. Electron
// strips the same desktop-launch variables before spawning its backend; do not
// let a developer shell accidentally pin another port, mode, or dev URL here.
const BACKEND_ENV_REMOVE: &[&str] = &[
    "T3CODE_PORT",
    "T3CODE_MODE",
    "T3CODE_HOST",
    "T3CODE_DESKTOP_WS_URL",
    "T3CODE_DESKTOP_LAN_HOST",
    "T3CODE_DESKTOP_HTTPS_ENDPOINTS",
    "T3CODE_TAILSCALE_SERVE",
    "T3CODE_TAILSCALE_SERVE_PORT",
    "T3CODE_BOOTSTRAP_FD",
    "T3CODE_DEV_AUTH_TOKEN",
    "T3_SERVICE_LAUNCHER_CONTEXT",
    "T3_BOOT_SERVICE_UNIT",
    "VITE_DEV_SERVER_URL",
    "VITE_HTTP_URL",
    "VITE_WS_URL",
];

pub struct ShellConfig {
    launcher: ServerLauncher,
    home: PathBuf,
    provider_cwd: PathBuf,
}

pub struct SpawnedSidecar {
    pub child: Child,
    pub job: Option<JobObject>,
    pub port: u16,
    pub bootstrap_token: String,
}

struct ServerCommandSpec {
    program: PathBuf,
    args: Vec<OsString>,
    cwd: PathBuf,
    entry_path: PathBuf,
    cli_path: PathBuf,
    static_index: Option<PathBuf>,
}

/// Resolution seam for server packaging. The dev source-tree launcher is the
/// only implemented variant; a packaged launcher can supply the same command
/// shape (executable, args, cwd, cli path, static assets) without changing the
/// spawn/bootstrap/lifecycle code below.
enum ServerLauncher {
    SourceTree(SourceTreeLauncher),
}

struct SourceTreeLauncher {
    repo_root: PathBuf,
    node: PathBuf,
    server_entry: PathBuf,
}

impl ServerLauncher {
    fn resolve(&self, provider_cwd: &Path) -> Result<ServerCommandSpec, String> {
        match self {
            Self::SourceTree(launcher) => launcher.resolve(provider_cwd),
        }
    }
}

impl SourceTreeLauncher {
    fn resolve(&self, provider_cwd: &Path) -> Result<ServerCommandSpec, String> {
        if !self.server_entry.is_file() {
            return Err(format!(
                "server entry not found at {}. Run from a Stego source checkout or set {ENV_SERVER_ENTRY}.",
                self.server_entry.display()
            ));
        }
        if !provider_cwd.is_dir() {
            return Err(format!(
                "provider working directory not found at {}. Set {ENV_PROVIDER_CWD} to an existing directory.",
                provider_cwd.display()
            ));
        }

        Ok(ServerCommandSpec {
            program: self.node.clone(),
            args: vec![
                self.server_entry.clone().into_os_string(),
                OsString::from("--bootstrap-fd"),
                OsString::from("0"),
            ],
            cwd: provider_cwd.to_path_buf(),
            entry_path: self.server_entry.clone(),
            cli_path: self.server_entry.clone(),
            static_index: Some(
                self.repo_root
                    .join("apps")
                    .join("web")
                    .join("dist")
                    .join("index.html"),
            ),
        })
    }
}

impl ShellConfig {
    pub fn from_env() -> Result<Self, String> {
        let repo_root = env_path(ENV_REPO_ROOT).unwrap_or_else(workspace_root);
        if !repo_root.is_dir() {
            return Err(format!(
                "repository root not found at {}. Set {ENV_REPO_ROOT}.",
                repo_root.display()
            ));
        }

        let node = env_path(ENV_NODE).unwrap_or_else(|| PathBuf::from("node"));
        let server_entry = env_path(ENV_SERVER_ENTRY).unwrap_or_else(|| {
            repo_root
                .join("apps")
                .join("server")
                .join("src")
                .join("bin.ts")
        });
        let home = env_path(ENV_HOME).unwrap_or_else(|| default_home(&repo_root));
        let provider_cwd = env_path(ENV_PROVIDER_CWD).unwrap_or_else(|| repo_root.clone());

        Ok(Self {
            launcher: ServerLauncher::SourceTree(SourceTreeLauncher {
                repo_root,
                node,
                server_entry,
            }),
            home,
            provider_cwd,
        })
    }
}

fn env_path(key: &str) -> Option<PathBuf> {
    env::var_os(key).and_then(|value| {
        if value.is_empty() {
            None
        } else {
            Some(PathBuf::from(value))
        }
    })
}

fn workspace_root() -> PathBuf {
    // CARGO_MANIFEST_DIR is apps/desktop-tauri/src-tauri. Keep this lexical so
    // Windows does not gain a \\?\ prefix in paths passed to Node.
    normalize_path(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join(".."),
    )
}

fn normalize_path(path: PathBuf) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            Component::RootDir => normalized.push(component.as_os_str()),
            Component::Normal(part) => normalized.push(part),
        }
    }
    normalized
}

fn stable_hash(text: &str) -> u64 {
    // FNV-1a: enough to separate concurrently checked-out dev worktrees in a
    // temp directory name; it is not a security identifier.
    let mut hash = 0xcbf29ce484222325u64;
    for byte in text.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn default_home(repo_root: &Path) -> PathBuf {
    let key = repo_root
        .to_string_lossy()
        .replace('\\', "/")
        .to_lowercase();
    env::temp_dir()
        .join("stego-desktop-tauri")
        .join(format!("dev-{:016x}", stable_hash(&key)))
}

fn pick_free_loopback_port() -> io::Result<u16> {
    // The listener is closed before Node binds the port. That small race is a
    // documented production gap; the schema intentionally rejects port 0, so
    // the server cannot currently own ephemeral selection itself.
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    Ok(listener.local_addr()?.port())
}

pub fn spawn_sidecar(config: &ShellConfig) -> Result<SpawnedSidecar, String> {
    let spec = config.launcher.resolve(&config.provider_cwd)?;
    if let Some(static_index) = &spec.static_index
        && !static_index.is_file()
    {
        eprintln!(
            "[stego-tauri] WARNING: {} is missing. Build the web client first with `vp run --filter @t3tools/web build`; the server can start without it but cannot serve the UI.",
            static_index.display()
        );
    }

    fs::create_dir_all(&config.home)
        .map_err(|error| format!("create {}: {error}", config.home.display()))?;

    let port = pick_free_loopback_port().map_err(|error| format!("pick free port: {error}"))?;
    let bootstrap_secret = random_hex(32)?;
    let bootstrap_token = current_desktop_bootstrap_token(&bootstrap_secret, current_time_ms())?;
    let bootstrap = json!({
        "mode": "desktop",
        "noBrowser": true,
        "port": port,
        "t3Home": config.home.to_string_lossy(),
        "host": "127.0.0.1",
        "desktopBootstrapToken": bootstrap_token,
        // A per-launch rotating secret matches Electron's behavior. The shell
        // does not persist it: only this backend launch can accept this token
        // family, and the browser exchanges it for its normal session cookie.
        "desktopBootstrapSecret": bootstrap_secret,
        "tailscaleServeEnabled": false,
        "tailscaleServePort": 443,
        "desktopAppUpdate": false
    });

    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .env("T3CODE_HOME", &config.home)
        .env("T3CODE_NO_BROWSER", "1")
        // Keep server-initiated CLI/update behavior pointed at this source
        // tree instead of the machine-wide installation.
        .env("T3CODE_CLI_PATH", &spec.cli_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for name in BACKEND_ENV_REMOVE {
        command.env_remove(name);
    }
    if env::var_os("T3CODE_TELEMETRY_ENABLED").is_none() {
        command.env("T3CODE_TELEMETRY_ENABLED", "false");
    }

    let mut child = command.spawn().map_err(|error| {
        format!(
            "spawn {} with entry {}: {error}. Set {ENV_NODE} to a repo-supported Node runtime.",
            spec.program.display(),
            spec.entry_path.display()
        )
    })?;
    let child_pid = child.id();
    println!(
        "[stego-tauri] spawned server sidecar pid={child_pid} port={port} home={} entry={}",
        config.home.display(),
        spec.entry_path.display()
    );

    let job = match assign_kill_on_close(child_pid) {
        Ok(job) => {
            if job.is_some() {
                println!("[stego-tauri] assigned sidecar pid={child_pid} to kill-on-close job");
            }
            job
        }
        Err(error) => {
            terminate_child_quietly(&mut child);
            return Err(format!(
                "kill-on-close process setup failed for sidecar pid={child_pid}: {error}"
            ));
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        if let Err(error) = writeln!(stdin, "{bootstrap}").and_then(|_| stdin.flush()) {
            terminate_child_quietly(&mut child);
            return Err(format!("write desktop bootstrap to stdin: {error}"));
        }
        // Dropping stdin closes fd 0. The server needs only the first JSON line.
    } else {
        terminate_child_quietly(&mut child);
        return Err("child stdin was not piped".to_string());
    }

    if let Some(stdout) = child.stdout.take() {
        drain_output(stdout, "stdout");
    }
    if let Some(stderr) = child.stderr.take() {
        drain_output(stderr, "stderr");
    }

    write_runtime_metadata(&RuntimeMetadata {
        home: &config.home,
        port,
        sidecar_pid: child_pid,
        server_entry: &spec.entry_path,
        cwd: &spec.cwd,
    });

    Ok(SpawnedSidecar {
        child,
        job,
        port,
        bootstrap_token,
    })
}

fn terminate_child_quietly(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

struct RuntimeMetadata<'a> {
    home: &'a Path,
    port: u16,
    sidecar_pid: u32,
    server_entry: &'a Path,
    cwd: &'a Path,
}

fn write_runtime_metadata(metadata: &RuntimeMetadata<'_>) {
    let started_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    // Deliberately omit every bootstrap credential.
    let encoded = json!({
        "tauriPid": std::process::id(),
        "sidecarPid": metadata.sidecar_pid,
        "port": metadata.port,
        "home": metadata.home.to_string_lossy(),
        "serverEntry": metadata.server_entry.to_string_lossy(),
        "cwd": metadata.cwd.to_string_lossy(),
        "startedAtEpochSeconds": started_at
    });
    let path = metadata.home.join("tauri-runtime.json");
    if let Err(error) = fs::write(&path, format!("{encoded}\n")) {
        eprintln!(
            "[stego-tauri] WARNING: could not write {}: {error}",
            path.display()
        );
    }
}

fn drain_output<R: Read + Send + 'static>(stream: R, name: &'static str) {
    thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            match line {
                Ok(line) => println!("[sidecar {name}] {line}"),
                Err(error) => {
                    eprintln!("[sidecar {name}] read error: {error}");
                    break;
                }
            }
        }
    });
}

pub fn http_ready(port: u16) -> bool {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = match TcpStream::connect_timeout(&address, Duration::from_millis(500)) {
        Ok(stream) => stream,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let request = format!(
        "GET /.well-known/t3/environment HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nUser-Agent: stego-desktop-tauri\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    // Read through EOF instead of closing the socket mid-response. Effect
    // treats an interrupted in-flight HTTP handler as a warning even when the
    // status line already arrived.
    let mut response = Vec::with_capacity(2048);
    if stream.read_to_end(&mut response).is_err() {
        return false;
    }
    let head_end = response.len().min(256);
    let head = String::from_utf8_lossy(&response[..head_end]);
    head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
}

#[cfg(test)]
mod tests {
    use super::{normalize_path, stable_hash};
    use std::path::Path;

    #[test]
    fn lexical_normalization_removes_parent_segments() {
        let normalized = normalize_path(
            Path::new("repo")
                .join("apps")
                .join("desktop-tauri")
                .join("src-tauri")
                .join("..")
                .join("..")
                .join(".."),
        );
        assert_eq!(normalized, Path::new("repo"));
    }

    #[test]
    fn stable_hash_is_stable() {
        assert_eq!(stable_hash("stego"), stable_hash("stego"));
        assert_ne!(stable_hash("stego-a"), stable_hash("stego-b"));
    }
}
