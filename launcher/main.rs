//! Starts the Oakdale office dashboard (the Next.js app in web/) on this computer.
//!
//!   oakdale-dashboard                         serve it on http://localhost:3000
//!   oakdale-dashboard --screenshot out.png    serve it on a spare port, save a picture
//!                                             with headless Edge/Chrome, then exit
//!
//! Builds web/ first if it has not been built. Needs Node.js. Never opens a window.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitCode, Stdio};
use std::time::{Duration, Instant};

fn root() -> PathBuf {
    let built_in = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if built_in.join("web").exists() {
        built_in
    } else {
        std::env::current_dir().unwrap_or(built_in)
    }
}

fn npm() -> Command {
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", "npm"]);
        c
    } else {
        Command::new("npm")
    }
}

fn ensure_built(web: &Path) -> Result<(), String> {
    if web.join(".next").join("BUILD_ID").exists() && web.join("node_modules").exists() {
        return Ok(());
    }
    eprintln!("Building the dashboard (first run)...");
    let install = npm().args(["install", "--no-audit", "--no-fund"]).current_dir(web).status();
    let build = npm().args(["run", "build"]).current_dir(web).status();
    match (install, build) {
        (Ok(a), Ok(b)) if a.success() && b.success() => Ok(()),
        _ => Err("building the dashboard failed (is Node.js installed?)".into()),
    }
}

fn start_server(web: &Path, port: u16, quiet: bool) -> Result<Child, String> {
    let next = web.join("node_modules").join("next").join("dist").join("bin").join("next");
    let mut cmd = Command::new("node");
    cmd.arg(next).args(["start", "-p", &port.to_string(), "-H", "127.0.0.1"]).current_dir(web);
    if quiet {
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
    }
    cmd.spawn().map_err(|e| format!("could not start Node.js: {e}"))
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").and_then(|l| l.local_addr()).map(|a| a.port()).unwrap_or(3917)
}

fn health_ok(port: u16) -> bool {
    let Ok(mut s) = TcpStream::connect(("127.0.0.1", port)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
    if s.write_all(b"GET /api/v1/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = String::new();
    let _ = s.read_to_string(&mut buf);
    buf.starts_with("HTTP/1.1 200") || buf.starts_with("HTTP/1.0 200")
}

fn find_browser() -> Option<PathBuf> {
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    [
        PathBuf::from(env("ProgramFiles(x86)")).join(r"Microsoft\Edge\Application\msedge.exe"),
        PathBuf::from(env("ProgramFiles")).join(r"Microsoft\Edge\Application\msedge.exe"),
        PathBuf::from(env("ProgramFiles")).join(r"Google\Chrome\Application\chrome.exe"),
        PathBuf::from(env("LOCALAPPDATA")).join(r"Google\Chrome\Application\chrome.exe"),
        PathBuf::from("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        PathBuf::from("/usr/bin/google-chrome"),
        PathBuf::from("/usr/bin/chromium"),
        PathBuf::from("/usr/bin/microsoft-edge"),
    ]
    .into_iter()
    .find(|p| p.is_file())
}

fn screenshot(web: &Path, out: &Path) -> Result<(), String> {
    let browser = find_browser().ok_or("no Edge or Chrome found for the picture")?;
    let port = free_port();
    let mut server = start_server(web, port, true)?;
    let profile = std::env::temp_dir().join(format!("oakdale-shot-{}", std::process::id()));
    let result = (|| {
        let start = Instant::now();
        while !health_ok(port) {
            if start.elapsed() > Duration::from_secs(90) {
                return Err("the dashboard did not start".to_string());
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        if let Some(dir) = out.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::remove_file(out);
        let status = Command::new(&browser)
            .args([
                "--headless=new",
                "--disable-gpu",
                "--hide-scrollbars",
                "--no-first-run",
                "--no-default-browser-check",
                "--window-size=1280,900",
                "--virtual-time-budget=3000",
            ])
            .arg(format!("--user-data-dir={}", profile.display()))
            .arg(format!("--screenshot={}", out.display()))
            .arg(format!("http://127.0.0.1:{port}/"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map_err(|e| format!("could not run the browser: {e}"))?;
        if !status.success() || !out.is_file() {
            return Err("the browser did not save the picture".into());
        }
        Ok(())
    })();
    let _ = server.kill();
    let _ = server.wait();
    let _ = std::fs::remove_dir_all(&profile);
    result
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().collect();
    let shot = args.iter().position(|a| a == "--screenshot").map(|i| {
        let p = PathBuf::from(args.get(i + 1).cloned().unwrap_or_else(|| "screenshot.png".into()));
        if p.is_absolute() { p } else { std::env::current_dir().unwrap_or_default().join(p) }
    });
    let web = root().join("web");
    if let Err(e) = ensure_built(&web) {
        eprintln!("{e}");
        return ExitCode::FAILURE;
    }
    match shot {
        Some(out) => match screenshot(&web, &out) {
            Ok(()) => {
                println!("Saved {}", out.display());
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("Screenshot failed: {e}");
                ExitCode::FAILURE
            }
        },
        None => {
            let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(3000);
            println!("Oakdale office dashboard: http://localhost:{port}");
            match start_server(&web, port, false).and_then(|mut c| c.wait().map_err(|e| e.to_string())) {
                Ok(s) if s.success() => ExitCode::SUCCESS,
                Ok(_) => ExitCode::FAILURE,
                Err(e) => {
                    eprintln!("{e}");
                    ExitCode::FAILURE
                }
            }
        }
    }
}
