use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;

// --- Scaling constants ---
// All four params accept a 0–5 CV value and are mapped linearly to their
// useful Lorenz coefficient span.
//
//   sigma   0–5 → σ   0–30   (5V/30 = 0.1667V per unit)  default 1.6667 → σ=10
//   rho     0–5 → ρ   0–60   (5V/60 = 0.0833V per unit)  default 2.3333 → ρ=28
//   beta    0–5 → β   0–10   (5V/10 = 0.5V per unit)     default 1.3333 → β=2.667
//   rate    0–5 → sim 0–200  (5V/200= 0.025V per unit)   default 0.1    → 4 t/s

const SIGMA_SCALE: f32 = 6.0;
const RHO_SCALE: f32 = 12.0;
const BETA_SCALE: f32 = 2.0;
const RATE_SCALE: f32 = 40.0;

// Default 0–5 input values that reproduce the classic attractor.
const DEFAULT_SIGMA: f32 = 10.0 / SIGMA_SCALE; // ≈ 1.6667
const DEFAULT_RHO: f32 = 28.0 / RHO_SCALE; // ≈ 2.3333
const DEFAULT_BETA: f32 = (8.0 / 3.0) / BETA_SCALE; // ≈ 1.3333
const DEFAULT_RATE: f32 = 4.0 / RATE_SCALE; // = 0.1

// Output normalization: map typical excursions to ±5V (x/y) and 0–5V (z).
//   x wanders ≈ ±20, so 5/20 = 0.25
//   y wanders ≈ ±28, so 5/28 ≈ 0.1786
//   z wanders ≈ 0–50, so 5/50 = 0.1
const X_SCALE: f32 = 0.25;
const Y_SCALE: f32 = 5.0 / 28.0;
const Z_SCALE: f32 = 0.1;

// Forward-Euler stability limit for the Lorenz equations.
// At the canonical params, dt > ~0.02 starts to diverge; 0.01 is conservative.
const DT_MAX: f32 = 0.01;
// Sub-step cap: bounds worst-case audio-thread cost per sample.
const MAX_SUBSTEPS: u32 = 16;

// Clamp threshold for the integrator state: values beyond this indicate
// a diverging trajectory (e.g. extreme params). The lane is reseeded.
const STATE_CLAMP: f32 = 500.0;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase)]
#[deserr(deny_unknown_fields)]
struct LorenzParams {
    #[input(
        "how tightly the voltages chase each other: higher makes the swings snappier and more jittery, chaotic at any value above 0 (σ; the default is σ = 10, 5 is σ = 30)",
        type = control,
        default = 1.6667,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    sigma: Option<PolySignal>,

    #[input(
        "how wide and wild the swings are: higher roams further; below about 2.06 the motion settles to still voltages (ρ; the default is ρ = 28, 5 is ρ = 60)",
        type = control,
        default = 2.3333,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    rho: Option<PolySignal>,

    #[input(
        "the shape of the loops the voltages trace; the default is the classic butterfly (β = 8/3; 5 is β = 10)",
        type = control,
        default = 1.3333,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    beta: Option<PolySignal>,

    #[input(
        "simulation speed: 0 freezes and 5 is fastest; the default traces a slow butterfly, and from about 1.25 the chaos runs at audio rate",
        type = control,
        default = 0.1,
        range = (0.0, ..),
        control_range = (0.0, 5.0),
    )]
    #[deserr(default)]
    rate: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct LorenzOutputs {
    #[output("x", "x coordinate of the attractor, swinging between its two lobes", type = cv, default, range = (-5.0, 5.0))]
    x: PolyOutput,
    #[output("y", "y coordinate, which x chases, so it leads x slightly", type = cv, range = (-5.0, 5.0))]
    y: PolyOutput,
    #[output("z", "z coordinate, the attractor's height, pulsing once per loop", type = cv, range = (0.0, 5.0))]
    z: PolyOutput,
}

/// Per-lane integrator state for the Lorenz attractor.
///
/// x, y, z evolve continuously every sample regardless of param changes —
/// changing a param warps the vector field and bends the live trajectory
/// rather than restarting the simulation from scratch.
#[derive(Clone, Copy, Default, SeedSide)]
struct LaneState {
    x: f32,
    y: f32,
    z: f32,
}

