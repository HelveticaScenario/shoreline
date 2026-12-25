use modular_runtime::poly::PolySignal;
use modular_runtime::types::Signal;

pub(super) const SR: f32 = 48000.0;

pub(super) fn poly_volts(vs: &[f32]) -> Option<PolySignal> {
    let signals: Vec<Signal> = vs.iter().map(|&v| Signal::Volts(v)).collect();
    Some(PolySignal::poly(&signals))
}

pub(super) fn sine(freq: f32, n: usize, sample_rate: f32, amp: f32) -> f32 {
    amp * (std::f32::consts::TAU * freq * n as f32 / sample_rate).sin()
}

pub(super) fn rms(xs: &[f32]) -> f32 {
    (xs.iter().map(|x| x * x).sum::<f32>() / xs.len() as f32).sqrt()
}
