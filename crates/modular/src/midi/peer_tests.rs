use super::peers::MAX_PEER_DEVICE_NAMES;
use super::{MIDI_BUFFER_SIZE, MidiInputManager, TimestampedMessage};
use modular_core::types::Message;

pub(super) const KEYS: &str = "Launchkey";

pub(super) fn play(manager: &MidiInputManager, peer: &str, device: &str, messages: &[&[u8]]) {
    manager.push_peer(peer, messages.iter().map(|data| (device, *data)));
}

/// Everything queued for the audio thread, in the order it dispatches it, as
/// `device: what happened`.
pub(super) fn drain(manager: &MidiInputManager) -> Vec<String> {
    let mut out: Vec<TimestampedMessage> = Vec::new();
    manager.take_messages_into(&mut out);
    out.sort_by_key(|tm| (tm.timestamp_us, tm.seq));
    out.iter()
        .map(|tm| {
            let (device, what) = match &tm.message {
                Message::MidiNoteOn(m) => (&m.device, format!("on {}.{}", m.channel, m.note)),
                Message::MidiNoteOff(m) => (&m.device, format!("off {}.{}", m.channel, m.note)),
                Message::MidiCC(m) => (&m.device, format!("cc {}.{}={}", m.channel, m.cc, m.value)),
                Message::MidiCC14Bit(m) => (
                    &m.device,
                    format!("cc14 {}.{}={}", m.channel, m.cc, m.value),
                ),
                Message::MidiPitchBend(m) => (&m.device, format!("bend {}={}", m.channel, m.value)),
                Message::MidiChannelPressure(m) => {
                    (&m.device, format!("press {}={}", m.channel, m.pressure))
                }
                Message::MidiPolyPressure(m) => (
                    &m.device,
                    format!("press {}.{}={}", m.channel, m.note, m.pressure),
                ),
                Message::MidiControlRelease(m) => {
                    (&m.device, format!("rest {}.{:?}", m.channel, m.control))
                }
                other => panic!("unexpected message {other:?}"),
            };
            format!("{}: {what}", device.as_ref().unwrap().as_str())
        })
        .collect()
}

#[test]
fn a_peers_messages_play_in_order_under_their_device_name() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100], &[0x80, 60, 0]]);
    play(&manager, "a", "Keystep", &[&[0x91, 60, 100]]);
    assert_eq!(
        drain(&manager),
        [
            "Launchkey: on 0.60",
            "Launchkey: off 0.60",
            "Keystep: on 1.60"
        ]
    );
}

#[test]
fn malformed_messages_from_a_peer_are_skipped() {
    let manager = MidiInputManager::new();
    let bad: [&[u8]; 6] = [
        &[60, 100],
        &[0x90, 60],
        &[0x90, 200, 100],
        &[0x90, 60, 255],
        &[0xF0, 1, 2],
        &[0xF8],
    ];
    play(&manager, "a", KEYS, &bad);
    assert!(drain(&manager).is_empty());
}

#[test]
fn a_leaving_peer_lets_go_of_notes_and_controls() {
    let manager = MidiInputManager::new();
    play(
        &manager,
        "a",
        KEYS,
        &[
            &[0x90, 60, 100],
            &[0xB0, 64, 127],
            &[0xB0, 1, 90],
            &[0xB0, 74, 90],
            &[0xE0, 0, 0x50],
            &[0xD0, 30],
        ],
    );
    drain(&manager);
    manager.release_peer(Some("a"));
    let released = drain(&manager);
    assert_eq!(released[0], "Launchkey: off 0.60");
    let mut controls = released[1..].to_vec();
    controls.sort();
    // The knob on CC 74 stays where it was left.
    assert_eq!(
        controls,
        [
            "Launchkey: rest 0.ChannelPressure",
            "Launchkey: rest 0.ControlChange(1)",
            "Launchkey: rest 0.ControlChange(64)",
            "Launchkey: rest 0.PitchBend",
        ]
    );
    manager.release_peer(Some("a"));
    assert!(drain(&manager).is_empty());
}

#[test]
fn a_peer_with_everything_at_rest_leaves_without_a_message() {
    let manager = MidiInputManager::new();
    play(
        &manager,
        "a",
        KEYS,
        &[
            &[0x90, 60, 100],
            &[0x90, 60, 0],
            &[0xE0, 0, 0x50],
            &[0xE0, 0, 0x40],
            &[0xB0, 64, 127],
            &[0xB0, 64, 0],
        ],
    );
    drain(&manager);
    manager.release_peer(None);
    assert!(drain(&manager).is_empty());
}

#[test]
fn ending_the_session_releases_every_peer_but_not_this_computer() {
    let manager = MidiInputManager::new();
    manager.push_keyboard(&[0x90, 48, 100]);
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    play(&manager, "b", "Keystep", &[&[0x90, 62, 100]]);
    drain(&manager);
    manager.release_peer(None);
    let mut released = drain(&manager);
    released.sort();
    assert_eq!(released, ["Keystep: off 0.62", "Launchkey: off 0.60"]);
}

