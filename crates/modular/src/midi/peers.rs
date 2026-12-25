//! MIDI crossing the network in a session: what this computer's devices play
//! goes out, and what the other people play comes in beside it.

use super::capture::{RawMidi, Wake, channel_voice};
use super::movements::is_continuous;
use super::parse::parse_midi_message;
use super::{MIDI_BUFFER_SIZE, MidiInputManager};
use modular_core::types::DeviceName;

/// The most device names taken from the network while the app runs. A device
/// name lives as long as the process does, so its count needs a bound.
pub(super) const MAX_PEER_DEVICE_NAMES: usize = 256;
/// Once this many messages are queued, movements that later ones replace are
/// dropped before more come from the network. If that makes no room, a movement
/// gets in only to bring a control back to rest, which leaves the rest for notes
/// and for this computer's own devices.
const PEER_CONTINUOUS_LIMIT: usize = MIDI_BUFFER_SIZE / 2;

impl MidiInputManager {
    /// Collect what this computer's devices play, calling `wake` when messages
    /// start to wait, or stop with `None`.
    pub(crate) fn set_capture(&self, wake: Option<Wake>) {
        self.capture.lock().set_wake(wake);
    }

    /// The messages collected since the last call.
    pub(crate) fn take_captured(&self) -> Vec<RawMidi> {
        self.capture.lock().take()
    }

    fn peer_device(&self, name: &str) -> Option<DeviceName> {
        let mut names = self.peer_device_names.lock();
        if !names.contains(name) {
            if names.len() >= MAX_PEER_DEVICE_NAMES {
                return None;
            }
            names.insert(name.to_string());
        }
        Some(DeviceName::intern(name))
    }

    /// Play messages from someone else in the session, in order. They are not
    /// captured, so they never go back out. One without any bytes lets go of
    /// everything held on its device. Malformed ones are skipped.
    pub(crate) fn push_peer<'a>(
        &self,
        peer_id: &str,
        messages: impl IntoIterator<Item = (&'a str, &'a [u8])>,
    ) {
        let mut state = self.parse_state.lock();
        if state.messages.len() >= PEER_CONTINUOUS_LIMIT {
            state.drop_replaced_movements();
        }
        // Settled once for the batch, so that a control it moves does not stop
        // part of the way.
        let crowded = state.messages.len() >= PEER_CONTINUOUS_LIMIT;
        let player = state.peer(peer_id);
        let timestamp_us = state.newest_timestamp();
        for (device, data) in messages {
            let Some(device) = self.peer_device(device) else {
                continue;
            };
            let device = device.played_by(player);
            if data.is_empty() {
                state.release(&device);
                continue;
            }
            let Some(data) = channel_voice(data) else {
                continue;
            };
            if crowded && is_continuous(data) {
                let data = [data[0], data[1], data.get(2).copied().unwrap_or(0)];
                if !state.device(&device).held.returns_to_rest(data) {
                    continue;
                }
            }
            parse_midi_message(data, &device, timestamp_us, &mut state);
        }
    }

    /// Let go of everything a peer holds, or everything all of them hold.
    pub(crate) fn release_peer(&self, peer_id: Option<&str>) {
        self.parse_state.lock().release_peer(peer_id);
    }
}
