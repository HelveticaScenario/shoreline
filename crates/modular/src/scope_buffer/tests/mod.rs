mod auto_scale;
mod followers;
mod mirror;
mod rescan;
mod timebase;
mod trigger;

use super::*;
use modular_core::types::{ScopeActiveMode, ScopeBufferKey};
use std::collections::HashMap;

const SR: f32 = 48_000.0;

fn push_sine(scope: &mut ScopeBuffer, freq: f32, amp: f32, offset: f32, seconds: f32) {
    let total = (seconds * SR) as usize;
    for n in 0..total {
        let t = n as f32 / SR;
        scope.push(offset + amp * (std::f32::consts::TAU * freq * t).sin());
    }
}
