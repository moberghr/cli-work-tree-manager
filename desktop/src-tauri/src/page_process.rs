//! The page's web content process ending (macOS).
//!
//! WebKit runs the page in a process of its own. When that process ends — killed for memory, or crashed — the
//! WKWebView keeps the window but draws nothing: the window went black (reported after a move of all sessions, with
//! dirigent web still answering), and only a restart of the app brought the page back. WebKit says so to the
//! navigation delegate (`webViewWebContentProcessDidTerminate:`), which wry implements and Tauri hands on as
//! `Builder::on_web_content_process_terminate` (macOS and iOS only). The app writes it to desktop.log and reloads the
//! page, at the address it showed (its #route kept).
//!
//! A page that kills its process again as soon as it loads would reload forever: after `MAX_RELOADS` within
//! `WINDOW_SECS`, it is only logged, and the window stays as it is until the app is restarted.
//!
//! A page that hangs without its process ending has no such signal in wry or Tauri (WebKit's
//! `_webViewWebProcessDidBecomeUnresponsive:` is private, on the UI delegate wry owns): not handled here.

/// Reloads within `WINDOW_SECS` before the app stops reloading.
pub const MAX_RELOADS: usize = 3;
pub const WINDOW_SECS: u64 = 60;

/// When the page's process ended lately: whether to reload this time.
#[derive(Default)]
pub struct Terminations {
    times: Vec<u64>,
}

impl Terminations {
    /// The process ended at `now` (seconds): true to reload, false once it ended `MAX_RELOADS` times within the window.
    pub fn ended(&mut self, now: u64) -> bool {
        self.times.retain(|t| now.saturating_sub(*t) < WINDOW_SECS);
        self.times.push(now);
        self.times.len() <= MAX_RELOADS
    }
}

/// The line desktop.log gets.
pub fn log_line(url: Option<&str>, reload: bool) -> String {
    let at = url.unwrap_or("an unknown address");
    if reload {
        format!("the page's web content process ended (killed for memory, or crashed) at {at}: reloading the page")
    } else {
        format!(
            "the page's web content process ended at {at} again ({MAX_RELOADS} times within {WINDOW_SECS} s): not reloading; restart the app"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reloads_until_it_keeps_ending_then_stops_and_starts_again_after_a_quiet_minute() {
        let mut t = Terminations::default();
        assert!(t.ended(100));
        assert!(t.ended(110));
        assert!(t.ended(120));
        assert!(!t.ended(130));
        assert!(!t.ended(150));
        // A minute after the last ones, a single end reloads again.
        assert!(t.ended(300));
    }

    #[test]
    fn the_log_line_says_where_and_what_it_did() {
        assert!(log_line(Some("http://127.0.0.1:4/#/accounts"), true).contains("http://127.0.0.1:4/#/accounts: reloading the page"));
        assert!(log_line(None, false).contains("not reloading"));
    }
}
