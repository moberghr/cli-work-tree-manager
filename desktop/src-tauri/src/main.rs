// No console window next to the app in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! The dirigent web dashboard in its own window.
//!
//! The window shows a local "Starting…" page, finds the running dirigent web
//! (`~/.work/web.url`, checked with GET /api/context), starts one in the
//! background when there is none (`dirigent web --no-open`), then navigates to
//! it. Everything else is the same SPA the browser gets.
//!
//! Installed through Velopack, the app carries its own `dirigent` CLI: it runs
//! from a copy under `~/.work/runtime` (runtime.rs), `dirigent` / `wd` on PATH
//! point at it (path_setup.rs), and updates come from GitHub Releases
//! (updates.rs). It runs its own dirigent web: one of another version that is
//! already running (a dev checkout's, the one before an update) is replaced,
//! its Claudes untouched in the PTY host (`replace_other_version`). A dev
//! build has no bundled CLI and runs the `dirigent` on PATH, following whatever
//! dirigent web runs, as does `WORK_DESKTOP_CLI=path`.
//!
//! `WORK_DESKTOP_URL` points it at a specific server instead (the latency
//! script uses a throwaway one).

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod app_name;
mod badge;
#[cfg(target_os = "macos")]
mod frame_rate;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod page_process;
mod page_watch;
mod path_setup;
mod runtime;
mod updates;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

/// The dev app (`npm run app:dev`: Cargo feature `dev` + tauri.dev.conf.json —
/// "dirigent dev", its own app id and the DEV icon). It shows the dev server
/// (`dirigent web --dev`: this checkout's build on your real sessions, beside the
/// installed work), starting it from this checkout when none runs, through
/// its own discovery files; it never updates itself, unpacks a CLI or
/// touches PATH. Runs side by side with the installed app.
const DEV: bool = cfg!(feature = "dev");

/// The discovery files: the real dirigent web's, or the dev server's (web-discovery.ts).
fn discovery_file(kind: &str) -> &'static str {
    match (DEV, kind) {
        (true, "pid") => "web-dev.pid",
        (true, _) => "web-dev.url",
        (false, "pid") => "web.pid",
        (false, _) => "web.url",
    }
}

/// `node <this checkout>/dist/bin.js web --dev --no-open`: the dev app's server.
fn dev_server_command() -> Command {
    let bin = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("dist").join("bin.js");
    let mut c = Command::new("node");
    c.arg(bin).args(["web", "--dev", "--no-open"]);
    c
}

fn work_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(|h| home_folder(Path::new(&h)))
}

/// Dirigent's folder in this home: `~/.dirigent` when it is there; else `~/.work` when that is there (whoever used
/// work keeps the folder they have); else `~/.dirigent`, which a first install makes. The CLI decides the same way
/// (`configDirPath`, src/core/platform/config-dir.ts): the two must agree, or the app and the CLI would keep their
/// state in two places.
fn home_folder(home: &Path) -> PathBuf {
    let (now, old) = (home.join(".dirigent"), home.join(".work"));
    if !now.exists() && old.exists() {
        old
    } else {
        now
    }
}

/// Tauri's default menu, with the About item's details filled in: the version once (not "3.0.4 (3.0.4)"), who made
/// it and its licence, where to read more and where your data is.
#[cfg(target_os = "macos")]
fn fill_about(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{AboutMetadata, MenuItemKind, PredefinedMenuItem};
    let Some(menu) = app.menu() else {
        log("no menu to fill the About box in");
        return Ok(());
    };
    // The app's own submenu is the first; About is its first item (tauri's Menu::default).
    let Some(MenuItemKind::Submenu(own)) = menu.items()?.into_iter().next() else { return Ok(()) };
    let info = app.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        // The panel's "(build)" after the version: ours are the same number.
        short_version: Some(String::new()),
        copyright: Some("Made by Moberg.".into()),
        credits: Some(app_name::about_credits(work_dir().as_deref())),
        ..Default::default()
    };
    let item = PredefinedMenuItem::about(app, None, Some(about))?;
    own.remove_at(0)?;
    own.insert(&item, 0)?;
    if DEV {
        log("the About box is filled in");
    }
    Ok(())
}

/// Where the app (and so all it starts) works from: Dirigent's folder, or the home
/// folder before that exists — never the install folder Velopack replaces.
fn neutral_dir(work: Option<PathBuf>) -> Option<PathBuf> {
    let work = work?;
    if work.is_dir() {
        return Some(work);
    }
    work.parent().filter(|h| h.is_dir()).map(Path::to_path_buf)
}

/// One line to desktop.log in Dirigent's folder (release builds have no console).
fn log(msg: &str) {
    let Some(dir) = work_dir() else { return };
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("desktop.log")) {
        let _ = writeln!(f, "{secs} {msg}");
    }
}

