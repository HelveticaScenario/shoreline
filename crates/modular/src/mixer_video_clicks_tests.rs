use std::collections::HashMap;

use modular_core::types::{PatchGraph, VideoBlend, VideoLevels, VideoMixerSpec, VideoStripSpec};

use super::super::QueuedTrigger;
use super::super::tests::create_test_audio_state;
use super::tests::{SR, apply, mixed, mute_value, submit_from_stopped};
use crate::video_mixer::{VideoMixState, VideoStripState};

/// A patch of the sounds `tracks` and the pictures `pictures`, each
/// `(key, mute, solo)`, all shown on the screen.
fn with_pictures(tracks: &[(&str, bool, bool)], pictures: &[(&str, bool, bool)]) -> PatchGraph {
    let mut graph = mixed(tracks);
    graph.mixer.as_mut().unwrap().video = Some(VideoMixerSpec {
        strips: pictures
            .iter()
            .map(|&(key, mute, solo)| VideoStripSpec {
                key: key.to_string(),
                picture: 0,
                group: None,
                is_group: false,
                mute,
                solo,
                blend: VideoBlend::Normal,
                levels: VideoLevels::default(),
            })
            .collect(),
        main_opacity: Some(1.0),
    });
    graph
}

/// `graph` with its picture `key` playing into the picture numbered `number`.
fn in_picture(mut graph: PatchGraph, key: &str, number: u32) -> PatchGraph {
    let video = graph.mixer.as_mut().unwrap().video.as_mut().unwrap();
    let strip = video.strips.iter_mut().find(|strip| strip.key == key);
    strip.unwrap().picture = number;
    graph
}

/// The keys of the strips of `mix` that `keep` picks.
fn keys(mix: &VideoMixState, keep: fn(&VideoStripState) -> bool) -> Vec<&str> {
    mix.strips
        .iter()
        .filter(|strip| keep(strip))
        .map(|strip| strip.key.as_str())
        .collect()
}

/// The update `mix` answers for and the keys of the pictures it shows.
fn shown(mix: &VideoMixState) -> (f64, Vec<&str>) {
    (mix.update_id, keys(mix, |strip| strip.shown))
}

/// The update `mix` answers for and the keys whose name gives a picture.
fn readable(mix: &VideoMixState) -> (f64, Vec<&str>) {
    (mix.update_id, keys(mix, |strip| strip.readable))
}

fn gates(open: &[(&str, bool)]) -> HashMap<String, bool> {
    open.iter()
        .map(|&(key, on)| (key.to_string(), on))
        .collect()
}

#[test]
fn a_solo_of_a_picture_leaves_the_sounds_alone_and_the_reverse() {
    let state = create_test_audio_state();
    let sounds = [("bass", false, false), ("lead", false, false)];
    let pictures = [("back", false, false), ("shape", false, false)];
    apply(
        &state,
        with_pictures(&sounds, &pictures),
        1,
        QueuedTrigger::Immediate,
    );

    let (click, rebuilt) = state
        .edit_mixer_mute_solo("shape", None, Some(true), SR)
        .unwrap();
    assert!(rebuilt.is_empty());
    assert_eq!(
        click.gates,
        gates(&[
            ("bass", true),
            ("lead", true),
            ("back", false),
            ("shape", true)
        ])
    );
    assert_eq!(state.mixer_gates(1).unwrap(), click.gates);
    assert_eq!(click.video, [state.video_mix(1).unwrap()]);
    assert_eq!(shown(&click.video[0]), (1.0, vec!["shape"]));

    let (click, _) = state
        .edit_mixer_mute_solo("shape", None, Some(false), SR)
        .unwrap();
    assert_eq!(shown(&click.video[0]), (1.0, vec!["back", "shape"]));

    let (click, rebuilt) = state
        .edit_mixer_mute_solo("lead", None, Some(true), SR)
        .unwrap();
    assert_eq!(rebuilt.len(), 1, "only the other sound closes");
    assert_eq!(shown(&click.video[0]), (1.0, vec!["back", "shape"]));
}

