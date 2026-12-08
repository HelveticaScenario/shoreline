//! The hi-hat's two voices as drums of their own: the closed hat, which
//! runs the lane's oscillator bank and Q23, and the open hat, which reads
//! them through its lane after the closed hat steps.

use super::*;
use crate::group::{Drum, LaneInputs, QUAD};
use crate::input::{Cached, Input};
use crate::simd::Elementwise;
use crate::tr808::levels;
use crate::tr808::metal::{MetalBank, MetalFilters};
use crate::voice::{Voices, knob};

/// The decay pot, VR3: 2 MΩ linear, after R132.
const R132: f32 = 100.0e3;
const VR3: f32 = 2.0e6;

/// One lane of both hats.
#[derive(Clone, Copy, Default)]
pub struct Lane {
    closed: Voices<Closed>,
    open: Voices<Open>,
    bank: MetalBank,
    /// The oscillators' tuning against stock, and the output gain levelling
    /// it, for the lane's `freq`; and this sample's tuning.
    tuning: Cached<f32, (f32, f32)>,
    ratio: f32,
    cut: Cached<f32, (f32, f32)>,
    /// This sample's upper band, Q23's base current, and the resistance Q23
    /// drains the open hat through, which the closed hat hands the open.
    band: f32,
    q23: f32,
    drain: f32,
}

impl modular_dsp_common::SeedSide for Lane {
    fn seed_side(&mut self, left: &Self) {
        let Self {
            closed,
            open,
            bank,
            tuning,
            ratio,
            cut,
            band,
            q23,
            drain,
        } = self;
        *closed = left.closed;
        *open = left.open;
        *bank = left.bank;
        *tuning = left.tuning;
        *ratio = left.ratio;
        *cut = left.cut;
        *band = left.band;
        *q23 = left.q23;
        *drain = left.drain;
    }
}

impl Lane {
    pub fn seed(&mut self, base: u64, lane: usize) {
        self.bank.seed(base, lane);
    }

    /// Tunes the lane's oscillators for this sample to `freq`, the lowest
    /// one's pitch in V/Oct, returning the output gain that levels it. Every
    /// sample calls this before the hats run.
    #[inline(always)]
    pub fn tune(&mut self, freq: f32) -> f32 {
        let (ratio, level) = self.tuning.get(freq, |freq| {
            // A NaN `freq` plays at stock rather than stalling the bank.
            let octaves = if freq.is_nan() {
                0.0
            } else {
                (freq - STOCK_FREQ).clamp(-4.0, 3.0)
            };
            (octaves.exp2(), levels::HI_HAT.gain(STOCK_FREQ + octaves))
        });
        self.ratio = ratio;
        level
    }
}

/// The lowest oscillator's stock pitch, V/Oct.
pub const STOCK_FREQ: f32 = -0.349_77;

/// The closed hat at every width, with its oscillator bank.
pub struct ClosedHat;

impl Drum for ClosedHat {
    type Shared = HatShared;
    type Circuit<L: Simd> = Closed<L>;
    type Controls<L: Simd> = ClosedControls<L>;
    type Sources<L: Simd> = MetalBank<L>;
    const RUNS_IN_QUADS: bool = true;
    const RUNS_IN_PAIRS: bool = false;
}

/// The open hat at every width.
pub struct OpenHat;

impl Drum for OpenHat {
    type Shared = HatShared;
    type Circuit<L: Simd> = Open<L>;
    type Controls<L: Simd> = OpenControls<L>;
    type Sources<L: Simd> = ();
    const RUNS_IN_QUADS: bool = true;
    const RUNS_IN_PAIRS: bool = true;
}

/// The inputs every lane of the closed hat reads.
pub struct ClosedSide<'a, I> {
    pub trigger: I,
    pub cut: I,
    pub filters: &'a MetalFilters,
}

impl<I: Input> ClosedSide<'_, I> {
    /// Lane `lane`'s Q23 base conductance, keeping its drain resistance
    /// for the open hat.
    #[inline(always)]
    fn cut(&self, lane: usize, cs: &mut Lane) -> f32 {
        let (q23, drain) = cs.cut.get(self.cut.at(lane), cut);
        cs.drain = drain;
        q23
    }
}

impl<I: Input> LaneInputs<ClosedHat> for ClosedSide<'_, I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Closed> {
        &mut lane.closed
    }

    #[inline(always)]
    fn inputs(&self, lane: usize, cs: &mut Lane) -> (f32, ClosedControls) {
        let (band, _) = cs.bank.step_tuned(self.filters, cs.ratio);
        cs.band = band;
        let q23 = self.cut(lane, cs);
        (self.trigger.at(lane), ClosedControls { band, q23 })
    }

    #[inline]
    fn group_inputs<L: Simd>(
        &self,
        first: usize,
        members: &mut [Lane],
        bank: &mut MetalBank<L>,
        triggers: &mut [f32; QUAD],
    ) -> ClosedControls<L> {
        let mut ratio = c::<L::S>(1.0);
        for (element, cs) in members.iter().enumerate() {
            ratio.set_element(element, &cs.ratio);
        }
        let (band, _) = bank.step_tuned(self.filters, ratio);
        let mut q23 = c::<L::S>(0.0);
        for (element, cs) in members.iter_mut().enumerate() {
            let lane = first + element;
            triggers[element] = self.trigger.at(lane);
            cs.band = band.element(element);
            q23.set_element(element, &self.cut(lane, cs));
        }
        ClosedControls { band, q23 }
    }

    #[inline]
    fn stepped(cs: &mut Lane) {
        cs.q23 = cs.closed.voice.q23();
    }

    #[inline]
    fn group_stepped<L: Simd>(members: &mut [Lane], voice: &Closed<L>, sounding: u32) {
        let q23 = voice.q23();
        for (element, cs) in members.iter_mut().enumerate() {
            cs.q23 = if sounding & (1 << element) != 0 {
                q23.element(element)
            } else {
                0.0
            };
        }
    }

    fn load_sources<L: Simd>(cs: &mut Lane, element: usize, bank: &mut MetalBank<L>) {
        bank.set_element(element, &cs.bank);
    }

    fn unload_sources<L: Simd>(cs: &mut Lane, element: usize, bank: &MetalBank<L>) {
        cs.bank = bank.element(element);
    }
}

/// The inputs every lane of the open hat reads.
pub struct OpenSide<I> {
    pub trigger: I,
    pub decay: I,
}

impl<I: Input> LaneInputs<OpenHat> for OpenSide<I> {
    type Lane = Lane;

    fn voices(lane: &mut Lane) -> &mut Voices<Open> {
        &mut lane.open
    }

    #[inline(always)]
    fn inputs(&self, lane: usize, cs: &mut Lane) -> (f32, OpenControls) {
        let decay = knob(self.decay.at(lane));
        let controls = OpenControls {
            band: cs.band,
            decay: 1.0 / (R132 + VR3 * decay),
            q23: cs.q23,
            drain: cs.drain,
        };
        (self.trigger.at(lane), controls)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stock_tuning_is_unity() {
        let mut lane = Lane::default();
        assert_eq!(lane.tune(STOCK_FREQ), 1.0);
        assert_eq!(lane.ratio, 1.0);
        assert_eq!(lane.tune(f32::NAN), 1.0);
        assert_eq!(lane.ratio, 1.0);
    }
}
