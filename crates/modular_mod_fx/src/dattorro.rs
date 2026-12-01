//! Dattorro reverb module.
//!
//! Implements Jon Dattorro's plate reverberator algorithm from
//! "Effect Design Part 1: Reverberator and Other Filters" (JAES, 1997).

use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::dc_blocker::DcBlocker;
use modular_dsp_common::utils::delay_line::DelayLine;
use modular_dsp_common::utils::{map_range, sanitize};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{LaneSum, LaneSumExt, PairSignal, PolyOutput};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::SwapGlide;

// ─── Dattorro delay lengths (reference sample rate: 29761 Hz) ────────────────

const REF_SAMPLE_RATE: f32 = 29761.0;

// Input diffuser allpass delay lengths
const INPUT_DIFF_1: f32 = 142.0;
const INPUT_DIFF_2: f32 = 107.0;
const INPUT_DIFF_3: f32 = 379.0;
const INPUT_DIFF_4: f32 = 277.0;

// Tank decay diffusion allpass delay lengths
const DECAY_DIFF_1: f32 = 672.0;
const DECAY_DIFF_2: f32 = 908.0;

// Tank delay line lengths
const TANK_DELAY_1: f32 = 4453.0;
const TANK_DELAY_2: f32 = 4217.0;

// Output tap positions (from Dattorro's Table 1)
// Left output taps
const TAP_L1: f32 = 266.0;
const TAP_L2: f32 = 2974.0;
const TAP_L3: f32 = 1913.0;
const TAP_L4: f32 = 1996.0;
const TAP_L5: f32 = 1990.0;
const TAP_L6: f32 = 187.0;
const TAP_L7: f32 = 1066.0;

// Right output taps
const TAP_R1: f32 = 353.0;
const TAP_R2: f32 = 3627.0;
const TAP_R3: f32 = 1228.0;
const TAP_R4: f32 = 2673.0;
const TAP_R5: f32 = 2111.0;
const TAP_R6: f32 = 335.0;
const TAP_R7: f32 = 121.0;

// Maximum predelay in seconds
const MAX_PREDELAY_SECS: f32 = 0.5;

// Modulation excursion depth at the reference sample rate (in samples).
// From Dattorro's paper: the internal LFO sweeps the decay diffusion
// allpass delay lengths by ±16 samples at 29761 Hz (~0.54ms).
const REF_MOD_EXCURSION: f32 = 16.0;

/// Scale a reference delay length to the actual sample rate, then multiply
/// by the size factor. Returns an integer sample count.
#[inline]
fn scale_delay(ref_samples: f32, sample_rate: f32, size: f32) -> usize {
    ((ref_samples * sample_rate / REF_SAMPLE_RATE) * size).round() as usize
}

/// Like [`scale_delay`] but returns a fractional sample count for use with
/// `read_linear` / `allpass_linear`, avoiding zipper noise when `size`
/// changes continuously.
#[inline]
fn scale_delay_f(ref_samples: f32, sample_rate: f32, size: f32) -> f32 {
    (ref_samples * sample_rate / REF_SAMPLE_RATE) * size
}

// ─── Params ──────────────────────────────────────────────────────────────────

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct DattorroParams {
    #[input(
        "signal to reverberate: every lane's left side feeds the left and its right side the right, and a mono lane feeds both",
        type = audio,
    )]
    input: PairSignal,
    #[input(
        "how long the tail rings: -5 shortest, +5 almost endless",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    decay: Option<LaneSum>,
    #[input(
        "how fast the tail darkens: -5 bright, +5 muffled",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    damping: Option<LaneSum>,
    #[input(
        "room size, from 0.25× (-5) to 2× (+5) the plate's delay lengths",
        type = control,
        default = 0.0,
        range = (-5.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    size: Option<LaneSum>,
    #[input(
        "gap before the reverb starts, in seconds",
        type = control,
        default = 0.0,
        range = (0.0, 0.5),
        fold,
    )]
    #[deserr(default)]
    predelay: Option<LaneSum>,
    #[input(
        "how quickly the onset smears into a wash: 0 distinct echoes, 5 smoothest",
        type = control,
        default = 3.5,
        range = (0.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    diffusion: Option<LaneSum>,
    #[input(
        "wobbles the tank's delay times to soften metallic ringing; patch an LFO here, where ±5 V sways them about ±0.5 ms",
        type = control,
        default = 0.0,
        control_range = (-5.0, 5.0),
        fold,
    )]
    #[deserr(default)]
    modulation: Option<LaneSum>,
}

