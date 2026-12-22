//! A value MIDI controls set, which remembers the control that set it last.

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

    /// Return to rest if `source` set the value last.
    pub(super) fn release(&mut self, source: &MidiControlSource) {
        if self.set_by.as_ref() == Some(source) {
            *self = Self::default();
        }
    }
}
