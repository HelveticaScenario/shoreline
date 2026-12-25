//! What `$midiCV` plays, built and edited as a patch update does it.

use super::peer_tests::{KEYS, play};
use super::{MidiInputManager, TimestampedMessage};
use crate::audio::tests::test_module;
use modular_core::patch::Patch;
use modular_core::types::{ProcessingMode, SameIds};
use serde_json::{Value, json};

const NOTE_ON: &[u8] = &[0x90, 60, 100];
const NOTE_OFF: &[u8] = &[0x80, 60, 0];
const PEDAL_DOWN: &[u8] = &[0xB0, 64, 127];
const PEDAL_UP: &[u8] = &[0xB0, 64, 0];

/// A patch of one `$midiCV`, taking over from another if there is one.
fn keys(params: Value, previous: Option<&Patch>) -> Patch {
    let mut patch = Patch::new();
    let module = test_module("keys", "$midiCV", params, ProcessingMode::Block);
    modular_core::insert_modules(&mut patch, [module], 48_000.0, 1).unwrap();
    patch.connect_all();
    let module = &patch.sampleables["keys"];
    if let Some(previous) = previous {
        module.transfer_state_from(previous.sampleables["keys"].as_ref(), &SameIds);
    }
    module.on_patch_update();
    patch
}

/// Hand everything that waits to `patches`, in the order it was played.
fn deliver(manager: &MidiInputManager, patches: &[&Patch]) {
    let mut messages: Vec<TimestampedMessage> = Vec::new();
    manager.take_messages_into(&mut messages);
    messages.sort_by_key(|queued| (queued.timestamp_us, queued.seq));
    for queued in &messages {
        for patch in patches {
            let module = &patch.sampleables["keys"];
            module.handle_message(&queued.message).unwrap();
        }
    }
}

fn read(patch: &Patch, port: &str, lane: usize) -> f32 {
    let module = &patch.sampleables["keys"];
    module.start_block();
    module.ensure_processed();
    module.get_value_at(port, lane, 0)
}

/// Whether the first lane sounds.
fn sounds(patch: &Patch) -> bool {
    read(patch, "gate", 0) > 0.0
}

#[test]
fn an_edit_fits_the_notes_held_to_the_new_params() {
    let manager = MidiInputManager::new();
    let strike = |notes: &[u8]| {
        for note in notes {
            play(&manager, "a", KEYS, &[&[0x90, *note, 100]]);
        }
    };
    let wide = keys(json!({ "lanes": 4 }), None);
    strike(&[60, 64, 67]);
    deliver(&manager, &[&wide]);
    let narrow = keys(json!({ "lanes": 2 }), Some(&wide));
    strike(&[70, 72, 74, 76, 78, 80]);
    deliver(&manager, &[&narrow]);
    let gates = |patch| [0, 1].map(|lane| read(patch, "gate", lane) > 0.0);
    assert_eq!(gates(&narrow), [true, true]);
    let elsewhere = keys(json!({ "lanes": 2, "device": "Keystep" }), Some(&narrow));
    assert_eq!(gates(&elsewhere), [false, false]);
}

#[test]
fn a_channel_shapes_only_its_own_voice_in_mpe() {
    let manager = MidiInputManager::new();
    for (mode, second) in [("rotate", true), ("mpe", false)] {
        let patch = keys(json!({ "lanes": 2, "polyMode": mode }), None);
        // Channel 2, whose voice is the first in MPE.
        let moves: [&[u8]; 3] = [&[0xB1, 1, 90], &[0xE1, 0, 0x50], &[0xD1, 90]];
        play(&manager, "a", KEYS, &moves);
        deliver(&manager, &[&patch]);
        for port in ["modWheel", "pitchWheel", "aftertouch"] {
            let moved = [0, 1].map(|lane| read(&patch, port, lane) > 0.0);
            assert_eq!(moved, [true, second], "{mode} {port}");
        }
        let [first, other] = [0, 1].map(|lane| read(&patch, "pitch", lane));
        assert_eq!(first == other, second, "{mode}");
    }
}