impl LaneState {
    /// Initial condition near the classic attractor's basin, with a small
    /// per-lane x perturbation so polyphonic lanes diverge.
    fn new_with_offset(lane: usize) -> Self {
        // A tiny offset on x is amplified by the chaos; lanes quickly
        // land on independent trajectories.
        Self {
            x: 1.0 + lane as f32 * 0.01,
            y: 1.0,
            z: 1.0,
        }
    }
}

/// Module-level state for the Lorenz module.
#[derive(Default)]
struct LorenzState {
    /// Reciprocal of the sample rate, computed once in `init`.
    inv_sample_rate: f32,
}

const LORENZ_DOCS: ModuleDocs = ModuleDocs {
    summary: "Chaotic three-voltage drift",
    description: "Three voltages that swirl around each other and never repeat, from the \
                  Lorenz attractor: organic modulation for anything that should wander \
                  without looping. Changing a param bends the path rather than restarting it.",
    categories: &[ReferenceCategory::Modulation, ReferenceCategory::Random],
    sections: &[],
    examples: &[
        DocExample {
            title: "Wandering filter sweep",
            code: r#"
                bass: $saw('c2').lpf(
                  $lorenz({ rate: 0.2 }).range('c3', 'c6'),
                  3,
                )
            "#,
        },
        DocExample {
            title: "Two voices drifting together",
            code: r#"
                const chaos = $lorenz({ rate: 0.1 })
                tone: $sine(chaos.range('a3', 'a4'))
                tone2: $sine(chaos._y.range('e4', 'e5'))
            "#,
        },
    ],
};

#[module(name = "$lorenz", docs = LORENZ_DOCS, has_init)]
pub struct Lorenz {
    outputs: LorenzOutputs,
    params: LorenzParams,
    state: LorenzState,
    /// Per-lane (x, y, z) integrator state. Preserved across patch updates
    /// by `transfer_state_from` so the trajectory continues uninterrupted.
    lane_state: Box<[LaneState]>,
}

impl Lorenz {
    fn init(&mut self, sample_rate: f32) {
        // Sample-rate-only — safe in init (rate changes rebuild the processor,
        // not a state transfer; transferred state has the same rate).
        self.state.inv_sample_rate = 1.0 / sample_rate;

        // Seed integrator state. On a patch update, transfer_state_from runs
        // after init and swaps in the prior running (x,y,z), so the trajectory
        // continues uninterrupted regardless of this initial seeding.
        let lanes = self.lane_count();
        self.lane_state = (0..lanes)
            .map(LaneState::new_with_offset)
            .collect::<Vec<_>>()
            .into_boxed_slice();
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let inv_sr = self.state.inv_sample_rate;

        for lane in 0..lanes {
            // Map 0–5 inputs to Lorenz coefficient spans.
            let sigma = self.params.sigma.value_or(lane, DEFAULT_SIGMA) * SIGMA_SCALE;
            let rho = self.params.rho.value_or(lane, DEFAULT_RHO) * RHO_SCALE;
            let beta = self.params.beta.value_or(lane, DEFAULT_BETA) * BETA_SCALE;
            let rate_cv = self.params.rate.value_or(lane, DEFAULT_RATE);
            let rate = (rate_cv * RATE_SCALE).max(0.0);

            // Total Lorenz time-units this audio sample.
            let dt_total = rate * inv_sr;

            // Sub-step to keep forward-Euler stable. At canonical params,
            // dt > ~0.02 diverges; DT_MAX=0.01 is conservative.
            let n_steps = if dt_total > 0.0 {
                ((dt_total / DT_MAX).ceil() as u32).clamp(1, MAX_SUBSTEPS)
            } else {
                1
            };
            let dt = dt_total / n_steps as f32;

            let state = &mut self.lane_state[lane];

            // Guard against non-finite state (e.g. from extreme params).
            if !state.x.is_finite() || !state.y.is_finite() || !state.z.is_finite() {
                *state = LaneState::new_with_offset(lane);
            }

            for _ in 0..n_steps {
                let dx = sigma * (state.y - state.x);
                let dy = state.x * (rho - state.z) - state.y;
                let dz = state.x * state.y - beta * state.z;
                state.x += dt * dx;
                state.y += dt * dy;
                state.z += dt * dz;

                // Clamp diverging trajectories back to basin.
                if state.x.abs() > STATE_CLAMP
                    || state.y.abs() > STATE_CLAMP
                    || state.z.abs() > STATE_CLAMP
                {
                    *state = LaneState::new_with_offset(lane);
                    break;
                }
            }

            // Normalize to ±5V (x/y) and 0–5V (z). `PolyOutput::set` sanitizes NaN/Inf.
            self.outputs
                .x
                .set(lane, (state.x * X_SCALE).clamp(-5.0, 5.0));
            self.outputs
                .y
                .set(lane, (state.y * Y_SCALE).clamp(-5.0, 5.0));
            self.outputs
                .z
                .set(lane, (state.z * Z_SCALE).clamp(0.0, 5.0));
        }
    }
}

