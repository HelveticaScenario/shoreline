//! Fitting the keys and pedals held through a patch edit to the new params.

use super::MidiCv;
use modular_runtime::types::PatchUpdateHandler;

impl PatchUpdateHandler for MidiCv {
    /// Strikes, pedals, wheels and pressure carry over from the module this one
    /// replaces, whose device, channel and lanes may differ. A strike or pedal
    /// these params turn down ends here, and a wheel or pressure returns to
    /// rest, since its next message is turned down as well. An edit that leaves
    /// those params alone leaves every voice as it is.
    fn on_patch_update(&mut self) {
        let lanes = self.lane_state.len();
        self.state.rotate_index %= lanes;

        if lanes == 1 {
            self.state.holds.gather(0);
        } else {
            let lane_state = &self.lane_state;
            self.state.holds.keep_voices(|index, note| {
                lane_state
                    .get(index)
                    .is_some_and(|lane| lane.voice.gate && lane.voice.note == note)
            });
        }

        let params = &self.params;
        self.state
            .pedals
            .retain(|device, channel| params.hears(device, channel));
        self.retain_expression(|params, by| params.hears(by.device.as_ref(), by.channel));
        self.end_unheld_strikes();
    }
}

#[cfg(test)]
mod tests {
    use super::super::voice_tests::{KEYS, OTHER_KEYS, Player};
    use super::super::{MonoMode, PolyMode};

    #[test]
    fn an_unrelated_edit_leaves_held_notes_alone() {
        for mut keys in [Player::poly(PolyMode::Rotate), Player::mono(MonoMode::Last)] {
            keys.on(60);
            keys.on(64);
            keys.pedal(true);
            keys.off(64);
            let voices = keys.voices();
            assert!(keys.retriggered());
            keys.edit(|params| params.pitch_bend_range = 12);
            assert_eq!(keys.voices(), voices);
            assert!(!keys.retriggered());
            keys.pedal(false);
            keys.off(60);
            assert!(keys.sounding().is_empty());
        }
    }

    #[test]
    fn one_lane_takes_on_the_notes_of_several() {
        let mut keys = Player::poly(PolyMode::Rotate);
        keys.on(60);
        keys.on(64);
        keys.edit(|params| params.lanes = 1);
        assert_eq!(keys.voices(), [Some(60)]);
        keys.off(60);
        assert_eq!(keys.voices(), [Some(64)]);
        keys.press(0, 64, 90);
        assert_eq!(keys.pressures(), [90]);
        keys.pedal(true);
        keys.off(64);
        assert_eq!(keys.voices(), [Some(64)]);
        keys.pedal(false);
        assert_eq!(keys.voices(), [None]);
    }

    #[test]
    fn one_lane_whose_voice_is_silent_takes_on_a_note_still_held() {
        let mut keys = Player::poly(PolyMode::Rotate);
        for note in [60, 64, 67] {
            keys.on(note);
        }
        keys.off(60);
        keys.retriggered();
        keys.edit(|params| params.lanes = 1);
        assert_eq!(keys.voices(), [Some(67)]);
        assert!(keys.retriggered());
        keys.off(67);
        assert_eq!(keys.voices(), [Some(64)]);
    }

    #[test]
    fn a_note_on_a_lane_that_is_gone_ends_nobody_elses() {
        let mut keys = Player::poly(PolyMode::Rotate);
        keys.on(60);
        keys.on(64);
        keys.on_from((KEYS, 1), 0, 60);
        keys.edit(|params| params.lanes = 2);
        keys.off_from((KEYS, 1), 0, 60);
        assert_eq!(keys.voices(), [Some(60), Some(64)]);
        keys.off(60);
        assert_eq!(keys.voices(), [None, Some(64)]);
        // The next voice in turn is one that exists.
        keys.on(67);
        keys.on(69);
        keys.on(71);
        assert_eq!(keys.sounding().len(), 2);
    }

    #[test]
    fn several_lanes_keep_the_note_one_lane_played() {
        let mut keys = Player::mono(MonoMode::Last);
        keys.on(60);
        keys.on(64);
        keys.edit(|params| params.lanes = 4);
        assert_eq!(keys.voices(), [Some(64), None, None, None]);
        keys.off(60);
        assert_eq!(keys.voices(), [Some(64), None, None, None]);
        keys.off(64);
        assert!(keys.sounding().is_empty());
    }

    #[test]
    fn notes_from_a_device_or_channel_turned_down_end() {
        for lanes in [1, 4] {
            for change_channel in [false, true] {
                for pedal in [false, true] {
                    let mut keys = Player::new(lanes, PolyMode::Rotate, MonoMode::Last);
                    keys.on_from(OTHER_KEYS, 1, 72);
                    keys.pedal(pedal);
                    keys.on(60);
                    if pedal {
                        keys.off(60);
                    }
                    keys.edit(|params| {
                        if change_channel {
                            params.channel = Some(2);
                        } else {
                            params.device = Some(OTHER_KEYS.to_string());
                        }
                    });
                    assert_eq!(keys.sounding(), [72]);
                    keys.off_from(OTHER_KEYS, 1, 72);
                    assert!(keys.sounding().is_empty());
                    // The pedal went with the device it is on.
                    keys.edit(|params| (params.device, params.channel) = (None, None));
                    keys.on(60);
                    keys.off(60);
                    assert!(keys.sounding().is_empty());
                }
            }
        }
    }

    #[test]
    fn a_pedal_turned_down_lets_go_of_the_notes_of_others() {
        for lanes in [1, 4] {
            let mut keys = Player::new(lanes, PolyMode::Rotate, MonoMode::Last);
            keys.pedal(true);
            keys.on_from(OTHER_KEYS, 0, 60);
            keys.off_from(OTHER_KEYS, 0, 60);
            keys.edit(|params| params.device = Some(OTHER_KEYS.to_string()));
            assert!(keys.sounding().is_empty());
        }
    }

    #[test]
    fn a_change_of_mode_keeps_held_notes_until_they_are_let_go() {
        let mut keys = Player::poly(PolyMode::Rotate);
        keys.on_from(KEYS, 3, 60);
        keys.on_from(KEYS, 3, 64);
        keys.edit(|params| params.poly_mode = PolyMode::Mpe);
        assert_eq!(keys.sounding(), [60, 64]);
        keys.off_from(KEYS, 3, 60);
        keys.off_from(KEYS, 3, 64);
        assert!(keys.sounding().is_empty());

        let mut keys = Player::mono(MonoMode::Last);
        keys.on(60);
        keys.on(64);
        keys.edit(|params| params.mono_mode = MonoMode::Lowest);
        assert_eq!(keys.sounding(), [64]);
        keys.off(64);
        assert_eq!(keys.sounding(), [60]);
    }
}