// ─── Outputs ─────────────────────────────────────────────────────────────────

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct DattorroOutputs {
    #[output(
        "output",
        "stereo reverb, fully wet, as one stereo lane",
        type = cv,
        default
    )]
    sample: PolyOutput,
}

// ─── State ───────────────────────────────────────────────────────────────────

/// Pre-allocated state for the Dattorro reverb tank.
///
/// All `DelayLine`s default to empty and are allocated in `init()`.
#[derive(Default)]
struct DattorroState {
    // Predelay
    predelay_l: DelayLine,
    predelay_r: DelayLine,

    // Input diffusers (4 cascaded allpass filters)
    input_diff: [DelayLine; 4],

    // Tank: left path
    decay_diff_l: DelayLine,
    tank_delay_l: DelayLine,
    damp_state_l: f32,

    // Tank: right path
    decay_diff_r: DelayLine,
    tank_delay_r: DelayLine,
    damp_state_r: f32,

    // Cross-feedback
    feedback_l: f32,
    feedback_r: f32,

    // Patch-update glides. Size and predelay set delay lengths, whose jumps
    // recirculate through the feedback loop.
    smoothed_size: SwapGlide,
    smoothed_predelay: SwapGlide,
    // Decay diffusion allpass gains sit inside the feedback loop.
    smoothed_decay_diff_1: SwapGlide,
    smoothed_decay_diff_2: SwapGlide,

    // Output tap positions, scaled by sample rate only (NOT by size).
    // Taps are fixed positions into the delay lines, unaffected by the
    // size parameter. This avoids 14 simultaneously-moving read heads
    // that create massive discontinuities when size changes.
    tap_l: [f32; 7],
    tap_r: [f32; 7],

    // DC blocking high-pass filters on the output (20 Hz cutoff).
    // Prevents DC offset accumulation in the feedback loop.
    dc_blocker_l: DcBlocker,
    dc_blocker_r: DcBlocker,
    dc_block_coeff: f32,

    // Per-volt modulation excursion in samples. Constant for the module's
    // lifetime (depends only on sample rate); multiplied by the live mod input.
    mod_excursion_scale: f32,
}

// ─── Module ──────────────────────────────────────────────────────────────────

const DATTORRO_DOCS: ModuleDocs = ModuleDocs {
    summary: "Classic plate reverb",
    description: "The classic Dattorro plate: a bright, smooth stereo tail that suits vocals, \
                  plucks and drums. Output is fully wet, so blend it with `.wet(mix)` or \
                  send to it from a bus.",
    categories: &[ReferenceCategory::Effect],
    sections: &[],
    examples: &[DocExample {
        title: "Plucks in a big plate",
        code: r#"
            melody: $sine(notes := $`c4 eb4 g4 bb4`)
              .amp($perc(notes, { decay: 0.2 }))
              .dattorro({ decay: 3 }).wet(2)
        "#,
    }],
};

#[module(
    name = "$dattorro", stereo = stereo,
    docs = DATTORRO_DOCS,
    lanes = 1,
    has_init,
    args(input)
)]
pub struct Dattorro {
    outputs: DattorroOutputs,
    state: DattorroState,
    params: DattorroParams,
}

