use deserr::Deserr;
use schemars::JsonSchema;

use std::ops::Range;

use modular_dsp_common::utils::rng::{LcgRng, seed_base};
use modular_dsp_common::utils::{CatmullRom, SchmittState, SchmittTrigger};
use modular_runtime::block_input::{self, InputScratch};
use modular_runtime::bounds::{Bounds, Settled};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::BoundsInputs;

/// Top of the speed curve, in Hz. `speed = 5` itself draws a fresh point every
/// sample at any engine rate, so held values are uniform.
const MAX_RATE_HZ: f32 = 48_000.0;

/// Octaves spanned by the speed curve: `speed` 0–5 sweeps the point rate
/// exponentially across this many octaves below the top rate, reaching
/// exactly 0 Hz at `speed = 0`.
const SPEED_OCTAVES: f32 = 24.0;

/// Width of the default ±5 V range. `amount = 5` spans this full width.
const NOMINAL_WIDTH: f32 = 10.0;

/// Mixed into the seed base for the sparse-depth stream.
const SPARSE_SEED_SALT: u64 = 0x5EED_5BA2_5E00_0001;

/// In sparse mode, the depth drawn for a point is `min(1, SPARSE_SCALE · a · u)`
/// with `a = amount / 5` and `u` uniform in [0, 1), so past `a = 1/3` a share
/// `1 − 1/(3a)` of the draws reach full depth.
const SPARSE_SCALE: f32 = 3.0;

/// Points per sample for a `speed` in 0–5. Below 5 the rate in Hz is the same
/// at every engine rate; 5 is exactly one point per sample.
#[inline]
fn speed_to_increment(speed: f32, sample_rate: f32) -> f32 {
    let s = speed.clamp(0.0, 5.0) / 5.0;
    if s >= 1.0 {
        return 1.0;
    }
    let curve = ((SPEED_OCTAVES * s).exp2() - 1.0) / (SPEED_OCTAVES.exp2() - 1.0);
    (curve * MAX_RATE_HZ / sample_rate).min(1.0)
}

/// How the random value moves the input.
#[derive(Clone, Copy, Debug, Deserr, JsonSchema, PartialEq, Eq, Connect)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
enum ErraticMode {
    /// add a random offset
    Shift,
    /// add a random offset, then clamp to [min, max]
    Clamp,
    /// move toward a random value in [min, max], clamped to it
    Blend,
}

#[params(reads_bounds = erratic_reads_bounds, settles = erratic_settle)]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount, BlockInputs)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct ErraticParams {
    #[input("signal to vary", type = audio, bounds)]
    input: PolySignal,
    #[input(
        "how far the variation reaches: at 5, shift moves up to half the range either way and blend jumps all the way to the random value; blend stops deepening past 5",
        type = control,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    amount: PolySignal,
    #[input("rising edge samples and holds the current random value", type = trig)]
    #[block_input(optional)]
    #[deserr(default)]
    trigger: Option<PolySignal>,
    #[input(
        "how fast the variation wanders: 0 frozen, 5 a fresh value every sample",
        type = control,
        default = 2.0,
        range = (0.0, 5.0),
    )]
    #[deserr(default)]
    speed: Option<PolySignal>,
    #[input(
        "leans the variation upward (positive) or downward (negative); ±5 makes it one-sided",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
    )]
    #[deserr(default)]
    bias: Option<PolySignal>,
    #[input(
        "bottom of the input's range",
        type = control,
        default = -5.0,
        default_doc = "the bottom of the input's range when it has one, otherwise -5",
        control_range = (-5.0, 5.0),
    )]
    #[block_input(optional)]
    #[deserr(default)]
    min: Option<PolySignal>,
    #[input(
        "top of the input's range",
        type = control,
        default = 5.0,
        default_doc = "the top of the input's range when it has one, otherwise 5",
        control_range = (-5.0, 5.0),
    )]
    #[block_input(optional)]
    #[deserr(default)]
    max: Option<PolySignal>,
    #[input(
        "how the random value moves the input; unset, blend when the input has a range and shift when not",
        bounding = (Clamp, Blend),
    )]
    #[serde(default)]
    #[deserr(default)]
    mode: Option<ErraticMode>,
    #[input(
        "draw a random depth per value: low amounts mostly stay near the input with rare big jumps, high amounts mostly jump"
    )]
    #[serde(default)]
    #[deserr(default)]
    sparse: bool,
    /// The mode an unset `mode` settles on when the patch is built.
    #[serde(skip)]
    #[deserr(skip)]
    #[schemars(skip)]
    settled_mode: Option<ErraticMode>,
}

