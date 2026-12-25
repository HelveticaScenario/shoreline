use deserr::Deserr;
use schemars::JsonSchema;

use modular_dsp_common::utils::sanitize;
use modular_runtime::bounds::Bounds;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::param_errors::{ModuleParamErrors, check_declared_range};
use modular_runtime::poly::PolyOutput;
use modular_runtime::reference_category::ReferenceCategory;

/// Seconds the output takes to reach each new value. Longer than the interval
/// between UI drag events, so consecutive ramps join into one continuous
/// line.
const RAMP_SECONDS: f32 = 0.03;

fn default_ramp_seconds() -> f32 {
    RAMP_SECONDS
}

#[params(declares_range = (min, max))]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = validate_smooth_control_params -> ModuleParamErrors)]
struct SmoothControlParams {
    #[input("value the output ramps to")]
    value: f64,
    #[input("bottom of the control's range; set with max")]
    #[serde(default)]
    #[deserr(default)]
    min: Option<f32>,
    #[input("top of the control's range; set with min")]
    #[serde(default)]
    #[deserr(default)]
    max: Option<f32>,
    #[input("seconds the output takes to reach a new value", range = (0.0, 1.0))]
    #[serde(default = "default_ramp_seconds")]
    #[deserr(default = default_ramp_seconds())]
    ramp_seconds: f32,
}

fn validate_smooth_control_params(
    params: SmoothControlParams,
    _location: deserr::ValuePointerRef,
) -> Result<SmoothControlParams, ModuleParamErrors> {
    check_declared_range(params.min, params.max)?;
    if !(0.0..=1.0).contains(&params.ramp_seconds) {
        let mut err = ModuleParamErrors::default();
        err.add(
            "rampSeconds".to_string(),
            "rampSeconds must be between 0 and 1".to_string(),
        );
        return Err(err);
    }
    Ok(params)
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct SmoothControlOutputs {
    #[output("output", "the value, ramping smoothly to each new setting", type = cv, bounds = input, default)]
    sample: PolyOutput,
}

#[derive(Default)]
struct SmoothControlState {
    current: f32,
    target: f32,
    step: f32,
    remaining: u32,
    sample_rate: f32,
    initialized: bool,
}

const SMOOTH_CONTROL_DOCS: ModuleDocs = ModuleDocs {
    summary: "Smoothed editor value",
    description: "A constant the editor sets directly, ramping to each new value so \
                  dragging a control never zippers. Backs `$slider`, the output gain \
                  and pan faders, and mute and solo.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[DocExample {
        title: "Filter cutoff on a slider",
        code: r#"bass: $saw('c2').lpf($slider('Cutoff', 2, 0, 5), 2)"#,
    }],
};

#[module(
    name = "_smoothControl", stereo = mono,
    docs = SMOOTH_CONTROL_DOCS,
    has_init,
    patch_update,
    args(value)
)]
pub struct SmoothControl {
    outputs: SmoothControlOutputs,
    params: SmoothControlParams,
    state: SmoothControlState,
}

impl SmoothControl {
    fn init(&mut self, sample_rate: f32) {
        self.state.sample_rate = sample_rate;
    }

    fn update(&mut self, _sample_rate: f32) {
        let state = &mut self.state;
        if state.remaining > 0 {
            state.remaining -= 1;
            state.current = if state.remaining == 0 {
                state.target
            } else {
                state.current + state.step
            };
        }
        let out = &mut self.outputs.sample;
        out.set(0, state.current);
        if out.stores_bounds() {
            let bounds = match (self.params.min, self.params.max) {
                (Some(min), Some(max)) => Bounds::new(min, max),
                _ => Bounds::point(state.current),
            };
            out.set_bounds(0, bounds);
        }
    }
}

impl modular_runtime::types::PatchUpdateHandler for SmoothControl {
    fn on_patch_update(&mut self) {
        let value = sanitize(self.params.value as f32);
        let ramp_sec = self.params.ramp_seconds;
        let state = &mut self.state;
        if !state.initialized {
            state.current = value;
            state.target = value;
            state.initialized = true;
        } else if value != state.target {
            state.target = value;
            let ramp_samples = (ramp_sec * state.sample_rate) as u32;
            if ramp_samples <= 1 {
                state.current = value;
                state.step = 0.0;
                state.remaining = 0;
            } else {
                state.step = (value - state.current) / ramp_samples as f32;
                state.remaining = ramp_samples;
            }
        }
    }
}

