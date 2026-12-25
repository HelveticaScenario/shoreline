//! Which voices sound as keys and pedals go down and come up.

use super::*;
use modular_runtime::types::PatchUpdateHandler;

pub(super) const KEYS: &str = "Launchkey";
pub(super) const OTHER_KEYS: &str = "Keystep";

/// A device by its name, played on this computer unless the number of someone
/// else comes with it.
pub(super) trait Device: Copy {
    fn name(self) -> DeviceName;
}

impl Device for &str {
    fn name(self) -> DeviceName {
        DeviceName::intern(self)
    }
}

impl Device for (&str, u32) {
    fn name(self) -> DeviceName {
        DeviceName::intern(self.0).played_by(self.1)
    }
}

/// Someone else who plays the same controller, and one who plays another.
const OTHERS: [(&str, u32); 2] = [(KEYS, 1), (OTHER_KEYS, 1)];

pub(super) struct Player(pub(super) MidiCv);

impl Player {
    pub(super) fn new(lanes: usize, poly_mode: PolyMode, mono_mode: MonoMode) -> Self {
        Self::with(MidiCvParams {
            device: None,
            lanes,
            channel: None,
            poly_mode,
            mono_mode,
            pitch_bend_range: 2,
        })
    }

    fn with(params: MidiCvParams) -> Self {
        let lanes = params.lanes;
        Self(MidiCv {
            outputs: MidiCvOutputs::default(),
            params,
            state: MidiCvState::default(),
            lane_state: vec![MidiCvLane::default(); lanes].into(),
            _block_index: Default::default(),
            _channels: 1,
            _lane_count: lanes,
            _connected: Default::default(),
        })
    }

    /// Update the patch with some params changed, handing the held notes on as
    /// a swap does.
    pub(super) fn edit(&mut self, change: impl FnOnce(&mut MidiCvParams)) {
        let mut params = self.0.params.clone();
        change(&mut params);
        let mut next = Self::with(params).0;
        std::mem::swap(&mut next.state, &mut self.0.state);
        let shared = next.lane_state.len().min(self.0.lane_state.len());
        next.lane_state[..shared].swap_with_slice(&mut self.0.lane_state[..shared]);
        next.on_patch_update();
        self.0 = next;
    }

    pub(super) fn poly(poly_mode: PolyMode) -> Self {
        Self::new(4, poly_mode, MonoMode::Last)
    }

    pub(super) fn mono(mono_mode: MonoMode) -> Self {
        Self::new(1, PolyMode::Rotate, mono_mode)
    }

    pub(super) fn on_from(&mut self, device: impl Device, channel: u8, note: u8) {
        self.strike_from(device, channel, note, 100);
    }

    fn strike_from(&mut self, device: impl Device, channel: u8, note: u8, velocity: u8) {
        self.0
            .on_midi_note_on(&MidiNoteOn {
                device: Some(device.name()),
                channel,
                note,
                velocity,
            })
            .unwrap();
    }

    pub(super) fn off_from(&mut self, device: impl Device, channel: u8, note: u8) {
        self.0
            .on_midi_note_off(&MidiNoteOff {
                device: Some(device.name()),
                channel,
                note,
                velocity: 0,
            })
            .unwrap();
    }

    pub(super) fn on(&mut self, note: u8) {
        self.on_from(KEYS, 0, note);
    }

    pub(super) fn off(&mut self, note: u8) {
        self.off_from(KEYS, 0, note);
    }

    pub(super) fn pedal(&mut self, down: bool) {
        self.pedal_from(KEYS, 0, down);
    }

    pub(super) fn pedal_from(&mut self, device: impl Device, channel: u8, down: bool) {
        self.0
            .on_midi_cc(&MidiControlChange {
                device: Some(device.name()),
                channel,
                cc: 64,
                value: if down { 127 } else { 0 },
            })
            .unwrap();
    }