impl ErraticParams {
    /// The mode in use: as set, or as settled for this patch.
    #[inline(always)]
    fn mode(&self) -> ErraticMode {
        self.mode
            .or(self.settled_mode)
            .unwrap_or(ErraticMode::Shift)
    }
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ErraticOutputs {
    #[output("output", "the varied signal", type = cv, bounds = input, default)]
    sample: PolyOutput,
}

#[derive(Default, Clone, Copy, SeedSide)]
struct ErraticLaneState {
    #[seed_side(keep)]
    rng: LcgRng,
    /// Drives `sparse_points` only, so `rng`'s sequence is the same with
    /// sparse on or off.
    #[seed_side(keep)]
    sparse_rng: LcgRng,
    /// Whether `rng` and `sparse_rng` have this lane's streams. A side a
    /// widening patch update adds keeps it unset, so it seeds its own
    /// streams while carrying on the left side's curve.
    #[seed_side(keep)]
    seeded: bool,
    /// Whether `points` and `sparse_points` hold this lane's first draws.
    drawn: bool,
    /// Position between `points[1]` and `points[2]`, in [0, 1). f64, so the
    /// tiny increments of low speeds still advance it near 1.
    phase: f64,
    /// The last four random points in [-1, 1], oldest first.
    points: [f32; 4],
    /// The curve through `points`, from the second toward the third.
    curve: CatmullRom,
    /// The last four sparse-depth draws in [0, 1], advanced alongside
    /// `points` while sparse is on.
    sparse_points: [f32; 4],
    sparse_curve: CatmullRom,
    trigger: SchmittTrigger,
    /// The held point and sparse draw.
    held: (f32, f32),
}

/// An unset `mode` blends when the input has a range and shifts when not.
fn erratic_settle(p: &mut ErraticParams, settled: &dyn Settled) {
    p.settled_mode = Some(p.mode.unwrap_or_else(|| {
        if p.inputs_bounded(settled) {
            ErraticMode::Blend
        } else {
            ErraticMode::Shift
        }
    }));
}

/// An unset `min` or `max` follows the input's range.
fn erratic_reads_bounds(p: &ErraticParams) -> Vec<&PolySignal> {
    if p.min.is_none() || p.max.is_none() {
        vec![&p.input]
    } else {
        Vec::new()
    }
}

/// The range an unset `min` and `max` read: the input's, or ±5 for an input
/// without one.
#[inline(always)]
fn input_range(input: Bounds) -> (f32, f32) {
    if input.swings() {
        (input.start, input.end)
    } else {
        (ErraticParams::MIN_DEFAULT, ErraticParams::MAX_DEFAULT)
    }
}

/// The bounds of a lane's output: its range, in the order it runs,
/// unless it shifts.
#[inline(always)]
fn output_bounds(min: f32, max: f32, mode: ErraticMode) -> Bounds {
    match mode {
        ErraticMode::Shift => Bounds::UNBOUNDED,
        ErraticMode::Clamp | ErraticMode::Blend => Bounds::new(min, max),
    }
}

/// One lane's inputs for one sample.
struct LaneInputs {
    input: f32,
    amount: f32,
    /// `None` when no trigger is connected.
    trigger: Option<f32>,
    speed: f32,
    bias: f32,
    min: f32,
    max: f32,
    mode: ErraticMode,
}

impl ErraticLaneState {
    /// Seed this lane's RNGs from a [`seed_base`] and its lane index.
    fn seed(&mut self, base: u64, lane: usize) {
        self.rng.seed(base, lane);
        self.sparse_rng.seed(base ^ SPARSE_SEED_SALT, lane);
        self.seeded = true;
    }

