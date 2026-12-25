use super::capture::{CAPTURE_LIMIT, RawMidi};
use super::peer_tests::{KEYS, drain, play};
use super::{KEYBOARD_DEVICE, MIDI_BUFFER_SIZE, MidiInputManager, play_local};
use modular_core::types::DeviceName;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

fn raw(device: &str, data: &[u8]) -> RawMidi {
    RawMidi {
        device: DeviceName::intern(device),
        data: data.to_vec(),
    }
}

fn counting_wake(manager: &MidiInputManager) -> Arc<AtomicUsize> {
    let wakes = Arc::new(AtomicUsize::new(0));
    let counter = wakes.clone();
    manager.set_capture(Some(Box::new(move || {
        counter.fetch_add(1, Ordering::Relaxed);
    })));
    wakes
}

fn close_keyboard(manager: &MidiInputManager) {
    manager.close(&[KEYBOARD_DEVICE.to_string()]);
}

#[test]
fn own_playing_is_captured_and_wakes_once_per_take() {
    let manager = MidiInputManager::new();
    manager.push_keyboard(&[0x90, 48, 100]);
    let wakes = counting_wake(&manager);
    manager.push_keyboard(&[0x90, 60, 100]);
    manager.push_keyboard(&[0x80, 60, 0]);
    assert_eq!(wakes.load(Ordering::Relaxed), 1);
    assert_eq!(
        manager.take_captured(),
        [
            raw(KEYBOARD_DEVICE, &[0x90, 60, 100]),
            raw(KEYBOARD_DEVICE, &[0x80, 60, 0]),
        ]
    );
    manager.push_keyboard(&[0x90, 61, 100]);
    assert_eq!(wakes.load(Ordering::Relaxed), 2);
    manager.set_capture(None);
    manager.push_keyboard(&[0x80, 61, 0]);
    assert!(manager.take_captured().is_empty());
}

#[test]
fn what_peers_play_is_never_captured() {
    let manager = MidiInputManager::new();
    let wakes = counting_wake(&manager);
    play(&manager, "a", KEYS, &[&[0x90, 60, 100]]);
    manager.release_peer(None);
    assert!(manager.take_captured().is_empty());
    assert_eq!(wakes.load(Ordering::Relaxed), 0);
}

#[test]
fn a_closing_device_lets_go_here_and_in_the_capture() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    manager.push_keyboard(&[0x90, 60, 100]);
    manager.push_keyboard(&[0xB0, 64, 127]);
    manager.take_captured();
    drain(&manager);
    close_keyboard(&manager);
    assert_eq!(
        drain(&manager),
        [
            "Computer Keyboard: off 0.60",
            "Computer Keyboard: rest 0.ControlChange(64)"
        ]
    );
    assert_eq!(manager.take_captured(), [raw(KEYBOARD_DEVICE, &[])]);
}

#[test]
fn the_capture_stays_bounded_and_keeps_where_each_control_ends() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    manager.push_keyboard(&[0x90, 60, 100]);
    for step in 0..20_000u32 {
        manager.push_keyboard(&[0xE0, 0, (step % 100) as u8]);
        manager.push_keyboard(&[0xB0, 1, (step % 90) as u8]);
        manager.push_keyboard(&[0xB0, 33, (step % 80) as u8]);
    }
    manager.push_keyboard(&[0x80, 60, 0]);
    manager.push_keyboard(&[0xD0, 30]);
    let captured = manager.take_captured();
    assert!(captured.len() < 5000);
    assert_eq!(captured[0], raw(KEYBOARD_DEVICE, &[0x90, 60, 100]));
    let ends: [&[u8]; 5] = [
        &[0xE0, 0, (19_999 % 100) as u8],
        &[0xB0, 1, (19_999 % 90) as u8],
        &[0xB0, 33, (19_999 % 80) as u8],
        &[0x80, 60, 0],
        &[0xD0, 30],
    ];
    assert_eq!(
        captured[captured.len() - 5..],
        ends.map(|data| raw(KEYBOARD_DEVICE, data))
    );
}