fn recorded_pid() -> Option<u32> {
    std::fs::read_to_string(work_dir()?.join(discovery_file("pid"))).ok()?.trim().parse().ok()
}

/// Is a process with this pid running? (`kill -0`.)
#[cfg(not(windows))]
fn pid_alive(pid: u32) -> bool {
    match Command::new("kill").args(["-0", &pid.to_string()]).stdin(Stdio::null()).stderr(Stdio::null()).status() {
        Ok(s) => s.success(),
        Err(_) => true, // can't tell: assume it runs, never start a second one blind
    }
}

/// Is a process with this pid running? (tasklist, no console window.)
#[cfg(windows)]
fn pid_alive(pid: u32) -> bool {
    let mut cmd = Command::new("tasklist");
    cmd.args(["/FI", &format!("PID eq {pid}"), "/FO", "CSV", "/NH"]).stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    match cmd.output() {
        Ok(out) => String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\"")),
        Err(_) => true, // can't tell: assume it runs, never start a second one blind
    }
}

fn recorded_url() -> Option<String> {
    let text = std::fs::read_to_string(work_dir()?.join(discovery_file("url"))).ok()?;
    let url = text.trim();
    (!url.is_empty()).then(|| url.to_string())
}

/// `http://127.0.0.1:49674/` → ("127.0.0.1:49674", address)
fn host_of(url: &str) -> Option<(String, SocketAddr)> {
    let rest = url.strip_prefix("http://")?;
    let host = rest.split('/').next()?.to_string();
    let addr = host.to_socket_addrs().ok()?.next()?;
    Some((host, addr))
}

