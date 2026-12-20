use super::super::parse::MidiParseState;
use super::super::{KEYBOARD_DEVICE, KEYBOARD_DEVICE_LOWER, MIDI_BUFFER_SIZE, MidiInputManager};
use super::*;
use crate::song_midi::{SongMidiBinding, tap_bindings};

type Received = Arc<Mutex<Vec<SongMidiEvent>>>;

fn listening(tap: &SongTap) -> (Received, Arc<TransportMeter>) {
    let received: Received = Arc::default();
    let sink_received = received.clone();
    let meter = Arc::new(TransportMeter::default());
    tap.set_meter(meter.clone());
    tap.set_sink(Arc::new(move |event| sink_received.lock().push(event)));
    (received, meter)
}

fn note(number: u8, channel: Option<u8>, device: Option<&str>) -> TapBinding {
    TapBinding {
        kind: SongMidiKind::Note,
        number,
        channel,
        device: device.map(str::to_string),
    }
}

fn cc(number: u8) -> TapBinding {
    TapBinding {
        kind: SongMidiKind::Cc,
        number,
        channel: None,
        device: None,
    }
}

#[test]
fn keyboard_device_lower_is_its_name_in_lowercase() {
    assert_eq!(KEYBOARD_DEVICE.to_lowercase(), KEYBOARD_DEVICE_LOWER);
}

#[test]
fn decodes_presses_releases_and_changes() {
    assert_eq!(
        decode(&[0x99, 36, 100]),
        Some((SongMidiEventKind::Press, 36, 10, 100))
    );
    assert_eq!(
        decode(&[0x90, 36, 0]),
        Some((SongMidiEventKind::Release, 36, 1, 0))
    );
    assert_eq!(
        decode(&[0x8F, 36, 64]),
        Some((SongMidiEventKind::Release, 36, 16, 64))
    );
    assert_eq!(
        decode(&[0xB2, 74, 127]),
        Some((SongMidiEventKind::Change, 74, 3, 127))
    );
}

#[test]
fn ignores_system_and_other_channel_messages() {
    for bytes in [
        &[0xF8][..],
        &[0xFA][..],
        &[0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7][..],
        &[0xE0, 0, 64][..],
        &[0xD0, 64][..],
        &[0xA0, 60, 64][..],
        &[0xC0, 5][..],
        &[0x90, 60][..],
        &[][..],
        &[0x90, 0x80, 64][..],
    ] {
        assert_eq!(decode(bytes), None, "{bytes:02x?}");
    }
}

fn fixture_bytes(event: &serde_json::Value) -> Vec<u8> {
    let number = event["number"].as_u64().unwrap() as u8;
    let channel = event["channel"].as_u64().unwrap() as u8 - 1;
    match event["kind"].as_str().unwrap() {
        "press" => vec![0x90 | channel, number, 100],
        "release" => vec![0x80 | channel, number, 0],
        "change" => vec![0xB0 | channel, number, 64],
        kind => panic!("unknown event kind {kind}"),
    }
}

fn fixture_binding(binding: &serde_json::Value) -> SongMidiBinding {
    SongMidiBinding {
        kind: match binding["kind"].as_str().unwrap() {
            "note" => SongMidiKind::Note,
            "cc" => SongMidiKind::Cc,
            kind => panic!("unknown binding kind {kind}"),
        },
        number: binding["number"].as_u64().unwrap() as u32,
        channel: binding["channel"].as_u64().map(|c| c as u32),
        device: binding["device"].as_str().map(str::to_string),
    }
}

#[test]
fn matches_the_shared_fixture() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../src/shared/song/__fixtures__/songMidiMatches.json"
    ))
    .unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let tap = SongTap::new();
        let (received, _) = listening(&tap);
        tap.set_bindings(tap_bindings(vec![fixture_binding(&case["binding"])]).unwrap());
        let device = case["event"]["device"].as_str().unwrap();
        tap.offer(
            &device.to_lowercase(),
            device,
            &fixture_bytes(&case["event"]),
        );
        let heard = received.lock().len() == 1;
        assert_eq!(heard, case["matches"].as_bool().unwrap(), "{}", case["why"]);
    }
}