#[test]
fn a_capture_full_of_notes_still_takes_where_a_control_ends() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    for _ in 0..2 * CAPTURE_LIMIT {
        manager.push_keyboard(&[0x90, 60, 100]);
        manager.push_keyboard(&[0x80, 60, 0]);
    }
    for value in 0..6000u32 {
        manager.push_keyboard(&[0xE0, 0, (value % 100) as u8]);
    }
    let captured = manager.take_captured();
    assert!(captured.len() < 2 * CAPTURE_LIMIT + 100);
    assert_eq!(captured.last(), Some(&raw(KEYBOARD_DEVICE, &[0xE0, 0, 99])));
}

#[test]
fn a_full_capture_still_takes_what_lets_go() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    manager.push_keyboard(&[0x90, 60, 100]);
    manager.push_keyboard(&[0x90, 62, 100]);
    // A half-damper pedal sends a stream of positions, each of which counts.
    for step in 0..5000u32 {
        manager.push_keyboard(&[0xB0, 64, 64 + (step % 64) as u8]);
    }
    manager.push_keyboard(&[0x90, 64, 100]);
    let ends: [&[u8]; 3] = [&[0x80, 60, 0], &[0x90, 62, 0], &[0xB0, 64, 63]];
    for data in ends {
        manager.push_keyboard(data);
    }
    let captured = manager.take_captured();
    assert_eq!(
        captured[CAPTURE_LIMIT..],
        ends.map(|data| raw(KEYBOARD_DEVICE, data))
    );
}

#[test]
fn a_closing_device_tells_peers_of_a_note_this_computer_had_no_room_for() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    for _ in 0..MIDI_BUFFER_SIZE {
        manager.push_keyboard(&[0xB0, 74, 1]);
    }
    manager.push_keyboard(&[0x90, 60, 100]);
    drain(&manager);
    close_keyboard(&manager);
    assert!(drain(&manager).is_empty());
    assert_eq!(
        manager.take_captured()[MIDI_BUFFER_SIZE..],
        [
            raw(KEYBOARD_DEVICE, &[0x90, 60, 100]),
            raw(KEYBOARD_DEVICE, &[]),
        ]
    );
}

#[test]
fn a_device_that_closes_in_a_full_capture_still_tells_peers() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    // Past the room that even releases have.
    for _ in 0..2 * CAPTURE_LIMIT {
        manager.push_keyboard(&[0x90, 60, 100]);
        manager.push_keyboard(&[0x80, 60, 0]);
    }
    close_keyboard(&manager);
    let captured = manager.take_captured();
    assert_eq!(captured.len(), 2 * CAPTURE_LIMIT + 1);
    assert_eq!(captured.last(), Some(&raw(KEYBOARD_DEVICE, &[])));
}

#[test]
fn a_crowded_capture_keeps_whatever_no_later_message_replaces() {
    let manager = MidiInputManager::new();
    counting_wake(&manager);
    let kept: [&[u8]; 6] = [
        &[0xB0, 64, 127],
        &[0xB0, 64, 0],
        &[0xB0, 6, 3],
        &[0xB0, 6, 4],
        &[0xA0, 60, 90],
        &[0xA0, 61, 80],
    ];
    for data in kept {
        manager.push_keyboard(data);
    }
    let bend = &[0xE0, 0, 10];
    let device = DeviceName::intern(KEYS);
    play_local(
        &manager.capture,
        &manager.parse_state,
        bend,
        &device,
        Some(0),
    );
    for step in 0..6000u32 {
        manager.push_keyboard(&[0xE0, 0, (step % 100) as u8]);
    }
    let captured = manager.take_captured();
    assert!(captured.len() < 6000);
    assert_eq!(captured[..6], kept.map(|data| raw(KEYBOARD_DEVICE, data)));
    assert_eq!(captured[6], raw(KEYS, bend));
}
