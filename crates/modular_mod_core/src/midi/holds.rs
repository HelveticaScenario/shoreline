//! The keys and pedals that keep `$midiCV`'s notes sounding.

use modular_runtime::types::DeviceName;

/// The most strikes, and the most pedals, remembered at once, which is past what
/// two hands and a pedal reach. The lists never grow beyond it, as they live on
/// the audio thread.
const CAPACITY: usize = 256;

/// The key a strike came from. Two people who play the same controller share a
/// key, and each of them has a strike of their own on it.
#[derive(Clone, PartialEq, Eq)]
pub(super) struct Key {
    /// An interned name, so cloning and dropping it never touch the heap.
    pub(super) device: Option<DeviceName>,
    pub(super) channel: u8,
    pub(super) note: u8,
}

/// One strike of a key that has not ended.
pub(super) struct Hold {
    pub(super) key: Key,
    pub(super) velocity: u8,
    /// The voice playing the strike, or `None` once a later note took it. The
    /// strike stays on the list until its key comes up, so that the note-off
    /// ends it and not somebody else's strike of the same key.
    pub(super) voice: Option<usize>,
    /// The key is up and the sustain pedal of its channel holds the note.
    pub(super) parked: bool,
}

/// Every strike still sounding or waiting to, oldest first.
pub(super) struct Holds(Vec<Hold>);

impl Default for Holds {
    fn default() -> Self {
        Self(Vec::with_capacity(CAPACITY))
    }
}

impl Holds {
    /// Add a strike. It takes over from a parked strike of the same note on the
    /// same voice and channel. Returns the strike dropped when the list is full:
    /// the oldest left to the pedal or without a voice, or else the oldest.
    pub(super) fn strike(&mut self, hold: Hold) -> Option<Hold> {
        self.0.retain(|old| {
            !(old.parked
                && old.voice == hold.voice
                && old.key.channel == hold.key.channel
                && old.key.note == hold.key.note)
        });
        let dropped = (self.0.len() == CAPACITY).then(|| {
            let index = self
                .0
                .iter()
                .position(|old| old.parked || old.voice.is_none())
                .unwrap_or(0);
            self.0.remove(index)
        });
        self.0.push(hold);
        dropped
    }

    /// The strike of `key` that a note-off ends: one without a voice if there
    /// is any, so that nothing still heard stops early, or else the oldest.
    fn position(&self, key: &Key) -> Option<usize> {
        self.0
            .iter()
            .enumerate()
            .filter(|(_, hold)| !hold.parked && hold.key == *key)
            .min_by_key(|(_, hold)| hold.voice.is_some())
            .map(|(index, _)| index)
    }

    /// End one strike of `key` and return it.
    pub(super) fn release(&mut self, key: &Key) -> Option<Hold> {
        self.position(key).map(|index| self.0.remove(index))
    }

    /// Leave one strike of `key` to the sustain pedal, which has nothing to
    /// hold if the strike lost its voice.
    pub(super) fn park(&mut self, key: &Key) {
        if let Some(index) = self.position(key) {
            if self.0[index].voice.is_some() {
                self.0[index].parked = true;
            } else {
                self.0.remove(index);
            }
        }
    }

    /// End one strike the pedal of `channel` holds, and return it.
    pub(super) fn unpark(&mut self, channel: u8) -> Option<Hold> {
        self.take_first(|hold| hold.parked && hold.key.channel == channel)
    }

    /// Remove the oldest strike that matches, and return it.
    pub(super) fn take_first(&mut self, matches: impl FnMut(&Hold) -> bool) -> Option<Hold> {
        let index = self.0.iter().position(matches)?;
        Some(self.0.remove(index))
    }

    /// Take the voice from every strike it no longer plays, as `plays(voice,
    /// note)` tells. A strike left to the pedal ends with its voice.
    pub(super) fn keep_voices(&mut self, plays: impl Fn(usize, u8) -> bool) {
        self.0.retain_mut(|hold| {
            hold.voice = hold.voice.filter(|voice| plays(*voice, hold.key.note));
            hold.voice.is_some() || !hold.parked
        });
    }

