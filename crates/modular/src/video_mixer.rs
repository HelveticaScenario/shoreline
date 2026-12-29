//! The mixer's pictures: which video tracks show under the mutes and solos of
//! a patch, and how each mixes, answered per update so that the picture changes
//! with the sound.

use std::collections::{HashMap, HashSet};

use modular_core::types::{VideoBlend, VideoLevels, VideoMixerSpec, VideoStripSpec};
use napi_derive::napi;

use crate::mixer_gates::groups_around;

/// How one video track mixes, and what its mute and solo come to.
#[derive(Debug, Clone, PartialEq)]
#[napi(object)]
pub struct VideoStripState {
    pub key: String,
    pub blend: VideoBlend,
    pub levels: VideoLevels,
    /// The track's layer shows in its group, or in its picture without one,
    /// after its mute and the solos. The groups around it have their own.
    pub shown: bool,
    /// The track's name gives its picture to the tracks that read it. Only
    /// its own mute empties it, unless it is soloed too. A solo elsewhere never
    /// does, so a soloed track keeps the pictures it reads.
    pub readable: bool,
}

/// The state of every video track of update `update_id`'s patch.
#[derive(Debug, Clone, PartialEq)]
#[napi(object)]
pub struct VideoMixState {
    pub update_id: f64,
    /// In source order: the lowest layer first.
    pub strips: Vec<VideoStripState>,
    /// The opacity of the finished screen, or `None` when a signal sets it.
    pub main_opacity: Option<f64>,
}

impl VideoMixState {
    pub(crate) fn new(update_id: u64, mixer: &VideoMixerSpec) -> Self {
        Self {
            update_id: update_id as f64,
            strips: strip_states(&mixer.strips),
            main_opacity: mixer.main_opacity,
        }
    }
}

/// What a mute or solo click leaves playing.
#[derive(Debug, Clone, PartialEq)]
#[napi(object)]
pub struct MixerClick {
    /// Whether each strip of the playing patch is heard or shown, by key.
    pub gates: HashMap<String, bool>,
    /// The pictures of each patch the click reached that has video tracks:
    /// the playing one, then the one waiting for its bar or beat.
    pub video: Vec<VideoMixState>,
}

/// Strips among which a solo closes the others.
#[derive(PartialEq, Eq, Hash)]
enum Pool<'a> {
    /// Every strip that shows in this numbered picture, at any depth.
    Picture(u32),
    /// Every strip inside this group, at any depth.
    Group(&'a str),
}