#[test]
fn a_solo_hides_the_tracks_of_its_own_picture_number_in_each_patch() {
    let state = create_test_audio_state();
    let pictures = || {
        with_pictures(
            &[],
            &[
                ("back", false, false),
                ("trail", false, false),
                ("dust", false, false),
            ],
        )
    };
    let playing = in_picture(in_picture(pictures(), "trail", 1), "dust", 1);
    apply(&state, playing, 1, QueuedTrigger::Immediate);
    // The waiting patch brings `dust` to the screen.
    let waiting = in_picture(pictures(), "trail", 1);
    apply(&state, waiting, 2, QueuedTrigger::NextBar);

    let solo = |key| {
        let (click, _) = state
            .edit_mixer_mute_solo(key, None, Some(true), SR)
            .unwrap();
        click.video
    };
    let mixes = solo("trail");
    assert_eq!(shown(&mixes[0]), (1.0, vec!["back", "trail"]));
    assert_eq!(shown(&mixes[1]), (2.0, vec!["back", "trail", "dust"]));

    let mixes = solo("back");
    assert_eq!(shown(&mixes[0]), (1.0, vec!["back", "trail"]));
    assert_eq!(shown(&mixes[1]), (2.0, vec!["back", "trail"]));
}

#[test]
fn a_mix_gives_the_main_opacity_unless_a_signal_sets_it() {
    let state = create_test_audio_state();
    for (update_id, main_opacity) in [(1, Some(0.25)), (2, None)] {
        let mut graph = with_pictures(&[], &[("back", false, false)]);
        let video = graph.mixer.as_mut().unwrap().video.as_mut().unwrap();
        video.main_opacity = main_opacity;
        apply(&state, graph, update_id, QueuedTrigger::Immediate);
        let mix = state.video_mix(update_id).unwrap();
        assert_eq!(mix.main_opacity, main_opacity);
    }
}

#[test]
fn a_click_answers_for_the_playing_and_the_waiting_pictures() {
    let state = create_test_audio_state();
    let playing = [("back", false, false), ("shape", false, false)];
    let waiting = [
        ("glow", false, false),
        ("shape", false, false),
        ("back", false, true),
    ];
    apply(
        &state,
        with_pictures(&[], &playing),
        1,
        QueuedTrigger::Immediate,
    );
    apply(
        &state,
        with_pictures(&[], &waiting),
        2,
        QueuedTrigger::NextBar,
    );

    let (click, _) = state
        .edit_mixer_mute_solo("shape", None, Some(true), SR)
        .unwrap();
    let mixes: Vec<_> = click.video.iter().map(shown).collect();
    assert_eq!(mixes, [(1.0, vec!["shape"]), (2.0, vec!["shape", "back"])]);
    assert_eq!(click.gates, gates(&[("back", false), ("shape", true)]));

    state.mark_queued_cancel();
    let (click, _) = state
        .edit_mixer_mute_solo("shape", None, Some(false), SR)
        .unwrap();
    let mixes: Vec<_> = click.video.iter().map(shown).collect();
    assert_eq!(
        mixes,
        [(1.0, vec!["back", "shape"])],
        "a cancelled patch takes no click"
    );
}

