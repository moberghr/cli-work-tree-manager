//! Whether the page still answers: a frozen page leaves a trace in desktop.log.
//!
//! The window went black during a move of all sessions, and a page that hangs (its main thread stuck, its process
//! alive) has no signal in wry or Tauri (WebKit's `_webViewWebProcessDidBecomeUnresponsive:` is private). So the app
//! asks: every `ASK_EVERY` it runs a tiny script in the page (`eval_with_callback`), whose answer comes back only when
//! the page's main thread runs it — WebKit (and wry) answer every evaluation, a result or an error, once it ran; one
//! that navigates away answers with an error. No answer for `STALL_MS` while the window is shown (not hidden, not
//! minimized) is logged once, with the address; the first answer after it is logged with how long the page was gone.
//! Only logged: a page that is busy for half a minute may still come back, and a reload would lose what it holds.
//!
//! Cheaper than a heartbeat from the page to dirigent web: nothing in the page, no route, and it sees the window the
//! user looks at (a browser tab has its own tools). Asked while the page loads, the answer waits for the load (or is
//! dropped before the first one: wry queues those scripts without their callback) — the next ask answers.

use std::time::Duration;

/// How often the page is asked.
pub const ASK_EVERY: Duration = Duration::from_secs(5);
/// No answer for this long, while shown: the page is frozen.
pub const STALL_MS: u64 = 15_000;

/// What to log.
#[derive(Debug, PartialEq, Eq)]
pub enum Change {
    /// No answer for this many ms while shown.
    Stalled { for_ms: u64 },
    /// An answer after a stall: the page answered nothing for this many ms.
    Back { after_ms: u64 },
}

/// The page's answers over time (ms on a monotonic clock). Pure: times passed in.
pub struct PageWatch {
    last_answer: u64,
    stalled: bool,
}

impl PageWatch {
    pub fn new(now: u64) -> Self {
        PageWatch { last_answer: now, stalled: false }
    }

    /// The page answered at `now`.
    pub fn answered(&mut self, now: u64) -> Option<Change> {
        let gap = now.saturating_sub(self.last_answer);
        self.last_answer = now;
        if std::mem::replace(&mut self.stalled, false) {
            Some(Change::Back { after_ms: gap })
        } else {
            None
        }
    }

    /// A look at `now`: `shown` the window is (not hidden or minimized). Hidden, nothing is said, and its silence
    /// doesn't count once it is shown again (the clock restarts then).
    pub fn look(&mut self, now: u64, shown: bool) -> Option<Change> {
        if !shown {
            if !self.stalled {
                self.last_answer = now;
            }
            return None;
        }
        let gap = now.saturating_sub(self.last_answer);
        if !self.stalled && gap >= STALL_MS {
            self.stalled = true;
            return Some(Change::Stalled { for_ms: gap });
        }
        None
    }
}

/// The line desktop.log gets.
pub fn log_line(change: &Change, url: Option<&str>) -> String {
    let at = url.unwrap_or("an unknown address");
    match change {
        Change::Stalled { for_ms } => format!("the page stopped answering ({} s with no answer, the window shown) at {at}", for_ms / 1000),
        Change::Back { after_ms } => format!("the page answers again after {} s at {at}", after_ms / 1000),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_answers_says_nothing() {
        let mut w = PageWatch::new(0);
        for t in (5_000..60_000).step_by(5_000) {
            assert_eq!(w.answered(t), None);
            assert_eq!(w.look(t, true), None);
        }
    }

    #[test]
    fn silent_for_stall_ms_while_shown_is_said_once_and_its_answer_with_the_gap() {
        let mut w = PageWatch::new(0);
        assert_eq!(w.answered(1_000), None);
        assert_eq!(w.look(10_000, true), None);
        assert_eq!(w.look(16_000, true), Some(Change::Stalled { for_ms: 15_000 }));
        assert_eq!(w.look(30_000, true), None);
        assert_eq!(w.answered(41_000), Some(Change::Back { after_ms: 40_000 }));
        assert_eq!(w.answered(46_000), None);
    }

    #[test]
    fn hidden_or_minimized_its_silence_does_not_count() {
        let mut w = PageWatch::new(0);
        assert_eq!(w.look(60_000, false), None);
        // Shown again: the clock starts now.
        assert_eq!(w.look(65_000, true), None);
        assert_eq!(w.look(76_000, true), Some(Change::Stalled { for_ms: 16_000 }));
    }

    #[test]
    fn stalled_then_hidden_still_says_when_it_is_back() {
        let mut w = PageWatch::new(0);
        assert!(w.look(20_000, true).is_some());
        assert_eq!(w.look(25_000, false), None);
        assert_eq!(w.answered(30_000), Some(Change::Back { after_ms: 30_000 }));
    }

    #[test]
    fn the_log_lines() {
        assert_eq!(
            log_line(&Change::Stalled { for_ms: 15_400 }, Some("http://127.0.0.1:4/#/accounts")),
            "the page stopped answering (15 s with no answer, the window shown) at http://127.0.0.1:4/#/accounts"
        );
        assert_eq!(log_line(&Change::Back { after_ms: 42_000 }, None), "the page answers again after 42 s at an unknown address");
    }
}
