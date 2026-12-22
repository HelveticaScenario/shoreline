//! What the MIDI inputs of this computer play, kept for the main thread to
//! send to the other people in a session.

use super::parse::is_continuous;
use modular_core::types::DeviceName;

/// The most messages kept while the main thread is busy.
const CAPTURE_LIMIT: usize = 4096;
/// Continuous controllers stop here, which leaves the rest for notes.
const CONTINUOUS_LIMIT: usize = CAPTURE_LIMIT / 2;

/// A channel-voice message as the device sent it.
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
        self.pending.clear();
    }

    pub(super) fn take(&mut self) -> Vec<RawMidi> {
        std::mem::take(&mut self.pending)
    }

    /// Keep a message from a device, waking the main thread for the first.
    pub(super) fn record(&mut self, data: &[u8], device: &DeviceName) {
        let Some(wake) = &self.wake else {
            return;
        };
        let Some(data) = channel_voice(data) else {
            return;
        };
        let limit = if is_continuous(data) {
            CONTINUOUS_LIMIT
        } else {
            CAPTURE_LIMIT
        };
        if self.pending.len() >= limit {
            return;
        }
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
