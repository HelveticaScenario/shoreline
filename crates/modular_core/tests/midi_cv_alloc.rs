//! `$midiCV` takes messages on the audio thread, so no amount of playing may
//! make it touch the heap.
//!
//! Lives in its own test binary: the counting `#[global_allocator]` is
//! process-wide.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use modular_core::types::{
    DeviceName, Message, MidiControl, MidiControlChange, MidiControlSource, MidiNoteOff,
    MidiNoteOn, MidiPitchBend, ProcessingMode, SameIds,
};
use serde_json::json;

mod common;
use common::insert;

struct CountingAllocator;

static COUNTING: AtomicBool = AtomicBool::new(false);
static ALLOCS: AtomicUsize = AtomicUsize::new(0);
static DEALLOCS: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if COUNTING.load(Ordering::Relaxed) {
            ALLOCS.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if COUNTING.load(Ordering::Relaxed) {
            DEALLOCS.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static GLOBAL: CountingAllocator = CountingAllocator;

#[test]
fn playing_midi_cv_is_allocation_free() {
    let keys = |params| {
        let modules = [("keys", "$midiCV", params, ProcessingMode::Block)];
        let (mut patch, _) = insert(modules, 48000.0, 1).expect("insert_modules failed");
        patch.rebuild_message_listeners();
        patch.connect_all();
        patch
    };
    let mut patch = keys(json!({ "lanes": 4 }));
    // Edits that keep some of what is held and turn the rest down.
    let mut edits = [
        keys(json!({ "lanes": 2, "device": "Keystep" })),
        keys(json!({ "lanes": 1, "channel": 2 })),
    ];

    let mut messages = Vec::new();
    let mut releases = Vec::new();
    for name in ["Launchkey", "Keystep"] {
        let device = Some(DeviceName::intern(name));
        let pedal = |value| {
            Message::MidiCC(MidiControlChange {
                device: device.clone(),
                channel: 0,
                cc: 64,
                value,
            })
        };
        messages.push(pedal(127));
        messages.push(Message::MidiPitchBend(MidiPitchBend {
            device: device.clone(),
            channel: 0,
            value: 100,
        }));
        for control in [MidiControl::PitchBend, MidiControl::ControlChange(64)] {
            releases.push(Message::MidiControlRelease(MidiControlSource {
                device: device.clone(),
                channel: 0,
                control,
            }));
        }
        // More keys than a strike list holds, some of them left to the pedal.
        for key in 0..512u16 {
            let (channel, note) = ((key / 128) as u8, (key % 128) as u8);
            messages.push(Message::MidiNoteOn(MidiNoteOn {
                device: device.clone(),
                channel,
                note,
                velocity: 100,
            }));
            if key % 3 == 0 {
                messages.push(Message::MidiNoteOff(MidiNoteOff {
                    device: device.clone(),
                    channel,
                    note,
                    velocity: 0,
                }));
            }
        }
        messages.push(pedal(0));
    }
    // The last pedal stays down, so that the edits have notes to carry over.
    messages.pop();

    COUNTING.store(true, Ordering::SeqCst);
    for message in &messages {
        patch.dispatch_message(message).unwrap();
    }
    for edited in &mut edits {
        let module = &edited.sampleables["keys"];
        module.transfer_state_from(patch.sampleables["keys"].as_ref(), &SameIds);
        module.on_patch_update();
        std::mem::swap(&mut patch, edited);
    }
    for release in &releases {
        patch.dispatch_message(release).unwrap();
    }
    COUNTING.store(false, Ordering::SeqCst);

    assert_eq!(
        (
            ALLOCS.load(Ordering::SeqCst),
            DEALLOCS.load(Ordering::SeqCst)
        ),
        (0, 0)
    );
}
