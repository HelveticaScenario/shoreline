//! What is held on each device, so that it can be let go of when the device
//! closes or its player leaves the session.

use modular_core::types::MidiControl;
use std::collections::HashSet;

/// What is held on one device: notes, by channel and number, and the controls
/// away from rest, by channel.
#[derive(Debug, Default)]
pub(super) struct Held {
    pub(super) notes: HashSet<(u8, u8)>,
    pub(super) controls: HashSet<(u8, MidiControl)>,
}

impl Held {
    /// Whether a message brings a held control back to rest.
    pub(super) fn returns_to_rest(&self, data: [u8; 3]) -> bool {
        resting_control(data)
            .is_some_and(|(control, at_rest)| at_rest && self.controls.contains(&control))
    }

    /// Note where a message leaves the control it moves.
    pub(super) fn move_control(&mut self, data: [u8; 3]) {
        match resting_control(data) {
            Some((control, true)) => self.controls.remove(&control),
            Some((control, false)) => self.controls.insert(control),
            None => false,
        };
    }
}

/// The control a message moves, with its channel, and whether it moves it to
/// rest, for the controls that keep shaping a sound once nobody touches them:
/// the mod wheel, the sustain pedal, pitch bend and pressure. Other controllers
/// are knobs that stay where they are left. The pedal is up below 64, as
/// `$midiCV` has it.
fn resting_control([status, data1, data2]: [u8; 3]) -> Option<((u8, MidiControl), bool)> {
    let (control, at_rest) = match (status & 0xF0, data1) {
        (0xB0, 64) => (MidiControl::ControlChange(64), data2 < 64),
        (0xB0, 1) => (MidiControl::ControlChange(1), data2 == 0),
        (0xA0, _) => (MidiControl::PolyPressure(data1), data2 == 0),
        (0xD0, _) => (MidiControl::ChannelPressure, data1 == 0),
        (0xE0, _) => (MidiControl::PitchBend, (data1, data2) == (0, 0x40)),
        _ => return None,
    };
    Some(((status & 0x0F, control), at_rest))
}