#[test]
fn the_pressure_on_a_key_shapes_only_its_own_voice() {
    let manager = MidiInputManager::new();
    let patch = keys(json!({ "lanes": 2 }), None);
    let press = [NOTE_ON, &[0x90, 64, 100], &[0xA0, 64, 90]];
    play(&manager, "a", KEYS, &press);
    deliver(&manager, &[&patch]);
    let pressed = [0, 1].map(|lane| read(&patch, "aftertouch", lane) > 0.0);
    assert_eq!(pressed, [false, true]);
}

#[test]
fn a_late_note_off_leaves_someone_elses_note_playing() {
    let manager = MidiInputManager::new();
    let before = keys(json!({}), None);
    play(&manager, "a", KEYS, &[NOTE_ON]);
    deliver(&manager, &[&before]);
    // Neither an edited module nor one that is new knows of the first note.
    let elsewhere = keys(json!({ "device": "Keystep" }), Some(&before));
    let edited = keys(json!({}), Some(&elsewhere));
    let new = keys(json!({}), None);
    play(&manager, "b", KEYS, &[NOTE_ON]);
    play(&manager, "a", KEYS, &[NOTE_OFF]);
    deliver(&manager, &[&edited, &new]);
    assert!(sounds(&edited) && sounds(&new));
    play(&manager, "b", KEYS, &[NOTE_OFF]);
    deliver(&manager, &[&edited, &new]);
    assert!(!sounds(&edited) && !sounds(&new));
}

#[test]
fn a_module_that_starts_between_two_strikes_of_a_key_plays_the_second() {
    let manager = MidiInputManager::new();
    let old = keys(json!({}), None);
    play(&manager, "a", KEYS, &[NOTE_ON]);
    deliver(&manager, &[&old]);
    let new = keys(json!({}), None);
    play(&manager, "a", KEYS, &[NOTE_ON]);
    deliver(&manager, &[&old, &new]);
    assert!(sounds(&old) && sounds(&new));
    play(&manager, "a", KEYS, &[NOTE_OFF]);
    deliver(&manager, &[&old, &new]);
    assert!(!sounds(&old) && !sounds(&new));
}

#[test]
fn a_shared_wheel_rests_when_the_last_to_move_it_leaves() {
    for last in ["a", "b"] {
        let manager = MidiInputManager::new();
        let patch = keys(json!({}), None);
        let first = if last == "a" { "b" } else { "a" };
        play(&manager, first, KEYS, &[&[0xB0, 1, 10], &[0xE0, 0, 0x50]]);
        play(&manager, last, KEYS, &[&[0xB0, 1, 127], &[0xE0, 0, 0x7F]]);
        manager.release_peer(Some("a"));
        deliver(&manager, &[&patch]);
        let still_set = last == "b";
        assert_eq!(read(&patch, "modWheel", 0) > 0.0, still_set, "{last} last");
        assert_eq!(
            read(&patch, "pitchWheel", 0) > 0.0,
            still_set,
            "{last} last"
        );
        manager.release_peer(Some("b"));
        deliver(&manager, &[&patch]);
        assert_eq!(read(&patch, "modWheel", 0), 0.0);
        assert_eq!(read(&patch, "pitchWheel", 0), 0.0);
    }
}

#[test]
fn a_shared_pedal_sustains_until_the_last_foot_lifts() {
    for leaves in [false, true] {
        let manager = MidiInputManager::new();
        let patch = keys(json!({}), None);
        let lift = |person| {
            if leaves {
                manager.release_peer(Some(person));
            } else {
                play(&manager, person, KEYS, &[PEDAL_UP]);
            }
        };
        play(&manager, "a", KEYS, &[PEDAL_DOWN, NOTE_ON, NOTE_OFF]);
        play(&manager, "b", KEYS, &[PEDAL_DOWN]);
        lift("a");
        deliver(&manager, &[&patch]);
        assert!(sounds(&patch));
        lift("b");
        deliver(&manager, &[&patch]);
        assert!(!sounds(&patch));
    }
}
