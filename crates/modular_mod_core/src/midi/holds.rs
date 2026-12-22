//! The keys and pedals that keep `$midiCV`'s notes sounding.

use modular_runtime::types::DeviceName;

/// The most strikes remembered at once, which is past what two hands and a
/// pedal reach. The list never grows beyond it, as it lives on the audio thread.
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
    /// The voice the strike was given.
    pub(super) voice: usize,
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
    /// same voice and channel. Returns the strike dropped to make room.
    pub(super) fn strike(&mut self, hold: Hold) -> Option<Hold> {
        self.0.retain(|old| {
            !(old.parked
                && old.voice == hold.voice
                && old.key.channel == hold.key.channel
                && old.key.note == hold.key.note)
        });
        let dropped = (self.0.len() == CAPACITY).then(|| self.0.remove(0));
        self.0.push(hold);
        dropped
    }

    /// The first strike of `key` whose key is still down.
    fn position(&self, key: &Key) -> Option<usize> {
        self.0
            .iter()
            .position(|hold| !hold.parked && hold.key == *key)
    }

    /// End one strike of `key` and return it.
    pub(super) fn release(&mut self, key: &Key) -> Option<Hold> {
        self.position(key).map(|index| self.0.remove(index))
    }

    /// Leave one strike of `key` to the sustain pedal.
    pub(super) fn park(&mut self, key: &Key) {
        if let Some(index) = self.position(key) {
            self.0[index].parked = true;
        }
    }

    /// End one strike the pedal of `channel` holds, and return it.
    pub(super) fn unpark(&mut self, channel: u8) -> Option<Hold> {
        let index = self
            .0
            .iter()
            .position(|hold| hold.parked && hold.key.channel == channel)?;
        Some(self.0.remove(index))
    }

    /// Forget the strikes of other notes on a voice that now plays `note`.
    pub(super) fn take_voice(&mut self, voice: usize, note: u8) {
        self.0
            .retain(|hold| hold.voice != voice || hold.key.note == note);
    }

    /// Whether a strike still holds `note` on `voice`.
    pub(super) fn holds(&self, voice: usize, note: u8) -> bool {
        self.0
            .iter()
            .any(|hold| hold.voice == voice && hold.key.note == note)
    }

    /// The lowest voice a strike of `key` was given.
    pub(super) fn voice_of(&self, key: &Key) -> Option<usize> {
        self.0
            .iter()
            .filter(|hold| hold.key == *key)
            .map(|hold| hold.voice)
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
            voice: 0,
            parked: false,
        };
        for index in 0..CAPACITY {
            assert!(holds.strike(strike(index)).is_none());
        }
        let dropped = holds.strike(strike(CAPACITY)).unwrap();
        assert_eq!((dropped.key.channel, dropped.key.note), (0, 0));
        assert_eq!((holds.0.len(), holds.0.capacity()), (CAPACITY, CAPACITY));
    }
}
