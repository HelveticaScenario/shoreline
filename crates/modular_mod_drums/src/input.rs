//! A drum's inputs for the sample it runs, read live by `update` and from
//! resolved block rows by `process_block`, so both run the same per-sample
//! code.

use std::ops::Range;

pub(crate) use modular_drums_dsp::input::{Cached, Held, Hold, Input, Slot};
use modular_runtime::BlockPort;
use modular_runtime::block_input::BlockInput;
use modular_runtime::poly::PolySignal;

/// An input read at the module's current slot; `default` while
/// disconnected.
#[derive(Clone, Copy)]
pub(crate) struct Live<'a> {
    signal: Option<&'a PolySignal>,
    default: f32,
}

impl<'a> Live<'a> {
    pub(crate) fn new(signal: &'a PolySignal) -> Self {
        Self {
            signal: Some(signal),
            default: 0.0,
        }
    }

    pub(crate) fn or(signal: &'a Option<PolySignal>, default: f32) -> Self {
        Self {
            signal: signal.as_ref(),
            default,
        }
    }
}

impl Input for Live<'_> {
    #[inline(always)]
    fn at(self, lane: usize) -> f32 {
        match self.signal {
            Some(signal) => signal.get_value(lane),
            None => self.default,
        }
    }
}

/// Runs `tick` on each slot of `range`, with that slot's rows of `inputs`,
/// to write the slot's lanes of `out` through [`Slot::set`].
#[inline(always)]
pub(crate) fn each_slot<const N: usize>(
    out: &mut BlockPort,
    range: Range<usize>,
    inputs: [BlockInput<'_>; N],
    mut tick: impl FnMut([&[f32]; N], Slot<'_>),
) {
    each_slot_of([out], range, inputs, |rows, [slot]| tick(rows, slot));
}

/// [`each_slot`] for a drum with several outputs, `outs`.
#[inline(always)]
pub(crate) fn each_slot_of<const N: usize, const M: usize>(
    mut outs: [&mut BlockPort; M],
    range: Range<usize>,
    inputs: [BlockInput<'_>; N],
    mut tick: impl FnMut([&[f32]; N], [Slot<'_>; M]),
) {
    for i in range {
        tick(
            inputs.each_ref().map(|input| input.row(i)),
            outs.each_mut().map(|out| Slot(out.slot_mut(i))),
        );
    }
}