#[test]
fn each_person_ends_their_own_note_on_a_shared_device_name() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    play(&manager, "b", KEYS, &[&[0x90, 60, 100]]);
    drain(&manager);
    for peer in ["a", "b"] {
        play(&manager, peer, KEYS, &[&[0x80, 60, 0], &[0x80, 60, 0]]);
        assert_eq!(drain(&manager), ["Launchkey: off 0.60"]);
    }
}

#[test]
fn a_note_struck_twice_without_letting_go_ends_once_for_each_strike() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100], &[0x90, 60, 90]]);
    play(&manager, "a", KEYS, &[&[0x80, 60, 0]]);
    assert_eq!(
        drain(&manager),
        [
            "Launchkey: on 0.60",
            "Launchkey: on 0.60",
            "Launchkey: off 0.60",
            "Launchkey: off 0.60",
        ]
    );
}

#[test]
fn a_repeated_note_with_no_room_leaves_the_first_playing() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    for index in 1..MIDI_BUFFER_SIZE {
        let status = 0x91 + (index / 128) as u8;
        play(&manager, "a", KEYS, &[&[status, (index % 128) as u8, 100]]);
    }
    play(&manager, "a", KEYS, &[&[0x90, 60, 90]]);
    assert_eq!(drain(&manager).len(), MIDI_BUFFER_SIZE);
    play(&manager, "a", KEYS, &[&[0x80, 60, 0]]);
    assert_eq!(drain(&manager), ["Launchkey: off 0.60"]);
}

#[test]
fn a_shared_pedal_comes_up_with_the_last_foot() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0xB0, 64, 127]]);
    play(&manager, "b", KEYS, &[&[0xB0, 64, 127]]);
    play(&manager, "b", "Keystep", &[&[0xB0, 64, 127]]);
    drain(&manager);
    // Anything below 64 is up.
    play(&manager, "b", KEYS, &[&[0xB0, 64, 63]]);
    assert!(drain(&manager).is_empty());
    play(&manager, "b", "Keystep", &[&[0xB0, 64, 0]]);
    assert_eq!(drain(&manager), ["Keystep: cc 0.64=0"]);
    play(&manager, "a", KEYS, &[&[0xB0, 64, 0]]);
    assert_eq!(drain(&manager), ["Launchkey: cc 0.64=0"]);
    manager.release_peer(None);
    assert!(drain(&manager).is_empty());
}

#[test]
fn a_leaving_peer_leaves_a_mod_wheel_someone_else_holds() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0xB0, 1, 90]]);
    play(&manager, "b", KEYS, &[&[0xB0, 1, 40], &[0xB0, 33, 5]]);
    drain(&manager);
    manager.release_peer(Some("a"));
    assert!(drain(&manager).is_empty());
}

#[test]
fn a_note_off_from_someone_not_holding_the_note_leaves_it_playing() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    drain(&manager);
    play(&manager, "late", KEYS, &[&[0x80, 60, 0]]);
    assert!(drain(&manager).is_empty());
    manager.release_peer(Some("a"));
    assert_eq!(drain(&manager), ["Launchkey: off 0.60"]);
}

#[test]
fn key_pressure_is_released_with_its_note() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100], &[0xA0, 60, 90]]);
    drain(&manager);
    manager.release_peer(Some("a"));
    assert_eq!(
        drain(&manager),
        ["Launchkey: off 0.60", "Launchkey: rest 0.PolyPressure(60)"]
    );
}

#[test]
fn a_peers_control_returns_to_rest_through_a_flood() {
    let manager = MidiInputManager::new();
    for value in 0..MIDI_BUFFER_SIZE {
        play(&manager, "a", KEYS, &[&[0xE0, 1, (value % 128) as u8]]);
    }
    play(&manager, "a", KEYS, &[&[0xE0, 0, 0x40]]);
    assert_eq!(drain(&manager).last().unwrap(), "Launchkey: bend 0=0");
}

#[test]
fn the_end_of_a_session_forgets_peers_who_only_turned_knobs() {
    let manager = MidiInputManager::new();
    manager.push_keyboard(&[0xB0, 7, 1]);
    play(&manager, "a", KEYS, &[&[0xB0, 7, 1]]);
    manager.release_peer(None);
    drain(&manager);
    manager.push_keyboard(&[0xB0, 39, 5]);
    play(&manager, "a", KEYS, &[&[0xB0, 39, 5]]);
    assert_eq!(
        drain(&manager),
        [
            "Computer Keyboard: cc 0.39=5",
            "Computer Keyboard: cc14 0.7=133",
            "Launchkey: cc 0.39=5",
        ]
    );
}

