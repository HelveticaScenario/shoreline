//! Beads' recording path: the input plus limited, soft-clipped feedback
//! that is written to the buffer, and the filtering that turns the played
//! signal into the next sample's feedback.

use super::buffer::Resolution;
use super::primitives::{Limiter, Ramp, Svf, soft_clip};

#[derive(Default, Clone, Copy)]
pub(super) struct FeedbackPath {
    feedback: Ramp,
    previous: f32,
    dc_blocker: Svf,
    /// Holds the fed-back signal within full scale.
    limiter: Limiter,
    /// Low-pass coefficient on the feedback signal.
    lp_coefficient: f32,
    /// Pre-gain into the feedback soft clipper; 0 disables it.
    soft_limit_gain: f32,
    /// Feedback gain at full `feedback`.
    max_gain: f32,
}

impl FeedbackPath {
    pub(super) fn reset(&mut self, sample_rate: f32, resolution: Resolution, max_gain: f32) {
        self.feedback.reset(0.0);
        self.previous = 0.0;
        self.dc_blocker = Svf::default();
        self.dc_blocker.set_f_q(40.0 / sample_rate, 0.5);
        self.limiter.init(1.0 / sample_rate);
        (self.lp_coefficient, self.soft_limit_gain) = match resolution {
            Resolution::MuLaw8 => (0.75, 1.75),
            Resolution::Linear12 => (0.9, 1.3),
            Resolution::Linear16 => (0.999, 0.0),
        };
        self.max_gain = max_gain;
    }

    pub(super) fn start_block(&mut self, feedback: f32, block_size: usize) {
        self.feedback.start(feedback, block_size);
    }

    /// Sample to record for `input` mixed with limited, soft-clipped feedback.
    /// Only the feedback branch is limited and soft-clipped, so `input` records
    /// linearly at any level while feedback stays within full scale.
    #[inline]
    pub(super) fn record(&mut self, input: f32) -> f32 {
        let feedback = self.feedback.next();
        let k = self.soft_limit_gain;
        let fed = if k != 0.0 {
            let limited = self
                .limiter
                .process_mono(self.previous * feedback * (self.max_gain / k));
            soft_clip(limited * k) * feedback
        } else {
            self.limiter
                .process_mono(self.previous * feedback * feedback * self.max_gain)
        };
        let input = if input.is_finite() { input } else { 0.0 };
        input + fed
    }

    /// Filter the played signal into the next sample's feedback.
    #[inline]
    pub(super) fn feed_back(&mut self, played: f32) {
        let played = if played.is_finite() {
            played.clamp(-1e15, 1e15)
        } else {
            0.0
        };
        let (_, hp) = self.dc_blocker.process(played);
        self.previous += self.lp_coefficient * (hp - self.previous);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The hardware's recording path, which also limits the input.
    fn hardware(path: &mut FeedbackPath, input: f32) -> f32 {
        let feedback = path.feedback.next();
        let k = path.soft_limit_gain;
        let mut s = input;
        if k != 0.0 {
            s += path.previous * feedback * (path.max_gain / k);
        } else {
            s += path.previous * feedback * feedback * path.max_gain;
        }
        s = path.limiter.process_mono(s);
        if k != 0.0 {
            s = input + (soft_clip(s * k) - input) * feedback;
        }
        s
    }

    fn paths() -> impl Iterator<Item = FeedbackPath> {
        [
            Resolution::MuLaw8,
            Resolution::Linear12,
            Resolution::Linear16,
        ]
        .into_iter()
        .map(|resolution| {
            let mut path = FeedbackPath::default();
            path.reset(48000.0, resolution, 3.0);
            path
        })
    }

    #[test]
    fn feedback_tail_records_as_the_hardware() {
        // Seed a loud feedback tail and drive it with zero input so the
        // limiter and soft clipper match the hardware bit for bit.
        for mut path in paths() {
            let mut reference = path;
            for n in 0..4800 {
                if n % 12 == 0 {
                    path.start_block(0.8, 12);
                    reference.start_block(0.8, 12);
                }
                let ours = path.record(0.0);
                let expected = hardware(&mut reference, 0.0);
                assert_eq!(ours, expected, "sample {n}");
                assert!(
                    ours.is_finite() && ours.abs() <= 1.0 + 1e-6,
                    "{ours} at {n}"
                );
                let played = if n < 64 {
                    (n as f32 * 0.2).sin() * 2.0
                } else {
                    ours
                };
                path.feed_back(played);
                reference.feed_back(played);
            }
        }
    }

    #[test]
    fn input_records_linearly_at_any_level_with_feedback() {
        for feedback in [0.0, 0.8, 1.0] {
            for base in paths() {
                let mut primed = base;
                // Drive the limiter well into gain reduction first.
                for n in 0..480 {
                    if n % 12 == 0 {
                        primed.start_block(feedback, 12);
                    }
                    primed.feed_back((n as f32 * 0.1).sin() * 3.0);
                    primed.record(0.0);
                }
                for input in [-15.0, -3.0, -1.0, -0.5, 0.5, 1.0, 3.0, 15.0] {
                    let mut with_input = primed;
                    let mut silent = primed;
                    let y = with_input.record(input);
                    let fb_only = silent.record(0.0);
                    assert!(
                        (y - (input + fb_only)).abs() <= 1e-5,
                        "fb {feedback}, input {input}: {y} vs {} + {fb_only}",
                        input
                    );
                }
            }
        }
    }

    #[test]
    fn hot_feedback_stays_within_full_scale_and_settles() {
        for mut path in paths() {
            for n in 0..9600 {
                if n % 12 == 0 {
                    path.start_block(1.0, 12);
                }
                let x = if n < 4800 {
                    (n as f32 * 0.05).sin() * 3.0
                } else {
                    0.0
                };
                let y = path.record(x);
                assert!(y.is_finite(), "non-finite at {n}");
                let fed = y - x;
                assert!(
                    fed.abs() <= 1.0 + 1e-5,
                    "feedback {fed} exceeded full scale at {n}"
                );
                if n >= 4800 {
                    assert!(y.abs() <= 1.0 + 1e-5, "tail {y} exceeded full scale at {n}");
                }
                path.feed_back(y);
            }
        }
    }
}
