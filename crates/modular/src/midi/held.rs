//! What each player holds on each device, so that it can be let go of when the
//! device closes or the player leaves the session.

use std::collections::{HashMap, HashSet};

/// Who plays a device. Two people can play the same controller, so what one
/// holds is kept apart from the other.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(super) enum Player {
    Local,
    /// Someone else in the session, by peer id.
    Peer(String),
}

/// A control that keeps sounding away from its rest position, as the status
/// byte and first data byte that set it (0 where the message has no selector).
type Control = (u8, u8);

/// What one player holds on one device.
#[derive(Debug, Default)]
struct Held {
    notes: HashSet<(u8, u8)>,
    controls: HashSet<Control>,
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

    /// The messages that let go of everything `player` holds on `device`. The
    /// pressure on a key goes before the key, since it reaches only a sounding
    /// note, and the pedal goes after the notes it holds.
    pub(super) fn releases(&self, player: &Player, device: &str) -> Vec<[u8; 3]> {
        let Some(held) = self.get(player, device) else {
            return Vec::new();
        };
        let (pressures, controls): (Vec<Control>, Vec<Control>) = held
            .controls
            .iter()
            .partition(|(status, _)| status & 0xF0 == 0xA0);
        let mut releases: Vec<[u8; 3]> = pressures
            .into_iter()
            .map(|(status, note)| [status, note, 0])
            .collect();
        releases.extend(
            held.notes
                .iter()
                .map(|(channel, note)| [0x80 | channel, *note, 0]),
        );
        for (status, selector) in controls {
            match (status & 0xF0, selector) {
                (0xE0, _) => releases.push([status, 0, 0x40]),
                // The fine half too, which a high-resolution reader waits for.
                (0xB0, 1) => releases.extend([[status, 1, 0], [status, 33, 0]]),
                _ => releases.push([status, selector, 0]),
            }
        }
        releases
    }

    /// Whether someone else, on a device named `device`, holds the control
    /// that `data` moves. The fine half of the mod wheel goes with the wheel, as
    /// on its own it would pair with where `player` left the coarse half.
    pub(super) fn others_hold(&self, player: &Player, device: &str, data: [u8; 3]) -> bool {
        let data = match data {
            [status @ 0xB0..=0xBF, 33, _] => [status, 1, 0],
            other => other,
        };
        let Some((control, _)) = resting_control(data) else {
            return false;
        };
        self.held
            .iter()
            .filter(|(other, _)| *other != player)
            .filter_map(|(_, devices)| devices.get(device))
            .any(|held| held.controls.contains(&control))
    }

    pub(super) fn forget(&mut self, player: &Player, device: &str) {
        if let Some(devices) = self.held.get_mut(player) {
            devices.remove(device);
            if devices.is_empty() {
                self.held.remove(player);
            }
        }
    }
}

/// The control a message moves and whether it moves it to rest, for the
/// controls that keep shaping a sound once nobody touches them: the mod wheel,
/// the sustain pedal, pitch bend and pressure. Other controllers are knobs
/// that stay where they are left. The pedal is up below 64, as `$midiCV` has it.
fn resting_control([status, data1, data2]: [u8; 3]) -> Option<(Control, bool)> {
    match (status & 0xF0, data1) {
        (0xB0, 64) => Some(((status, data1), data2 < 64)),
        (0xB0, 1) | (0xA0, _) => Some(((status, data1), data2 == 0)),
        (0xD0, _) => Some(((status, 0), data1 == 0)),
        (0xE0, _) => Some(((status, 0), (data1, data2) == (0, 0x40))),
        _ => None,
    }
}
