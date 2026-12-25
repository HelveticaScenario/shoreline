//! Shared engine for `$lpf`, `$hpf`, `$bpf` and `$notch`: a trapezoidal SVF
//! for the 12 dB output and its own pair of them for the 24 dB one.
//! Cutoff and resonance glide only across patch updates, so live modulation
//! reaches the filter unsmoothed.

use modular_dsp_common::utils::{changed, sanitize};
use modular_filters_fx_dsp::svf_core;
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::types::SwapGlide;

pub(crate) use modular_filters_fx_dsp::response::*;

/// A filter's glided cutoff and resonance.
#[derive(Clone, Copy, Default)]
pub(crate) struct CutoffResonance {
    cutoff: SwapGlide,
    resonance: SwapGlide,
}

impl CutoffResonance {
    /// Glides both params at lane `lane` and returns their current values.
    #[inline]
    pub(crate) fn update(
        &mut self,
        cutoff: &PolySignal,
        resonance: &Option<PolySignal>,
        default_resonance: f32,
        lane: usize,
        sample_rate: f32,
    ) -> (f32, f32) {
        self.cutoff
            .update(cutoff.get_value(lane), cutoff.glide_mark(lane), sample_rate);
        self.resonance.update(
            resonance.value_or(lane, default_resonance),
            resonance.glide_mark(lane),
            sample_rate,
        );
        (*self.cutoff, *self.resonance)
    }
}

/// Whether cutoff and resonance are both monophonic, so every lane can
/// share one set of coefficients.
pub(crate) fn params_mono(cutoff: &PolySignal, resonance: &Option<PolySignal>) -> bool {
    cutoff.is_monophonic() && resonance.as_ref().is_none_or(|s| s.is_monophonic())
}

/// When an edit switches between the shared and per-lane coefficient
/// paths, the newly active path takes over the other's glide state, so it
/// continues from what was actually playing.
pub(crate) fn hand_over<'a>(
    mono: bool,
    was_mono: bool,
    shared: &mut CutoffResonance,
    mut per_lane: impl Iterator<Item = &'a mut CutoffResonance>,
) {
    if mono && !was_mono {
        if let Some(first) = per_lane.next() {
            *shared = *first;
        }
    } else if !mono && was_mono {
        for glides in per_lane {
            *glides = *shared;
        }
    }
}

/// Glided params and the coefficients derived from them. `NaN` = never computed.
#[derive(Clone, Copy)]
pub struct CoeffCache<C> {
    coeffs: C,
    last_cutoff: f32,
    last_resonance: f32,
    glides: CutoffResonance,
}

impl<C: Default> Default for CoeffCache<C> {
    fn default() -> Self {
        Self {
            coeffs: C::default(),
            last_cutoff: f32::NAN,
            last_resonance: f32::NAN,
            glides: CutoffResonance::default(),
        }
    }
}

impl<C: Copy> CoeffCache<C> {
    /// Glides the params at `lane` and recomputes the coefficients with
    /// `compute(cutoff, resonance)` when either moved.
    #[inline]
    fn refresh(
        &mut self,
        params: &FilterParams,
        lane: usize,
        sample_rate: f32,
        compute: impl FnOnce(f32, f32) -> C,
    ) {
        let (c, r) = self.glides.update(
            params.cutoff,
            params.resonance,
            params.default_resonance,
            lane,
            sample_rate,
        );
        if changed(c, self.last_cutoff) || changed(r, self.last_resonance) {
            self.coeffs = compute(c, r);
            self.last_cutoff = c;
            self.last_resonance = r;
        }
    }
}

/// A filter's cutoff and resonance params.
#[derive(Clone, Copy)]
pub(crate) struct FilterParams<'a> {
    pub cutoff: &'a PolySignal,
    pub resonance: &'a Option<PolySignal>,
    pub default_resonance: f32,
}

/// A lane's state, as far as coefficient sharing reads it.
pub(crate) trait CachedLane<C> {
    fn cache(&mut self) -> &mut CoeffCache<C>;
}