/// Does a dirigent web answer there? (Liveness, like `webServerResponds`.)
fn responds(url: &str) -> bool {
    let Some((host, addr)) = host_of(url) else { return false };
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let req = format!("GET /api/context HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 16];
    matches!(s.read(&mut head), Ok(n) if n >= 12 && head[..n].starts_with(b"HTTP/1.1 200"))
}

/// GET /api/context's body, or None when it doesn't answer 200.
fn context_body(url: &str) -> Option<String> {
    let (host, addr) = host_of(url)?;
    let mut s = TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok()?;
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let req = format!("GET /api/context HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");
    s.write_all(req.as_bytes()).ok()?;
    let mut buf = Vec::new();
    let _ = s.take(64 * 1024).read_to_end(&mut buf);
    let text = String::from_utf8_lossy(&buf).into_owned();
    if !text.starts_with("HTTP/1.1 200") {
        return None;
    }
    Some(text.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default())
}

/// The `version` in /api/context's JSON (`"version":"2.0.1"`); None from a
/// dirigent web too old to say, or one that says something that isn't a version.
fn context_version(body: &str) -> Option<String> {
    const KEY: &str = "\"version\":\"";
    let rest = &body[body.find(KEY)? + KEY.len()..];
    let v = &rest[..rest.find('"')?];
    runtime::valid_version(v).then(|| v.to_string())
}

/// Is the dirigent web found another version than this app's own CLI (or too old to say)?
fn other_version(own: &str, theirs: Option<&str>) -> bool {
    theirs != Some(own)
}

/// The installed app runs its own dirigent web: one of another version (a dev
/// checkout's, an older install's) is stopped through the bundled CLI
/// (`dirigent web --stop`, which checks the pid is that server), so the window,
/// its version and its updates are this app's. Stopping dirigent web never stops
/// a Claude: they live in the PTY host, which the new dirigent web reconnects to.
/// True when it is gone and the caller should start this app's own.
fn replace_other_version(rt: &runtime::Runtime, url: &str) -> bool {
    let theirs = context_body(url).and_then(|b| context_version(&b));
    if !other_version(&rt.version, theirs.as_deref()) {
        return false;
    }
    log(&format!(
        "dirigent web at {url} is {}, this app is {}: replacing it with its own",
        theirs.as_deref().unwrap_or("an older version"),
        rt.version
    ));
    let mut cmd = Command::new(&rt.node);
    cmd.arg(&rt.entry).args(["web", "--stop"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if let Err(e) = cmd.status() {
        log(&format!("could not stop it ({e}): following it"));
        return false;
    }
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline {
        if !responds(url) {
            return true;
        }
        thread::sleep(Duration::from_millis(250));
    }
    log("it is still answering: following it");
    false
}

/// `dirigent web --no-open`, from the bundled CLI's copy when there is one, else
/// the `dirigent` on PATH.
fn start_work_web(rt: Option<&runtime::Runtime>) -> std::io::Result<()> {
    let mut cmd = if DEV { dev_server_command() } else { match rt {
        Some(rt) => {
            let mut c = Command::new(&rt.node);
            c.arg(&rt.entry).args(["web", "--no-open"]);
            // Its PTY host and Claudes find `dirigent` (the hooks run `dirigent hook …`)
            // even before a new PATH reached this session: the launchers go
            // at the end, as on the user's PATH.
            if let (Some(path), Some(bin)) = (std::env::var_os("PATH"), work_dir().map(|d| d.join("bin"))) {
                let mut dirs: Vec<PathBuf> = std::env::split_paths(&path).collect();
                if !dirs.contains(&bin) {
                    dirs.push(bin);
                }
                if let Ok(joined) = std::env::join_paths(dirs) {
                    c.env("PATH", joined);
                }
            }
            c
        }
        #[cfg(windows)]
        None => {
            let mut c = Command::new("cmd");
            // Constant argv: nothing user-supplied reaches the shell.
            c.args(["/C", "work", "web", "--no-open"]);
            c
        }
        #[cfg(not(windows))]
        None => {
            let mut c = Command::new("work");
            c.args(["web", "--no-open"]);
            c
        }
    } };
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    spawn_collected_as(&mut cmd, Some("dirigent web"))
}

/// Start a child the app doesn't wait for, and collect it once it exits: on
/// macOS and Linux an uncollected child stays a zombie for the app's lifetime,
/// which still answers `kill(pid, 0)` — `dirigent web --dev --stop` then waited on
/// a server that had already stopped.
fn spawn_collected(cmd: &mut Command) -> std::io::Result<()> {
    spawn_collected_as(cmd, None)
}

/// The same, saying in the app's log how it ended when `label` names it (dirigent web: a crash leaves at least its
/// exit code, and when it went).
fn spawn_collected_as(cmd: &mut Command, label: Option<&'static str>) -> std::io::Result<()> {
    spawn_collected_to(cmd, label, |line| log(&line))
}

/// `spawn_collected_as`, with where the line goes passed in (the app's log; a test's channel).
fn spawn_collected_to(
    cmd: &mut Command,
    label: Option<&'static str>,
    say: impl Fn(String) + Send + 'static,
) -> std::io::Result<()> {
    let mut child = cmd.spawn()?;
    let pid = child.id();
    thread::spawn(move || {
        let status = child.wait();
        if let Some(what) = label {
            say(exit_line(what, pid, &status));
        }
    });
    Ok(())
}

/// How a child ended, in the app's log.
fn exit_line(what: &str, pid: u32, status: &std::io::Result<std::process::ExitStatus>) -> String {
    match status {
        Ok(s) => format!("{what} (pid {pid}) exited: {s}"),
        Err(e) => format!("{what} (pid {pid}): couldn't wait for it: {e}"),
    }
}

fn find_or_start_web(rt: Option<&runtime::Runtime>) -> Result<String, String> {
    if let Ok(url) = std::env::var("WORK_DESKTOP_URL") {
        return Ok(url);
    }
    if let Some(url) = recorded_url().filter(|u| responds(u)) {
        // The installed app shows its own version (a dev build, or
        // WORK_DESKTOP_CLI=path, has no bundled CLI: it follows any).
        if !rt.is_some_and(|rt| replace_other_version(rt, &url)) {
            return Ok(url);
        }
    }
    // Its process still runs: it is busy (a build, a big git scan), not gone.
    // Starting another then left two servers once the first recovered.
    if recorded_pid().is_some_and(pid_alive) {
        log("dirigent web is not answering but its process runs: waiting for it");
        let deadline = Instant::now() + Duration::from_secs(30);
        while Instant::now() < deadline {
            thread::sleep(Duration::from_millis(500));
            if let Some(url) = recorded_url().filter(|u| responds(u)) {
                return Ok(url);
            }
            if !recorded_pid().is_some_and(pid_alive) {
                break; // it did go
            }
        }
        if recorded_pid().is_some_and(pid_alive) {
            return Err("dirigent web is running but not answering.".into());
        }
    }
    log("no dirigent web answering: starting one");
    start_work_web(rt).map_err(|e| {
        log(&format!("could not start dirigent web: {e}"));
        match rt {
            Some(rt) => format!("Could not run the bundled <code>dirigent web</code> ({}): {e}", rt.node.display()),
            None => format!("Could not run <code>dirigent web</code>: {e}. Is <code>dirigent</code> on PATH?"),
        }
    })?;
    let deadline = Instant::now() + Duration::from_secs(25);
    while Instant::now() < deadline {
        thread::sleep(Duration::from_millis(250));
        if let Some(url) = recorded_url().filter(|u| responds(u)) {
            return Ok(url);
        }
    }
    Err("<code>dirigent web</code> did not come up within 25 s. Run it in a terminal to see why.".into())
}

/// The program that hands a link to the user's browser, and its arguments: the URL as one argument, no shell in
/// between. On Windows it is the URL protocol handler, not `explorer`: given a URL with a query string
/// (`?draftShareId=…`, as a Confluence draft's link has), explorer opens a File Explorer window on Documents
/// instead of the page (reported: a link in a terminal opened Windows Explorer).
fn browser_command(url: &str) -> (&'static str, Vec<String>) {
    #[cfg(windows)]
    return ("rundll32", vec!["url.dll,FileProtocolHandler".to_string(), url.to_string()]);
    #[cfg(target_os = "macos")]
    return ("open", vec![url.to_string()]);
    #[cfg(all(unix, not(target_os = "macos")))]
    return ("xdg-open", vec![url.to_string()]);
}

/// A link the page opens in a new window (a PR, a Jira issue): in the user's
/// browser, not in another app window. Only http(s).
fn open_in_browser(url: &Url) {
    if url.scheme() != "http" && url.scheme() != "https" {
        log(&format!("not opening {url}: not an http(s) link"));
        return;
    }
    let (program, args) = browser_command(url.as_str());
    let r = spawn_collected(Command::new(program).args(args));
    if let Err(e) = r {
        log(&format!("could not open {url}: {e}"));
    }
}

/// A navigation of the window itself that belongs in the user's browser: an
/// http(s) page off this machine (a link in a comment or a PR description
/// that has no target=_blank). Followed in the window, it replaced the
/// dashboard and there was no way back. dirigent web, the loading page
/// (`tauri.localhost` on Windows, `tauri://` elsewhere) and anything else
/// local stay in the window.
fn belongs_in_browser(url: &Url) -> bool {
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else { return false };
    let host = host.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    match host.parse::<std::net::IpAddr>() {
        Ok(ip) => !ip.is_loopback(),
        Err(_) => host != "localhost" && !host.ends_with(".localhost"),
    }
}

/// The origin (scheme, host, port) of the dirigent web the window shows: set before each navigation to it, the first and
/// each time the app follows dirigent web to a new port. Only that page may use the microphone (`may_use_microphone`).
static WORK_WEB_ORIGIN: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// The window is about to show the dirigent web at `url`.
fn showing_work_web(url: &Url) {
    if let Ok(mut o) = WORK_WEB_ORIGIN.lock() {
        *o = Some(url.origin().ascii_serialization());
    }
}

/// May the page at `url` use the microphone (dictation)? Only dirigent web, the one the window shows (`origin`, its
/// scheme + host + port), on this machine — not another local server navigated to in the window (a dev server on
/// localhost:3000 stays in the window: `belongs_in_browser`), not the loading page, nothing before dirigent web is found.
fn may_use_microphone(url: &Url, origin: Option<&str>) -> bool {
    (url.scheme() == "http" || url.scheme() == "https")
        && !belongs_in_browser(url)
        && origin.is_some_and(|o| url.origin().ascii_serialization() == o)
}

/// The window's answer to a page asking for a permission. The microphone: allowed when `mic_ok` (`may_use_microphone`
/// for the page shown), otherwise denied, never left to a prompt. The camera: always denied (nothing in work uses it).
/// Anything else: the webview's own default.
fn permission_response(kind: tauri::webview::PermissionKind, mic_ok: impl FnOnce() -> bool) -> tauri::webview::PermissionResponse {
    use tauri::webview::{PermissionKind, PermissionResponse};
    match kind {
        PermissionKind::Microphone if mic_ok() => PermissionResponse::Allow,
        PermissionKind::Microphone | PermissionKind::Camera => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

/// Register the Claude Code plugin (the `dirigent` npm package's postinstall),
/// in the background: it may take a minute, and failing is fine.
fn register_plugin(rt: &runtime::Runtime) {
    let script = rt.entry.parent().and_then(|d| d.parent()).map(|d| d.join("scripts").join("postinstall.mjs"));
    let Some(script) = script.filter(|s| s.is_file()) else { return };
    let mut cmd = Command::new(&rt.node);
    cmd.arg(script).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    if let Err(e) = spawn_collected(&mut cmd) {
        log(&format!("could not register the Claude Code plugin: {e}"));
    }
}

fn main() {
    // Velopack first: an install, update or uninstall runs the app with a
    // hook argument, and this handles it and exits (Windows), or applies a
    // downloaded update and restarts.
    let first_run = Cell::new(false);
    let bin_dir = work_dir().map(|d| d.join("bin"));
    // The dev app isn't installed: no Velopack hooks, no updater.
    if !DEV {
    let mut app = velopack::VelopackApp::build().on_first_run(|_| first_run.set(true));
    #[cfg(windows)]
    {
        let (a, b, c) = (bin_dir.clone(), bin_dir.clone(), bin_dir.clone());
        app = app
            .on_after_install_fast_callback(move |_| {
                if let Some(d) = a {
                    path_setup::add(&d);
                }
            })
            .on_after_update_fast_callback(move |_| {
                if let Some(d) = b {
                    path_setup::add(&d);
                }
            })
            .on_before_uninstall_fast_callback(move |_| {
                if let Some(d) = c {
                    path_setup::remove(&d);
                }
            });
    }
    app.run();
    // An app installed as work.app takes its new name, once (app_name.rs); it starts again from there.
    #[cfg(target_os = "macos")]
    app_name::rename_installed(log);
    }
    // Out of the install folder: what this app starts (dirigent web, the plugin
    // setup, opened links) inherits its working directory, and on Windows a
    // process whose working directory is the install folder keeps Velopack
    // from moving it aside — the update then rolls back (2.0.2 → 2.0.3 did, on
    // every Restart, while the dirigent web it had started ran).
    if let Some(dir) = neutral_dir(work_dir()) {
        let _ = std::env::set_current_dir(dir);
    }
    let first_run = first_run.get();
    let asks = if DEV { std::sync::mpsc::channel::<updates::Request>().0 } else { updates::spawn(log, work_dir()) };

    let builder = tauri::Builder::default();
    // The page's web content process ended (killed for memory, or crashed): the window draws nothing — it went black —
    // until the page loads again. Logged and reloaded, unless it keeps ending (page_process.rs).
    #[cfg(target_os = "macos")]
    let builder = {
        let ends = std::sync::Mutex::new(page_process::Terminations::default());
        builder.on_web_content_process_terminate(move |webview| {
            let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let reload = ends.lock().map(|mut t| t.ended(now)).unwrap_or(true);
            let url = webview.url().ok().map(|u| u.to_string());
            log(&page_process::log_line(url.as_deref(), reload));
            if reload {
                if let Err(e) = webview.reload() {
                    log(&format!("couldn't reload the page: {e}"));
                }
            }
        })
    };
    builder
        .setup(move |app| {
            // The About box: more than the name and version Tauri's own gives it (app_name.rs).
            #[cfg(target_os = "macos")]
            if let Err(e) = fill_about(app.handle()) {
                log(&format!("the About box keeps its default: {e}"));
            }
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title(if DEV { "Dirigent (dev)" } else { "Dirigent" })
                .inner_size(1480.0, 940.0)
                .min_inner_size(720.0, 480.0)
                // Tauri's own drop handler (for dropping files on the window)
                // switches off the page's HTML5 drag and drop on Windows — the
                // sessions list is reordered by dragging.
                .disable_drag_drop_handler()
                .on_new_window(|url, _features| {
                    open_in_browser(&url);
                    tauri::webview::NewWindowResponse::Deny
                })
                // The microphone, for dictation into a terminal: dirigent web's own page only (wry grants every page
                // when no handler is set). The camera never; anything else as the WebView decides.
                .on_permission_request(|webview, kind| {
                    permission_response(kind, || {
                        webview.url().is_ok_and(|u| may_use_microphone(&u, WORK_WEB_ORIGIN.lock().ok().as_deref().and_then(|o| o.as_deref())))
                    })
                });
            // The page knows it's in the app (and asks for the update status once it's up).
            // Not in the dev app: it has no updater, so the dev server's own view stands.
            if !DEV {
                builder = builder.initialization_script(updates::PAGE_MARKER);
            }
            // The Inbox count on the taskbar / Dock icon (badge.rs): in the dev app too.
            builder = builder.initialization_script(updates::TASKBAR_MARKER);
            // The secret the page's asks carry: a page framed in the window doesn't get it (updates::page_ask).
            builder = builder.initialization_script(updates::ask_secret_script(updates::ask_secret()));
            let taskbar = app.handle().clone();
            builder = builder
                // The page's asks to the app: a navigation to http://work-desktop.invalid/<secret>/<ask>,
                // cancelled here — Check for updates, Restart, or "send me the status". One without the
                // secret (a framed page's) is cancelled and does nothing.
                .on_navigation(move |url| match updates::page_ask(url.host_str(), url.path(), updates::ask_secret()) {
                    Some(updates::PageAsk::Hello) => {
                        updates::repeat_latest();
                        false
                    }
                    Some(updates::PageAsk::Check) => {
                        let _ = asks.send(updates::Request::Check);
                        false
                    }
                    Some(updates::PageAsk::Restart) => {
                        let _ = asks.send(updates::Request::Restart);
                        false
                    }
                    Some(updates::PageAsk::Badge(n)) => {
                        if let Some(w) = taskbar.get_webview_window("main") {
                            badge::show(&w, n);
                        }
                        false
                    }
                    Some(updates::PageAsk::Attention) => {
                        if let Some(w) = taskbar.get_webview_window("main") {
                            badge::ask_attention(&w);
                        }
                        false
                    }
                    None if url.host_str() == Some(updates::ASK_HOST) => false,
                    None if belongs_in_browser(&url) => {
                        open_in_browser(&url);
                        false
                    }
                    None => true,
                });
            // For scripts/terminal-latency.ts: a DevTools port to drive the page through. Tauri sets
            // WebView2's browser arguments itself, which overrides WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS,
            // so it goes here (with the flags wry passes by default).
            // Its own WebView2 profile, too: one browser process owns a profile folder, and a window
            // already open with other arguments would refuse this one.
            if let Ok(port) = std::env::var("WORK_DESKTOP_CDP_PORT") {
                if let Ok(port) = port.parse::<u16>() {
                    builder = builder
                        .data_directory(std::env::temp_dir().join(format!("work-desktop-cdp-{port}")))
                        .additional_browser_args(&format!(
                            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={port}"
                        ));
                }
            }
            let window = builder.build()?;
            watch_page(window.clone());
            // The screen's own frame rate, not WebKit's 60 (frame_rate.rs).
            #[cfg(target_os = "macos")]
            {
                let _ = window.with_webview(move |webview| {
                    // SAFETY: Tauri hands the live WKWebView, on the main thread.
                    let done = unsafe { frame_rate::uncap(webview.inner()) };
                    log(if done { "frame rate: the screen's" } else { "frame rate: WebKit's 60 (no switch in this WebKit)" });
                });
            }
            // Where an update stands, straight to this window: the card and the version are the app's.
            let pushed = window.clone();
            updates::on_change(move |json| {
                let _ = pushed.eval(&updates::page_script(json));
            });
            let bin_dir = bin_dir.clone();
            thread::spawn(move || {
                // The bundled CLI's copy (after an update this copies the new
                // one: a few seconds), the launchers, and PATH.
                let rt = match work_dir().filter(|_| !DEV) {
                    Some(dir) => {
                        let _ = window.eval("document.getElementById('msg') && (document.getElementById('msg').textContent = 'Setting up Dirigent…');");
                        match runtime::prepare(&dir) {
                            Ok(rt) => rt,
                            Err(e) => {
                                log(&format!("bundled CLI: {e}"));
                                None
                            }
                        }
                    }
                    None => None,
                };
                if let Some(rt) = &rt {
                    log(&format!("bundled CLI {} at {}", rt.version, rt.node.display()));
                    if let Some(bin) = &bin_dir {
                        path_setup::add(bin);
                    }
                    if first_run {
                        register_plugin(rt);
                    }
                }
                let rt = rt.as_ref();
                let mut current = match find_or_start_web(rt) {
                    Ok(u) => u,
                    Err(msg) => {
                        let js = format!("document.getElementById('msg').innerHTML = {:?};", msg);
                        let _ = window.eval(&js);
                        return;
                    }
                };
                log(&format!("showing {current}"));
                if let Ok(url) = Url::parse(&current) {
                    showing_work_web(&url);
                    let _ = window.navigate(url);
                }
                if std::env::var("WORK_DESKTOP_URL").is_ok() {
                    return; // pointed at one server on purpose (the latency script)
                }
                // Follow dirigent web: a restart (after a rebuild, `dirigent web --stop`, a crash)
                // comes back on another port. Keep the place in the app (the #route).
                let mut misses = 0;
                loop {
                    thread::sleep(Duration::from_secs(2));
                    if responds(&current) {
                        misses = 0;
                        continue;
                    }
                    // One slow answer isn't a dead server.
                    misses += 1;
                    if misses < 3 {
                        continue;
                    }
                    misses = 0;
                    log(&format!("{current} stopped answering"));
                    let next = match find_or_start_web(rt) {
                        Ok(n) => n,
                        Err(e) => {
                            log(&format!("no dirigent web yet: {e}"));
                            continue;
                        }
                    };
                    log(&format!("following dirigent web to {next}"));
                    if next == current && responds(&current) {
                        continue;
                    }
                    let fragment = window.url().ok().and_then(|u| u.fragment().map(str::to_string));
                    if let Ok(mut url) = Url::parse(&next) {
                        url.set_fragment(fragment.as_deref());
                        showing_work_web(&url);
                        let _ = window.navigate(url);
                    }
                    current = next;
                }
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the work window");
}

/// Ask the page every few seconds whether it still runs, and log when it stops answering and when it is back
/// (page_watch.rs). Its own thread: the window's follow loop sleeps between looks at dirigent web.
fn watch_page(window: tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    let start = Instant::now();
    let ms = move || start.elapsed().as_millis() as u64;
    let watch = Arc::new(Mutex::new(page_watch::PageWatch::new(ms())));
    // What an answer changed (the page is back), logged by this thread: the answer runs on the main thread, which
    // only records it.
    let back: Arc<Mutex<Option<page_watch::Change>>> = Arc::new(Mutex::new(None));
    thread::spawn(move || loop {
        thread::sleep(page_watch::ASK_EVERY);
        let (answered, came_back) = (watch.clone(), back.clone());
        let _ = window.eval_with_callback("1", move |_| {
            if let Some(c) = answered.lock().ok().and_then(|mut w| w.answered(ms())) {
                if let Ok(mut b) = came_back.lock() {
                    *b = Some(c);
                }
            }
        });
        let shown = window.is_visible().unwrap_or(true) && !window.is_minimized().unwrap_or(false);
        let stalled = watch.lock().ok().and_then(|mut w| w.look(ms(), shown));
        let returned = back.lock().ok().and_then(|mut b| b.take());
        for c in [returned, stalled].into_iter().flatten() {
            log(&page_watch::log_line(&c, window.url().ok().map(|u| u.to_string()).as_deref()));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_is_the_one_you_have_or_the_new_name() {
        let base = std::env::temp_dir().join(format!("dirigent-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        // A first install: nothing there yet.
        assert_eq!(home_folder(&base), base.join(".dirigent"));
        // Someone who used work keeps ~/.work.
        std::fs::create_dir_all(base.join(".work")).unwrap();
        assert_eq!(home_folder(&base), base.join(".work"));
        // The new name wins once it is there, whatever makes a ~/.work later.
        std::fs::create_dir_all(base.join(".dirigent")).unwrap();
        assert_eq!(home_folder(&base), base.join(".dirigent"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn the_microphone_only_for_work_web_the_camera_never_the_rest_as_the_webview_would() {
        use tauri::webview::{PermissionKind as K, PermissionResponse as R};
        assert_eq!(permission_response(K::Microphone, || true), R::Allow);
        assert_eq!(permission_response(K::Microphone, || false), R::Deny);
        // The camera: denied even for dirigent web, and without asking whether it is dirigent web.
        assert_eq!(permission_response(K::Camera, || true), R::Deny);
        assert_eq!(permission_response(K::Camera, || panic!("not asked for the camera")), R::Deny);
        assert_eq!(permission_response(K::Camera, || false), R::Deny);
        for k in [K::Geolocation, K::Notifications, K::DisplayCapture, K::Other] {
            assert_eq!(permission_response(k, || true), R::Default);
        }
    }

    #[test]
    fn only_the_work_web_the_window_shows_may_use_the_microphone() {
        let work = Some("http://127.0.0.1:4723");
        let ok = |s: &str, origin: Option<&str>| may_use_microphone(&Url::parse(s).unwrap(), origin);
        assert!(ok("http://127.0.0.1:4723/sessions/abc#/x", work));
        assert!(ok("http://127.0.0.1:4723/", work));
        // Another local server in the window (a dev server: it stays in the window), or another host name for it.
        assert!(!ok("http://127.0.0.1:3000/", work));
        assert!(!ok("http://localhost:4723/", work));
        assert!(!ok("https://127.0.0.1:4723/", work));
        // Before dirigent web is found, nothing.
        assert!(!ok("http://127.0.0.1:4723/", None));
        // Never off this machine or the loading page, whatever the origin says.
        assert!(!ok("http://192.168.1.5:4723/", Some("http://192.168.1.5:4723")));
        assert!(!ok("tauri://localhost/index.html", Some("tauri://localhost")));
        assert!(!ok("about:blank", work));
        assert!(ok("http://[::1]:4723/", Some("http://[::1]:4723")));
        // What the app records is the origin of the address it navigates to (path and route dropped).
        showing_work_web(&Url::parse("http://127.0.0.1:5555/dictation-demo/index.html#/s").unwrap());
        let recorded = WORK_WEB_ORIGIN.lock().unwrap().clone();
        assert_eq!(recorded.as_deref(), Some("http://127.0.0.1:5555"));
    }

    #[test]
    fn works_from_dot_work_or_home_never_the_install_folder() {
        let home = std::env::temp_dir().join(format!("wd-neutral-{}", std::process::id()));
        let work = home.join(".work");
        std::fs::create_dir_all(&home).unwrap();
        // Before ~/.work exists: the home folder.
        assert_eq!(neutral_dir(Some(work.clone())), Some(home.clone()));
        std::fs::create_dir_all(&work).unwrap();
        assert_eq!(neutral_dir(Some(work.clone())), Some(work.clone()));
        assert_eq!(neutral_dir(None), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    /// A command that exits with code 3 at once.
    fn exits_with_3() -> Command {
        let mut c = if cfg!(windows) { Command::new("cmd") } else { Command::new("sh") };
        c.args(if cfg!(windows) { ["/C", "exit 3"] } else { ["-c", "exit 3"] });
        c
    }

    #[test]
    fn a_named_child_says_how_it_ended_an_unnamed_one_nothing() {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut cmd = exits_with_3();
        spawn_collected_to(&mut cmd, Some("dirigent web"), move |line| tx.send(line).unwrap()).unwrap();
        let line = rx.recv_timeout(std::time::Duration::from_secs(20)).unwrap();
        assert!(line.starts_with("dirigent web (pid "), "{line}");
        assert!(line.contains("exited:") && line.contains('3'), "{line}");

        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let mut cmd = exits_with_3();
        spawn_collected_to(&mut cmd, None, move |line| tx.send(line).unwrap()).unwrap();
        // Collected without a word: the sender goes with the thread, nothing sent.
        assert!(rx.recv_timeout(std::time::Duration::from_secs(20)).is_err());
    }

    #[test]
    fn a_link_goes_to_the_browser_whole_and_never_through_explorer() {
        // A Confluence draft's link: its query string is what made explorer open a folder.
        let url = "https://example.atlassian.net/wiki/spaces/X/pages/edit-v2/1?draftShareId=ab-12&x=1";
        let (program, args) = browser_command(url);
        assert_ne!(program, "explorer");
        assert_eq!(args.last().map(String::as_str), Some(url));
        #[cfg(windows)]
        assert_eq!((program, args.len()), ("rundll32", 2));
    }

    #[test]
    fn only_pages_off_this_machine_go_to_the_browser() {
        let out = |u: &str| belongs_in_browser(&Url::parse(u).unwrap());
        assert!(out("https://my.adventures.is/"));
        assert!(out("http://github.com/org/repo/pull/1"));
        assert!(out("https://10.0.0.5:8080/"));
        // dirigent web, the loading page, a local server: the window.
        assert!(!out("http://127.0.0.1:49674/#/sessions"));
        assert!(!out("http://localhost:5173/"));
        assert!(!out("http://[::1]:3000/"));
        assert!(!out("http://tauri.localhost/index.html"));
        assert!(!out("tauri://localhost/index.html"));
        assert!(!out("about:blank"));
        // The page's asks are the app's, never the browser's (handled before this).
        assert!(out("http://work-desktop.invalid/check"));
    }

    #[test]
    fn a_wait_that_failed_says_so() {
        let err: std::io::Result<std::process::ExitStatus> = Err(std::io::Error::other("gone"));
        assert_eq!(exit_line("dirigent web", 7, &err), "dirigent web (pid 7): couldn't wait for it: gone");
    }

    #[test]
    fn reads_the_version_work_web_says() {
        let body = r#"{"mode":"dashboard","pid":20340,"lean":false,"build":"1791189563337","version":"2.0.1"}"#;
        assert_eq!(context_version(body).as_deref(), Some("2.0.1"));
        assert_eq!(context_version(r#"{"version":"2.0.2-dev.3+aeed538"}"#).as_deref(), Some("2.0.2-dev.3+aeed538"));
        // From before it said, or something that isn't a version: none.
        assert_eq!(context_version(r#"{"mode":"dashboard","pid":1}"#), None);
        assert_eq!(context_version(r#"{"version":"../../x"}"#), None);
        assert_eq!(context_version(r#"{"version":"2.0.1"#), None);
    }

    #[test]
    fn the_dev_app_starts_this_checkouts_dev_server() {
        let c = dev_server_command();
        let args: Vec<String> = c.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(args[0].replace('\\', "/").ends_with("/dist/bin.js"));
        assert_eq!(&args[1..], ["web", "--dev", "--no-open"]);
        // The installed app reads the real dirigent web's files; the dev app (`--features dev`) the dev server's.
        let want = if DEV { ("web-dev.url", "web-dev.pid") } else { ("web.url", "web.pid") };
        assert_eq!((discovery_file("url"), discovery_file("pid")), want);
    }

    #[test]
    fn replaces_any_other_version_and_one_too_old_to_say() {
        assert!(!other_version("2.0.1", Some("2.0.1")));
        assert!(other_version("2.0.1", Some("2.0.0")));
        assert!(other_version("2.0.1", Some("2.0.2-dev.1+a121d9c")));
        assert!(other_version("2.0.1", None));
    }
}