    /// Draw this lane's first four points.
    fn draw(&mut self) {
        self.points = std::array::from_fn(|_| self.rng.next_bipolar());
        self.sparse_points = std::array::from_fn(|_| self.sparse_rng.next_unit());
        self.curve = CatmullRom::new(self.points);
        self.sparse_curve = CatmullRom::new(self.sparse_points);
        self.drawn = true;
    }

    /// Advance one sample and return the randomised input.
    #[inline(always)]
    fn step(&mut self, f: LaneInputs, p: &ErraticParams, sample_rate: f32) -> f32 {
        let inc = speed_to_increment(f.speed, sample_rate);
        self.phase += f64::from(inc);
        if self.phase >= 1.0 {
            // At a point per sample the phase stays at 0, so the output steps
            // through the points themselves rather than a curve between them.
            self.phase = if inc >= 1.0 { 0.0 } else { self.phase - 1.0 };
            let [_, a, b, c] = self.points;
            self.points = [a, b, c, self.rng.next_bipolar()];
            self.curve = CatmullRom::new(self.points);
            if p.sparse {
                let [_, a, b, c] = self.sparse_points;
                self.sparse_points = [a, b, c, self.sparse_rng.next_unit()];
                self.sparse_curve = CatmullRom::new(self.sparse_points);
            }
        }
        let t = self.phase as f32;
        let u = if p.sparse {
            self.sparse_curve.at(t).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let wander = (self.curve.at(t).clamp(-1.0, 1.0), u);

        let (r, u) = match f.trigger {
            Some(trig) => {
                // The first sample latches too, so the hold starts at a random
                // value rather than at the input.
                let uninit = self.trigger.state == SchmittState::Uninitialized;
                if self.trigger.process(trig) || uninit {
                    self.held = wander;
                }
                self.held
            }
            None => wander,
        };

        let (lo_bound, hi_bound) = if f.max < f.min {
            (f.max, f.min)
        } else {
            (f.min, f.max)
        };
        let depth = f.amount.max(0.0) / 5.0;
        let depth = if p.sparse {
            (SPARSE_SCALE * depth * u).min(1.0)
        } else {
            depth
        };
        let bias = f.bias.clamp(-5.0, 5.0) / 5.0;

        let out = match f.mode {
            ErraticMode::Shift | ErraticMode::Clamp => {
                let half = depth * 5.0 * (hi_bound - lo_bound) / NOMINAL_WIDTH;
                let lo = -half * (1.0 - bias.max(0.0));
                let hi = half * (1.0 + bias.min(0.0));
                f.input + lo + (hi - lo) * (r + 1.0) * 0.5
            }
            ErraticMode::Blend => {
                // Bias narrows the target span toward the input from one side.
                let anchor = f.input.clamp(lo_bound, hi_bound);
                let lo = lo_bound + (anchor - lo_bound) * bias.max(0.0);
                let hi = hi_bound - (hi_bound - anchor) * (-bias).max(0.0);
                let target = lo + (hi - lo) * (r + 1.0) * 0.5;
                f.input + (target - f.input) * depth.min(1.0)
            }
        };
        match f.mode {
            ErraticMode::Shift => out,
            ErraticMode::Clamp | ErraticMode::Blend => out.clamp(lo_bound, hi_bound),
        }
    }
}

const ERRATIC_DOCS: ModuleDocs = ModuleDocs {
    summary: "Wandering random variation",
    description: "Adds a wandering random variation to a signal, shifting it or \
                  pulling it toward random values within its range, for movement that \
                  never quite repeats. Clamped or blended, a signal with a range keeps \
                  it, and one without stays within -5 to 5.",
    categories: &[ReferenceCategory::Random, ReferenceCategory::Modulation],
    sections: &[],
    examples: &[
        DocExample {
            title: "Tremolo that changes depth each beat",
            code: r#"
                keys: $saw('c3').amp(
                  $sine('4hz')
                    .range(2, 5)
                    .erratic(2, { trigger: $clock._beatTrigger }),
                )
            "#,
        },
        DocExample {
            title: "Pitch that drifts",
            code: "tone: $sine($c('a3').erratic(0.1, { speed: 1.5 }))",
        },
    ],
};

#[module(
    name = "$erratic",
    docs = ERRATIC_DOCS,
    patch_update,
    args(input, amount),
    block
)]
pub struct Erratic {
    outputs: ErraticOutputs,
    params: ErraticParams,
    lane_state: Box<[ErraticLaneState]>,
}

