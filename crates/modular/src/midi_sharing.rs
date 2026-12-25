//! The main process's side of sharing MIDI in a session: it takes what this
//! computer's devices play, to send out, and plays what the others send.

use napi::Status;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi_derive::napi;

use crate::Synthesizer;

/// A MIDI message as a device sent it: its status byte, then its data bytes. One
/// without any bytes means the device closed, letting go of what was held on it.
#[napi(object)]
pub struct DeviceMidiMessage {
    pub device: String,
    pub data: Vec<u8>,
}

/// Runs a JavaScript function without arguments, and without keeping the
/// process alive.
type Notify = ThreadsafeFunction<(), (), (), Status, false, true>;

#[napi]
impl Synthesizer {
    /// Collect what the open MIDI inputs and the computer keyboard play.
    /// `onPending` runs when messages start to wait; `takeCapturedMidi` takes
    /// them. Null stops collecting and drops what waits.
    #[napi]
    pub fn capture_midi(
        &self,
        #[napi(ts_arg_type = "(() => void) | null")] on_pending: Option<Notify>,
    ) {
        self.midi_manager.set_capture(on_pending.map(|notify| {
            Box::new(move || {
                notify.call((), ThreadsafeFunctionCallMode::NonBlocking);
            }) as _
        }));
    }

    /// Take the MIDI collected since the last call, in the order it was played.
    #[napi]
    pub fn take_captured_midi(&self) -> Vec<DeviceMidiMessage> {
        self.midi_manager
            .take_captured()
            .into_iter()
            .map(|message| DeviceMidiMessage {
                device: message.device.as_str().to_string(),
                data: message.data,
            })
            .collect()
    }

    /// Play MIDI from another person in the session beside this computer's own.
    #[napi]
    pub fn play_peer_midi(&self, peer_id: String, messages: Vec<DeviceMidiMessage>) {
        self.midi_manager.push_peer(
            &peer_id,
            messages
                .iter()
                .map(|message| (message.device.as_str(), message.data.as_slice())),
        );
    }

    /// Let go of the notes, pedal, wheels and pressure a person in the session
    /// holds, or that all of them hold when none is named.
    #[napi]
    pub fn release_peer_midi(&self, peer_id: Option<String>) {
        self.midi_manager.release_peer(peer_id.as_deref());
    }
}