impl Dattorro {
    /// Allocate all delay lines based on the sample rate.
    /// Called once at construction time on the main thread.
    fn init(&mut self, sample_rate: f32) {
        self.state.mod_excursion_scale = (REF_MOD_EXCURSION * sample_rate / REF_SAMPLE_RATE) / 5.0;

        // Use a generous size multiplier for allocation so that the size
        // param can scale delay lengths up at runtime without exceeding capacity.
        let max_size = 2.5;

        // Predelay: up to MAX_PREDELAY_SECS
        let max_predelay = (MAX_PREDELAY_SECS * sample_rate).ceil() as usize;
        self.state.predelay_l = DelayLine::new(max_predelay);
        self.state.predelay_r = DelayLine::new(max_predelay);

        // Input diffusers
        let input_diff_lengths = [INPUT_DIFF_1, INPUT_DIFF_2, INPUT_DIFF_3, INPUT_DIFF_4];
        for (i, &ref_len) in input_diff_lengths.iter().enumerate() {
            let max_len = scale_delay(ref_len, sample_rate, max_size);
            self.state.input_diff[i] = DelayLine::new(max_len.max(1));
        }

        // Tank
        self.state.decay_diff_l =
            DelayLine::new(scale_delay(DECAY_DIFF_1, sample_rate, max_size).max(1));
        self.state.tank_delay_l =
            DelayLine::new(scale_delay(TANK_DELAY_1, sample_rate, max_size).max(1));
        self.state.decay_diff_r =
            DelayLine::new(scale_delay(DECAY_DIFF_2, sample_rate, max_size).max(1));
        self.state.tank_delay_r =
            DelayLine::new(scale_delay(TANK_DELAY_2, sample_rate, max_size).max(1));

        // Cache output tap positions — scaled by sample rate only, NOT size.
        // Taps are fixed read offsets into the delay lines so they don't
        // move when size changes.
        let sr_scale = sample_rate / REF_SAMPLE_RATE;
        self.state.tap_l = [
            TAP_L1 * sr_scale,
            TAP_L2 * sr_scale,
            TAP_L3 * sr_scale,
            TAP_L4 * sr_scale,
            TAP_L5 * sr_scale,
            TAP_L6 * sr_scale,
            TAP_L7 * sr_scale,
        ];
        self.state.tap_r = [
            TAP_R1 * sr_scale,
            TAP_R2 * sr_scale,
            TAP_R3 * sr_scale,
            TAP_R4 * sr_scale,
            TAP_R5 * sr_scale,
            TAP_R6 * sr_scale,
            TAP_R7 * sr_scale,
        ];

        // DC blocking coefficient: one-pole HPF at ~20 Hz
        // coeff = 1 - (2π * fc / sr)
        let dc_fc = 20.0_f32;
        self.state.dc_block_coeff = 1.0 - (std::f32::consts::TAU * dc_fc / sample_rate);
    }

