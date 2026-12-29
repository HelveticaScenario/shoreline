use super::signal_refs::schema_refers_to_module_reference;
use super::*;
use modular_core::types::ModuleSpec;
use schemars::Schema;
use serde_json::json;

fn schemas() -> Vec<ModuleSchema> {
    modular_core::dsp::schema()
}

#[test]
fn test_valid_patch() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "sine-1".to_string(),
            module_type: "$sine".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({
                "freq": 4.0
            }),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    assert!(validate_patch(&patch, &schemas).is_ok());
}

fn patch_with_vu_meter(spec: modular_core::types::VuMeterSpec) -> PatchGraph {
    PatchGraph {
        modules: vec![
            ModuleSpec {
                id: "tap-1".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: Some(true),
                skip_state_transfer: None,
                params: json!({ "freq": 4.0 }),
            },
            ModuleSpec {
                id: "mute-1".to_string(),
                module_type: "$signal".to_string(),
                id_is_explicit: Some(true),
                skip_state_transfer: None,
                params: json!({ "value": 5.0 }),
            },
            ModuleSpec {
                id: "not-signal".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: Some(true),
                skip_state_transfer: None,
                params: json!({ "freq": 4.0 }),
            },
        ],
        module_id_remaps: None,
        scopes: vec![],
        vu_meters: vec![spec],
        ..Default::default()
    }
}

fn vu_spec() -> modular_core::types::VuMeterSpec {
    modular_core::types::VuMeterSpec {
        key: "lead".to_string(),
        module_id: "tap-1".to_string(),
        port_name: "output".to_string(),
        channels: 2,
        mute_module_id: Some("mute-1".to_string()),
        control_sources: None,
    }
}

#[test]
fn test_vu_meter_without_mute_gate_is_valid() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.mute_module_id = None;
    assert!(validate_patch(&patch_with_vu_meter(spec), &schemas).is_ok());
}

#[test]
fn test_vu_meter_valid() {
    let schemas = schemas();
    let patch = patch_with_vu_meter(vu_spec());
    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn test_vu_meter_missing_tap_module() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.module_id = "ghost".to_string();
    let errors = validate_patch(&patch_with_vu_meter(spec), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "vuMeters" && e.message.contains("missing module")),
        "expected a missing-module vuMeters error, got {errors:?}"
    );
}

#[test]
fn test_vu_meter_missing_port() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.port_name = "nope".to_string();
    let errors = validate_patch(&patch_with_vu_meter(spec), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "vuMeters" && e.message.contains("missing output port")),
        "expected a missing-output-port vuMeters error, got {errors:?}"
    );
}

#[test]
fn test_vu_meter_missing_mute_module() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.mute_module_id = Some("ghost".to_string());
    let errors = validate_patch(&patch_with_vu_meter(spec), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "vuMeters" && e.message.contains("missing mute module")),
        "expected a missing-mute-module vuMeters error, got {errors:?}"
    );
}

#[test]
fn test_vu_meter_mute_module_not_signal() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.mute_module_id = Some("not-signal".to_string());
    let errors = validate_patch(&patch_with_vu_meter(spec), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "vuMeters" && e.message.contains("must be a $signal")),
        "expected a mute-module-type vuMeters error, got {errors:?}"
    );
}

#[test]
fn test_vu_meter_bad_channel_count() {
    let schemas = schemas();
    let mut spec = vu_spec();
    spec.channels = 3;
    let errors = validate_patch(&patch_with_vu_meter(spec), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "vuMeters" && e.message.contains("channels must be 1 or 2")),
        "expected a channel-count vuMeters error, got {errors:?}"
    );
}

#[test]
fn test_unknown_module_type() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "foo-1".to_string(),
            module_type: "unknown-module".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({}),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let result = validate_patch(&patch, &schemas);
    assert!(result.is_err());
    let errors = result.unwrap_err();
    assert_eq!(errors.len(), 1);
    assert!(errors[0].message.contains("Unknown module type"));
    assert_eq!(errors[0].module_id.as_deref(), Some("foo-1"));
}

