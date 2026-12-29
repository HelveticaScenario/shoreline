use modular_core::types::VideoStripSpec;

use super::*;

/// Every level at the value that leaves a picture as it is.
fn resting() -> VideoLevels {
    VideoLevels {
        opacity: Some(1.0),
        x: Some(0.0),
        y: Some(0.0),
        zoom: Some(1.0),
        hue: Some(0.0),
        saturation: Some(1.0),
    }
}

/// The video tracks `strips`, each a key and its levels.
fn video(strips: &[(&str, VideoLevels)]) -> VideoMixerSpec {
    VideoMixerSpec {
        strips: strips
            .iter()
            .map(|(key, levels)| VideoStripSpec {
                key: key.to_string(),
                picture: 0,
                group: None,
                is_group: false,
                mute: false,
                solo: false,
                blend: VideoBlend::Normal,
                levels: levels.clone(),
            })
            .collect(),
        main_opacity: Some(1.0),
    }
}

fn mixer(video: VideoMixerSpec) -> PatchMixerSpec {
    PatchMixerSpec {
        strips: Vec::new(),
        video: Some(video),
    }
}

fn levels(levels: VideoLevels) -> VideoStripEdit {
    VideoStripEdit {
        blend: None,
        levels: Some(levels),
    }
}

fn opacity(value: f64) -> VideoStripEdit {
    levels(VideoLevels {
        opacity: Some(value),
        ..Default::default()
    })
}

fn x(value: f64) -> VideoStripEdit {
    levels(VideoLevels {
        x: Some(value),
        ..Default::default()
    })
}

fn blend(blend: VideoBlend) -> VideoStripEdit {
    VideoStripEdit {
        blend: Some(blend),
        levels: None,
    }
}

#[test]
fn an_edit_sets_every_control_it_names_and_no_other() {
    let before = video(&[("back", resting()), ("shape", resting())]);
    let moved = VideoLevels {
        opacity: Some(0.1),
        x: Some(0.2),
        y: Some(0.3),
        zoom: Some(0.4),
        hue: Some(0.5),
        saturation: Some(0.6),
    };
    let all = VideoStripEdit {
        blend: Some(VideoBlend::Screen),
        levels: Some(moved.clone()),
    };
    let after = all.applied(&before, Some("shape")).unwrap();
    assert_eq!(after.strips[1].blend, VideoBlend::Screen);
    assert_eq!(after.strips[1].levels, moved);
    assert_eq!(after.strips[0], before.strips[0]);
    assert_eq!(after.main_opacity, before.main_opacity);

    let after = x(0.7).applied(&after, Some("shape")).unwrap();
    assert_eq!(after.strips[1].blend, VideoBlend::Screen);
    assert_eq!(
        after.strips[1].levels,
        VideoLevels {
            x: Some(0.7),
            ..moved
        }
    );
}

#[test]
fn a_level_past_its_range_is_kept_as_it_is_given() {
    let after = opacity(4.0).applied(&video(&[("shape", resting())]), Some("shape"));
    assert_eq!(after.unwrap().strips[0].levels.opacity, Some(4.0));
}

#[test]
fn the_main_output_takes_an_opacity_and_nothing_else() {
    let video = video(&[("shape", resting())]);
    let after = opacity(0.25).applied(&video, None).unwrap();
    assert_eq!(after.main_opacity, Some(0.25));
    assert_eq!(after.strips, video.strips);

    for edit in [x(0.5), blend(VideoBlend::Add)] {
        assert!(edit.applied(&video, None).is_err(), "{edit:?}");
    }
}

#[test]
fn an_edit_that_cannot_be_made_in_full_is_refused() {
    let mut driven = resting();
    driven.zoom = None;
    let mut video = video(&[("shape", driven)]);
    video.main_opacity = None;
    let refused = |edit: VideoStripEdit, key| edit.applied(&video, key).unwrap_err();

    assert!(refused(opacity(0.5), Some("gone")).contains("'gone'"));
    assert!(refused(blend(VideoBlend::Add), Some("gone")).contains("'gone'"));
    assert!(refused(opacity(f64::NAN), Some("shape")).contains("finite"));
    assert!(refused(opacity(f64::INFINITY), Some("shape")).contains("finite"));
    assert!(refused(opacity(0.5), None).contains("signal"));
    let zoom = levels(VideoLevels {
        opacity: Some(0.5),
        zoom: Some(2.0),
        ..Default::default()
    });
    assert!(refused(zoom, Some("shape")).contains("zoom"));
}

#[test]
fn a_patch_that_can_take_part_of_an_edit_takes_that_part() {
    let mut driven = resting();
    driven.opacity = None;
    let mut video = video(&[("shape", driven.clone())]);
    let edit = VideoStripEdit {
        blend: Some(VideoBlend::Add),
        ..levels(VideoLevels {
            opacity: Some(0.5),
            x: Some(0.5),
            ..Default::default()
        })
    };
    edit.apply_where_possible(&mut video, Some("shape"));
    assert_eq!(video.strips[0].blend, VideoBlend::Add);
    assert_eq!(
        video.strips[0].levels,
        VideoLevels {
            x: Some(0.5),
            ..driven
        }
    );
}

#[test]
fn a_long_drag_keeps_one_entry_for_each_control() {
    let mut edits = VideoStripEdits::default();
    let mut stamp = 0;
    let mut record = |key, edit| {
        stamp += 1;
        edits.record(stamp, key, &edit);
    };
    for step in 0..500 {
        let value = f64::from(step) / 499.0;
        record(Some("shape"), opacity(value));
        record(Some("back"), opacity(value / 2.0));
        record(None, opacity(value / 4.0));
    }
    record(Some("shape"), x(0.5));
    record(Some("shape"), blend(VideoBlend::Add));
    record(Some("shape"), blend(VideoBlend::Screen));
    assert_eq!(edits.moved.len(), 5);

    let mut mixer = mixer(video(&[("back", resting()), ("shape", resting())]));
    edits.apply_newer(&mut mixer, 0);
    let video = mixer.video.unwrap();
    assert_eq!(video.strips[0].levels.opacity, Some(0.5));
    assert_eq!(video.strips[1].levels.opacity, Some(1.0));
    assert_eq!(video.strips[1].levels.x, Some(0.5));
    assert_eq!(video.strips[1].blend, VideoBlend::Screen);
    assert_eq!(video.main_opacity, Some(0.25));
}

#[test]
fn a_patch_takes_only_the_moves_made_after_its_stamp_that_it_can() {
    let mut edits = VideoStripEdits::default();
    edits.record(1, Some("back"), &opacity(0.1));
    edits.record(3, Some("shape"), &opacity(0.3));
    edits.record(4, Some("shape"), &x(0.4));
    edits.record(5, Some("gone"), &opacity(0.5));

    let mut driven = resting();
    driven.opacity = None;
    let patch = || mixer(video(&[("back", resting()), ("shape", driven.clone())]));
    let mut newer = patch();
    edits.apply_newer(&mut newer, 2);
    let strips = newer.video.unwrap().strips;
    assert_eq!(strips[0].levels.opacity, Some(1.0), "moved before");
    assert_eq!(strips[1].levels.opacity, None, "a signal sets it");
    assert_eq!(strips[1].levels.x, Some(0.4));

    edits.forget_through(4);
    let mut fresh = patch();
    edits.apply_newer(&mut fresh, 0);
    assert_eq!(fresh, patch(), "a forgotten move is not made");

    let mut sounds_only = PatchMixerSpec::default();
    edits.apply_newer(&mut sounds_only, 0);
    assert_eq!(sounds_only, PatchMixerSpec::default());
}
