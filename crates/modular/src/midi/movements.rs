//! Movements: messages that each carry one step of a control's travel, which
//! the control's next message replaces.

use super::capture::RawMidi;
use modular_core::types::{DeviceName, Message};
use std::collections::HashSet;
use std::hash::Hash;

/// Whether a message carries one step of a movement that its next message
/// replaces: a knob, bend or pressure, but not a note, a pedal, a parameter
/// number or a mode change.
pub(super) fn is_continuous(data: &[u8]) -> bool {
    match (data[0] & 0xF0, data.get(1)) {
        (0xB0, Some(cc)) => !matches!(cc, 6 | 38 | 64..=69 | 96..=101 | 120..=127),
        (status, _) => matches!(status, 0xA0 | 0xD0 | 0xE0),
    }
}

/// A control's device, status byte and number (0 where it has none).
pub(super) type Moved = (Option<DeviceName>, u8, u8);

/// What a captured message moves, if it is a movement.
pub(super) fn raw_movement(RawMidi { device, data }: &RawMidi) -> Option<Moved> {
    // A device that closed left no bytes.
    let status = *data.first()?;
    let selector = match status & 0xF0 {
        0xA0 | 0xB0 => data[1],
        _ => 0,
    };
    is_continuous(data).then(|| (Some(device.clone()), status, selector))
}

/// What a parsed message moves, if it is a movement.
pub(super) fn movement(message: &Message) -> Option<Moved> {
    /// Sets the 14-bit value of a controller apart from its 7-bit one.
    const FINE: u8 = 0x80;
    let (device, status, selector) = match message {
        Message::MidiCC(m) => (&m.device, 0xB0 | m.channel, m.cc),
        Message::MidiCC14Bit(m) => (&m.device, 0xB0 | m.channel, m.cc | FINE),
        Message::MidiPitchBend(m) => (&m.device, 0xE0 | m.channel, 0),
        Message::MidiChannelPressure(m) => (&m.device, 0xD0 | m.channel, 0),
        Message::MidiPolyPressure(m) => (&m.device, 0xA0 | m.channel, m.note),
        _ => return None,
    };
    is_continuous(&[status, selector & !FINE]).then(|| (device.clone(), status, selector))
}

/// Drop every movement that a later one of the same control replaces. All that
/// is left keeps its order.
pub(super) fn keep_latest<T, K: Eq + Hash>(items: &mut Vec<T>, moved: impl Fn(&T) -> Option<K>) {
    let mut later = HashSet::new();
    let mut keep: Vec<bool> = items
        .iter()
        .rev()
        .map(|item| moved(item).is_none_or(|control| later.insert(control)))
        .collect();
    // `keep` runs from the last item to the first.
    items.retain(|_| keep.pop().unwrap_or(true));
}