#[test]
fn test_unknown_param_via_deserr() {
    // deserr rejects unknown params via deny_unknown_fields.
    // Use $noise because all its params are optional — we only want
    // the "unknown parameter" error, not an extra "missing required param" error.
    let params = json!({
        "unknown_param": {"type": "volts", "value": 1.0}
    });
    let result = crate::params_cache::deserialize_params("$noise", params, false);
    assert!(result.is_err());
    let errors = result.err().unwrap().into_errors();
    assert_eq!(errors.len(), 1);
    assert!(errors[0].message.contains("unknown parameter"));
}

#[test]
fn test_cable_to_nonexistent_module() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "root".to_string(),
            module_type: "$signal".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({
                "value": {"type": "cable", "module": "nonexistent", "port": "output"}
            }),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let result = validate_patch(&patch, &schemas);
    assert!(result.is_err());
    let errors = result.unwrap_err();
    assert_eq!(errors.len(), 1);
    assert!(errors[0].message.contains("not found for cable source"));
    assert_eq!(errors[0].module_id.as_deref(), Some("root"));
}

#[test]
fn test_schema_refers_to_module_reference_descends_prefix_items() {
    let schema: Schema = json!({
        "type": "array",
        "prefixItems": [
            { "type": "array", "items": { "type": "number" } },
            { "$ref": "#/$defs/LaneSum" }
        ]
    })
    .try_into()
    .unwrap();
    assert!(schema_refers_to_module_reference(&schema));
}

#[test]
fn test_cable_in_slice_tuple_to_nonexistent_module() {
    // The sampler's slice param nests a signal inside a tuple
    // (prefixItems) inside an anyOf — a dangling cable there must still be
    // reference-checked.
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "s1".to_string(),
            module_type: "$sampler".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({
                "wav": { "type": "wav_ref", "path": "test", "channels": 1 },
                "gate": 0.0,
                "slice": [[0.0, 0.5], {"type": "cable", "module": "nonexistent", "port": "output"}]
            }),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let result = validate_patch(&patch, &schemas);
    assert!(
        result.is_err(),
        "dangling cable in slice tuple must be caught"
    );
    let errors = result.unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.message.contains("not found for cable source")),
        "expected a cable-source error, got {errors:?}"
    );
}

#[test]
fn test_cable_to_invalid_port() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![
            ModuleSpec {
                id: "sine-1".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "freq": 4.0
                }),
            },
            ModuleSpec {
                id: "root".to_string(),
                module_type: "$signal".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "value": {"type": "cable", "module": "sine-1", "port": "invalid_port"}
                }),
            },
        ],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let result = validate_patch(&patch, &schemas);
    assert!(result.is_err());
    let errors = result.unwrap_err();
    assert_eq!(errors.len(), 1);
    assert!(
        errors[0]
            .message
            .contains("Output port 'invalid_port' not found")
    );
}

#[test]
fn test_nested_signal_cable_to_nonexistent_module() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "nested-1".to_string(),
            module_type: "$mix".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!({
                "inputs": [
                  {"type": "cable", "module": "nonexistent", "port": "output"}
                ]
            }),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let result = validate_patch(&patch, &schemas);
    assert!(result.is_err());
    let errors = result.unwrap_err();
    assert!(errors.iter().any(|e| {
        // Auto-generated IDs format the location as "moduleName(...)"
        e.location.as_deref() == Some("$mix(...)")
            && e.field == "params.inputs"
            && e.message.contains("not found for cable source")
    }));
}

