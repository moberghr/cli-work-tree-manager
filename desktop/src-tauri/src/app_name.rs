//! The app's name where the system shows it: the bundle in Applications (macOS) and the About box.
//!
//! Through 3.0.3 the installer made `work.app`. A fresh install is `Dirigent.app` now (`PACK_TITLE`, velopack.mjs),
//! but an update replaces what is inside the bundle it runs from and never renames it (Velopack finds its root by
//! the `.app` in the running executable's path), so a copy installed before would be `work.app` for good. On its
//! first start after the update it renames its own bundle and starts again from there. Once: after it, the bundle
//! is no longer `work.app`. Nothing else names the bundle's path — the CLI and PATH use Dirigent's folder — and the
//! bundle id, which is what macOS knows the app by, is unchanged.

use std::path::{Path, PathBuf};

/// The bundle's name through 3.0.3, and now.
const OLD_BUNDLE: &str = "work.app";
const NEW_BUNDLE: &str = "Dirigent.app";

/// The bundle this executable runs from when it is the old `work.app`, and what to call it instead.
/// `None` for anything else: the new name, a copy you named yourself, the dev app, a bare binary.
pub fn rename_of(exe: &Path) -> Option<(PathBuf, PathBuf)> {
    // <bundle>/Contents/MacOS/<exe>
    let bundle = exe.parent()?.parent()?.parent()?;
    if exe.parent()?.file_name()? != "MacOS" || exe.parent()?.parent()?.file_name()? != "Contents" {
        return None;
    }
    if bundle.file_name()? != OLD_BUNDLE {
        return None;
    }
    Some((bundle.to_path_buf(), bundle.with_file_name(NEW_BUNDLE)))
}

/// Renames an installed `work.app` to `Dirigent.app` and starts it again from there. Returns only when there was
/// nothing to do, or it couldn't (a `Dirigent.app` already beside it, a folder it may not write): then the app
/// runs on as it is, under its old name, and the log says why.
#[cfg(target_os = "macos")]
pub fn rename_installed(log: fn(&str)) {
    let Some((old, new)) = std::env::current_exe().ok().and_then(|exe| rename_of(&exe)) else { return };
    if new.exists() {
        log(&format!("left {} as it is: {} is already there", old.display(), new.display()));
        return;
    }
    if let Err(e) = std::fs::rename(&old, &new) {
        log(&format!("could not rename {} to {}: {e}", old.display(), new.display()));
        return;
    }
    log(&format!("renamed {} to {}", old.display(), new.display()));
    // From its new place: this process's own paths (and Velopack's) still say work.app.
    match std::process::Command::new("/usr/bin/open").arg("-n").arg(&new).spawn() {
        Ok(_) => std::process::exit(0),
        // Renamed but not restarted: this copy runs on (its files are open), and the next start is from Dirigent.app.
        Err(e) => log(&format!("could not start {}: {e}", new.display())),
    }
}

/// What the About box says under the name and version (macOS; the other systems have no About box of the app's).
pub fn about_credits(home: Option<&Path>) -> String {
    let data = home.map(|h| h.display().to_string()).unwrap_or_else(|| "Dirigent's folder".into());
    format!(
        "Your coding agents side by side, each in its own git worktree.\n\n\
         Free and open source, MIT licensed.\n\
         moberghr.github.io/dirigent\n\
         github.com/moberghr/dirigent\n\n\
         Your sessions and settings are in {data}.\n\
         Nothing is sent to Moberg."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_installed_work_app_is_renamed_beside_itself() {
        let exe = Path::new("/Applications/work.app/Contents/MacOS/work-desktop");
        assert_eq!(rename_of(exe), Some((PathBuf::from("/Applications/work.app"), PathBuf::from("/Applications/Dirigent.app"))));
        let user = Path::new("/Users/a/Applications/work.app/Contents/MacOS/work-desktop");
        assert_eq!(rename_of(user).unwrap().1, PathBuf::from("/Users/a/Applications/Dirigent.app"));
    }

    #[test]
    fn nothing_else_is_renamed() {
        // Already renamed, a name of your own, the dev app, a bare binary, a work.app that isn't the bundle we run from.
        for exe in [
            "/Applications/Dirigent.app/Contents/MacOS/work-desktop",
            "/Applications/My work.app/Contents/MacOS/work-desktop",
            "/x/target/debug/Dirigent dev.app/Contents/MacOS/work-desktop",
            "/x/target/release/work-desktop",
            "/Applications/work.app/Contents/Resources/work-desktop",
            "/Applications/work.app/work-desktop",
            "work-desktop",
        ] {
            assert_eq!(rename_of(Path::new(exe)), None, "{exe}");
        }
    }

    #[test]
    fn the_about_box_says_where_your_data_is() {
        let c = about_credits(Some(Path::new("/Users/a/.work")));
        assert!(c.contains("/Users/a/.work"));
        assert!(c.contains("MIT"));
        assert!(about_credits(Some(Path::new("/Users/a/.dirigent"))).contains("/Users/a/.dirigent"));
        assert!(about_credits(None).contains("Dirigent's folder"));
    }
}