impl Erratic {
    fn update(&mut self, sample_rate: f32) {
        let p = &self.params;
        let mode = p.mode();
        let reads_bounds = p.min.is_none() || p.max.is_none();
        for lane in 0..self.lane_count() {
            let (lo, hi) = if reads_bounds {
                input_range(p.input.get_bounds(lane))
            } else {
                (0.0, 0.0)
            };
            let min = p.min.as_ref().map_or(lo, |min| min.get_value(lane));
            let max = p.max.as_ref().map_or(hi, |max| max.get_value(lane));
            let frame = LaneInputs {
                input: p.input.get_value(lane),
                amount: p.amount.get_value(lane),
                trigger: p.trigger.as_ref().map(|trigger| trigger.get_value(lane)),
                speed: p.speed.value_or(lane, ErraticParams::SPEED_DEFAULT),
                bias: p.bias.value_or(lane, ErraticParams::BIAS_DEFAULT),
                min,
                max,
                mode,
            };
            let value = self.lane_state[lane].step(frame, p, sample_rate);
            self.outputs.sample.set(lane, value);
            self.outputs
                .sample
                .set_bounds(lane, output_bounds(min, max, mode));
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut ErraticBlockOutputs,
        range: Range<usize>,
        sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        let mut scratch = Default::default();
        let p = &self.params;
        let mode = p.mode();
        let inputs = p.block_inputs(range.clone(), lanes, &mut scratch)?;
        // An unset range reads the input's, which holds still over the
        // range or sends the slots to `update`.
        let reads_bounds = p.min.is_none() || p.max.is_none();
        if reads_bounds
            && (0..lanes).any(|lane| p.input.block_bounds(range.clone(), lane).is_none())
        {
            return None;
        }
        let unset = |lane: usize| {
            input_range(
                p.input
                    .block_bounds(range.clone(), lane)
                    .unwrap_or(Bounds::UNBOUNDED),
            )
        };
        let (mut s_min, mut s_max) = (InputScratch::new(), InputScratch::new());
        let min = inputs.min.unwrap_or_else(|| {
            block_input::constant_row(range.clone(), lanes, &mut s_min, |lane| unset(lane).0)
        });
        let max = inputs.max.unwrap_or_else(|| {
            block_input::constant_row(range.clone(), lanes, &mut s_max, |lane| unset(lane).1)
        });
        block_input::map_bounds(
            &mut outputs.sample,
            range.clone(),
            [min, max],
            |_, [min, max]| Some(output_bounds(min, max, mode)),
        )?;
        for i in range {
            let [input, amount, speed, bias, min, max] = [
                &inputs.input,
                &inputs.amount,
                &inputs.speed,
                &inputs.bias,
                &min,
                &max,
            ]
            .map(|input| input.row(i));
            let trigger = inputs.trigger.as_ref().map(|input| input.row(i));
            for (lane, value) in outputs.sample.slot_mut(i).iter_mut().enumerate() {
                let frame = LaneInputs {
                    input: input[lane],
                    amount: amount[lane],
                    trigger: trigger.map(|row| row[lane]),
                    speed: speed[lane],
                    bias: bias[lane],
                    min: min[lane],
                    max: max[lane],
                    mode,
                };
                *value = self.lane_state[lane].step(frame, p, sample_rate);
            }
        }
        Some(())
    }
}

impl modular_runtime::types::PatchUpdateHandler for Erratic {
    /// Seeds each unseeded lane off the module's stable heap address, then
    /// draws the first points of a lane with none. The per-lane flags ride
    /// `transfer_state_from`, so a running lane keeps its sequence across
    /// patch updates while newly added lanes still get distinct streams.
    fn on_patch_update(&mut self) {
        let base = seed_base(self);
        for (lane, state) in self.lane_state.iter_mut().enumerate() {
            if !state.seeded {
                state.seed(base, lane);
            }
            if !state.drawn {
                state.draw();
            }
        }
    }
}

message_handlers!(impl Erratic {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::{OutputStruct, PatchUpdateHandler, Signal};

    const SR: f32 = 48_000.0;

    fn volts(v: f32) -> PolySignal {
        PolySignal::mono(Signal::Volts(v))
    }

    fn params(input: f32, amount: f32, speed: f32, bias: f32) -> ErraticParams {
        ErraticParams {
            input: volts(input),
            amount: volts(amount),
            trigger: None,
            speed: Some(volts(speed)),
            bias: Some(volts(bias)),
            min: None,
            max: None,
            mode: Some(ErraticMode::Shift),
            sparse: false,
            settled_mode: None,
        }
    }

    fn make(params: ErraticParams) -> Erratic {
        let lanes = __erratic_derive_lane_count(&params);
        let mut outputs = ErraticOutputs::default();
        outputs.set_all_lanes(lanes);
        let mut m = Erratic {
            params,
            outputs,
            lane_state: vec![ErraticLaneState::default(); lanes].into_boxed_slice(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        m.on_patch_update();
        m
    }

    fn run(m: &mut Erratic, n: usize) -> Vec<f32> {
        run_at(m, n, SR)
    }

    fn run_at(m: &mut Erratic, n: usize, sample_rate: f32) -> Vec<f32> {
        (0..n)
            .map(|_| {
                m.update(sample_rate);
                m.outputs.sample.get(0)
            })
            .collect()
    }

    /// Share of `xs` in each of `bins` equal bins across [lo, hi].
    fn histogram(xs: &[f32], lo: f32, hi: f32, bins: usize) -> Vec<f32> {
        let mut counts = vec![0usize; bins];
        for &x in xs {
            let i = ((x - lo) / (hi - lo) * bins as f32) as usize;
            counts[i.min(bins - 1)] += 1;
        }
        counts
            .into_iter()
            .map(|c| c as f32 / xs.len() as f32)
            .collect()
    }

    fn bounds(xs: &[f32]) -> (f32, f32) {
        xs.iter()
            .fold((f32::MAX, f32::MIN), |(lo, hi), &x| (lo.min(x), hi.max(x)))
    }

    #[test]
    fn zero_amount_passes_input_through() {
        let mut m = make(params(1.25, 0.0, 5.0, 0.0));
        assert!(run(&mut m, 256).iter().all(|&x| x == 1.25));
    }

    #[test]
    fn zero_speed_is_immobile() {
        let mut m = make(params(0.0, 5.0, 0.0, 0.0));
        let xs = run(&mut m, 4096);
        assert!(xs.iter().all(|&x| x == xs[0]));
    }

    #[test]
    fn full_speed_draws_a_new_point_every_sample() {
        let mut m = make(params(0.0, 5.0, 5.0, 0.0));
        let xs = run(&mut m, 1024);
        assert!(xs.windows(2).all(|w| w[0] != w[1]));
        let (lo, hi) = bounds(&xs);
        assert!(
            lo < -4.0 && hi > 4.0,
            "white noise should fill ±5: {lo}..{hi}"
        );
    }

    #[test]
    fn shift_scales_with_range_width() {
        let mut p = params(-2.0, 5.0, 5.0, 0.0);
        p.min = Some(volts(-3.0));
        p.max = Some(volts(-1.0));
        let mut m = make(p);
        let (lo, hi) = bounds(&run(&mut m, 4096));
        assert!(lo >= -3.0 && hi <= -1.0, "{lo}..{hi}");
        assert!(lo < -2.9 && hi > -1.1, "{lo}..{hi}");
    }

    #[test]
    fn bias_makes_shift_one_sided() {
        let mut up = make(params(0.0, 2.5, 5.0, 5.0));
        let (lo, hi) = bounds(&run(&mut up, 4096));
        assert!(lo >= 0.0 && hi <= 2.5 && hi > 2.4, "{lo}..{hi}");

        let mut down = make(params(0.0, 2.5, 5.0, -2.5));
        let (lo, hi) = bounds(&run(&mut down, 4096));
        assert!(
            (-2.5..-2.4).contains(&lo) && hi <= 1.25 && hi > 1.15,
            "{lo}..{hi}"
        );
    }

    #[test]
    fn clamp_holds_output_in_range() {
        let mut p = params(4.5, 5.0, 5.0, 5.0);
        p.min = Some(volts(0.0));
        p.max = Some(volts(5.0));
        p.mode = Some(ErraticMode::Clamp);
        let mut m = make(p);
        let (lo, hi) = bounds(&run(&mut m, 1024));
        assert!(lo >= 4.5 && hi <= 5.0, "{lo}..{hi}");
    }

    #[test]
    fn trigger_holds_shift_between_edges() {
        let mut p = params(0.0, 5.0, 5.0, 0.0);
        p.trigger = Some(volts(0.0));
        let mut m = make(p);
        let xs = run(&mut m, 512);
        assert!(xs.iter().all(|&x| x == xs[0]));

        m.params.trigger = Some(volts(5.0));
        let after = run(&mut m, 512);
        assert_ne!(after[0], xs[0]);
        assert!(after.iter().all(|&x| x == after[0]));
    }

    /// `process_block` over ranges of varying length matches `update` sample
    /// for sample, from the same seeded state, with per-lane constants and a
    /// trigger that rises mid-run.
    #[test]
    fn block_path_matches_update() {
        let poly = |vs: &[f32]| {
            PolySignal::poly(&vs.iter().map(|&v| Signal::Volts(v)).collect::<Vec<_>>())
        };
        let mut p = params(0.0, 0.0, 0.0, 0.0);
        p.input = poly(&[0.1, -0.2, 0.3, 4.9]);
        p.amount = poly(&[1.0, 2.5, 5.0, 3.0]);
        p.speed = Some(poly(&[2.0, 3.5, 4.5, 5.0]));
        p.bias = Some(poly(&[0.0, 2.0, -3.0, 5.0]));
        p.min = Some(poly(&[-5.0, 0.0, -3.0, 0.0]));
        p.max = Some(poly(&[5.0, 1.0, -1.0, 5.0]));
        let cases = [false, true].into_iter().flat_map(|trigger| {
            [ErraticMode::Shift, ErraticMode::Clamp, ErraticMode::Blend]
                .into_iter()
                .flat_map(move |mode| [false, true].map(|sparse| (trigger, mode, sparse)))
        });
        for (trigger, mode, sparse) in cases {
            let mut p = p.clone();
            p.trigger = trigger.then(|| volts(0.0));
            p.mode = Some(mode);
            p.sparse = sparse;
            let mut sample = make(p.clone());
            let mut block = make(p);
            block.lane_state.copy_from_slice(&sample.lane_state);

            let lanes = sample.lane_count();
            let mut outputs = ErraticBlockOutputs::new(64, lanes, false);
            let mut expected = Vec::new();
            let mut actual = Vec::new();
            for (n, len) in [1, 9, 1, 30, 23].into_iter().cycle().take(20).enumerate() {
                let start = n % 3 * 2;
                if trigger {
                    let level = volts(if n % 4 < 2 { 0.0 } else { 5.0 });
                    sample.params.trigger = Some(level.clone());
                    block.params.trigger = Some(level);
                }
                for _ in 0..len {
                    sample.update(SR);
                    expected.extend((0..lanes).map(|lane| sample.outputs.sample.get(lane)));
                }
                block
                    .process_block(&mut outputs, start..start + len, SR)
                    .unwrap();
                actual
                    .extend((start..start + len).flat_map(|i| outputs.sample.slot_mut(i).to_vec()));
            }
            assert!(expected.windows(2).any(|w| w[0] != w[1]));
            assert_eq!(
                actual, expected,
                "trigger connected: {trigger}, {mode:?}, sparse: {sparse}"
            );
        }
    }

    /// A speed whose per-sample increment is below an f32 step near 1 still
    /// moves the shift at its full rate.
    #[test]
    fn low_speed_keeps_moving() {
        let speed = 0.1;
        let mut m = make(params(0.0, 5.0, speed, 0.0));
        m.lane_state[0].phase = 0.75;
        let samples = 48_000;
        run(&mut m, samples);
        let expected = 0.75 + f64::from(speed_to_increment(speed, SR)) * samples as f64;
        assert!((m.lane_state[0].phase - expected).abs() < 1e-9);
    }

    #[test]
    fn speed_curve_endpoints() {
        for sample_rate in [44_100.0, SR, 96_000.0] {
            assert_eq!(speed_to_increment(0.0, sample_rate), 0.0);
            assert_eq!(speed_to_increment(5.0, sample_rate), 1.0);
        }
        let near_top = speed_to_increment(4.9, SR) * SR;
        assert!(near_top < MAX_RATE_HZ && near_top > MAX_RATE_HZ / 2.0);
    }

    #[test]
    fn point_rate_is_independent_of_sample_rate() {
        for speed in [1.0, 2.0, 4.0, 4.9] {
            let hz = speed_to_increment(speed, SR) * SR;
            let hz_96k = speed_to_increment(speed, 96_000.0) * 96_000.0;
            assert!(
                (hz - hz_96k).abs() <= hz * 1e-5,
                "speed {speed}: {hz} vs {hz_96k}"
            );
        }
    }

    /// The main point sequence is the same whether sparse is on or off.
    #[test]
    fn sparse_leaves_the_point_sequence_alone() {
        let mut p = params(0.0, 5.0, 5.0, 0.0);
        let mut dense = make(p.clone());
        p.sparse = true;
        let mut sparse = make(p);
        sparse.lane_state[0].rng = dense.lane_state[0].rng;
        sparse.lane_state[0].points = dense.lane_state[0].points;
        sparse.lane_state[0].curve = dense.lane_state[0].curve;
        for _ in 0..256 {
            dense.update(SR);
            sparse.update(SR);
            assert_eq!(dense.lane_state[0].points, sparse.lane_state[0].points);
        }
    }

    /// At an engine rate above [`MAX_RATE_HZ`], speed 5 still draws a fresh
    /// point every sample, even when the phase sat mid-curve beforehand.
    #[test]
    fn full_speed_draws_fresh_points_at_high_sample_rates() {
        let mut m = make(params(0.0, 5.0, 5.0, 0.0));
        m.lane_state[0].phase = 0.4;
        run_at(&mut m, 4, 96_000.0);
        let state = m.lane_state[0];
        assert_eq!(state.phase, 0.0);
        assert!((m.outputs.sample.get(0) - 5.0 * state.points[1]).abs() < 1e-5);
    }

    #[test]
    fn blend_pulls_toward_a_uniform_point_in_range() {
        let mut p = params(4.0, 5.0, 5.0, 0.0);
        p.mode = Some(ErraticMode::Blend);
        p.min = Some(volts(0.0));
        p.max = Some(volts(5.0));
        let xs = run(&mut make(p.clone()), 100_000);
        let (lo, hi) = bounds(&xs);
        assert!(lo >= 0.0 && hi <= 5.0, "{lo}..{hi}");
        for share in histogram(&xs, 0.0, 5.0, 10) {
            assert!((share - 0.1).abs() < 0.01, "not uniform: {share}");
        }

        p.amount = volts(2.5);
        let (lo, hi) = bounds(&run(&mut make(p), 100_000));
        assert!(
            (lo - 2.0).abs() < 0.01 && (hi - 4.5).abs() < 0.01,
            "{lo}..{hi}"
        );
    }

    #[test]
    fn blend_bias_targets_one_side_of_the_input() {
        let mut p = params(1.0, 5.0, 5.0, 5.0);
        p.mode = Some(ErraticMode::Blend);
        let (lo, hi) = bounds(&run(&mut make(p.clone()), 10_000));
        assert!((1.0..1.1).contains(&lo) && hi > 4.9, "{lo}..{hi}");

        p.bias = Some(volts(-5.0));
        let (lo, hi) = bounds(&run(&mut make(p), 10_000));
        assert!(lo < -4.9 && hi <= 1.0 && hi > 0.9, "{lo}..{hi}");
    }

    /// Sparse depth is `min(1, 3a·u)`: at full amount two thirds of the draws
    /// land at full depth and the rest spread evenly below it.
    #[test]
    fn sparse_draws_full_depth_for_a_share_of_points() {
        let mut p = params(0.0, 5.0, 5.0, 5.0);
        p.mode = Some(ErraticMode::Blend);
        p.min = Some(volts(0.0));
        p.max = Some(volts(1.0));
        p.sparse = true;
        let mut m = make(p);
        let n = 100_000;
        let mut full = 0;
        for _ in 0..n {
            m.update(SR);
            let state = m.lane_state[0];
            let target = (state.points[1] + 1.0) * 0.5;
            let out = m.outputs.sample.get(0);
            if (out - target).abs() < 1e-6 {
                full += 1;
            }
        }
        let share = full as f32 / n as f32;
        assert!((share - 2.0 / 3.0).abs() < 0.01, "{share}");
    }

    /// Sparse amount 1 peaks at ±3 V, like dense amount 3, but concentrates
    /// near the input: within 0.5 V for a share `c(1 − ln c)` with `c = 1/6`,
    /// against 1/6 for the dense shift.
    #[test]
    fn sparse_shift_mostly_stays_near_the_input() {
        let mut p = params(0.0, 1.0, 5.0, 0.0);
        p.sparse = true;
        let sparse = run(&mut make(p), 100_000);
        let dense = run(&mut make(params(0.0, 3.0, 5.0, 0.0)), 100_000);
        let near =
            |xs: &[f32]| xs.iter().filter(|x| x.abs() < 0.5).count() as f32 / xs.len() as f32;
        let c: f32 = 1.0 / 6.0;
        assert!((near(&dense) - c).abs() < 0.01, "{}", near(&dense));
        assert!(
            (near(&sparse) - c * (1.0 - c.ln())).abs() < 0.01,
            "{}",
            near(&sparse)
        );
        let (lo, hi) = bounds(&sparse);
        assert!(
            lo < -2.9 && hi > 2.9 && lo >= -3.0 && hi <= 3.0,
            "{lo}..{hi}"
        );
    }
}