#[test]
fn test_nested_signal_valid_cable_connection() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![
            ModuleSpec {
                id: "sine-1".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "freq": 4.0
                }),
            },
            ModuleSpec {
                id: "nested-1".to_string(),
                module_type: "$mix".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "inputs": [
                      {"type": "cable", "module": "sine-1", "port": "output"}
                    ]
                }),
            },
        ],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn test_valid_cable_connection() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![
            ModuleSpec {
                id: "sine-1".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "freq": 4.0
                }),
            },
            ModuleSpec {
                id: "signal-1".to_string(),
                module_type: "$signal".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "value": {"type": "cable", "module": "sine-1", "port": "output"}
                }),
            },
        ],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn test_multiple_unknown_params_via_deserr() {
    // deserr accumulates every unknown-param error via ControlFlow::Continue,
    // so all of them are reported in one pass.
    // Use $noise because all its params are optional — we only want
    // "unknown parameter" errors, not extra "missing required param" errors.
    let params = json!({
        "unknown1": 1.0,
        "unknown2": 2.0
    });
    let result = crate::params_cache::deserialize_params("$noise", params, false);
    assert!(result.is_err());
    let errors = result.err().unwrap().into_errors();
    assert_eq!(errors.len(), 2);
}

#[test]
fn test_truncate_json_multibyte_content() {
    // Byte 97 of the serialized value falls inside a multibyte codepoint;
    // truncation must land on a char boundary.
    let value = json!(format!("a{}", "あ".repeat(40)));
    let truncated = truncate_json(&value);
    assert!(truncated.ends_with("..."));
    assert!(truncated.len() <= 100);
}

#[test]
fn test_non_object_multibyte_params_reported_not_panicking() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "sine-1".to_string(),
            module_type: "$sine".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: json!(format!("a{}", "あ".repeat(40))),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let errors = validate_patch(&patch, &schemas).unwrap_err();
    assert!(errors.iter().any(|e| {
        e.message.contains("must be a JSON object")
            && e.actual_value
                .as_deref()
                .is_some_and(|v| v.ends_with("..."))
    }));
}

#[test]
fn test_duplicate_module_ids_rejected() {
    let schemas = schemas();
    let module = ModuleSpec {
        id: "dup".to_string(),
        module_type: "$sine".to_string(),
        id_is_explicit: Some(true),
        skip_state_transfer: None,
        params: json!({ "freq": 4.0 }),
    };
    let patch = PatchGraph {
        modules: vec![module.clone(), module],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let errors = validate_patch(&patch, &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "id" && e.message.contains("Duplicate module id 'dup'")),
        "expected a duplicate-id error, got {errors:?}"
    );
}

#[test]
fn test_hidden_audio_in_id_rejected() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "HIDDEN_AUDIO_IN".to_string(),
            module_type: "$sine".to_string(),
            id_is_explicit: Some(true),
            skip_state_transfer: None,
            params: json!({ "freq": 4.0 }),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let errors = validate_patch(&patch, &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "id" && e.message.contains("reserved for the engine")),
        "expected a reserved-id error, got {errors:?}"
    );
}