    fn update(&mut self, sample_rate: f32) {
        // ── Read parameters ──────────────────────────────────────────────

        // Map bipolar -5..5 to algorithm coefficients (clamped for safety)
        let decay_v = self.params.decay.value_or(0.0);
        let decay_coeff = map_range(decay_v, -5.0, 5.0, 0.0, 0.9995).clamp(0.0, 0.9995);

        let damp_v = self.params.damping.value_or(0.0);
        // Higher damping voltage = more damping = lower bandwidth
        let bandwidth = map_range(damp_v, -5.0, 5.0, 0.9999, 0.1).clamp(0.1, 0.9999);

        let size_v = self.params.size.value_or(0.0);
        let size_raw = map_range(size_v, -5.0, 5.0, 0.25, 2.0).clamp(0.25, 2.0);
        self.state
            .smoothed_size
            .update(size_raw, self.params.size.glide_mark(), sample_rate);
        let size = *self.state.smoothed_size;

        let predelay_secs = self
            .params
            .predelay
            .value_or(0.0)
            .clamp(0.0, MAX_PREDELAY_SECS);
        let predelay_raw = predelay_secs * sample_rate;
        self.state.smoothed_predelay.update(
            predelay_raw,
            self.params.predelay.glide_mark(),
            sample_rate,
        );
        let predelay_samples = *self.state.smoothed_predelay;

        let diff_v = self.params.diffusion.value_or(3.5);
        let input_diff_coeff = map_range(diff_v, 0.0, 5.0, 0.0, 0.75).clamp(0.0, 0.75);
        let decay_diff_1_coeff = map_range(diff_v, 0.0, 5.0, 0.0, 0.70).clamp(0.0, 0.70);
        self.state.smoothed_decay_diff_1.update(
            decay_diff_1_coeff,
            self.params.diffusion.glide_mark(),
            sample_rate,
        );
        let decay_diff_1_coeff = *self.state.smoothed_decay_diff_1;

        let decay_diff_2_coeff = map_range(diff_v, 0.0, 5.0, 0.0, 0.50).clamp(0.0, 0.50);
        self.state.smoothed_decay_diff_2.update(
            decay_diff_2_coeff,
            self.params.diffusion.glide_mark(),
            sample_rate,
        );
        let decay_diff_2_coeff = *self.state.smoothed_decay_diff_2;

        // Modulation: convert voltage to delay excursion in samples.
        // Same excursion applied to both L/R decay diffusion — the user can wire
        // different LFOs to separate $dattorro instances for quadrature stereo effects.
        let mod_v = self.params.modulation.value_or(0.0);
        let mod_excursion = mod_v * self.state.mod_excursion_scale;

        // ── Sum each side over the lanes ─────────────────────────────────

        let [left_in, right_in] = self.params.input.sum_sides();

        // ── Predelay ─────────────────────────────────────────────────────

        self.state.predelay_l.write(left_in);
        let left_predelayed = self.state.predelay_l.read_linear(predelay_samples);

        self.state.predelay_r.write(right_in);
        let right_predelayed = self.state.predelay_r.read_linear(predelay_samples);

        // Sum to mono for input diffusers
        let mono_in = (left_predelayed + right_predelayed) * 0.5;

        // ── Input diffusion (4 cascaded allpass filters) ─────────────────

        let diff_delays = [INPUT_DIFF_1, INPUT_DIFF_2, INPUT_DIFF_3, INPUT_DIFF_4];
        let mut diffused = mono_in;
        for (i, &ref_len) in diff_delays.iter().enumerate() {
            let delay = scale_delay_f(ref_len, sample_rate, size).max(1.0);
            diffused = self.state.input_diff[i].allpass_linear(diffused, delay, input_diff_coeff);
        }

        // ── Tank processing ──────────────────────────────────────────────

        // Left tank: input = diffused + right feedback
        let left_tank_in = diffused + self.state.feedback_r * decay_coeff;

        // Decay diffusion allpass (left) — fractional delay for modulation
        let dd_l_base = scale_delay_f(DECAY_DIFF_1, sample_rate, size);
        let dd_l_delay = (dd_l_base + mod_excursion).max(1.0);
        let left_after_ap =
            self.state
                .decay_diff_l
                .allpass_linear(left_tank_in, dd_l_delay, -decay_diff_1_coeff);

        // Delay line (left)
        self.state.tank_delay_l.write(left_after_ap);
        let td_l_delay = scale_delay_f(TANK_DELAY_1, sample_rate, size).max(1.0);
        let left_tank_out = self.state.tank_delay_l.read_linear(td_l_delay);

        // Damping (one-pole lowpass) — the state is sanitized every sample so a
        // non-finite input cannot lodge in the tank recursion.
        self.state.damp_state_l =
            sanitize(left_tank_out * bandwidth + self.state.damp_state_l * (1.0 - bandwidth));
        let left_damped = self.state.damp_state_l;

        // Right tank: input = diffused + left feedback
        let right_tank_in = diffused + self.state.feedback_l * decay_coeff;

        // Decay diffusion allpass (right) — fractional delay for modulation
        let dd_r_base = scale_delay_f(DECAY_DIFF_2, sample_rate, size);
        let dd_r_delay = (dd_r_base + mod_excursion).max(1.0);
        let right_after_ap =
            self.state
                .decay_diff_r
                .allpass_linear(right_tank_in, dd_r_delay, -decay_diff_2_coeff);

        // Delay line (right)
        self.state.tank_delay_r.write(right_after_ap);
        let td_r_delay = scale_delay_f(TANK_DELAY_2, sample_rate, size).max(1.0);
        let right_tank_out = self.state.tank_delay_r.read_linear(td_r_delay);

        // Damping (one-pole lowpass)
        self.state.damp_state_r =
            sanitize(right_tank_out * bandwidth + self.state.damp_state_r * (1.0 - bandwidth));
        let right_damped = self.state.damp_state_r;

        // Store feedback (cross-coupled)
        self.state.feedback_l = left_damped * decay_coeff;
        self.state.feedback_r = right_damped * decay_coeff;

        // ── Output taps (fixed positions, sample-rate-scaled only) ─────
        //
        // Output tap positions are NOT scaled by the `size` parameter.
        // This is critical because scaling 14 tap positions simultaneously
        // by a changing `size` creates massive discontinuities in the
        // output sum.  The tank delay lengths already change with `size`
        // (affecting the reverb character), but the output observation
        // points stay fixed.
        let tl = &self.state.tap_l;
        let tr = &self.state.tap_r;

        let left_out = self.state.tank_delay_l.read_linear(tl[0])
            + self.state.tank_delay_l.read_linear(tl[1])
            - self.state.decay_diff_r.read_linear(tl[2])
            + self.state.tank_delay_r.read_linear(tl[3])
            - self.state.tank_delay_l.read_linear(tl[4])
            - self.state.decay_diff_l.read_linear(tl[5])
            - self.state.tank_delay_l.read_linear(tl[6]);

        let right_out = self.state.tank_delay_r.read_linear(tr[0])
            + self.state.tank_delay_r.read_linear(tr[1])
            - self.state.decay_diff_l.read_linear(tr[2])
            + self.state.tank_delay_l.read_linear(tr[3])
            - self.state.tank_delay_r.read_linear(tr[4])
            - self.state.decay_diff_r.read_linear(tr[5])
            - self.state.tank_delay_r.read_linear(tr[6]);

        // DC blocking (one-pole high-pass at ~20 Hz) — prevents DC offset
        // accumulation that the feedback loop can amplify.
        // y[n] = x[n] - x[n-1] + coeff * y[n-1]
        let c = self.state.dc_block_coeff;
        let left_ac = self.state.dc_blocker_l.process(left_out, c);
        let right_ac = self.state.dc_blocker_r.process(right_out, c);

        // Scale output (0.6 factor to prevent clipping with dense input)
        let output_gain = 0.6;
        self.outputs.sample.set(0, left_ac * output_gain);
        self.outputs.sample.set(1, right_ac * output_gain);
    }
}

