//! What the MIDI inputs of this computer play, kept for the main thread to
//! send to the other people in a session.

use super::movements::{is_continuous, keep_latest, raw_movement};
use modular_core::types::DeviceName;

/// The most messages kept while the main thread is busy. A movement gets in
/// past it, so that every control ends where its player leaves it.
const CAPTURE_LIMIT: usize = 4096;
/// Once this many wait, movements that later ones replace are dropped, which
/// leaves the rest for notes.
const THIN_AT: usize = CAPTURE_LIMIT / 2;
/// The messages that arrive before the queue is searched again.
const THIN_EVERY: usize = 512;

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
    /// How long the queue may get before it is thinned.
    thin_at: usize,
}

impl MidiCapture {
    /// Start collecting, or stop with `None`. Either way nothing waits.
    pub(super) fn set_wake(&mut self, wake: Option<Wake>) {
        self.wake = wake;
        self.take();
    }

    pub(super) fn take(&mut self) -> Vec<RawMidi> {
        self.thin_at = THIN_AT;
        std::mem::take(&mut self.pending)
    }

    /// Keep a message from a device, waking the main thread for the first.
    pub(super) fn record(&mut self, data: &[u8], device: &DeviceName) {
        let Some(data) = channel_voice(data) else {
            return;
        };
        if !is_continuous(data) {
            if self.pending.len() < CAPTURE_LIMIT {
                self.push(data, device);
            }
            return;
        }
        if self.wake.is_some() && self.pending.len() >= self.thin_at {
            keep_latest(&mut self.pending, raw_movement);
            self.thin_at = THIN_AT.max(self.pending.len() + THIN_EVERY);
        }
        self.push(data, device);
    }

    /// Keep that a device closed with something held on it.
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
