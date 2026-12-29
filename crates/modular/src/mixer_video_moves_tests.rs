use modular_core::types::{PatchGraph, VideoBlend, VideoLevels, VideoMixerSpec, VideoStripSpec};

use super::super::tests::create_test_audio_state;
use super::super::{AudioState, QueuedTrigger};
use super::tests::{SR, apply, mixed, submit_from_stopped};
use crate::video_mixer::VideoMixState;
use crate::video_mixer_edits::VideoStripEdit;

/// A patch of one sound, `bass`, and the pictures `keys`, each with its
/// opacity, `x` and the main opacity set by a number.
fn pictures(keys: &[&str]) -> PatchGraph {
    let mut graph = mixed(&[("bass", false, false)]);
    graph.mixer.as_mut().unwrap().video = Some(VideoMixerSpec {
        strips: keys
            .iter()
            .map(|key| VideoStripSpec {
                key: key.to_string(),
                picture: 0,
                group: None,
                is_group: false,
                mute: false,
                solo: false,
                blend: VideoBlend::Normal,
                levels: VideoLevels {
                    opacity: Some(1.0),
                    x: Some(0.0),
                    ..Default::default()
                },
            })
            .collect(),
        main_opacity: Some(1.0),
    });
    graph
}

/// `graph` with the opacity of its first picture set by a signal.
fn first_driven(mut graph: PatchGraph) -> PatchGraph {
    let video = graph.mixer.as_mut().unwrap().video.as_mut().unwrap();
    video.strips[0].levels.opacity = None;
    graph
}

fn opacity(value: f64) -> VideoStripEdit {
    VideoStripEdit {
        blend: None,
        levels: Some(VideoLevels {
            opacity: Some(value),
            ..Default::default()
        }),
    }
}

/// The update `mix` answers for and the opacity of each of its pictures.
fn opacities(mix: &VideoMixState) -> (f64, Vec<Option<f64>>) {
    let strips = mix.strips.iter();
    (
        mix.update_id,
        strips.map(|strip| strip.levels.opacity).collect(),
    )
}

/// What a move of the opacity of `key` answers: each patch reached.
fn fade(state: &AudioState, key: &str, value: f64) -> Vec<(f64, Vec<Option<f64>>)> {
    let mixes = state.edit_video_strip(Some(key), &opacity(value)).unwrap();
    mixes.iter().map(opacities).collect()
}

/// The opacities of the pictures of update `update_id`.
fn playing(state: &AudioState, update_id: u64) -> Vec<Option<f64>> {
    opacities(&state.video_mix(update_id).unwrap()).1
}

#[test]
fn a_move_reaches_the_playing_and_the_waiting_patch_until_it_is_cancelled() {
    let state = create_test_audio_state();
    apply(
        &state,
        pictures(&["back", "shape"]),
        1,
        QueuedTrigger::Immediate,
    );
    apply(
        &state,
        pictures(&["shape", "glow"]),
        2,
        QueuedTrigger::NextBar,
    );

    assert_eq!(
        fade(&state, "shape", 0.5),
        [
            (1.0, vec![Some(1.0), Some(0.5)]),
            (2.0, vec![Some(0.5), Some(1.0)]),
        ]
    );
    let mixes = state.edit_video_strip(None, &opacity(0.25)).unwrap();
    let mains: Vec<_> = mixes.iter().map(|mix| mix.main_opacity).collect();
    assert_eq!(mains, [Some(0.25), Some(0.25)]);
    let screen = VideoStripEdit {
        blend: Some(VideoBlend::Screen),
        levels: None,
    };
    let mixes = state.edit_video_strip(Some("shape"), &screen).unwrap();
    assert_eq!(mixes[0].strips[1].blend, VideoBlend::Screen);
    assert_eq!(mixes[1].strips[0].blend, VideoBlend::Screen);
    assert_eq!(mixes[0], state.video_mix(1).unwrap());
    assert_eq!(mixes[1], state.video_mix(2).unwrap());

    // Only the waiting patch lacks `back`.
    assert_eq!(fade(&state, "back", 0.75)[0].1, [Some(0.75), Some(0.5)]);

    state.mark_queued_cancel();
    assert_eq!(
        fade(&state, "shape", 0.0),
        [(1.0, vec![Some(0.75), Some(0.0)])]
    );
}

#[test]
fn a_move_leaves_a_waiting_patch_of_another_buffer_alone() {
    let state = create_test_audio_state();
    apply(&state, pictures(&["shape"]), 1, QueuedTrigger::Immediate);
    let stamp = state.edit_stamp();
    apply(&state, pictures(&["shape"]), 2, QueuedTrigger::NextBar);
    state.patch_edits.lock().patches[1].switches_buffer = true;

    assert_eq!(fade(&state, "shape", 0.5), [(1.0, vec![Some(0.5)])]);
    state.replay_mixer_edits_since(2, stamp, SR);
    assert_eq!(playing(&state, 2), [Some(1.0)]);
}