    /// Put every strike on `voice`.
    pub(super) fn gather(&mut self, voice: usize) {
        for hold in &mut self.0 {
            hold.voice = Some(voice);
        }
    }

    /// Whether a strike still holds `note` on `voice`.
    pub(super) fn holds(&self, voice: usize, note: u8) -> bool {
        self.0
            .iter()
            .any(|hold| hold.voice == Some(voice) && hold.key.note == note)
    }

    /// The lowest voice playing a strike of `key`.
    pub(super) fn voice_of(&self, key: &Key) -> Option<usize> {
        self.0
            .iter()
            .filter(|hold| hold.key == *key)
            .filter_map(|hold| hold.voice)
            .min()
    }

    /// The strikes whose keys are down, oldest first.
    pub(super) fn pressed(&self) -> impl DoubleEndedIterator<Item = &Hold> {
        self.0.iter().filter(|hold| !hold.parked)
    }

    pub(super) fn clear(&mut self) {
        self.0.clear();
    }
}

/// A sustain pedal that is down.
#[derive(PartialEq, Eq)]
struct Pedal {
    device: Option<DeviceName>,
    channel: u8,
}

/// Every sustain pedal that is down. A pedal sustains its whole channel, and
/// people playing together each have their own, so a channel is sustained until
/// the last of its pedals comes up.
pub(super) struct Pedals(Vec<Pedal>);

impl Default for Pedals {
    fn default() -> Self {
        Self(Vec::with_capacity(CAPACITY))
    }
}

impl Pedals {
    /// Move a pedal. One pressed while the list is full holds nothing.
    pub(super) fn set(&mut self, device: Option<&DeviceName>, channel: u8, down: bool) {
        let index = self
            .0
            .iter()
            .position(|pedal| pedal.channel == channel && pedal.device.as_ref() == device);
        match index {
            Some(index) if !down => {
                self.0.swap_remove(index);
            }
            None if down && self.0.len() < CAPACITY => self.0.push(Pedal {
                device: device.cloned(),
                channel,
            }),
            _ => {}
        }
    }

    /// Whether a pedal of `channel` is down.
    pub(super) fn sustain(&self, channel: u8) -> bool {
        self.0.iter().any(|pedal| pedal.channel == channel)
    }

    /// Forget the pedals `hears(device, channel)` turns down.
    pub(super) fn retain(&mut self, hears: impl Fn(Option<&DeviceName>, u8) -> bool) {
        self.0
            .retain(|pedal| hears(pedal.device.as_ref(), pedal.channel));
    }

    pub(super) fn clear(&mut self) {
        self.0.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_drops_the_oldest_strike_rather_than_grow() {
        let mut holds = Holds::default();
        let strike = |index: usize| Hold {
            key: Key {
                device: None,
                channel: (index / 128) as u8,
                note: (index % 128) as u8,
            },
            velocity: 100,
            voice: Some(0),
            parked: false,
        };
        for index in 0..CAPACITY {
            assert!(holds.strike(strike(index)).is_none());
        }
        let dropped = holds.strike(strike(CAPACITY)).unwrap();
        assert_eq!((dropped.key.channel, dropped.key.note), (0, 0));
        assert_eq!((holds.0.len(), holds.0.capacity()), (CAPACITY, CAPACITY));
        // A strike left to the pedal goes before any key still down.
        holds.park(&strike(9).key);
        let dropped = holds.strike(strike(CAPACITY + 1)).unwrap();
        assert_eq!(dropped.key.note, 9);
    }

    #[test]
    fn the_pedal_list_never_grows() {
        let mut pedals = Pedals::default();
        for index in 0..=CAPACITY {
            let device = DeviceName::intern(&format!("pedal {index}"));
            pedals.set(Some(&device), 0, true);
        }
        assert_eq!((pedals.0.len(), pedals.0.capacity()), (CAPACITY, CAPACITY));
    }
}
