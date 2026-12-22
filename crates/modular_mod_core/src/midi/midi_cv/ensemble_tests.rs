//! Several people playing one `$midiCV` at random while the patch is edited.

use super::voice_tests::{KEYS, OTHER_KEYS, Player};
use super::*;

/// The controller each person plays. The first two have the same one.
const DEVICES: [&str; 3] = [KEYS, KEYS, OTHER_KEYS];

/// Repeatable pseudo-random numbers.
struct Dice(u32);

impl Dice {
    fn roll(&mut self, sides: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        self.0 as usize % sides
    }
}

/// What everyone's hands and feet do, as far as the module listens to them.
#[derive(Default)]
struct Hands {
    /// Person, channel and note of each key that is down.
    keys: Vec<(usize, u8, u8)>,
    /// The same of each note left to a pedal.
    sustained: Vec<(usize, u8, u8)>,
    /// Person and channel of each pedal that is down.
    pedals: Vec<(usize, u8)>,
    /// One lane took over from several while its voice was silent, and waits
    /// for the next note.
    waits: bool,
}

impl Hands {
    fn sustain(&self, channel: u8) -> bool {
        self.pedals.iter().any(|(_, down)| *down == channel)
    }

    fn drop_sustained(&mut self) {
        let pedals = &self.pedals;
        self.sustained
            .retain(|(_, channel, _)| pedals.iter().any(|(_, down)| down == channel));
    }

    fn strike(&mut self, player: &mut Player, key @ (who, channel, note): (usize, u8, u8)) {
        player.on_from(DEVICES[who], channel, note);
        if self.keys.contains(&key) {
            player.off_from(DEVICES[who], channel, note);
            if self.sustain(channel) {
                self.sustained.push(key);
            }
        } else {
            self.keys.push(key);
        }
    }

    fn lift(&mut self, player: &mut Player, index: usize) {
        let key @ (who, channel, note) = self.keys.remove(index);
        let before = player.voices();
        player.off_from(DEVICES[who], channel, note);
        if self.sustain(channel) {
            self.sustained.push(key);
            assert_eq!(player.voices(), before, "a pedal holds the note");
        }
    }

    fn step(&mut self, player: &mut Player, who: usize, channel: u8) {
        let before = player.voices();
        if let Some(index) = self.pedals.iter().position(|p| *p == (who, channel)) {
            self.pedals.remove(index);
            // The input layer keeps back a lift while someone else holds the
            // pedal of a controller with the same name.
            let shared =
                |&(other, down): &(usize, u8)| down == channel && DEVICES[other] == DEVICES[who];
            if !self.pedals.iter().any(shared) {
                player.pedal_from(DEVICES[who], channel, false);
            }
            self.drop_sustained();
        } else {
            self.pedals.push((who, channel));
            player.pedal_from(DEVICES[who], channel, true);
        }
        if self.sustain(channel) {
            assert_eq!(player.voices(), before, "a pedal is still down");
        }
    }

    /// Forget whoever the module no longer listens to.
    fn unheard(&mut self, params: &MidiCvParams) {
        let hears =
            |who: usize, channel| params.hears(Some(&DeviceName::intern(DEVICES[who])), channel);
        self.keys.retain(|(who, channel, _)| hears(*who, *channel));
        self.sustained
            .retain(|(who, channel, _)| hears(*who, *channel));
        self.pedals.retain(|(who, channel)| hears(*who, *channel));
        self.drop_sustained();
    }

    fn check(&mut self, player: &Player) {
        for note in player.sounding() {
            let held = self.keys.iter().chain(&self.sustained);
            assert!(held.into_iter().any(|key| key.2 == note), "{note} is stuck");
        }
        // Every key that is down has a strike of its own, and one that was
        // given a voice still sounds there.
        let mut strikes: Vec<_> = (player.0.state.holds.pressed())
            .map(|hold| (hold.key.device.clone(), hold.key.channel, hold.key.note))
            .collect();
        for (who, channel, note) in &self.keys {
            let key = (Some(DeviceName::intern(DEVICES[*who])), *channel, *note);
            let index = strikes.iter().position(|strike| *strike == key);
            strikes.remove(index.expect("a key that is down has a strike"));
        }
        assert!(strikes.is_empty());
        let voices = player.voices();
        self.waits &= voices == [None];
        if voices.len() == 1 {
            let expected = !self.keys.is_empty() && !self.waits;
            assert!(voices[0].is_some() || !expected, "a held key is silent");
        } else {
            for hold in player.0.state.holds.pressed() {
                if let Some(voice) = hold.voice {
                    assert_eq!(voices[voice], Some(hold.key.note));
                }
            }
        }
    }
}

fn edit(player: &mut Player, dice: &mut Dice) {
    let kind = dice.roll(5);
    let pick = dice.roll(4);
    player.edit(|params| match kind {
        0 => params.lanes = pick + 1,
        1 => params.device = [None, None, Some(KEYS), Some(OTHER_KEYS)][pick].map(String::from),
        2 => params.channel = [None, None, Some(1), Some(2)][pick],
        3 => {
            params.poly_mode = [
                PolyMode::Rotate,
                PolyMode::Reuse,
                PolyMode::Reset,
                PolyMode::Mpe,
            ][pick]
        }
        _ => {
            params.mono_mode = [
                MonoMode::Last,
                MonoMode::First,
                MonoMode::Lowest,
                MonoMode::Highest,
            ][pick]
        }
    });
}

#[test]
fn a_note_ends_when_nobody_holds_it_and_not_before() {
    for seed in 1..=2000 {
        let mut dice = Dice(seed);
        let mut player = Player::new(1 + dice.roll(4), PolyMode::Rotate, MonoMode::Last);
        let mut hands = Hands::default();
        for _ in 0..60 {
            let who = dice.roll(DEVICES.len());
            let channel = dice.roll(2) as u8;
            let heard = player
                .0
                .params
                .hears(Some(&DeviceName::intern(DEVICES[who])), channel);
            match dice.roll(10) {
                0..4 if heard => {
                    let note = 60 + dice.roll(6) as u8;
                    hands.strike(&mut player, (who, channel, note));
                }
                4..7 if !hands.keys.is_empty() => {
                    let index = dice.roll(hands.keys.len());
                    hands.lift(&mut player, index);
                }
                7 if heard => hands.step(&mut player, who, channel),
                8 => {
                    let before = player.voices();
                    player.edit(|_| {});
                    assert_eq!(player.voices(), before);
                }
                9 => {
                    let before = player.voices();
                    edit(&mut player, &mut dice);
                    hands.waits |=
                        before.len() > 1 && before[0].is_none() && player.voices().len() == 1;
                    hands.unheard(&player.0.params);
                }
                _ => {}
            }
            hands.check(&player);
        }
        while !hands.keys.is_empty() {
            hands.lift(&mut player, 0);
        }
        while let Some(&(who, channel)) = hands.pedals.first() {
            hands.step(&mut player, who, channel);
        }
        assert!(player.sounding().is_empty(), "seed {seed}");
    }
}