/// The state of each of `strips`. Once any strip in a group, or in a picture,
/// is soloed, a strip straight in it shows only if it is soloed itself, or is
/// unmuted and either carries a soloed strip or plays into a soloed group. A
/// solo wins over the strip's own mute.
pub(crate) fn strip_states(strips: &[VideoStripSpec]) -> Vec<VideoStripState> {
    let parents = strips
        .iter()
        .map(|strip| (strip.key.as_str(), strip.group.as_deref()))
        .collect();
    let mut soloed = HashSet::new();
    let mut soloed_in = HashSet::new();
    for strip in strips.iter().filter(|strip| strip.solo) {
        soloed.insert(strip.key.as_str());
        soloed_in.insert(Pool::Picture(strip.picture));
        soloed_in.extend(
            groups_around(&parents, &strip.key)
                .into_iter()
                .map(Pool::Group),
        );
    }
    strips
        .iter()
        .map(|strip| {
            let container = strip
                .group
                .as_deref()
                .map_or(Pool::Picture(strip.picture), Pool::Group);
            let opened = !soloed_in.contains(&container)
                || soloed_in.contains(&Pool::Group(&strip.key))
                || groups_around(&parents, &strip.key)
                    .iter()
                    .any(|group| soloed.contains(group));
            VideoStripState {
                key: strip.key.clone(),
                blend: strip.blend,
                levels: strip.levels.clone(),
                shown: strip.solo || (!strip.mute && opened),
                readable: !strip.mute || strip.solo,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use modular_core::types::{MixerStripSpec, PatchMixerSpec, StripKind};

    use super::*;
    use crate::mixer_gates::open_strips;

    /// A video track `key` in `picture`, muted or soloed as `flags` lists.
    fn strip(key: &str, picture: u32, flags: &str) -> VideoStripSpec {
        VideoStripSpec {
            key: key.to_string(),
            picture,
            group: None,
            is_group: false,
            mute: flags.contains("mute"),
            solo: flags.contains("solo"),
            blend: VideoBlend::Normal,
            levels: VideoLevels::default(),
        }
    }

    /// A video track `key` in the group `group`, all of which shows on the screen.
    fn member(key: &str, group: &str, flags: &str) -> VideoStripSpec {
        VideoStripSpec {
            group: Some(group.to_string()),
            ..strip(key, 0, flags)
        }
    }

    /// The keys of `strips` that show, and those whose name gives a picture.
    fn shown_and_readable(strips: &[VideoStripSpec]) -> (Vec<String>, Vec<String>) {
        let states = strip_states(strips);
        let keys = |keep: fn(&VideoStripState) -> bool| {
            states
                .iter()
                .filter(|state| keep(state))
                .map(|state| state.key.clone())
                .collect()
        };
        (keys(|state| state.shown), keys(|state| state.readable))
    }

    #[test]
    fn a_state_mixes_as_its_strip_does_and_leaves_unset_what_a_signal_sets() {
        let levels = VideoLevels {
            opacity: Some(0.5),
            zoom: Some(9.0),
            ..Default::default()
        };
        let states = strip_states(&[VideoStripSpec {
            blend: VideoBlend::SoftLight,
            levels: levels.clone(),
            ..strip("shape", 0, "mute")
        }]);
        assert_eq!(states[0].blend, VideoBlend::SoftLight);
        assert_eq!(states[0].levels, levels);
    }

    #[test]
    fn a_strip_that_names_no_group_is_in_none() {
        let read: VideoStripSpec = serde_json::from_value(serde_json::json!({
            "key": "dot", "picture": 1, "mute": false, "solo": false,
            "blend": "normal", "levels": {},
        }))
        .unwrap();
        assert_eq!(read, strip("dot", 1, ""));
    }

    #[test]
    fn with_no_solo_a_picture_shows_unless_muted() {
        let (shown, readable) =
            shown_and_readable(&[strip("back", 0, ""), strip("shape", 0, "mute")]);
        assert_eq!(shown, ["back"]);
        assert_eq!(readable, ["back"]);
    }

    #[test]
    fn a_solo_hides_the_others_but_leaves_their_names_readable() {
        let (shown, readable) = shown_and_readable(&[
            strip("back", 0, ""),
            strip("shape", 0, "solo"),
            strip("glow", 0, "mute"),
        ]);
        assert_eq!(shown, ["shape"]);
        assert_eq!(readable, ["back", "shape"]);
    }

    #[test]
    fn a_solo_wins_over_the_tracks_own_mute() {
        let (shown, readable) =
            shown_and_readable(&[strip("back", 0, ""), strip("shape", 0, "mute solo")]);
        assert_eq!(shown, ["shape"]);
        assert_eq!(readable, ["back", "shape"]);
    }

    #[test]
    fn a_solo_hides_only_tracks_of_its_own_picture() {
        let (shown, readable) = shown_and_readable(&[
            strip("back", 0, ""),
            strip("shape", 0, "mute"),
            strip("trail", 1, "solo"),
            strip("dust", 1, ""),
        ]);
        assert_eq!(shown, ["back", "trail"]);
        assert_eq!(readable, ["back", "trail", "dust"]);
    }

    #[test]
    fn a_solo_in_a_group_closes_what_is_beside_it_and_beside_its_groups() {
        let (shown, readable) = shown_and_readable(&[
            strip("back", 0, ""),
            member("ring", "inner", ""),
            member("dot", "inner", "solo"),
            member("inner", "outer", ""),
            member("glow", "outer", ""),
            strip("outer", 0, ""),
            strip("trail", 1, ""),
        ]);
        assert_eq!(shown, ["dot", "inner", "outer", "trail"]);
        assert_eq!(readable.len(), 7);
    }

    #[test]
    fn a_solo_beside_a_group_closes_the_group_and_not_its_names() {
        let (shown, readable) = shown_and_readable(&[
            member("dot", "shapes", ""),
            strip("shapes", 0, ""),
            strip("echo", 0, "solo"),
        ]);
        assert_eq!(shown, ["dot", "echo"]);
        assert_eq!(readable, ["dot", "shapes", "echo"]);
    }

    /// Every nesting of four strips, with every mute and solo.
    #[test]
    fn a_picture_is_seen_when_a_sound_in_the_same_groups_is_heard() {
        const KEYS: [&str; 4] = ["a", "b", "c", "d"];
        let sound = |key: &str| format!("sound {key}");
        // A strip plays into one of those after it, or into none.
        for nesting in 0..24 {
            let groups = [nesting % 4, nesting / 4 % 3, nesting / 12, 0];
            let group = |k: usize| (groups[k] > 0).then(|| KEYS[k + groups[k]].to_string());
            for flags in 0..256 {
                let (mute, solo) = (
                    |k: usize| flags >> (2 * k) & 1 == 1,
                    |k: usize| flags >> (2 * k + 1) & 1 == 1,
                );
                let sounds = (0..4).map(|k| MixerStripSpec {
                    key: sound(KEYS[k]),
                    kind: StripKind::Track,
                    group: group(k).map(|group| sound(&group)),
                    mute: mute(k),
                    solo: solo(k),
                    mute_module_id: String::new(),
                });
                let pictures = (0..4).map(|k| VideoStripSpec {
                    group: group(k),
                    mute: mute(k),
                    solo: solo(k),
                    ..strip(KEYS[k], 0, "")
                });
                let open = open_strips(&PatchMixerSpec {
                    strips: sounds.collect(),
                    video: Some(VideoMixerSpec {
                        strips: pictures.collect(),
                        main_opacity: None,
                    }),
                });
                let comes_through = |start: usize, name: fn(&str) -> String| {
                    std::iter::successors(Some(start), |&k| (groups[k] > 0).then(|| k + groups[k]))
                        .all(|k| open[&name(KEYS[k])])
                };
                for (k, key) in KEYS.iter().enumerate() {
                    assert_eq!(
                        comes_through(k, str::to_string),
                        comes_through(k, sound),
                        "{key} with groups {groups:?} and flags {flags:08b}",
                    );
                }
            }
        }
    }
}
