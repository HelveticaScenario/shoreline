//! The ports the song script's MIDI bindings keep open beside the patch's.

use super::devices::{SongWants, plan_song_closes};
use super::{MidiInputManager, OPENS_EVERY_PORT, SongTap, TapBinding};
use std::collections::HashSet;
use std::sync::Arc;

/// The ports `bindings` listen on: every port for one naming no device, where
/// `opens_every_port`, and each port whose name contains a binding's device.
pub(super) fn song_wants(bindings: &[TapBinding], opens_every_port: bool) -> SongWants {
    let mut substrings: Vec<String> = Vec::new();
    let mut every_port = false;
    for binding in bindings {
        match &binding.device {
            Some(device) => {
                if !substrings.contains(device) {
                    substrings.push(device.clone());
                }
            }
            None => every_port = opens_every_port,
        }
    }
    SongWants {
        every_port,
        substrings,
    }
}

impl MidiInputManager {
    pub(crate) fn song_tap(&self) -> &Arc<SongTap> {
        &self.song_tap
    }

    /// Listen for `bindings`: open the ports they want, and close at once the
    /// ports only the song keeps open that they do not want.
    pub(crate) fn set_song_bindings(&self, bindings: Vec<TapBinding>) {
        *self.song_wants.lock() = song_wants(&bindings, OPENS_EVERY_PORT);
        self.song_tap.set_bindings(bindings);
        self.try_reconnect();
        let to_close = {
            let connected: HashSet<String> = self.connections.lock().keys().cloned().collect();
            let deferred = self.deferred_disconnects.lock();
            let desired = self.desired_devices.lock();
            let song = self.song_wants.lock();
            plan_song_closes(&connected, &desired, &deferred, &song)
        };
        self.close_ports(&to_close, "no song binding listens to it");
    }
}

#[cfg(test)]
#[path = "song_ports_tests.rs"]
mod tests;
