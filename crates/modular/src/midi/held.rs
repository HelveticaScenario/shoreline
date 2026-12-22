//! What each player holds on each device, so that it can be let go of when the
//! device closes or the player leaves the session.

use modular_core::types::MidiControl;
use std::collections::{HashMap, HashSet};

/// Who plays a device. Two people can play the same controller, so what one
/// holds is kept apart from the other.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum Player {
    Local,
    /// Someone else in the session, by peer id.
    Peer(String),
}

/// A control on one channel.
type Control = (u8, MidiControl);

/// What one player holds on one device: notes, by channel and number, and the
/// controls away from rest.
#[derive(Debug, Default)]
pub(super) struct Held {
    pub(super) notes: HashSet<(u8, u8)>,
    pub(super) controls: HashSet<Control>,
}

/// The notes and controls held by every player on every device.
#[derive(Debug, Default)]
pub(super) struct HeldInputs {
    held: HashMap<Player, HashMap<String, Held>>,
}

impl HeldInputs {
    fn entry(&mut self, player: &Player, device: &str) -> &mut Held {
        self.held
            .entry(player.clone())
            .or_default()
            .entry(device.to_string())
            .or_default()
    }

    fn get(&self, player: &Player, device: &str) -> Option<&Held> {
        self.held.get(player)?.get(device)
    }

    pub(super) fn press(&mut self, player: &Player, device: &str, note: (u8, u8)) {
        self.entry(player, device).notes.insert(note);
    }

    pub(super) fn holds(&self, player: &Player, device: &str, note: (u8, u8)) -> bool {
        self.get(player, device)
            .is_some_and(|held| held.notes.contains(&note))
    }

    /// `player` lets go of a note, returning whether they held it.
    pub(super) fn lift(&mut self, player: &Player, device: &str, note: (u8, u8)) -> bool {
        self.held
            .get_mut(player)
            .and_then(|devices| devices.get_mut(device))
            .is_some_and(|held| held.notes.remove(&note))
    }

    /// Whether a message brings a control `player` holds back to rest.
    pub(super) fn returns_to_rest(&self, player: &Player, device: &str, data: [u8; 3]) -> bool {
        resting_control(data).is_some_and(|(control, at_rest)| {
            at_rest
                && self
                    .get(player, device)
                    .is_some_and(|held| held.controls.contains(&control))
        })
    }

    /// Note where `player` leaves the control a message moves.
    pub(super) fn move_control(&mut self, player: &Player, device: &str, data: [u8; 3]) {
        let Some((control, at_rest)) = resting_control(data) else {
            return;
        };
        let held = self.entry(player, device);
        if at_rest {
            held.controls.remove(&control);
        } else {
            held.controls.insert(control);
        }
    }

    /// The devices `player` has played.
    pub(super) fn devices_of(&self, player: &Player) -> Vec<String> {
        self.held
            .get(player)
            .map(|devices| devices.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// The peers with anything on record.
    pub(super) fn peers(&self) -> Vec<Player> {
        self.held
            .keys()
            .filter(|player| **player != Player::Local)
            .cloned()
            .collect()
    }

    /// Forget what `player` holds on `device`, and return it.
    pub(super) fn take(&mut self, player: &Player, device: &str) -> Option<Held> {
        let devices = self.held.get_mut(player)?;
        let held = devices.remove(device);
        if devices.is_empty() {
            self.held.remove(player);
        }
        held
    }

    /// Whether someone else, on a device named `device`, holds `control`.
    pub(super) fn others_hold(&self, player: &Player, device: &str, control: Control) -> bool {
        self.held
            .iter()
            .filter(|(other, _)| *other != player)
            .filter_map(|(_, devices)| devices.get(device))
            .any(|held| held.controls.contains(&control))
    }
}

/// The control a message moves and whether it moves it to rest, for the
/// controls that keep shaping a sound once nobody touches them: the mod wheel,
/// the sustain pedal, pitch bend and pressure. Other controllers are knobs
/// that stay where they are left. The pedal is up below 64, as `$midiCV` has it.
pub(super) fn resting_control([status, data1, data2]: [u8; 3]) -> Option<(Control, bool)> {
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
