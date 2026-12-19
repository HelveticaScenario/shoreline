//! Deferred tempo and time-signature changes on the session timeline, and
//! the transport restart a quantized buffer switch makes at one.

use super::{SessionBufferSnapshot, SessionClockConfig};

#[inline]
pub(super) fn quarters_per_bar_of(numerator: u32, denominator: u32) -> f64 {
    numerator.max(1) as f64 * 4.0 / denominator.max(1) as f64
}

#[inline]
pub(super) fn is_valid_rate(tempo: f64, numerator: u32, denominator: u32) -> bool {
    if !(tempo.is_finite()
        && (1.0..=999.0).contains(&tempo)
        && (1..=64).contains(&numerator)
        && (1..=64).contains(&denominator))
    {
        return false;
    }
    let bars_per_ms = (tempo / 60_000.0) / quarters_per_bar_of(numerator, denominator);
    bars_per_ms.is_finite() && bars_per_ms > 0.0
}

impl SessionClockConfig {
    /// If a valid deferred tempo/time-signature change is scheduled, returns
    /// `(change_ms, next_origin_bar, next_tempo, next_numerator, next_denominator)`.
    #[inline]
    pub(super) fn pending_change(&self) -> Option<(f64, f64, f64, u32, u32)> {
        let next_bar = self.next_origin_bar?;
        let next_tempo = self.next_tempo?;
        let next_num = self.next_numerator?;
        let next_den = self.next_denominator?;
        if !(next_bar.is_finite()
            && next_bar.abs() <= 1e9
            && next_bar >= self.origin_bar
            && is_valid_rate(next_tempo, next_num, next_den))
        {
            return None;
        }
        let old_bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        let change_ms = self.origin_ms + (next_bar - self.origin_bar) / old_bars_per_ms;
        change_ms
            .is_finite()
            .then_some((change_ms, next_bar, next_tempo, next_num, next_den))
    }

    /// Active `(bar, tempo, numerator, denominator)` at `now_ms`, honoring any
    /// deferred change scheduled at `next_origin_bar`.
    #[inline]
    pub(crate) fn segment_at_ms(&self, now_ms: f64) -> (f64, f64, u32, u32) {
        if let Some((change_ms, next_bar, next_tempo, next_num, next_den)) = self.pending_change()
            && now_ms >= change_ms
        {
            let bars_per_ms = (next_tempo / 60_000.0) / quarters_per_bar_of(next_num, next_den);
            return (
                next_bar + (now_ms - change_ms) * bars_per_ms,
                next_tempo,
                next_num,
                next_den,
            );
        }
        let bars_per_ms = (self.tempo / 60_000.0) / self.quarters_per_bar();
        (
            self.origin_bar + (now_ms - self.origin_ms) * bars_per_ms,
            self.tempo,
            self.numerator,
            self.denominator,
        )
    }

    /// Bar position at `now_ms`.
    #[inline]
    #[cfg(test)]
    pub(crate) fn bar_at_ms(&self, now_ms: f64) -> f64 {
        self.segment_at_ms(now_ms).0
    }
}

impl SessionBufferSnapshot {
    /// Timeline bar `raw` as the transport counts it: from `reset_at_bar`
    /// once past it.
    #[inline]
    pub(super) fn transport_bar(&self, raw: f64) -> f64 {
        match self.reset_at_bar {
            Some(reset_bar) if raw >= reset_bar => raw - reset_bar,
            _ => raw,
        }
    }
}

/// `last_end_bar` carried across installing `next` over `prev`: shifted into
/// the reset bar's coordinates once a quantized switch settles, cleared by a
/// fresh transport restart, and otherwise kept so phase slews smoothly.
pub(super) fn end_bar_across(
    prev: Option<SessionClockConfig>,
    next: &SessionClockConfig,
    last_end_bar: Option<f64>,
) -> Option<f64> {
    let prev = prev?;
    if prev.next_reset_bar == Some(true)
        && next.next_reset_bar != Some(true)
        && let Some(reset_bar) = prev.next_origin_bar
        && next.origin_bar == 0.0
    {
        // Settled post-switch config: shift `last_end_bar` into the reset bar
        // coordinates so PLL continuity stays seamless.
        last_end_bar.and_then(|end| (end >= reset_bar).then_some(end - reset_bar))
    } else if next.origin_bar == 0.0
        && next.next_origin_bar.is_none()
        && (prev.origin_bar != 0.0 || (next.origin_ms - prev.origin_ms).abs() > 100.0)
    {
        // Fresh transport restart (e.g. immediate buffer switch): drop prior
        // PLL history so we snap cleanly to bar 0.
        None
    } else {
        last_end_bar
    }
}
