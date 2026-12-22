//! Which voices sound as keys and pedals go down and come up.

use super::*;

const KEYS: &str = "Launchkey";
const OTHER_KEYS: &str = "Keystep";

struct Player(MidiCv);

impl Player {
    fn new(lanes: usize, poly_mode: PolyMode, mono_mode: MonoMode) -> Self {
        Self(MidiCv {
            outputs: MidiCvOutputs::default(),
            params: MidiCvParams {
                device: None,
                lanes,
                channel: None,
                poly_mode,
                mono_mode,
                pitch_bend_range: 2,
            },
            state: MidiCvState::default(),
            lane_state: vec![MidiCvLane::default(); lanes].into(),
            _block_index: Default::default(),
            _channels: 1,
            _lane_count: lanes,
            _connected: Default::default(),
        })
    }

    fn poly(poly_mode: PolyMode) -> Self {
        Self::new(4, poly_mode, MonoMode::Last)
    }

    fn mono(mono_mode: MonoMode) -> Self {
        Self::new(1, PolyMode::Rotate, mono_mode)
    }

    fn on_from(&mut self, device: &str, channel: u8, note: u8) {
        self.0
            .on_midi_note_on(&MidiNoteOn {
                device: Some(DeviceName::intern(device)),
                channel,
                note,
                velocity: 100,
            })
            .unwrap();
    }

    fn off_from(&mut self, device: &str, channel: u8, note: u8) {
        self.0
            .on_midi_note_off(&MidiNoteOff {
                device: Some(DeviceName::intern(device)),
                channel,
                note,
                velocity: 0,
            })
            .unwrap();
    }

    fn on(&mut self, note: u8) {
        self.on_from(KEYS, 0, note);
    }

    fn off(&mut self, note: u8) {
        self.off_from(KEYS, 0, note);
    }

    fn pedal(&mut self, down: bool) {
        self.0
            .on_midi_cc(&MidiControlChange {
                device: Some(DeviceName::intern(KEYS)),
                channel: 0,
                cc: 64,
                value: if down { 127 } else { 0 },
            })
            .unwrap();
    }

    fn press(&mut self, channel: u8, note: u8, pressure: u8) {
        self.0
            .on_midi_poly_pressure(&MidiPolyPressure {
                device: Some(DeviceName::intern(KEYS)),
                channel,
                note,
                pressure,
            })
            .unwrap();
    }

    /// The note each voice plays, or `None` while its gate is low.
    fn voices(&self) -> Vec<Option<u8>> {
        self.0
            .lane_state
            .iter()
            .map(|lane| lane.voice.gate.then_some(lane.voice.note))
            .collect()
    }

    fn sounding(&self) -> Vec<u8> {
        self.voices().into_iter().flatten().collect()
    }

    /// Whether the first voice retriggered since the last call.
    fn retriggered(&mut self) -> bool {
        let gate = &mut self.0.lane_state[0].retrigger_gate;
        let fired = gate.process() > GATE_LOW_VOLTAGE;
        gate.set_state(TempGateState::Low, TempGateState::Low, 0);
        fired
    }
}

#[test]
fn each_poly_mode_gives_notes_to_voices_its_own_way() {
    for (mode, voices) in [
        (PolyMode::Rotate, [Some(62), Some(64), Some(60), None]),
        (PolyMode::Reuse, [Some(62), Some(64), Some(60), None]),
        (PolyMode::Reset, [Some(60), Some(64), None, None]),
    ] {
        let mut keys = Player::poly(mode);
        keys.on(60);
        keys.on(64);
        keys.off(60);
        if mode == PolyMode::Reset {
            keys.on(60);
        } else {
            keys.on(60);
            keys.on(65);
            keys.on(62);
            keys.off(65);
        }
        assert_eq!(keys.voices(), voices, "{mode:?}");
    }
}

#[test]
fn a_full_set_of_voices_gives_up_the_next_one() {
    let mut keys = Player::poly(PolyMode::Rotate);
    for note in 60..65 {
        keys.on(note);
    }
    assert_eq!(keys.voices(), [Some(64), Some(61), Some(62), Some(63)]);
    // The note that lost its voice has none to close.
    keys.off(60);
    assert_eq!(keys.sounding().len(), 4);
    keys.off(64);
    assert_eq!(keys.voices(), [None, Some(61), Some(62), Some(63)]);
}

