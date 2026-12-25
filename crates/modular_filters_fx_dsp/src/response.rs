//! Filter response shapes and SVF coefficient builders shared by `$lpf`,
//! `$hpf`, `$bpf`, `$notch` and the analog filter topologies.

use modular_dsp_common::utils::voct_to_hz;

use crate::svf_core::SvfCoeffs;

#[derive(Clone, Copy)]
pub enum Response {
    Lowpass,
    Highpass,
    /// Unity gain at the center frequency.
    Bandpass,
    Notch,
}

impl Response {
    /// The SVF output mix for this response at integrator gain `g` and damping `k`.
    #[inline]
    pub fn coeffs(self, g: f32, k: f32) -> SvfCoeffs {
        match self {
            Response::Lowpass => SvfCoeffs::new(g, k, 0.0, 0.0, 1.0),
            Response::Highpass => SvfCoeffs::new(g, k, 1.0, -k, -1.0),
            Response::Bandpass => SvfCoeffs::new(g, k, 0.0, k, 0.0),
            Response::Notch => SvfCoeffs::new(g, k, 1.0, -k, 0.0),
        }
    }
}

/// The trapezoidal integrator gain for a cutoff in V/Oct, held between
/// 20 Hz and 0.45 × `sample_rate`, in a filter running at `core_rate`.
#[inline]
pub fn prewarped_gain(cutoff: f32, sample_rate: f32, core_rate: f32) -> f32 {
    let freq = voct_to_hz(cutoff).min(sample_rate * 0.45).max(20.0);
    (std::f32::consts::PI * freq / core_rate).tan()
}

/// The SVF integrator gain for a cutoff in V/Oct, held between 20 Hz and
/// 0.45 × the sample rate.
#[inline]
pub fn cutoff_gain(cutoff: f32, sample_rate: f32) -> f32 {
    prewarped_gain(cutoff, sample_rate, sample_rate)
}

/// Which of a filter's outputs something reads: `[12 dB, 24 dB]`.
pub type Taps = [bool; 2];

/// Damping of the first of two cascaded sections that are Butterworth-flat
/// together, and the Q of the second.
pub const BUTTERWORTH_K_A: f32 = 1.847_759;
pub const BUTTERWORTH_Q_B: f32 = 1.306_563;

/// Octaves each of a 24 dB notch's two nulls sits from the centre.
pub const NOTCH_SPREAD_OCTAVES: f32 = 0.5;

/// The two sections of a fourth-order Butterworth bandpass of quality `q`:
/// their shared Q, the octaves each sits either side of the centre, and the
/// gain that brings the pair's centre response to unity.
#[inline]
pub fn bandpass_pair(q: f32) -> (f32, f32, f32) {
    let d = std::f32::consts::SQRT_2 / q;
    let e = 4.0 + 1.0 / (q * q);
    let section_q = ((e + (e * e - 4.0 * d * d).sqrt()) / (2.0 * d * d)).sqrt();
    let k = std::f32::consts::FRAC_1_SQRT_2 * section_q / q;
    let spread = k + (k * k - 1.0).max(0.0).sqrt();
    let detune = section_q * (spread - 1.0 / spread);
    (section_q, spread.log2(), 1.0 + detune * detune)
}

/// Coefficients of the 12 dB section and of the 24 dB output's own pair.
#[derive(Clone, Copy, Default)]
pub struct SvfSet {
    pub db12: SvfCoeffs,
    pub db24: [SvfCoeffs; 2],
    pub gain24: f32,
}

/// Coefficients for the outputs in `taps`; the rest stay at rest.
#[inline]
pub fn compute_coeffs(
    response: Response,
    cutoff: f32,
    resonance: f32,
    sample_rate: f32,
    taps: Taps,
) -> SvfSet {
    let q = (resonance / 5.0 * 9.0 + 0.5).max(0.5);
    let mut set = SvfSet::default();
    if taps[0] {
        set.db12 = response.coeffs(cutoff_gain(cutoff, sample_rate), 1.0 / q);
    }
    if taps[1] {
        // The pair's damping, the octaves each section sits from the
        // cutoff, and the gain after them.
        let (k, octaves, gain) = match response {
            Response::Bandpass => {
                let (section_q, octaves, gain) = bandpass_pair(q);
                ([1.0 / section_q; 2], octaves, gain)
            }
            Response::Notch => ([1.0 / q; 2], NOTCH_SPREAD_OCTAVES, 1.0),
            Response::Lowpass | Response::Highpass => (
                [BUTTERWORTH_K_A, 1.0 / (q - 0.5 + BUTTERWORTH_Q_B)],
                0.0,
                1.0,
            ),
        };
        set.db24 = if octaves == 0.0 {
            let g = cutoff_gain(cutoff, sample_rate);
            [response.coeffs(g, k[0]), response.coeffs(g, k[1])]
        } else {
            [
                response.coeffs(cutoff_gain(cutoff - octaves, sample_rate), k[0]),
                response.coeffs(cutoff_gain(cutoff + octaves, sample_rate), k[1]),
            ]
        };
        set.gain24 = gain;
    }
    set
}