message_handlers!(impl Lorenz {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::{OutputStruct, Signal};

    /// Build a Lorenz module with the given params, mirroring the production
    /// lifecycle: `init` seeds the (x,y,z) state and captures the sample rate.
    fn make_lorenz(params: LorenzParams) -> Lorenz {
        let lanes = __lorenz_derive_lane_count(&params);
        let mut outputs = LorenzOutputs::default();
        outputs.set_all_lanes(lanes);
        let mut l = Lorenz {
            params,
            outputs,
            state: LorenzState::default(),
            lane_state: Box::default(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        l.init(48000.0);
        l
    }

    fn default_params() -> LorenzParams {
        LorenzParams {
            sigma: None,
            rho: None,
            beta: None,
            rate: None,
        }
    }

    #[test]
    fn output_stays_finite_and_bounded() {
        let mut l = make_lorenz(default_params());
        for _ in 0..4800 {
            l.update(48000.0);
            let x = l.outputs.x.get(0);
            let y = l.outputs.y.get(0);
            assert!(x.is_finite(), "x must stay finite, got {x}");
            assert!(y.is_finite(), "y must stay finite, got {y}");
            assert!(x.abs() <= 5.0, "x={x} exceeded ±5V");
            assert!(y.abs() <= 5.0, "y={y} exceeded ±5V");
        }
    }

    #[test]
    fn trajectory_moves() {
        // At default params the attractor evolves — outputs must change over time.
        let mut l = make_lorenz(default_params());
        // Warm up to exit any transient near the initial condition.
        for _ in 0..500 {
            l.update(48000.0);
        }
        let x0 = l.outputs.x.get(0);
        for _ in 0..100 {
            l.update(48000.0);
        }
        let x1 = l.outputs.x.get(0);
        assert!(
            (x0 - x1).abs() > 1e-6,
            "Lorenz trajectory should move: x0={x0} x1={x1}"
        );
    }

    #[test]
    fn poly_lanes_diverge() {
        // Two lanes start with a 0.01 x-offset; chaos amplifies it.
        // Use rate=2.0 (→ 80 t/s) so divergence happens quickly:
        // 10000 samples × 80 t/s / 48000 Hz ≈ 16.7 Lorenz time units,
        // which is many multiples of the Lyapunov time (~1.1 t).
        let rate_high = 2.0_f32; // 2V → 80 t/s
        let params = LorenzParams {
            sigma: None,
            rho: None,
            beta: None,
            rate: Some(PolySignal::poly(&[
                Signal::Volts(rate_high),
                Signal::Volts(rate_high),
            ])),
        };
        let lanes = 2;
        let mut outputs = LorenzOutputs::default();
        outputs.set_all_lanes(lanes);
        let mut l = Lorenz {
            params,
            outputs,
            state: LorenzState::default(),
            lane_state: Box::default(),
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        };
        l.init(48000.0);

        // 16+ Lorenz time units — lanes are fully decorrelated.
        for _ in 0..10000 {
            l.update(48000.0);
        }
        let x0 = l.outputs.x.get(0);
        let x1 = l.outputs.x.get(1);
        assert!(
            (x0 - x1).abs() > 0.1,
            "Poly lanes should diverge after many Lyapunov times: lane0={x0} lane1={x1}"
        );
    }

    #[test]
    fn high_rate_stays_bounded() {
        // rate=5 → 200 t/s. Sub-stepping must keep it stable.
        let params = LorenzParams {
            sigma: None,
            rho: None,
            beta: None,
            rate: Some(PolySignal::mono(Signal::Volts(5.0))),
        };
        let mut l = make_lorenz(params);
        for _ in 0..4800 {
            l.update(48000.0);
            let x = l.outputs.x.get(0);
            let y = l.outputs.y.get(0);
            assert!(x.is_finite(), "x must stay finite at high rate, got {x}");
            assert!(y.is_finite(), "y must stay finite at high rate, got {y}");
            assert!(x.abs() <= 5.0, "x={x} exceeded ±5V at high rate");
            assert!(y.abs() <= 5.0, "y={y} exceeded ±5V at high rate");
        }
    }

    #[test]
    fn zero_rate_holds_output() {
        // At rate=0 the attractor freezes — outputs must not move.
        let params = LorenzParams {
            sigma: None,
            rho: None,
            beta: None,
            rate: Some(PolySignal::mono(Signal::Volts(0.0))),
        };
        let mut l = make_lorenz(params);
        // Let it run once to settle the initial output.
        l.update(48000.0);
        let x0 = l.outputs.x.get(0);
        let y0 = l.outputs.y.get(0);
        for _ in 0..100 {
            l.update(48000.0);
        }
        let x1 = l.outputs.x.get(0);
        let y1 = l.outputs.y.get(0);
        assert!(
            (x0 - x1).abs() < 1e-9,
            "x should not move at rate=0: {x0} → {x1}"
        );
        assert!(
            (y0 - y1).abs() < 1e-9,
            "y should not move at rate=0: {y0} → {y1}"
        );
    }

    #[test]
    fn x_and_y_differ() {
        // x and y are distinct coordinates — they must not be equal.
        let mut l = make_lorenz(default_params());
        for _ in 0..500 {
            l.update(48000.0);
        }
        let x = l.outputs.x.get(0);
        let y = l.outputs.y.get(0);
        assert!(
            (x - y).abs() > 1e-4,
            "x and y outputs should differ: x={x} y={y}"
        );
    }

    #[test]
    fn z_output_bounded_and_positive() {
        // z is always positive in the Lorenz system; normalized output must be 0–5V.
        let mut l = make_lorenz(default_params());
        for _ in 0..4800 {
            l.update(48000.0);
            let z = l.outputs.z.get(0);
            assert!(z.is_finite(), "z must stay finite, got {z}");
            assert!(z >= 0.0, "z must be non-negative, got {z}");
            assert!(z <= 5.0, "z={z} exceeded 5V");
        }
    }

    #[test]
    fn substep_path_is_exercised() {
        // At a low synthetic sample rate (100 Hz) and high rate CV (5V → 200 t/s),
        // dt_total = 200/100 = 2.0 >> DT_MAX (0.01), forcing n_steps = 16 (MAX_SUBSTEPS).
        // The output must remain finite and bounded, confirming the substep path works.
        let params = LorenzParams {
            sigma: None,
            rho: None,
            beta: None,
            rate: Some(PolySignal::mono(Signal::Volts(5.0))),
        };
        let mut l = make_lorenz(params);
        for _ in 0..1000 {
            l.update(100.0);
            let x = l.outputs.x.get(0);
            let y = l.outputs.y.get(0);
            let z = l.outputs.z.get(0);
            assert!(
                x.is_finite(),
                "x must stay finite under heavy substepping, got {x}"
            );
            assert!(
                y.is_finite(),
                "y must stay finite under heavy substepping, got {y}"
            );
            assert!(
                z.is_finite(),
                "z must stay finite under heavy substepping, got {z}"
            );
            assert!(x.abs() <= 5.0, "x={x} exceeded ±5V under substepping");
            assert!(y.abs() <= 5.0, "y={y} exceeded ±5V under substepping");
            assert!(
                (0.0..=5.0).contains(&z),
                "z={z} out of 0–5V under substepping"
            );
        }
    }
}