#[test]
fn mono_falls_back_to_a_held_note_and_retriggers() {
    for (mode, sounding) in [
        (MonoMode::Last, [60, 67, 64, 67]),
        (MonoMode::First, [60, 60, 60, 60]),
        (MonoMode::Lowest, [60, 60, 60, 60]),
        (MonoMode::Highest, [60, 67, 67, 67]),
    ] {
        let mut keys = Player::mono(mode);
        let mut heard = Vec::new();
        for note in [60, 67, 64] {
            keys.on(note);
            let expected_retrigger = heard.last() != keys.sounding().first();
            heard.extend(keys.sounding());
            assert_eq!(keys.retriggered(), expected_retrigger, "{mode:?}");
        }
        keys.off(64);
        heard.extend(keys.sounding());
        assert_eq!(heard, sounding, "{mode:?}");
        keys.off(60);
        assert_eq!(keys.sounding(), [67], "{mode:?}");
        keys.off(67);
        assert!(keys.sounding().is_empty(), "{mode:?}");
    }
}

#[test]
fn the_pedal_holds_notes_until_it_comes_up() {
    for mut keys in [Player::poly(PolyMode::Rotate), Player::mono(MonoMode::Last)] {
        keys.pedal(true);
        keys.on(60);
        keys.off(60);
        assert_eq!(keys.sounding(), [60]);
        keys.pedal(false);
        assert!(keys.sounding().is_empty());
    }
}

#[test]
fn a_mono_note_struck_again_under_the_pedal_does_not_retrigger() {
    let mut keys = Player::mono(MonoMode::Last);
    keys.pedal(true);
    keys.on(60);
    assert!(keys.retriggered());
    keys.off(60);
    keys.on(60);
    assert!(!keys.retriggered());
}

#[test]
fn a_note_struck_again_under_the_pedal_ends_with_the_pedal() {
    for mode in [PolyMode::Rotate, PolyMode::Reuse, PolyMode::Reset] {
        let mut keys = Player::poly(mode);
        keys.pedal(true);
        for _ in 0..3 {
            keys.on(60);
            keys.off(60);
        }
        keys.pedal(false);
        assert!(keys.sounding().is_empty(), "{mode:?}");
    }
}

#[test]
fn the_pedal_coming_up_spares_a_key_still_down() {
    for mut keys in [
        Player::poly(PolyMode::Rotate),
        Player::poly(PolyMode::Reuse),
        Player::poly(PolyMode::Reset),
        Player::mono(MonoMode::Last),
    ] {
        keys.pedal(true);
        keys.on(60);
        keys.off(60);
        keys.on(60);
        keys.pedal(false);
        assert_eq!(keys.sounding(), [60]);
        keys.off(60);
        assert!(keys.sounding().is_empty());
    }
}

#[test]
fn two_people_on_one_note_end_it_with_the_pedal() {
    for other in [KEYS, OTHER_KEYS] {
        let mut keys = Player::poly(PolyMode::Rotate);
        keys.pedal(true);
        keys.on(60);
        keys.on_from(other, 0, 60);
        assert_eq!(keys.sounding(), [60, 60]);
        keys.off(60);
        keys.off_from(other, 0, 60);
        keys.pedal(false);
        assert!(keys.sounding().is_empty());
    }
}

#[test]
fn a_mono_note_two_people_hold_ends_with_the_last() {
    for other in [KEYS, OTHER_KEYS] {
        let mut keys = Player::mono(MonoMode::Last);
        keys.on(60);
        keys.on_from(other, 0, 60);
        keys.off_from(other, 0, 60);
        assert_eq!(keys.sounding(), [60]);
        keys.off(60);
        assert!(keys.sounding().is_empty());
    }
}

#[test]
fn a_reused_voice_sounds_until_both_people_let_go() {
    let mut keys = Player::poly(PolyMode::Reuse);
    keys.on(60);
    keys.on_from(OTHER_KEYS, 0, 60);
    assert_eq!(keys.sounding(), [60]);
    keys.off(60);
    assert_eq!(keys.sounding(), [60]);
    keys.off_from(OTHER_KEYS, 0, 60);
    assert!(keys.sounding().is_empty());
}

#[test]
fn repeating_a_note_someone_holds_takes_one_voice_at_a_time() {
    let mut keys = Player::poly(PolyMode::Rotate);
    keys.on_from(OTHER_KEYS, 0, 60);
    for _ in 0..8 {
        keys.on(60);
        assert_eq!(keys.sounding(), [60, 60]);
        keys.off(60);
        assert_eq!(keys.voices(), [Some(60), None, None, None]);
    }
}

#[test]
fn mpe_channels_release_their_own_voice() {
    let mut keys = Player::poly(PolyMode::Mpe);
    keys.on_from(KEYS, 1, 60);
    keys.on_from(KEYS, 2, 60);
    keys.press(2, 60, 90);
    assert_eq!(keys.0.lane_state[1].voice.aftertouch, 90);
    keys.off_from(KEYS, 2, 60);
    assert_eq!(keys.voices(), [Some(60), None, None, None]);
}
