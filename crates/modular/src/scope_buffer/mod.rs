//! Lock-free audio-thread scope capture backed by a full-rate power-of-two ring
//! buffer (262,144 samples = 1 MiB per scoped lane, ~5.46 s at 48 kHz).
//!
//! The audio thread only appends raw full-rate samples and tracks trigger edges;
//! display downsampling (exact min/max envelopes), statistics, and full-rate
//! YIN pitch estimation happen on demand on the main thread, from a copy of
//! the ring kept in step outside the scope lock. Timebase changes and `SINGLE`/`HELD` zoom re-slice already-captured
//! full-rate history immediately without clearing or reallocating.

mod analysis;
mod auto_plan;
mod auto_scale;
mod buffer;
mod mirror;
mod pitch;
mod push;
mod render;
mod snapshot;
#[cfg(test)]
mod tests;
mod trigger;

#[cfg(test)]
pub(crate) use auto_scale::auto_scale_group;
pub(crate) use auto_scale::{apply_auto_scale_group, prepare_auto_scale_group};
pub(crate) use mirror::ScopeMirrors;
pub(crate) use snapshot::ScopeSnapshotPlan;
#[cfg(test)]
pub(crate) use trigger::settle_rescans_in_place;
pub(crate) use trigger::{ScanJob, align_group_followers, scan_for_trigger};

use modular_core::types::{OutputType, ScopeMode};

/// Full-rate ring buffer capacity per scoped lane: 262,144 `f32` samples = 1 MiB.
/// Covers 5.46 s at 48 kHz (a full 4/4 bar down to 44 BPM) or 2.73 s at 96 kHz.
pub(crate) const SCOPE_RING_CAPACITY: usize = 1 << 18;
const SCOPE_RING_MASK: usize = SCOPE_RING_CAPACITY - 1;

/// Maximum waveform/envelope columns emitted per frame to the renderer.
pub(crate) const SCOPE_DISPLAY_POINTS: usize = 1024;

/// Maximum raw full-rate samples emitted per frame for headless spectrum scopes
/// (e.g. `$eq`), keeping 40 ms full-rate even at 192 kHz (7680 samples).
const SCOPE_RAW_MAX_POINTS: usize = 8192;

/// Number of full-rate samples copied out for main-thread YIN pitch estimation
/// (outside the scope lock). 1536 samples with `max_tau = 512` and
/// `window = 512` correlates full periods down to ~94 Hz at 48 kHz with minimal
/// phase-position jitter.
const YIN_SLICE_LEN: usize = 1536;

/// Default fixed timebase (ms) for CV scopes when no `timebase` is specified.
const DEFAULT_CV_TIMEBASE_MS: f32 = 500.0;

/// Fallback audio-rate timebase (ms) chosen by one-shot `AUTO` on aperiodic
/// audio signals such as noise.
const AUTO_APERIODIC_AUDIO_MS: f32 = 20.0;

/// Audio-rate `1-2-5` timebase steps (ms) used by one-shot `AUTO` scaling.
const AUDIO_TIMEBASE_STEPS_MS: &[f32] = &[1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0];

/// Minimum peak-to-peak swing (V) to treat a signal as active for triggering
/// and frequency tracking.
const MIN_ACTIVE_SPAN: f32 = 0.02;

/// Target number of fundamental cycles framed across the canvas in audio mode.
const TARGET_AUDIO_CYCLES: f32 = 3.0;

/// Maximum period (ms) treated as audio-rate periodic (~18 Hz) for one-shot
/// `AUTO` scaling and fallback bass pitch tracking.
const AUDIO_MAX_PERIOD_MS: f32 = 55.5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum MusicalDivision {
    Beat,
    Bar,
}

impl MusicalDivision {
    fn label(self) -> &'static str {
        match self {
            MusicalDivision::Beat => "1 beat",
            MusicalDivision::Bar => "1 bar",
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            MusicalDivision::Beat => "beat",
            MusicalDivision::Bar => "bar",
        }
    }

    fn duration_ms(self, bpm: f32, beats_per_bar: u32) -> f32 {
        let beat_ms = 60_000.0 / bpm;
        match self {
            MusicalDivision::Beat => beat_ms,
            MusicalDivision::Bar => beat_ms * beats_per_bar as f32,
        }
    }
}

/// Recommended timebase and acquisition style computed on demand for one lane,
/// used by one-shot group `AUTO`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum SharedTimebaseTarget {
    /// Periodic audio-rate signal: use `TRIG` at the given window (ms).
    AudioPeriodic(f32),
    /// Aperiodic audio-rate signal (e.g. noise): use `ROLL` at the given window (ms).
    AudioAperiodic(f32),
    /// Slow CV, gate, trigger, or DC/silence: use `ROLL` at a musical division.
    Slow(MusicalDivision, f32),
}

/// Sample-exact trigger state emitted by a scope group's master lane so
/// follower lanes stay phase-aligned down to the sub-sample trigger offset.
#[derive(Clone, Copy)]
pub(crate) enum MasterStep {
    Waiting,
    Triggered {
        trigger_offset: f32,
    },
    Recording,
    /// Master is holding a completed `Single` capture while still appending
    /// post-trigger tail samples into the 1 MiB ring.
    Held,
    Rolling,
    Frozen,
}