#[test]
fn a_refused_move_changes_no_patch_and_is_not_kept() {
    let state = create_test_audio_state();
    assert!(state.edit_video_strip(None, &opacity(0.5)).is_err());
    let playing = first_driven(pictures(&["back", "shape"]));
    apply(&state, playing, 1, QueuedTrigger::Immediate);
    let stamp = state.edit_stamp();
    let waiting = || pictures(&["back", "shape", "glow"]);
    apply(&state, waiting(), 2, QueuedTrigger::NextBar);
    let before = [state.mixer_spec(1), state.mixer_spec(2)];

    let drives_opacity = VideoStripEdit {
        blend: Some(VideoBlend::Add),
        ..opacity(0.5)
    };
    for (key, edit) in [
        (Some("back"), drives_opacity),
        (Some("shape"), opacity(f64::NAN)),
        (Some("glow"), opacity(0.5)),
        (Some("bass"), opacity(0.5)),
        (
            None,
            VideoStripEdit {
                blend: Some(VideoBlend::Add),
                levels: None,
            },
        ),
    ] {
        assert!(state.edit_video_strip(key, &edit).is_err(), "{key:?}");
    }
    assert_eq!([state.mixer_spec(1), state.mixer_spec(2)], before);

    let mut compiled = waiting();
    state.apply_mixer_edits(&mut compiled, stamp);
    assert_eq!(compiled.mixer, waiting().mixer);
}

#[test]
fn a_patch_of_sounds_alone_takes_no_move() {
    let state = create_test_audio_state();
    let sounds = mixed(&[("bass", false, false)]);
    apply(&state, sounds, 1, QueuedTrigger::Immediate);
    assert!(state.edit_video_strip(None, &opacity(0.5)).is_err());
    assert!(state.edit_video_strip(Some("bass"), &opacity(0.5)).is_err());
}

#[test]
fn a_patch_waiting_for_its_first_bar_takes_moves_once_it_plays() {
    let state = create_test_audio_state();
    submit_from_stopped(&state, pictures(&["shape"]), 1);
    assert!(
        state
            .edit_video_strip(Some("shape"), &opacity(0.5))
            .is_err()
    );
    assert_eq!(playing(&state, 1), [Some(1.0)]);
    state.transport_meter.write_applied_update_id(1);
    assert_eq!(fade(&state, "shape", 0.5), [(1.0, vec![Some(0.5)])]);
}

#[test]
fn a_patch_takes_the_moves_made_since_its_source_was_read_and_no_earlier_one() {
    let state = create_test_audio_state();
    let patch = || pictures(&["back", "shape"]);
    apply(&state, patch(), 1, QueuedTrigger::Immediate);
    fade(&state, "back", 0.1);
    let stamp = state.begin_patch_update();
    fade(&state, "shape", 0.6);
    state.edit_video_strip(None, &opacity(0.3)).unwrap();

    let mut compiled = patch();
    state.apply_mixer_edits(&mut compiled, stamp);
    let staged_at = state.edit_stamp();
    // Moved again while the patch is staged.
    fade(&state, "shape", 0.7);
    apply(&state, compiled, 2, QueuedTrigger::Immediate);
    assert_eq!(playing(&state, 2), [Some(1.0), Some(0.6)]);
    assert!(state.replay_mixer_edits_since(2, staged_at, SR).is_empty());

    let mix = state.video_mix(2).unwrap();
    assert_eq!(opacities(&mix).1, [Some(1.0), Some(0.7)]);
    assert_eq!(mix.main_opacity, Some(0.3));
    let spec = state.mixer_spec(2).unwrap().video.unwrap();
    assert_eq!(spec.strips[1].levels.opacity, Some(0.7));
}

#[test]
fn a_replay_keeps_the_moves_when_a_mute_module_cannot_be_rebuilt() {
    let state = create_test_audio_state();
    apply(&state, pictures(&["shape"]), 1, QueuedTrigger::Immediate);
    let staged_at = state.edit_stamp();
    fade(&state, "shape", 0.5);
    state
        .edit_mixer_mute_solo("bass", Some(true), None, SR)
        .unwrap();
    apply(&state, pictures(&["shape"]), 2, QueuedTrigger::Immediate);
    // Params `$signal` cannot read, so its rebuild fails.
    state.patch_edits.lock().patches[0]
        .modules
        .get_mut("__vuMute_bass")
        .unwrap()
        .1["min"] = serde_json::json!("low");
    assert!(state.replay_mixer_edits_since(2, staged_at, SR).is_empty());
    assert_eq!(playing(&state, 2), [Some(0.5)]);
}
