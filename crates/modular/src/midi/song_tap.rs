//! The song script's view of MIDI input: the note and CC events its bindings
//! listen to, stamped with the engine's bar and handed to a sink. Runs on
//! midir's input threads and the main thread, never the audio thread.

use crate::audio::TransportMeter;
use napi_derive::napi;
use parking_lot::Mutex;
use std::sync::Arc;

/// What a song binding listens to.
#[napi(string_enum = "camelCase")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SongMidiKind {
    /// A note's presses and releases.
    Note,
    /// A 7-bit controller's changes.
    Cc,
}

/// What happened on a bound note or controller.
#[napi(string_enum = "camelCase")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SongMidiEventKind {
    /// A note on with a velocity above 0.
    Press,
    /// A note off or a note on of velocity 0.
    Release,
    /// A control change.
    Change,
}

/// A MIDI event a song binding listens to.
#[napi(object)]
#[derive(Clone, Debug, PartialEq)]
pub struct SongMidiEvent {
    pub kind: SongMidiEventKind,
    /// The note or controller number, 0–127.
    pub number: u32,
    /// The MIDI channel, 1–16.
    pub channel: u32,
    /// The velocity of a press or release, or the controller's value.
    pub value: u32,
    /// The input it came from, as the system names it.
    pub device: String,
    /// The engine's bar when it arrived: the session bar under a session
    /// clock, else completed bars plus the phase of the current one. Left
    /// out while no engine runs, so the song stamps it when it arrives.
    pub bar: Option<f64>,
}

/// One binding the tap matches events against.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TapBinding {
    pub kind: SongMidiKind,
    pub number: u8,
    /// 1–16; `None` matches every channel.
    pub channel: Option<u8>,
    /// Lowercase; matches any device whose lowercase name contains it.
    /// `None` matches every device.
    pub device: Option<String>,
}

impl TapBinding {
    fn matches(&self, kind: SongMidiKind, number: u8, channel: u8, device_lower: &str) -> bool {
        self.kind == kind
            && self.number == number
            && self.channel.is_none_or(|c| c == channel)
            && self
                .device
                .as_deref()
                .is_none_or(|d| device_lower.contains(d))
    }
}

/// Where matched events go, called on the thread that offered them.
pub(crate) type SongSink = Arc<dyn Fn(SongMidiEvent) + Send + Sync>;

struct TapState {
    bindings: Vec<TapBinding>,
    meter: Option<Arc<TransportMeter>>,
    sink: Option<SongSink>,
}

/// Matches MIDI input against the song's bindings. The lock is held only to
/// match and copy out the meter and sink, so an input thread never waits on
/// a sink call.
pub(crate) struct SongTap {
    state: Mutex<TapState>,
}

/// A note on, note off or control change, with a 1-based channel.
fn decode(bytes: &[u8]) -> Option<(SongMidiEventKind, u8, u8, u8)> {
    let [status, number, value] = *bytes else {
        return None;
    };
    if number > 0x7F || value > 0x7F {
        return None;
    }
    let channel = (status & 0x0F) + 1;
    let kind = match status & 0xF0 {
        0x90 if value > 0 => SongMidiEventKind::Press,
        0x80 | 0x90 => SongMidiEventKind::Release,
        0xB0 => SongMidiEventKind::Change,
        _ => return None,
    };
    Some((kind, number, channel, value))
}

/// The bar a song counts in, as `engineBar` reads it from a transport snapshot.
fn song_bar(meter: &TransportMeter) -> f64 {
    let transport = meter.snapshot();
    if transport.session_clock_active {
        transport.session_bar
    } else {
        transport.bar as f64 + transport.bar_phase
    }
}

impl SongTap {
    pub(crate) fn new() -> Self {
        Self {
            state: Mutex::new(TapState {
                bindings: Vec::new(),
                meter: None,
                sink: None,
            }),
        }
    }

    pub(crate) fn set_bindings(&self, bindings: Vec<TapBinding>) {
        self.state.lock().bindings = bindings;
    }

    /// The meter of the engine that plays, which stamps every event's bar.
    pub(crate) fn set_meter(&self, meter: Arc<TransportMeter>) {
        self.state.lock().meter = Some(meter);
    }

    pub(crate) fn set_sink(&self, sink: SongSink) {
        self.state.lock().sink = Some(sink);
    }

    /// Send `bytes`, one raw MIDI message from `device_name`, to the sink when
    /// a binding listens to it. `device_lower` is the name in lowercase, which
    /// each caller computes once per device. Anything but a note or control
    /// change returns before the lock. Allocates only for an event it sends.
    pub(crate) fn offer(&self, device_lower: &str, device_name: &str, bytes: &[u8]) {
        let Some((kind, number, channel, value)) = decode(bytes) else {
            return;
        };
        let binding_kind = match kind {
            SongMidiEventKind::Change => SongMidiKind::Cc,
            SongMidiEventKind::Press | SongMidiEventKind::Release => SongMidiKind::Note,
        };
        let (meter, sink) = {
            let state = self.state.lock();
            let Some(sink) = &state.sink else {
                return;
            };
            if !state
                .bindings
                .iter()
                .any(|b| b.matches(binding_kind, number, channel, device_lower))
            {
                return;
            }
            (state.meter.clone(), sink.clone())
        };
        sink(SongMidiEvent {
            kind,
            number: number.into(),
            channel: channel.into(),
            value: value.into(),
            device: device_name.to_string(),
            bar: meter.as_deref().map(song_bar),
        });
    }
}

#[cfg(test)]
#[path = "song_tap_tests.rs"]
mod tests;