/// Module-level coefficient state: the shared coefficients used when cutoff
/// and resonance are both monophonic, and the configuration they were
/// computed for.
pub struct SharedCoeffs<C, K> {
    mono: CoeffCache<C>,
    /// Whether the current params use `mono` instead of the per-lane caches.
    mono_path: bool,
    key: Option<K>,
}

impl<C: Default, K> Default for SharedCoeffs<C, K> {
    fn default() -> Self {
        Self {
            mono: CoeffCache::default(),
            mono_path: false,
            key: None,
        }
    }
}

impl<C: Copy, K: PartialEq + Copy> SharedCoeffs<C, K> {
    /// Picks the coefficient path for the new params and hands glide state
    /// over to it. `key` is everything besides cutoff and resonance that
    /// the coefficients depend on: they are recomputed when it changes.
    pub(crate) fn on_patch_update<L: CachedLane<C>>(
        &mut self,
        key: K,
        cutoff: &PolySignal,
        resonance: &Option<PolySignal>,
        lane_state: &mut [L],
    ) {
        if self.key != Some(key) {
            self.key = Some(key);
            self.mono.last_cutoff = f32::NAN;
            for lane in lane_state.iter_mut() {
                lane.cache().last_cutoff = f32::NAN;
            }
        }
        let mono = params_mono(cutoff, resonance);
        hand_over(
            mono,
            self.mono_path,
            &mut self.mono.glides,
            lane_state.iter_mut().map(|lane| &mut lane.cache().glides),
        );
        self.mono_path = mono;
    }

    /// Brings the coefficients of the first `lanes` lanes up to date.
    #[inline]
    pub(crate) fn refresh<L: CachedLane<C>>(
        &mut self,
        params: &FilterParams,
        lanes: usize,
        sample_rate: f32,
        lane_state: &mut [L],
        compute: impl Fn(f32, f32) -> C,
    ) {
        if self.mono_path {
            self.mono.refresh(params, 0, sample_rate, &compute);
        } else {
            for (i, lane) in lane_state.iter_mut().enumerate().take(lanes) {
                lane.cache().refresh(params, i, sample_rate, &compute);
            }
        }
    }

    /// The coefficients `lane` runs with.
    #[inline]
    pub(crate) fn coeffs<L: CachedLane<C>>(&self, lane: &mut L) -> C {
        if self.mono_path {
            self.mono.coeffs
        } else {
            lane.cache().coeffs
        }
    }
}

#[derive(Clone, Copy, Default, SeedSide)]
pub struct SvfLane {
    db12: [f32; 2],
    db24: [[f32; 2]; 2],
    cache: CoeffCache<SvfSet>,
}

impl CachedLane<SvfSet> for SvfLane {
    fn cache(&mut self) -> &mut CoeffCache<SvfSet> {
        &mut self.cache
    }
}

pub type SvfFilterState = SharedCoeffs<SvfSet, Taps>;

/// One engine sample of every lane. Each output in `taps` runs its own
/// sections; the other's are left as they stand.
#[allow(clippy::too_many_arguments)]
#[inline]
pub(crate) fn run(
    response: Response,
    lanes: usize,
    input: &PolySignal,
    params: &FilterParams,
    taps: Taps,
    sample_rate: f32,
    state: &mut SvfFilterState,
    lane_state: &mut [SvfLane],
    out: [&mut PolyOutput; 2],
) {
    state.refresh(params, lanes, sample_rate, lane_state, |c, r| {
        compute_coeffs(response, c, r, sample_rate, taps)
    });
    let [out12, out24] = out;
    for (i, lane) in lane_state.iter_mut().enumerate().take(lanes) {
        let c = state.coeffs(lane);
        let x = sanitize(input.get_value(i));
        if taps[0] {
            let [ic1, ic2] = &mut lane.db12;
            out12.set(i, svf_core::process(&c.db12, ic1, ic2, x));
        }
        if taps[1] {
            let [[a1, a2], [b1, b2]] = &mut lane.db24;
            let mid = svf_core::process(&c.db24[0], a1, a2, x);
            out24.set(i, c.gain24 * svf_core::process(&c.db24[1], b1, b2, mid));
        }
    }
}