message_handlers!(impl Dattorro {});

#[cfg(test)]
mod tests {
    use modular_runtime::params::DeserializedParams;
    use modular_runtime::types::Sampleable;
    use serde_json::json;

    const SAMPLE_RATE: f32 = 48000.0;
    const DEFAULT_PORT: &str = "output";
    /// Block size used at construction by every test in this module. Bumping
    /// this exercises the wrapper's per-block dispatch — the collect helper
    /// walks all `TEST_BLOCK_SIZE` slots between `start_block` calls.
    const TEST_BLOCK_SIZE: usize = 1;

    fn make_dattorro(params: serde_json::Value) -> Box<dyn Sampleable> {
        let mut constructors = std::collections::HashMap::new();
        crate::install_constructors(&mut constructors);
        let mut deserializers = std::collections::HashMap::new();
        crate::install_params_deserializers(&mut deserializers);
        let deserializer = deserializers.get("$dattorro").unwrap();
        let mut cached = deserializer(params).unwrap();
        // Built as a patch builds a stereo module: one lane of two sides, with
        // each input lane on both sides, as a mono producer reaches it.
        cached
            .params
            .expand_lanes(&modular_runtime::types::LaneExpansion {
                channels: 2,
                producer: &|_, _| 1,
            });
        let deserialized = DeserializedParams {
            params: cached.params,
            lane_count: cached.lane_count * 2,
            f64_inputs: false,
            channels: 2,
        };
        constructors.get("$dattorro").unwrap()(
            "test-dattorro",
            SAMPLE_RATE,
            deserialized,
            TEST_BLOCK_SIZE,
            modular_runtime::types::ProcessingMode::Block,
        )
        .unwrap()
    }