    pub(super) fn press(&mut self, channel: u8, note: u8, pressure: u8) {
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
    pub(super) fn voices(&self) -> Vec<Option<u8>> {
        self.0
            .lane_state
            .iter()
            .map(|lane| lane.voice.gate.then_some(lane.voice.note))
            .collect()
    }

    pub(super) fn sounding(&self) -> Vec<u8> {
        self.voices().into_iter().flatten().collect()
    }

    /// The pressure on each voice's own key.
    pub(super) fn pressures(&self) -> Vec<u8> {
        self.0
            .lane_state
            .iter()
            .map(|lane| lane.voice.expression.aftertouch.get())
            .collect()
    }

    /// Whether the first voice retriggered since the last call.
    pub(super) fn retriggered(&mut self) -> bool {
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
    for other in OTHERS {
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
    for other in OTHERS {
        let mut keys = Player::mono(MonoMode::Last);
        keys.strike_from(KEYS, 0, 60, 30);
        keys.strike_from(other, 0, 60, 120);
        keys.off_from(other, 0, 60);
        assert_eq!(keys.sounding(), [60]);
        assert_eq!(keys.0.lane_state[0].voice.velocity, 120);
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
    assert_eq!(keys.pressures(), [0, 90, 0, 0]);
    keys.off_from(KEYS, 2, 60);
    assert_eq!(keys.voices(), [Some(60), None, None, None]);
}

#[test]
fn a_note_whose_voice_was_taken_sounds_while_anyone_holds_it() {
    for other in OTHERS {
        for pedal in [false, true] {
            for order in [[(KEYS, 0), other], [other, (KEYS, 0)]] {
                let mut keys = Player::poly(PolyMode::Rotate);
                keys.on(60);
                keys.on_from(other, 0, 60);
                for note in [64, 67, 72] {
                    keys.on(note);
                }
                let voices = [Some(72), Some(60), Some(64), Some(67)];
                assert_eq!(keys.voices(), voices);
                keys.pedal(pedal);
                keys.off_from(order[0], 0, 60);
                keys.pedal(false);
                assert_eq!(keys.voices(), voices);
                keys.off_from(order[1], 0, 60);
                assert_eq!(keys.voices(), [Some(72), None, Some(64), Some(67)]);
            }
        }
    }
}

#[test]
fn a_strike_dropped_from_a_full_list_ends() {
    let mut keys = Player::poly(PolyMode::Reset);
    keys.pedal(true);
    keys.on(60);
    keys.off(60);
    for index in 0..=255 {
        keys.on_from(KEYS, 1 + index / 64, 64 + index % 64);
    }
    assert_eq!(keys.voices()[0], None);
}

#[test]
fn a_panic_lets_go_of_everything() {
    let mut keys = Player::poly(PolyMode::Rotate);
    keys.pedal(true);
    keys.on(60);
    keys.press(0, 60, 90);
    keys.0.on_midi_panic().unwrap();
    assert!(keys.sounding().is_empty());
    assert_eq!(keys.pressures(), [0; 4]);
    // The pedal came up with everything else.
    keys.on(64);
    keys.off(64);
    assert!(keys.sounding().is_empty());
}

#[test]
fn an_mpe_voice_never_takes_on_a_note_from_another_channel() {
    let mut keys = Player::poly(PolyMode::Mpe);
    keys.on_from(KEYS, 1, 60);
    keys.on_from(KEYS, 1, 64);
    keys.on_from(KEYS, 2, 60);
    keys.off_from(KEYS, 2, 60);
    assert_eq!(keys.voices(), [Some(64), None, None, None]);
}

#[test]
fn key_pressure_goes_to_the_strike_its_key_holds_down() {
    let mut keys = Player::poly(PolyMode::Rotate);
    keys.pedal(true);
    keys.on(60);
    keys.off(60);
    keys.on(60);
    keys.press(0, 60, 90);
    assert_eq!(keys.pressures(), [0, 90, 0, 0]);
}

#[test]
fn key_pressure_ends_with_its_key_after_another_note_takes_the_voice() {
    for lanes in [1, 2] {
        let mut keys = Player::new(lanes, PolyMode::Rotate, MonoMode::Last);
        keys.on(60);
        keys.press(0, 60, 90);
        keys.on(64);
        keys.on(67);
        keys.press(0, 60, 0);
        keys.off(60);
        assert_eq!(keys.pressures(), vec![0; lanes]);
    }
}

#[test]
fn a_channel_is_sustained_until_its_last_pedal_comes_up() {
    for mut keys in [Player::poly(PolyMode::Rotate), Player::mono(MonoMode::Last)] {
        keys.pedal(true);
        keys.pedal_from(OTHER_KEYS, 0, true);
        keys.on(60);
        keys.off(60);
        keys.pedal_from(OTHER_KEYS, 0, false);
        assert_eq!(keys.sounding(), [60]);
        // A pedal nobody pressed changes nothing, and one pedal sustains
        // every device on its channel.
        keys.pedal_from("Stray", 0, false);
        keys.on_from(OTHER_KEYS, 0, 60);
        keys.off_from(OTHER_KEYS, 0, 60);
        keys.pedal_from(OTHER_KEYS, 1, false);
        assert!(!keys.sounding().is_empty());
        keys.pedal(false);
        assert!(keys.sounding().is_empty());
    }
}

/// A key can send a second note-on without a note-off between them.
#[test]
fn a_repeated_note_carries_on_without_a_gap() {
    let mut mono = Player::mono(MonoMode::Last);
    mono.on(60);
    assert!(mono.retriggered());
    mono.on(60);
    assert!(!mono.retriggered());
    assert_eq!(mono.sounding(), [60]);
    mono.off(60);
    assert!(mono.sounding().is_empty());

    let mut poly = Player::poly(PolyMode::Rotate);
    poly.on(60);
    poly.on(60);
    assert_eq!(poly.voices(), [None, Some(60), None, None]);
    poly.pedal(true);
    poly.on(60);
    assert_eq!(poly.voices(), [None, Some(60), Some(60), None]);
    poly.off(60);
    poly.pedal(false);
    assert!(poly.sounding().is_empty());

    // Whichever note has priority, it plays at the velocity last struck.
    for mode in [MonoMode::First, MonoMode::Lowest, MonoMode::Highest] {
        let mut mono = Player::mono(mode);
        for (device, velocity) in [((KEYS, 1), 30), ((KEYS, 0), 60), ((KEYS, 0), 90)] {
            mono.strike_from(device, 0, 60, velocity);
            assert_eq!(mono.0.lane_state[0].voice.velocity, velocity, "{mode:?}");
        }
    }

    let mut reuse = Player::poly(PolyMode::Reuse);
    reuse.on(60);
    reuse.on(60);
    assert_eq!(reuse.voices(), [Some(60), None, None, None]);
    reuse.off(60);
    assert!(reuse.sounding().is_empty());
}

#[test]
fn a_pedal_coming_up_gives_a_mono_voice_back_to_a_key_still_down() {
    for (mode, taps, back) in [
        (MonoMode::Last, 64, 62),
        (MonoMode::First, 64, 60),
        (MonoMode::Lowest, 55, 60),
        (MonoMode::Highest, 64, 62),
    ] {
        let mut keys = Player::mono(mode);
        if mode == MonoMode::First {
            // The first key is the one left to the pedal.
            keys.pedal_from(OTHER_KEYS, 0, true);
            keys.on_from(OTHER_KEYS, 0, taps);
            keys.on(60);
            keys.on(62);
        } else {
            keys.on(60);
            keys.on(62);
            keys.pedal_from(OTHER_KEYS, 0, true);
            keys.on_from(OTHER_KEYS, 0, taps);
        }
        keys.off_from(OTHER_KEYS, 0, taps);
        assert_eq!(keys.sounding(), [taps], "{mode:?}");
        keys.retriggered();
        keys.pedal_from(OTHER_KEYS, 0, false);
        assert_eq!(keys.sounding(), [back], "{mode:?}");
        assert!(keys.retriggered(), "{mode:?}");
        // A pedal that holds nothing changes nothing.
        keys.pedal(true);
        keys.pedal(false);
        assert_eq!(keys.sounding(), [back], "{mode:?}");
        assert!(!keys.retriggered(), "{mode:?}");
        keys.off(60);
        keys.off(62);
        assert!(keys.sounding().is_empty(), "{mode:?}");
    }
}