#[test]
fn test_root_clock_id_requires_clock_type() {
    let schemas = schemas();
    let mk_patch = |module_type: &str| PatchGraph {
        modules: vec![ModuleSpec {
            id: "ROOT_CLOCK".to_string(),
            module_type: module_type.to_string(),
            id_is_explicit: Some(true),
            skip_state_transfer: None,
            params: json!({}),
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    let errors = validate_patch(&mk_patch("$noise"), &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "id" && e.message.contains("reserved for a _clock module")),
        "expected a reserved-id error, got {errors:?}"
    );

    assert!(validate_patch(&mk_patch("_clock"), &schemas).is_ok());
}

fn patch_with_buffer_ref(target_module: &str, port: &str) -> PatchGraph {
    PatchGraph {
        modules: vec![
            ModuleSpec {
                id: "osc1".to_string(),
                module_type: "$sine".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({ "freq": 4.0 }),
            },
            ModuleSpec {
                id: "buf1".to_string(),
                module_type: "$buffer".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({ "input": 0.0 }),
            },
            ModuleSpec {
                id: "read1".to_string(),
                module_type: "$delayRead".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({
                    "buffer": {
                        "type": "buffer_ref",
                        "module": target_module,
                        "port": port,
                        "lanes": 1
                    },
                    "time": 0.1
                }),
            },
        ],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    }
}

#[test]
fn test_buffer_ref_to_buffer_port_is_valid() {
    let schemas = schemas();
    let patch = patch_with_buffer_ref("buf1", "buffer");
    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn test_buffer_ref_to_non_buffer_port_rejected() {
    let schemas = schemas();
    let patch = patch_with_buffer_ref("osc1", "output");
    let errors = validate_patch(&patch, &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.field == "params.buffer" && e.message.contains("not a buffer output")),
        "expected a non-buffer-output error, got {errors:?}"
    );
}

#[test]
fn test_buffer_ref_to_missing_module_rejected() {
    let schemas = schemas();
    let patch = patch_with_buffer_ref("ghost", "buffer");
    let errors = validate_patch(&patch, &schemas).unwrap_err();
    assert!(
        errors
            .iter()
            .any(|e| e.message.contains("does not exist in the patch")),
        "expected a missing-module error, got {errors:?}"
    );
}

#[test]
fn test_empty_patch_is_valid() {
    let schemas = schemas();
    let patch = PatchGraph {
        modules: Vec::new(),
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn test_null_params_is_tolerated() {
    // validate_patch treats `params: null` as "no params" — it skips
    // further param validation for that module.
    let schemas = modular_core::dsp::schema();

    let patch = PatchGraph {
        modules: vec![ModuleSpec {
            id: "noise-1".to_string(),
            module_type: "$noise".to_string(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: serde_json::Value::Null,
        }],
        module_id_remaps: None,

        scopes: vec![],
        vu_meters: vec![],
        ..Default::default()
    };

    assert!(validate_patch(&patch, &schemas).is_ok());
}

#[test]
fn mixer_strips_that_cannot_be_gated_are_refused() {
    use modular_core::types::{MixerStripSpec, PatchMixerSpec, StripKind};

    let strip = |key: &str, kind, solo, group: Option<&str>, mute_module_id: &str| MixerStripSpec {
        key: key.to_string(),
        kind,
        group: group.map(ToString::to_string),
        mute: false,
        solo,
        mute_module_id: mute_module_id.to_string(),
    };
    let module = |id: &str, module_type: &str| ModuleSpec {
        id: id.to_string(),
        module_type: module_type.to_string(),
        id_is_explicit: None,
        skip_state_transfer: None,
        params: json!({}),
    };
    let errors_of = |strips: Vec<MixerStripSpec>| -> Vec<String> {
        let patch = PatchGraph {
            modules: vec![module("mute", "$signal"), module("noise", "$noise")],
            mixer: Some(PatchMixerSpec {
                strips,
                video: None,
            }),
            ..Default::default()
        };
        validate_patch(&patch, &schemas())
            .err()
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.message)
            .collect()
    };

    let drums = strip("drums", StripKind::Group, false, None, "mute");
    let kick = strip("kick", StripKind::Track, true, Some("drums"), "mute");
    assert!(errors_of(vec![kick.clone(), drums]).is_empty());

    for (strips, expected) in [
        (vec![kick.clone()], "not a group"),
        (
            vec![strip("verb", StripKind::Bus, true, None, "mute")],
            "cannot be soloed",
        ),
        (
            vec![strip("a", StripKind::Track, false, None, "gone")],
            "missing mute module 'gone'",
        ),
        (
            vec![strip("a", StripKind::Track, false, None, "noise")],
            "must be a $signal",
        ),
        (
            vec![strip("a", StripKind::Track, false, None, "mute"); 2],
            "Duplicate",
        ),
    ] {
        let errors = errors_of(strips);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(errors[0].contains(expected), "{errors:?}");
    }
}

#[test]
fn a_patch_can_mix_up_to_64_pictures_with_finite_levels_numbers_to_15_groups_and_own_keys() {
    use modular_core::types::{
        MixerStripSpec, PatchMixerSpec, StripKind, VideoBlend, VideoLevels, VideoMixerSpec,
        VideoStripSpec,
    };

    let picture = |key: &str| VideoStripSpec {
        key: key.to_string(),
        picture: 0,
        group: None,
        is_group: false,
        mute: false,
        solo: true,
        blend: VideoBlend::Multiply,
        levels: VideoLevels {
            opacity: Some(3.0),
            ..Default::default()
        },
    };
    let moved = |zoom: f64| VideoStripSpec {
        levels: VideoLevels {
            zoom: Some(zoom),
            ..Default::default()
        },
        ..picture("back")
    };
    let sound = |key: &str, group: Option<&str>| MixerStripSpec {
        key: key.to_string(),
        kind: StripKind::Track,
        group: group.map(ToString::to_string),
        mute: false,
        solo: false,
        mute_module_id: "mute".to_string(),
    };
    let many = |count: usize| (0..count).map(|n| picture(&format!("v{n}"))).collect();
    let numbered = |picture_number: u32| VideoStripSpec {
        picture: picture_number,
        ..picture("trail")
    };
    let member = |group: &str| VideoStripSpec {
        group: Some(group.to_string()),
        ..picture("dot")
    };
    let group = VideoStripSpec {
        is_group: true,
        ..picture("shapes")
    };
    let mixer_errors = |strips: Vec<MixerStripSpec>,
                        pictures: Vec<VideoStripSpec>,
                        main_opacity: Option<f64>|
     -> Vec<String> {
        let patch = PatchGraph {
            modules: vec![ModuleSpec {
                id: "mute".to_string(),
                module_type: "$signal".to_string(),
                id_is_explicit: None,
                skip_state_transfer: None,
                params: json!({}),
            }],
            mixer: Some(PatchMixerSpec {
                strips,
                video: Some(VideoMixerSpec {
                    strips: pictures,
                    main_opacity,
                }),
            }),
            ..Default::default()
        };
        validate_patch(&patch, &schemas())
            .err()
            .unwrap_or_default()
            .into_iter()
            .map(|e| e.message)
            .collect()
    };

    let errors_of =
        |strips: Vec<MixerStripSpec>, pictures| mixer_errors(strips, pictures, Some(1.0));

    assert!(errors_of(vec![], vec![picture("back"), picture("shape")]).is_empty());
    assert!(errors_of(vec![], vec![picture("back"), numbered(15)]).is_empty());
    assert!(errors_of(vec![sound("bass", None)], many(64)).is_empty());
    assert!(errors_of(vec![], vec![member("shapes"), group]).is_empty());
    assert!(mixer_errors(vec![], vec![picture("back")], None).is_empty());
    assert_eq!(
        mixer_errors(vec![], vec![picture("back")], Some(f64::NAN)),
        ["The main opacity of the video is NaN, which is not a finite number"]
    );

    for (strips, pictures, expected) in [
        (vec![], vec![picture("back"); 2], "Duplicate"),
        (
            vec![sound("back", None)],
            vec![picture("back")],
            "Duplicate",
        ),
        (
            vec![sound("bass", Some("back"))],
            vec![picture("back")],
            "not a group",
        ),
        (
            vec![],
            vec![member("back"), picture("back")],
            "Video track 'dot' plays into 'back', which is not a group",
        ),
        (vec![], vec![member("shapes")], "which is not a group"),
        (vec![], many(65), "at most 64 video tracks"),
        (
            vec![],
            vec![numbered(16)],
            "'trail' plays into picture 16, but pictures are numbered 0 to 15",
        ),
        (
            vec![],
            vec![moved(f64::NAN)],
            "'back' has zoom NaN, which is not a finite number",
        ),
        (vec![], vec![moved(f64::INFINITY)], "zoom inf"),
    ] {
        let errors = errors_of(strips, pictures);
        assert_eq!(errors.len(), 1, "{errors:?}");
        assert!(errors[0].contains(expected), "{errors:?}");
    }
}
