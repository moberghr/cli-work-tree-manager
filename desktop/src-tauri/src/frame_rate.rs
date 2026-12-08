//! The window draws at the screen's own rate on macOS.
//!
//! WebKit holds a page to about 60 frames a second whatever the screen does
//! (its "prefer page rendering updates near 60fps" feature, on by default), so
//! on a 120 Hz MacBook the app scrolled, animated and echoed a key at half the
//! rate a browser tab does. Measured in this app on a 120 Hz screen: 60 frames
//! a second with the feature on, 120 with it off.
//!
//! The switch is WebKit's own list of features (`+[WKPreferences _features]`,
//! `-_setEnabled:forFeature:`): not public API, so every step is asked for
//! first (`respondsToSelector:`), and a WebKit without them leaves the page at
//! 60 as before — nothing fails.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool};
use objc2::{msg_send, sel};
use objc2_foundation::{NSArray, NSString};

/// The feature's key in WebKit's list.
const FEATURE: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

/// Turn the 60 fps preference off for this `WKWebView`. True when it was found and switched.
///
/// # Safety
/// `webview` is a live `WKWebView`, and this runs on the main thread.
pub unsafe fn uncap(webview: *mut std::ffi::c_void) -> bool {
    let webview = webview as *mut AnyObject;
    if webview.is_null() {
        return false;
    }
    let Some(class) = AnyClass::get(c"WKPreferences") else { return false };
    let listed: Bool = msg_send![class, respondsToSelector: sel!(_features)];
    if !listed.as_bool() {
        return false;
    }
    let config: *mut AnyObject = msg_send![webview, configuration];
    if config.is_null() {
        return false;
    }
    let prefs: *mut AnyObject = msg_send![config, preferences];
    if prefs.is_null() {
        return false;
    }
    let settable: Bool = msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
    if !settable.as_bool() {
        return false;
    }
    let features: Option<Retained<NSArray<AnyObject>>> = msg_send![class, _features];
    let Some(features) = features else { return false };
    for feature in features.iter() {
        let keyed: Bool = msg_send![&*feature, respondsToSelector: sel!(key)];
        if !keyed.as_bool() {
            continue;
        }
        let key: Option<Retained<NSString>> = msg_send![&*feature, key];
        if key.is_some_and(|k| k.to_string() == FEATURE) {
            let _: () = msg_send![prefs, _setEnabled: false, forFeature: &*feature];
            return true;
        }
    }
    false
}
