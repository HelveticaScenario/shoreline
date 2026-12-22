//! What each player holds on each device, so that it can be let go of when the
//! device closes or the player leaves the session.

use modular_core::poly::PORT_MAX_LANES;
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
    /// Releases kept back because another player still held the note on a
    /// device of the same name, as (channel, note) by device.
    kept_back: HashMap<String, HashMap<(u8, u8), usize>>,
}

/// What to do with a note-off.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum NoteRelease {
    /// Someone else holds the note, so it goes on.
    KeepBack,
    /// Deliver this many note-offs, one per player who let go.
    LetGo(usize),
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

    /// What everyone except `player` holds on devices named `device`.
    fn others<'a>(&'a self, player: &'a Player, device: &'a str) -> impl Iterator<Item = &'a Held> {
        self.held
            .iter()
            .filter(move |(other, _)| *other != player)
            .filter_map(move |(_, devices)| devices.get(device))
    }

    pub(super) fn press(&mut self, player: &Player, device: &str, note: (u8, u8)) {
        self.entry(player, device).notes.insert(note);
    }

    pub(super) fn holds(&self, player: &Player, device: &str, note: (u8, u8)) -> bool {
        self.get(player, device)
            .is_some_and(|held| held.notes.contains(&note))
    }

    /// `player` lets go of a note. The last player to let go releases it for
    /// everyone, since a polyphonic module gave each of them a voice.
    pub(super) fn release(&mut self, player: &Player, device: &str, note: (u8, u8)) -> NoteRelease {
        let was_held = self
            .held
            .get_mut(player)
            .and_then(|devices| devices.get_mut(device))
            .is_some_and(|held| held.notes.remove(&note));
        if self
            .others(player, device)
            .any(|held| held.notes.contains(&note))
        {
            if was_held {
                let kept_back = self
                    .kept_back
                    .entry(device.to_string())
                    .or_default()
                    .entry(note)
                    .or_default();
                // No module has more voices than this to let go of.
                *kept_back = (*kept_back + 1).min(PORT_MAX_LANES);
            }
            return NoteRelease::KeepBack;
        }
        let kept_back = self
            .kept_back
            .get_mut(device)
            .and_then(|notes| notes.remove(&note))
            .unwrap_or(0);
        NoteRelease::LetGo(1 + kept_back)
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

    /// The messages that let go of everything `player` holds on `device`:
    /// notes first, so a sustain pedal coming up releases them too. A control
    /// someone else holds away from rest on a device of that name stays put.
    pub(super) fn releases(&self, player: &Player, device: &str) -> Vec<[u8; 3]> {
        let Some(held) = self.get(player, device) else {
            return Vec::new();
        };
        let notes = held
            .notes
            .iter()
            .map(|(channel, note)| [0x80 | channel, *note, 0]);
        let controls = held
            .controls
            .iter()
            .filter(|control| {
                !self
                    .others(player, device)
                    .any(|other| other.controls.contains(control))
            })
            .flat_map(|(status, selector)| match (status & 0xF0, selector) {
                (0xE0, _) => vec![[*status, 0, 0x40]],
                // The fine half too, which a high-resolution reader waits for.
                (0xB0, 1) => vec![[*status, 1, 0], [*status, 33, 0]],
                _ => vec![[*status, *selector, 0]],
            });
        notes.chain(controls).collect()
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
/// that stay where they are left.
fn resting_control([status, data1, data2]: [u8; 3]) -> Option<(Control, bool)> {
    match (status & 0xF0, data1) {
        (0xB0, 1 | 64) | (0xA0, _) => Some(((status, data1), data2 == 0)),
        (0xD0, _) => Some(((status, 0), data1 == 0)),
        (0xE0, _) => Some(((status, 0), (data1, data2) == (0, 0x40))),
        _ => None,
    }
}
