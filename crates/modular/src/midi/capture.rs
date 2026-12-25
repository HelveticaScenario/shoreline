//! What the MIDI inputs of this computer play, kept for the main thread to
//! send to the other people in a session.

use super::movements::{is_continuous, keep_latest, raw_movement};
use modular_core::types::DeviceName;

/// Once this many messages wait for a busy main thread, movements that later
/// ones replace are dropped, and if that makes no room, so are new presses. A
/// movement still gets in, so that every control ends where its player leaves
/// it, and so do releases, up to as many again, so that no note is left on.
pub(super) const CAPTURE_LIMIT: usize = 4096;

/// A channel-voice message as the device sent it, or no bytes at all once the
/// device closed, which lets go of everything held on it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RawMidi {
    pub device: DeviceName,
    pub data: Vec<u8>,
}

/// Tells the main thread that messages wait for it. It runs on the thread that
/// delivers MIDI, so it must return at once.
pub(crate) type Wake = Box<dyn Fn() + Send>;

/// Collects messages while it has someone to wake, and nothing otherwise.
#[derive(Default)]
pub(super) struct MidiCapture {
    wake: Option<Wake>,
    pending: Vec<RawMidi>,
}

impl MidiCapture {
    /// Start collecting, or stop with `None`. Either way nothing waits.
    pub(super) fn set_wake(&mut self, wake: Option<Wake>) {
        self.wake = wake;
        self.take();
    }

    pub(super) fn take(&mut self) -> Vec<RawMidi> {
        std::mem::take(&mut self.pending)
    }

    /// Keep a message from a device, waking the main thread for the first.
    pub(super) fn record(&mut self, data: &[u8], device: &DeviceName) {
        let Some(data) = channel_voice(data) else {
            return;
        };
        if self.pending.len() >= CAPTURE_LIMIT {
            keep_latest(&mut self.pending, raw_movement);
        }
        let limit = if is_release(data) {
            2 * CAPTURE_LIMIT
        } else {
            CAPTURE_LIMIT
        };
        if is_continuous(data) || self.pending.len() < limit {
            self.push(data, device);
        }
    }

    /// Keep that a device closed.
    pub(super) fn record_closed(&mut self, device: &DeviceName) {
        self.push(&[], device);
    }

    fn push(&mut self, data: &[u8], device: &DeviceName) {
        let Some(wake) = &self.wake else {
            return;
        };
        self.pending.push(RawMidi {
            device: device.clone(),
            data: data.to_vec(),
        });
        if self.pending.len() == 1 {
            wake();
        }
    }
}

/// Whether a message lets go of a note or a pedal.
fn is_release(data: &[u8]) -> bool {
    match data[0] & 0xF0 {
        0x80 => true,
        0x90 => data[2] == 0,
        0xB0 => matches!(data[1], 64..=69) && data[2] < 64,
        _ => false,
    }
}

/// The bytes of the well-formed channel-voice message `data` starts with.
pub(super) fn channel_voice(data: &[u8]) -> Option<&[u8]> {
    let length = match data.first()? & 0xF0 {
        0x80..=0xB0 | 0xE0 => 3,
        0xC0 | 0xD0 => 2,
        _ => return None,
    };
    let message = data.get(..length)?;
    message[1..]
        .iter()
        .all(|byte| *byte < 0x80)
        .then_some(message)
}
