//! Values that MIDI controls set, each remembering the control that set it last.

use modular_runtime::types::{DeviceName, MidiControl, MidiControlSource};

/// Several devices can set one value. When one of them goes away, the value
/// returns to rest only if that device was the last to set it.
#[derive(Clone, Default)]
pub(super) struct Controlled<T> {
    value: T,
    /// The device name is interned, so replacing it never touches the heap.
    set_by: Option<MidiControlSource>,
}

impl<T: Copy + Default> Controlled<T> {
    pub(super) fn get(&self) -> T {
        self.value
    }

    pub(super) fn set(
        &mut self,
        value: T,
        device: &Option<DeviceName>,
        channel: u8,
        control: MidiControl,
    ) {
        self.value = value;
        self.set_by = Some(MidiControlSource {
            device: device.clone(),
            channel,
            control,
        });
    }

    /// Return to rest unless `keep` accepts the control that set the value last.
    pub(super) fn retain(&mut self, keep: impl Fn(&MidiControlSource) -> bool) {
        if self.set_by.as_ref().is_some_and(|by| !keep(by)) {
            *self = Self::default();
        }
    }
}

/// The wheels and pressure that shape a sounding note.
#[derive(Clone, Default)]
pub(super) struct Expression {
    /// Aftertouch (0-127)
    pub(super) aftertouch: Controlled<u8>,
    /// Pitch wheel value (-8192 to 8191)
    pub(super) pitch_wheel: Controlled<i16>,
    /// Mod wheel value (0-127)
    pub(super) mod_wheel: Controlled<u8>,
}

impl Expression {
    /// Return to rest whatever a control that `keep` turns down set last.
    pub(super) fn retain(&mut self, keep: impl Fn(&MidiControlSource) -> bool) {
        self.aftertouch.retain(&keep);
        self.pitch_wheel.retain(&keep);
        self.mod_wheel.retain(&keep);
    }
}