    fn collect_stereo(module: &dyn Sampleable, n: usize) -> (Vec<f32>, Vec<f32>) {
        let mut left = Vec::with_capacity(n);
        let mut right = Vec::with_capacity(n);
        let mut produced = 0;
        while produced < n {
            module.start_block();
            module.ensure_processed();
            let take = TEST_BLOCK_SIZE.min(n - produced);
            for slot in 0..take {
                left.push(module.get_value_at(DEFAULT_PORT, 0, slot));
                right.push(module.get_value_at(DEFAULT_PORT, 1, slot));
            }
            produced += take;
        }
        (left, right)
    }

    /// Helper to build params JSON with only `input` required; all others optional.
    fn dattorro_params(overrides: serde_json::Value) -> serde_json::Value {
        let mut base = json!({ "input": 0.0 });
        if let (Some(base_map), Some(over_map)) = (base.as_object_mut(), overrides.as_object()) {
            for (k, v) in over_map {
                base_map.insert(k.clone(), v.clone());
            }
        }
        base
    }

    #[test]
    fn recovers_after_non_finite_input() {
        // A non-finite input sample must not lodge in the tank's recursive
        // state: once the input is finite again, the reverb builds a tail.
        use modular_runtime::poly::{PairSignal, PolySignal};
        use modular_runtime::types::{OutputStruct, Signal};

        let mut outputs = super::DattorroOutputs::default();
        outputs.set_all_lanes(2);
        let mut m = super::Dattorro {
            outputs,
            state: Default::default(),
            params: super::DattorroParams {
                input: PairSignal::from_mono(PolySignal::mono(Signal::Volts(f32::NAN))),
                decay: None,
                damping: None,
                size: None,
                predelay: None,
                diffusion: None,
                modulation: None,
            },
            _lane_count: 2,
            _channels: 2,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        m.init(SAMPLE_RATE);
        for _ in 0..64 {
            m.update(SAMPLE_RATE);
        }

        m.params.input = PairSignal::from_mono(PolySignal::mono(Signal::Volts(1.0)));
        let mut energy = 0.0f32;
        for _ in 0..48000 {
            m.update(SAMPLE_RATE);
            let l = m.outputs.sample.get(0);
            let r = m.outputs.sample.get(1);
            assert!(l.is_finite() && r.is_finite());
            energy += l * l + r * r;
        }
        assert!(energy > 0.0, "tail should recover after non-finite input");
    }

    #[test]
    fn works_with_only_input() {
        // All non-input params should be optional — construct with just input
        let dattorro = make_dattorro(json!({ "input": 1.0 }));
        let (left, right) = collect_stereo(dattorro.as_ref(), 5000);
        let left_energy: f32 = left.iter().map(|s| s * s).sum();
        let right_energy: f32 = right.iter().map(|s| s * s).sum();
        assert!(
            left_energy > 0.0,
            "should produce output with default params"
        );
        assert!(
            right_energy > 0.0,
            "should produce output with default params"
        );
    }

    #[test]
    fn silence_in_silence_out() {
        let dattorro = make_dattorro(dattorro_params(json!({})));
        let (left, right) = collect_stereo(dattorro.as_ref(), 1000);
        assert!(left.iter().all(|&s| s == 0.0), "left should be silent");
        assert!(right.iter().all(|&s| s == 0.0), "right should be silent");
    }

    #[test]
    fn impulse_produces_output() {
        let dattorro = make_dattorro(dattorro_params(json!({ "input": 1.0, "decay": 3.0 })));
        // Collect enough samples for the reverb tail to develop
        let (left, right) = collect_stereo(dattorro.as_ref(), 10000);

        // After the initial transient, there should be non-zero output
        let left_energy: f32 = left.iter().map(|s| s * s).sum();
        let right_energy: f32 = right.iter().map(|s| s * s).sum();
        assert!(
            left_energy > 0.0,
            "left side should have energy from impulse"
        );
        assert!(
            right_energy > 0.0,
            "right side should have energy from impulse"
        );
    }

    #[test]
    fn stereo_channels_differ() {
        // The Dattorro algorithm produces decorrelated stereo from different tap points
        let dattorro = make_dattorro(dattorro_params(
            json!({ "input": 1.0, "decay": 3.0, "size": 2.0 }),
        ));
        let (left, right) = collect_stereo(dattorro.as_ref(), 5000);

        // L and R should not be identical (stereo decorrelation)
        let identical = left
            .iter()
            .zip(right.iter())
            .all(|(l, r)| (l - r).abs() < 1e-10);
        assert!(!identical, "left and right sides should be decorrelated");
    }

    #[test]
    fn no_dc_offset_accumulation() {
        // Feed constant DC and check that output doesn't grow unbounded
        let dattorro = make_dattorro(dattorro_params(json!({ "input": 1.0, "decay": 2.0 })));
        let (left, right) = collect_stereo(dattorro.as_ref(), 48000); // 1 second

        // Check the last 1000 samples for DC offset stability
        let last_left = &left[47000..];
        let last_right = &right[47000..];
        let left_mean: f32 = last_left.iter().sum::<f32>() / last_left.len() as f32;
        let right_mean: f32 = last_right.iter().sum::<f32>() / last_right.len() as f32;

        // DC offset should be bounded (not growing)
        assert!(
            left_mean.abs() < 10.0,
            "left DC offset should be bounded, got: {left_mean}"
        );
        assert!(
            right_mean.abs() < 10.0,
            "right DC offset should be bounded, got: {right_mean}"
        );
    }

    #[test]
    fn higher_decay_produces_longer_tail() {
        // Compare energy with low vs high decay
        let dattorro_low = make_dattorro(dattorro_params(json!({ "input": 1.0, "decay": -3.0 })));
        let dattorro_high = make_dattorro(dattorro_params(json!({ "input": 1.0, "decay": 3.0 })));

        let n = 20000;
        let (left_low, _) = collect_stereo(dattorro_low.as_ref(), n);
        let (left_high, _) = collect_stereo(dattorro_high.as_ref(), n);

        // Measure energy in the tail (last quarter)
        let tail_start = n * 3 / 4;
        let low_tail_energy: f32 = left_low[tail_start..].iter().map(|s| s * s).sum();
        let high_tail_energy: f32 = left_high[tail_start..].iter().map(|s| s * s).sum();

        assert!(
            high_tail_energy > low_tail_energy,
            "higher decay should have more tail energy: high={high_tail_energy}, low={low_tail_energy}"
        );
    }

    #[test]
    fn modulation_changes_output() {
        // A dattorro with constant modulation offset should produce different output
        // than one without, confirming the modulation path is active.
        let n = 10000;

        let dattorro_no_mod = make_dattorro(dattorro_params(json!({ "input": 1.0, "decay": 3.0 })));
        let (left_no_mod, _) = collect_stereo(dattorro_no_mod.as_ref(), n);

        let dattorro_with_mod = make_dattorro(dattorro_params(
            json!({ "input": 1.0, "decay": 3.0, "modulation": 2.5 }),
        ));
        let (left_with_mod, _) = collect_stereo(dattorro_with_mod.as_ref(), n);

        // Outputs should differ due to modulated delay lengths
        let differs = left_no_mod
            .iter()
            .zip(left_with_mod.iter())
            .any(|(a, b)| (a - b).abs() > 1e-6);
        assert!(
            differs,
            "modulated dattorro should produce different output than unmodulated"
        );
    }
}