#[test]
fn only_a_tracks_own_mute_empties_its_name_in_the_playing_and_waiting_patch() {
    let state = create_test_audio_state();
    let pictures = [("back", false, false), ("shape", false, false)];
    for (update_id, trigger) in [(1, QueuedTrigger::Immediate), (2, QueuedTrigger::NextBar)] {
        apply(&state, with_pictures(&[], &pictures), update_id, trigger);
    }
    let click = |key, mute, solo| {
        let (click, _) = state.edit_mixer_mute_solo(key, mute, solo, SR).unwrap();
        click.video
    };
    let in_both = |keys: &[&'static str]| [(1.0, keys.to_vec()), (2.0, keys.to_vec())];

    let mixes = click("shape", None, Some(true));
    let both: Vec<_> = mixes.iter().map(readable).collect();
    assert_eq!(both, in_both(&["back", "shape"]), "another track's solo");

    let mixes = click("back", Some(true), None);
    let both: Vec<_> = mixes.iter().map(readable).collect();
    assert_eq!(both, in_both(&["shape"]), "its own mute");

    let mixes = click("back", None, Some(true));
    let both: Vec<_> = mixes.iter().map(readable).collect();
    assert_eq!(both, in_both(&["back", "shape"]), "its own solo");
}

#[test]
fn a_click_reaches_a_waiting_patch_that_turns_the_track_into_a_picture_and_back() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("x", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    apply(
        &state,
        with_pictures(&[], &[("x", false, false)]),
        2,
        QueuedTrigger::NextBar,
    );
    let (click, rebuilt) = state
        .edit_mixer_mute_solo("x", Some(true), None, SR)
        .unwrap();
    assert_eq!(rebuilt.len(), 1, "the sound that plays closes");
    assert_eq!(click.gates, gates(&[("x", false)]));
    assert_eq!(
        click.video.iter().map(shown).collect::<Vec<_>>(),
        [(2.0, vec![])]
    );

    state.transport_meter.write_applied_update_id(2);
    apply(
        &state,
        mixed(&[("x", true, false)]),
        3,
        QueuedTrigger::NextBar,
    );
    let (click, rebuilt) = state
        .edit_mixer_mute_solo("x", Some(false), None, SR)
        .unwrap();
    assert_eq!(
        click.video.iter().map(shown).collect::<Vec<_>>(),
        [(2.0, vec!["x"])]
    );
    let ids: Vec<_> = rebuilt
        .iter()
        .map(|r| (r.update_id, r.id.as_str(), r.queued))
        .collect();
    assert_eq!(ids, [(3, "__vuMute_x", true)]);
    state.transport_meter.write_applied_update_id(3);
    assert_eq!(state.mixer_gates(3).unwrap(), gates(&[("x", true)]));
    assert_eq!(mute_value(&state, "x"), 5.0);
}

#[test]
fn a_patch_read_or_staged_before_a_click_takes_it_on_across_a_change_of_kind() {
    let state = create_test_audio_state();
    apply(
        &state,
        mixed(&[("x", false, false)]),
        1,
        QueuedTrigger::Immediate,
    );
    let before = state.begin_patch_update();
    state
        .edit_mixer_mute_solo("x", Some(true), None, SR)
        .unwrap();

    let picture = || with_pictures(&[], &[("x", false, false)]);
    let mut compiled_before = picture();
    state.apply_mixer_edits(&mut compiled_before, before);
    let video = compiled_before.mixer.unwrap().video.unwrap();
    assert!(video.strips[0].mute);

    apply(&state, picture(), 2, QueuedTrigger::Immediate);
    assert_eq!(shown(&state.video_mix(2).unwrap()), (2.0, vec!["x"]));
    assert!(state.replay_mixer_edits_since(2, before, SR).is_empty());
    assert_eq!(shown(&state.video_mix(2).unwrap()), (2.0, vec![]));
}

#[test]
fn a_replay_keeps_the_picture_clicks_when_a_mute_module_cannot_be_rebuilt() {
    let state = create_test_audio_state();
    let graph = || {
        with_pictures(
            &[("bass", false, false)],
            &[("back", false, false), ("shape", false, false)],
        )
    };
    apply(&state, graph(), 1, QueuedTrigger::Immediate);
    let staged_at = state.edit_stamp();
    for key in ["bass", "shape"] {
        state
            .edit_mixer_mute_solo(key, Some(true), None, SR)
            .unwrap();
    }
    apply(&state, graph(), 2, QueuedTrigger::Immediate);
    // Params `$signal` cannot read, so its rebuild fails.
    state.patch_edits.lock().patches[0]
        .modules
        .get_mut("__vuMute_bass")
        .unwrap()
        .1["min"] = serde_json::json!("low");
    assert!(state.replay_mixer_edits_since(2, staged_at, SR).is_empty());
    assert_eq!(shown(&state.video_mix(2).unwrap()), (2.0, vec!["back"]));
}

#[test]
fn a_picture_waiting_for_its_first_bar_answers_until_a_stop() {
    let state = create_test_audio_state();
    submit_from_stopped(
        &state,
        with_pictures(&[], &[("back", false, false), ("shape", true, false)]),
        1,
    );
    assert_eq!(shown(&state.video_mix(1).unwrap()), (1.0, vec!["back"]));
    assert!(state.video_mix(2).is_none());
    state.request_stop();
    assert!(state.video_mix(1).is_none());

    submit_from_stopped(&state, mixed(&[("bass", false, false)]), 2);
    assert!(state.mixer_spec(2).is_some());
    assert!(state.video_mix(2).is_none(), "no video track");
}