#[test]
fn a_leaving_peer_leaves_controls_someone_else_holds() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0xB0, 64, 127], &[0xE0, 0, 0x50]]);
    play(&manager, "b", KEYS, &[&[0xB0, 64, 127]]);
    drain(&manager);
    manager.release_peer(Some("a"));
    assert_eq!(drain(&manager), ["Launchkey: rest 0.PitchBend"]);
}

#[test]
fn fine_controllers_pair_up_per_person() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0xB0, 7, 1]]);
    play(&manager, "b", KEYS, &[&[0xB0, 7, 100]]);
    play(&manager, "a", KEYS, &[&[0xB0, 39, 5]]);
    play(&manager, "b", KEYS, &[&[0xB0, 39, 6]]);
    let fine: Vec<_> = drain(&manager)
        .into_iter()
        .filter(|m| m.contains("cc14"))
        .collect();
    assert_eq!(
        fine,
        ["Launchkey: cc14 0.7=133", "Launchkey: cc14 0.7=12806"]
    );
}

#[test]
fn a_flood_of_controllers_leaves_room_for_notes_and_their_releases() {
    let manager = MidiInputManager::new();
    for _ in 0..4 * MIDI_BUFFER_SIZE {
        play(&manager, "a", KEYS, &[&[0xB0, 74, 1]]);
    }
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    for index in 0..MIDI_BUFFER_SIZE {
        let status = 0x91 + (index / 128) as u8;
        play(&manager, "a", KEYS, &[&[status, (index % 128) as u8, 100]]);
    }
    let full = manager.parse_state.lock().messages.len();
    assert_eq!(full, MIDI_BUFFER_SIZE);
    // A note dropped for want of room has nothing to let go of.
    play(&manager, "a", KEYS, &[&[0x9F, 60, 100], &[0x8F, 60, 0]]);
    play(&manager, "a", KEYS, &[&[0x80, 60, 0]]);
    let queued = drain(&manager);
    assert_eq!(queued.len(), MIDI_BUFFER_SIZE + 1);
    assert_eq!(queued.last().unwrap(), "Launchkey: off 0.60");
}

#[test]
fn a_peer_cannot_bring_device_names_without_end() {
    let manager = MidiInputManager::new();
    for index in 0..2 * MAX_PEER_DEVICE_NAMES {
        play(
            &manager,
            "a",
            &format!("device {index}"),
            &[&[0x90, 60, 100]],
        );
    }
    assert_eq!(drain(&manager).len(), MAX_PEER_DEVICE_NAMES);
}

#[test]
fn a_peers_closed_device_lets_go_of_what_that_peer_holds_on_it() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0x90, 60, 100], &[0xE0, 0, 0x50]]);
    play(&manager, "a", "Keystep", &[&[0x90, 62, 100]]);
    play(&manager, "b", KEYS, &[&[0x90, 60, 100]]);
    drain(&manager);
    play(&manager, "a", KEYS, &[&[]]);
    assert_eq!(
        drain(&manager),
        ["Launchkey: off 0.60", "Launchkey: rest 0.PitchBend"]
    );
    play(&manager, "a", "Unknown", &[&[]]);
    assert!(drain(&manager).is_empty());
}

#[test]
fn a_fine_controller_does_not_pair_with_one_from_before_its_device_closed() {
    let manager = MidiInputManager::new();
    play(&manager, "a", KEYS, &[&[0xB0, 1, 90], &[], &[0xB0, 33, 5]]);
    assert!(!drain(&manager).iter().any(|m| m.contains("cc14")));
}

#[test]
fn a_long_gesture_from_a_peer_ends_where_they_left_it() {
    let manager = MidiInputManager::new();
    let mut gesture: Vec<Vec<u8>> = Vec::new();
    for step in 0..2000u16 {
        gesture.push(vec![0xE0, 0, (step % 100) as u8]);
        gesture.push(vec![0xB0, 1, (step % 90) as u8]);
        gesture.push(vec![0xB0, 33, (step % 80) as u8]);
    }
    gesture.push(vec![0xB0, 74, 77]);
    for batch in gesture.chunks(256) {
        let batch: Vec<&[u8]> = batch.iter().map(Vec::as_slice).collect();
        play(&manager, "a", KEYS, &batch);
    }
    let queued = drain(&manager);
    assert!(queued.len() < MIDI_BUFFER_SIZE);
    let last = |kind: &str| queued.iter().rfind(|m| m.contains(kind)).unwrap().clone();
    assert_eq!(
        last(": bend"),
        format!("Launchkey: bend 0={}", 99 * 128 - 8192)
    );
    assert_eq!(last("cc 0.1="), format!("Launchkey: cc 0.1={}", 1999 % 90));
    let fine = (1999 % 90) * 128 + 1999 % 80;
    assert_eq!(last("cc14"), format!("Launchkey: cc14 0.1={fine}"));
    assert_eq!(last("cc 0.74"), "Launchkey: cc 0.74=77");
}