message_handlers!(impl SmoothControl {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, PatchUpdateHandler};

    const SR: f32 = 48_000.0;

    fn make_with_ramp(value: f64, ramp_seconds: f32) -> SmoothControl {
        let mut outputs = SmoothControlOutputs::default();
        outputs.set_all_lanes(1);
        let mut s = SmoothControl {
            params: SmoothControlParams {
                value,
                min: None,
                max: None,
                ramp_seconds,
            },
            outputs,
            state: SmoothControlState::default(),
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        s.init(SR);
        s.on_patch_update();
        s
    }

    fn make(value: f64) -> SmoothControl {
        make_with_ramp(value, RAMP_SECONDS)
    }

    /// Mirrors a single-module update: a new control at `value` takes the old
    /// one's state, then runs its patch-update hook.
    fn replace(old: &mut SmoothControl, value: f64) -> SmoothControl {
        replace_with_ramp(old, value, RAMP_SECONDS)
    }

    fn replace_with_ramp(old: &mut SmoothControl, value: f64, ramp_seconds: f32) -> SmoothControl {
        let mut new = make_with_ramp(value, ramp_seconds);
        new.state = std::mem::take(&mut old.state);
        new.on_patch_update();
        new
    }

    #[test]
    fn starts_at_its_value_without_ramping() {
        let mut s = make(3.0);
        s.update(SR);
        assert_eq!(s.outputs.sample.get(0), 3.0);
    }

    #[test]
    fn ramps_linearly_to_a_new_value_and_lands_exactly() {
        let mut s = make(0.0);
        s.update(SR);
        let mut s = replace(&mut s, 1.0);
        let samples = (RAMP_SECONDS * SR) as usize;
        let mut prev = 0.0;
        for _ in 0..samples - 1 {
            s.update(SR);
            let out = s.outputs.sample.get(0);
            assert!(out > prev && out < 1.0);
            assert!((out - prev - 1.0 / samples as f32).abs() < 1e-5);
            prev = out;
        }
        s.update(SR);
        assert_eq!(s.outputs.sample.get(0), 1.0);
        s.update(SR);
        assert_eq!(s.outputs.sample.get(0), 1.0);
    }

    #[test]
    fn an_unchanged_value_does_not_restart_the_ramp() {
        let mut s = make(0.0);
        s.update(SR);
        let mut s = replace(&mut s, 1.0);
        for _ in 0..100 {
            s.update(SR);
        }
        let before = s.state.remaining;
        s.on_patch_update();
        assert_eq!(s.state.remaining, before);
    }

    #[test]
    fn a_new_value_mid_ramp_continues_from_the_current_output() {
        let mut s = make(0.0);
        s.update(SR);
        let mut s = replace(&mut s, 1.0);
        for _ in 0..100 {
            s.update(SR);
        }
        let before = s.outputs.sample.get(0);
        let mut s = replace(&mut s, -1.0);
        s.update(SR);
        let max_step = 2.0 / (RAMP_SECONDS * SR);
        assert!(s.outputs.sample.get(0) < before);
        assert!(before - s.outputs.sample.get(0) <= max_step);
    }

    #[test]
    fn a_staircase_of_values_produces_no_output_jump_larger_than_one_ramp_step() {
        let mut s = make(0.0);
        s.update(SR);
        let event_interval = (0.016 * SR) as usize;
        let mut prev = s.outputs.sample.get(0);
        let mut largest = 0.0f32;
        for stair in 1..=20 {
            s = replace(&mut s, stair as f64 * 0.5);
            for _ in 0..event_interval {
                s.update(SR);
                largest = largest.max((s.outputs.sample.get(0) - prev).abs());
                prev = s.outputs.sample.get(0);
            }
        }
        assert!(largest < 0.5 / (RAMP_SECONDS * SR) * 2.0);
    }

    #[test]
    fn longer_ramp_seconds_eliminates_flat_plateaus_across_network_intervals() {
        // Simulate ~45 ms network-jittered remote slider updates with an 80 ms ramp:
        // the ramp never runs dry between updates, so every sample keeps advancing
        // strictly monotonically with zero stair-stepping plateaus.
        let ramp = 0.08_f32;
        let mut s = make_with_ramp(0.0, ramp);
        s.update(SR);
        let event_interval = (0.045 * SR) as usize;
        let mut prev = s.outputs.sample.get(0);
        let mut flat_samples = 0usize;
        for step in 1..=10 {
            s = replace_with_ramp(&mut s, step as f64 * 0.5, ramp);
            for _ in 0..event_interval {
                s.update(SR);
                let out = s.outputs.sample.get(0);
                if (out - prev).abs() < 1e-9 {
                    flat_samples += 1;
                }
                assert!(out >= prev - 1e-6, "output stepped backwards");
                prev = out;
            }
        }
        assert_eq!(
            flat_samples, 0,
            "expected continuous ramp with zero flat plateaus"
        );
        // After updates stop, finishes landing exactly on the final target within `ramp`.
        let finish_samples = (ramp * SR) as usize + 2;
        for _ in 0..finish_samples {
            s.update(SR);
        }
        assert_eq!(s.outputs.sample.get(0), 5.0);
    }

    #[test]
    fn zero_ramp_seconds_snaps_immediately() {
        let mut s = make_with_ramp(0.0, 0.0);
        s.update(SR);
        let mut s = replace_with_ramp(&mut s, 3.5, 0.0);
        s.update(SR);
        assert_eq!(s.outputs.sample.get(0), 3.5);
    }
}
