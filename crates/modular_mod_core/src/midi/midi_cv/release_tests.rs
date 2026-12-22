//! What a device leaves behind when it goes away with its controls off rest.

use super::voice_tests::{KEYS, OTHER_KEYS, Player};
use super::*;

const WHEEL: MidiControl = MidiControl::ControlChange(1);
const CONTROLS: [MidiControl; 3] = [WHEEL, MidiControl::PitchBend, MidiControl::ChannelPressure];

/// Move `control` on MIDI channel 2, which is the first voice's under MPE.
fn set(player: &mut Player, device: &str, control: MidiControl, value: u8) {
    let device = Some(DeviceName::intern(device));
    let channel = 1;
    let cv = &mut player.0;
    match control {
        MidiControl::ControlChange(cc) => cv.on_midi_cc(&MidiControlChange {
            device,
            channel,
            cc,
            value,
        }),
        MidiControl::PitchBend => cv.on_midi_pitch_bend(&MidiPitchBend {
            device,
            channel,
            value: value.into(),
        }),
        MidiControl::ChannelPressure => cv.on_midi_channel_pressure(&MidiChannelPressure {
            device,
            channel,
            pressure: value,
        }),
        MidiControl::PolyPressure(note) => cv.on_midi_poly_pressure(&MidiPolyPressure {
            device,
            channel,
            note,
            pressure: value,
        }),
    }
    .unwrap();
}

fn leave(player: &mut Player, device: &str, control: MidiControl) {
    let source = MidiControlSource {
        device: Some(DeviceName::intern(device)),
        channel: 1,
        control,
    };
    player.0.on_midi_control_release(&source).unwrap();
}

/// What the first voice hears of `control`.
fn heard(player: &Player, control: MidiControl) -> i16 {
    let state = &player.0.state;
    let voice = &player.0.lane_state[0].voice;
    let mpe = player.0.params.poly_mode == PolyMode::Mpe;
    match control {
        MidiControl::ControlChange(_) if mpe => voice.mod_wheel.get().into(),
        MidiControl::ControlChange(_) => state.global_mod_wheel.get().into(),
        MidiControl::PitchBend if mpe => voice.pitch_wheel.get(),
        MidiControl::PitchBend => state.global_pitch_wheel.get(),
        MidiControl::ChannelPressure if !mpe => state.global_aftertouch.get().into(),
        _ => voice.aftertouch.get().into(),
    }
}

#[test]
fn a_device_that_goes_away_rests_only_what_it_set_last() {
    for mode in [PolyMode::Rotate, PolyMode::Mpe] {
        for control in CONTROLS {
            let mut keys = Player::poly(mode);
            set(&mut keys, KEYS, control, 10);
            set(&mut keys, OTHER_KEYS, control, 90);
            leave(&mut keys, KEYS, control);
            assert_eq!(heard(&keys, control), 90, "{mode:?} {control:?}");
            leave(&mut keys, OTHER_KEYS, control);
            assert_eq!(heard(&keys, control), 0, "{mode:?} {control:?}");
        }
    }
}

#[test]
fn a_control_moved_to_rest_by_hand_always_counts() {
    for control in CONTROLS {
        let mut keys = Player::poly(PolyMode::Rotate);
        set(&mut keys, OTHER_KEYS, control, 90);
        set(&mut keys, KEYS, control, 0);
        assert_eq!(heard(&keys, control), 0, "{control:?}");
    }
}

#[test]
fn a_module_that_names_the_device_rests_with_it() {
    let mut keys = Player::poly(PolyMode::Rotate);
    keys.edit(|params| params.device = Some(KEYS.to_string()));
    for control in CONTROLS {
        set(&mut keys, KEYS, control, 10);
        set(&mut keys, OTHER_KEYS, control, 90);
        leave(&mut keys, KEYS, control);
        assert_eq!(heard(&keys, control), 0, "{control:?}");
    }
}

#[test]
fn key_pressure_rests_with_the_device_it_came_from() {
    let mut keys = Player::poly(PolyMode::Reuse);
    let pressure = MidiControl::PolyPressure(60);
    keys.on_from(KEYS, 1, 60);
    keys.on_from(OTHER_KEYS, 1, 60);
    set(&mut keys, KEYS, pressure, 10);
    set(&mut keys, OTHER_KEYS, pressure, 90);
    leave(&mut keys, KEYS, pressure);
    assert_eq!(heard(&keys, pressure), 90);
    leave(&mut keys, OTHER_KEYS, pressure);
    assert_eq!(heard(&keys, pressure), 0);
}

#[test]
fn a_value_carried_through_an_edit_rests_with_its_device() {
    let mut keys = Player::poly(PolyMode::Rotate);
    set(&mut keys, KEYS, WHEEL, 90);
    keys.edit(|params| params.device = Some(OTHER_KEYS.to_string()));
    leave(&mut keys, KEYS, WHEEL);
    assert_eq!(heard(&keys, WHEEL), 0);
}

#[test]
fn a_pedal_that_goes_away_lets_go_of_what_only_it_sustains() {
    let pedal = MidiControl::ControlChange(64);
    let mut keys = Player::mono(MonoMode::Last);
    keys.on_from(KEYS, 1, 60);
    for device in [KEYS, OTHER_KEYS] {
        keys.pedal_from(device, 1, true);
    }
    keys.on_from(OTHER_KEYS, 1, 64);
    keys.off_from(OTHER_KEYS, 1, 64);
    leave(&mut keys, KEYS, pedal);
    assert_eq!(keys.sounding(), [64]);
    leave(&mut keys, OTHER_KEYS, pedal);
    assert_eq!(keys.sounding(), [60]);
}