#[test]
fn sends_one_event_however_many_bindings_match() {
    let tap = SongTap::new();
    let (received, _) = listening(&tap);
    tap.set_bindings(vec![note(36, None, None), note(36, Some(10), Some("pad"))]);
    tap.offer("pads", "Pads", &[0x99, 36, 90]);
    assert_eq!(
        *received.lock(),
        vec![SongMidiEvent {
            kind: SongMidiEventKind::Press,
            number: 36,
            channel: 10,
            value: 90,
            device: "Pads".to_string(),
            bar: Some(0.0),
        }]
    );
}

#[test]
fn stamps_completed_bars_plus_phase_without_a_session_clock() {
    let tap = SongTap::new();
    let (received, meter) = listening(&tap);
    tap.set_bindings(vec![cc(1)]);
    meter.write_from_audio(0.25, 7, 1, true, false);
    meter.write_session_clock(false, 99.0, false);
    tap.offer("x", "X", &[0xB0, 1, 5]);
    assert_eq!(received.lock()[0].bar, Some(7.25));
}

#[test]
fn stamps_the_session_bar_under_a_session_clock() {
    let tap = SongTap::new();
    let (received, meter) = listening(&tap);
    tap.set_bindings(vec![cc(1)]);
    meter.write_from_audio(0.25, 7, 1, true, false);
    meter.write_session_clock(true, 12.5, false);
    tap.offer("x", "X", &[0xB0, 1, 5]);
    assert_eq!(received.lock()[0].bar, Some(12.5));
}

#[test]
fn stamps_from_the_latest_meter() {
    let tap = SongTap::new();
    let (received, _) = listening(&tap);
    tap.set_bindings(vec![cc(1)]);
    let fresh = Arc::new(TransportMeter::default());
    fresh.write_from_audio(0.5, 3, 2, true, false);
    tap.set_meter(fresh);
    tap.offer("x", "X", &[0xB0, 1, 5]);
    assert_eq!(received.lock()[0].bar, Some(3.5));
}

#[test]
fn without_an_engine_events_go_unstamped() {
    let tap = SongTap::new();
    let received: Received = Arc::default();
    let sink_received = received.clone();
    tap.set_sink(Arc::new(move |event| sink_received.lock().push(event)));
    tap.set_bindings(vec![note(36, None, None)]);
    tap.offer("pads", "Pads", &[0x90, 36, 90]);
    let events = received.lock();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].bar, None);
}

#[test]
fn without_a_sink_or_bindings_nothing_is_sent() {
    let tap = SongTap::new();
    tap.set_meter(Arc::new(TransportMeter::default()));
    tap.set_bindings(vec![cc(1)]);
    // No sink: the offer returns before it decodes.
    tap.offer("x", "X", &[0xB0, 1, 5]);

    let (received, _) = listening(&tap);
    tap.set_bindings(Vec::new());
    tap.offer("x", "X", &[0xB0, 1, 5]);
    assert!(received.lock().is_empty());
}

fn fill(state: &mut MidiParseState) {
    let device = modular_core::types::DeviceName::intern("Filler");
    while state.messages.len() < MIDI_BUFFER_SIZE {
        super::super::parse::parse_midi_message(&[0xB0, 70, 1], &device, 0, state);
    }
}

#[test]
fn keyboard_presses_reach_the_song_while_the_parse_buffer_is_full() {
    let manager = MidiInputManager::new();
    let (received, _) = listening(manager.song_tap());
    manager
        .song_tap()
        .set_bindings(vec![note(60, None, Some("keyboard"))]);
    fill(&mut manager.parse_state.lock());

    manager.push_keyboard(&[0x90, 60, 100]);

    assert_eq!(manager.parse_state.lock().messages.len(), MIDI_BUFFER_SIZE);
    let received = received.lock();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].kind, SongMidiEventKind::Press);
    assert_eq!(received[0].device, KEYBOARD_DEVICE);
}

#[test]
fn a_closing_device_releases_its_held_notes_to_the_song() {
    let manager = MidiInputManager::new();
    let (received, _) = listening(manager.song_tap());
    manager.song_tap().set_bindings(vec![note(60, None, None)]);
    manager.push_keyboard(&[0x92, 60, 100]);

    manager.push_note_offs_for_device(KEYBOARD_DEVICE);

    let received = received.lock();
    assert_eq!(received.len(), 2);
    assert_eq!(received[1].kind, SongMidiEventKind::Release);
    assert_eq!(received[1].number, 60);
    assert_eq!(received[1].channel, 3);
    assert_eq!(received[1].device, KEYBOARD_DEVICE);
}
