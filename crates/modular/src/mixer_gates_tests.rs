use super::*;
use serde_json::json;

fn strip(
    key: &str,
    kind: StripKind,
    mute: bool,
    solo: bool,
    group: Option<&str>,
) -> MixerStripSpec {
    MixerStripSpec {
        key: key.to_string(),
        kind,
        base_channel: 0,
        channels: 2,
        group: group.map(ToString::to_string),
        mute,
        solo,
        tap_module_id: format!("__vuTap_{key}"),
        gate_module_id: Some(format!("__vuGate_{key}")),
        mute_module_id: Some(format!("__vuMute_{key}")),
        gain_module_id: None,
        pan_module_id: None,
        sends: vec![],
    }
}

/// A track `key`: muted for `"mute"`, soloed for `"solo"`, playing into `group`.
fn track(key: &str, state: Option<&str>, group: Option<&str>) -> MixerStripSpec {
    strip(
        key,
        StripKind::Track,
        state == Some("mute"),
        state == Some("solo"),
        group,
    )
}

fn bus(key: &str, mute: bool) -> MixerStripSpec {
    strip(key, StripKind::Bus, mute, false, None)
}

/// The keys of the strips that are heard, in `strips` order.
fn open(strips: &[MixerStripSpec]) -> Vec<&str> {
    let gates = effective_strip_gates(strips);
    strips
        .iter()
        .filter(|s| gates[&s.key])
        .map(|s| s.key.as_str())
        .collect()
}

fn mixer(strips: Vec<MixerStripSpec>) -> PatchMixerSpec {
    PatchMixerSpec {
        strips,
        main_gain_module_id: None,
        output_module_id: "ROOT_OUTPUT".to_string(),
    }
}

#[test]
fn with_no_solo_a_track_plays_unless_muted() {
    assert_eq!(
        open(&[track("a", None, None), track("b", Some("mute"), None)]),
        ["a"]
    );
}

#[test]
fn a_soloed_track_in_nested_groups_opens_every_group_around_it() {
    assert_eq!(
        open(&[
            track("kick", Some("solo"), Some("drums")),
            track("snare", None, Some("drums")),
            track("drums", None, Some("rhythm")),
            track("bass", None, Some("rhythm")),
            track("rhythm", None, None),
            track("lead", None, None),
        ]),
        ["kick", "drums", "rhythm"]
    );
}

#[test]
fn a_soloed_outer_group_plays_everything_inside_it() {
    assert_eq!(
        open(&[
            track("kick", None, Some("drums")),
            track("drums", None, Some("rhythm")),
            track("rhythm", Some("solo"), None),
            track("lead", None, None),
        ]),
        ["kick", "drums", "rhythm"]
    );
}

#[test]
fn a_muted_member_of_a_soloed_group_stays_muted() {
    assert_eq!(
        open(&[
            track("kick", Some("mute"), Some("drums")),
            track("snare", None, Some("drums")),
            track("drums", Some("solo"), None),
        ]),
        ["snare", "drums"]
    );
}

#[test]
fn a_group_both_muted_and_soloed_plays_with_its_members() {
    assert_eq!(
        open(&[
            track("kick", None, Some("drums")),
            strip("drums", StripKind::Group, true, true, None),
            track("bass", None, None),
        ]),
        ["kick", "drums"]
    );
}

#[test]
fn a_solo_outside_a_group_closes_the_group_and_its_members() {
    assert_eq!(
        open(&[
            track("kick", None, Some("drums")),
            track("drums", None, None),
            track("bass", Some("solo"), None),
        ]),
        ["bass"]
    );
}

#[test]
fn a_group_that_plays_into_itself_does_not_hang() {
    assert_eq!(
        open(&[
            track("a", Some("solo"), Some("b")),
            track("b", None, Some("a"))
        ]),
        ["a", "b"]
    );
}

#[test]
fn a_bus_plays_through_other_tracks_solos_unless_muted() {
    assert_eq!(
        open(&[
            track("lead", Some("solo"), None),
            track("bass", None, None),
            bus("verb", false),
        ]),
        ["lead", "verb"]
    );
    assert_eq!(
        open(&[track("lead", Some("solo"), None), bus("verb", true)]),
        ["lead"]
    );
}

#[test]
fn a_solo_in_a_group_closes_its_siblings_and_other_tracks() {
    assert_eq!(
        open(&[
            strip("drums", StripKind::Group, false, false, None),
            track("kick", Some("solo"), Some("drums")),
            track("hat", None, Some("drums")),
            track("bass", None, None),
            bus("verb", false),
            bus("delay", true),
        ]),
        ["drums", "kick", "verb"]
    );
}

#[test]
fn each_mute_module_holds_its_strips_gate() {
    let values = mute_values(&mixer(vec![
        track("bass", None, None),
        track("lead", Some("solo"), None),
    ]));
    assert_eq!(values["__vuMute_bass"], 0.0);
    assert_eq!(values["__vuMute_lead"], 5.0);
}

#[test]
fn setting_mute_values_writes_only_the_named_modules() {
    let mut modules = vec![
        ModuleSpec {
            id: "__vuMute_bass".to_string(),
            module_type: "$signal".to_string(),
            id_is_explicit: None,
            skip_state_transfer: Some(true),
            params: json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
        },
        ModuleSpec {
            id: "bass/saw".to_string(),
            module_type: "$saw".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({ "freq": 0.0 }),
        },
    ];
    let values = HashMap::from([("__vuMute_bass".to_string(), 0.0)]);
    set_mute_values(&values, &mut modules);
    assert_eq!(
        modules[0].params,
        json!({ "value": 0.0, "min": 0.0, "max": 5.0 })
    );
    assert_eq!(modules[1].params, json!({ "freq": 0.0 }));
}

#[test]
fn a_bus_cannot_be_soloed_and_an_unknown_strip_is_refused() {
    let mut m = mixer(vec![track("lead", None, None), bus("verb", false)]);
    assert!(set_strip_flags(&mut m, "verb", None, Some(true)).is_err());
    assert!(set_strip_flags(&mut m, "missing", Some(true), None).is_err());
    set_strip_flags(&mut m, "verb", Some(true), None).unwrap();
    set_strip_flags(&mut m, "lead", None, Some(true)).unwrap();
    assert!(m.strips[1].mute);
    assert!(m.strips[0].solo);
    assert!(!m.strips[0].mute, "a flag left out keeps its value");
}

#[test]
fn a_patch_takes_only_the_clicks_made_after_its_stamp() {
    let mut edits = MixerFlagEdits::default();
    edits.record(1, "bass", Some(true), None);
    edits.record(3, "lead", None, Some(true));
    edits.record(4, "bass", Some(false), None);
    edits.record(5, "gone", Some(true), None);

    let mut m = mixer(vec![track("bass", None, None), track("lead", None, None)]);
    edits.apply_newer(&mut m, 2);
    assert!(!m.strips[0].mute, "the later unmute wins");
    assert!(m.strips[1].solo);

    edits.forget_through(3);
    let mut fresh = mixer(vec![track("bass", None, None), track("lead", None, None)]);
    edits.apply_newer(&mut fresh, 0);
    assert!(!fresh.strips[1].solo, "a forgotten click is not applied");
}