/// How a follower or standalone buffer should sync its trigger role against a
/// group's master lane on main-thread UI controls.
#[derive(Clone, Copy)]
pub(crate) enum TriggerRoleSync {
    /// Independent per-lane triggering (no shared group master).
    Standalone,
    /// Phase-locked follower of a group master: `(age_from_end, trigger_offset, valid_span)`.
    Follower(Option<(u64, f32, Option<u64>)>),
}

/// Location of a triggered capture inside the full-rate ring.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct TriggerCapture {
    /// Monotonic sequence index of sample 0 (the first sample after the rising
    /// crossing). Lives at `ring[(start_seq as usize) & SCOPE_RING_MASK]`.
    pub(crate) start_seq: u64,
    /// Sub-sample trigger crossing offset before sample 0, in `[0.0, 1.0)`.
    pub(crate) offset: f32,
    /// Exclusive end sequence when a subsequent gap (`resync`) or freeze ended
    /// continuity after this capture; `None` means continuous up to `total_written`.
    pub(crate) valid_end: Option<u64>,
}

pub(crate) struct ScopeBuffer {
    sample_rate: f32,
    /// Full-rate ring buffer (`SCOPE_RING_CAPACITY` samples = 1 MiB), heap-allocated
    /// on the main thread and swapped O(1) across patch updates. Empty while a
    /// buffer waits for one (see [`ScopeBuffer::without_ring`]), in which case
    /// `total_written` stays 0.
    pub(crate) ring: Box<[f32]>,
    /// Identity of `ring`'s contents: travels with the ring across history
    /// transfers and changes whenever the ring restarts, so a main-thread copy
    /// of it stays valid while this matches.
    pub(crate) ring_id: u64,
    /// Monotonic count of samples written into `ring`. Sample `s` lives at
    /// `ring[(s as usize) & SCOPE_RING_MASK]`.
    pub(crate) total_written: u64,
    /// Earliest sequence number in `ring` with no sample gap before `total_written`.
    pub(crate) continuous_start: u64,
    /// Number of full-rate samples spanning the active timebase window.
    window_samples: usize,
    /// Active trigger mode (`None` = rolling, `Some(Trig)` = continuous, `Some(Single)` = one-shot).
    trigger_mode: Option<ScopeMode>,
    /// Active rising-edge trigger threshold in volts.
    trigger_level: f32,
    /// Adaptive hysteresis state for rising-edge trigger detection.
    trigger_high: bool,
    /// In-progress triggered capture waiting for `capture_target_samples()`.
    pub(crate) pending_trigger: Option<TriggerCapture>,
    /// Most recent completed triggered capture inside `ring`.
    pub(crate) completed_capture: Option<TriggerCapture>,
    /// Set when there is no previous sample to compare against (a new buffer,
    /// or after a gap): the next sample only seeds the trigger state, since an
    /// edge against missing history is not a crossing.
    pub(crate) awaiting_seed: bool,
    /// The sample pushed before the current one, to locate trigger crossings
    /// between samples.
    pub(crate) prev_value: f32,
    /// True once a held `Single` capture has filled the full 1 MiB post-trigger
    /// ring so `completed_capture.start_seq` is never overwritten.
    pub(crate) frozen: bool,

    // ── Trigger, envelope & signal-metadata state ────────────────────────────
    output_type: OutputType,
    /// Settled port bounds `[lo, hi]` from the running patch, when swinging.
    bounds: Option<(f32, f32)>,
    /// Current transport tempo for musical timebases.
    bpm: f32,
    beats_per_bar: u32,
    /// Live envelope follower for activity detection and waiting-state stats.
    env_initialized: bool,
    env_min: f32,
    env_max: f32,
    env_release_coeff: f32,
    /// Analysis Schmitt trigger state for period tracking (runs independently of capture).
    analysis_high: bool,
    samples_since_crossing: u32,
    recent_intervals: [f32; 8],
    interval_write: usize,
    interval_count: usize,
    /// Consecutive audio-rate crossings (`<= AUDIO_MAX_PERIOD_MS`).
    audio_streak: u32,
    /// True while a single-shot (`ScopeMode::Single`) capture is armed to fire.
    single_armed: bool,
    /// Samples elapsed since the last completed triggered capture.
    samples_since_capture: u32,
    /// True while this buffer is driven as a phase-synced follower of another lane.
    is_trigger_follower: bool,
    /// Active displayed timebase (ms) and optional tempo-synced musical division,
    /// changed only by explicit user selection or one-shot `AUTO`.
    current_ms: f32,
    musical_division: Option<MusicalDivision>,
    /// True for headless spectrum scopes (e.g. `$eq`) that must receive raw
    /// full-rate samples without display decimation even at 96/192 kHz.
    raw_full_rate: bool,
    /// The push pass and scope group that last pushed this buffer, so a key
    /// shared by overlapping groups is pushed once per pass.
    pub(crate) push_mark: (u64, usize),
    /// A ring scan a main-thread control asked for, not yet settled.
    pub(crate) rescan: Option<Rescan>,
}

/// A pending ring scan, identified by `epoch`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Rescan {
    epoch: u64,
    /// Keep the current capture unless the scan finds one spanning more.
    widen: bool,
    /// The completed capture when the scan was asked for.
    before: Option<TriggerCapture>,
}
