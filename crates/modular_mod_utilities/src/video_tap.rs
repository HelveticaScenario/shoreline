use std::ops::Range;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering, fence};

use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::block_input::InputScratch;
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{param_errors::ModuleParamErrors, poly::LaneSum};

/// Number of tap slots the video renderer can read.
pub const MAX_VIDEO_TAPS: usize = 64;

/// Samples each tap remembers; a power of two so the ring index is a mask.
pub const VIDEO_HISTORY_LEN: usize = 4096;

/// The last [`VIDEO_HISTORY_LEN`] samples of each tap, as `f32` bits, written
/// as a ring.
static VIDEO_HISTORY: [[AtomicU32; VIDEO_HISTORY_LEN]; MAX_VIDEO_TAPS] =
    [const { [const { AtomicU32::new(0) }; VIDEO_HISTORY_LEN] }; MAX_VIDEO_TAPS];

/// Packed `(head: u32, valid: u32)` for each tap:
/// - `head` (high 32 bits): one past the engine position of the newest
///   published sample, wrapping. Every tap shares one timeline, so samples line
///   up by position at `position % VIDEO_HISTORY_LEN`.
/// - `valid` (low 32 bits): how many contiguous samples behind `head` have
///   actually been written since the last skip or startup, capped at
///   [`VIDEO_HISTORY_LEN`].
static VIDEO_HEADS: [AtomicU64; MAX_VIDEO_TAPS] = [const { AtomicU64::new(0) }; MAX_VIDEO_TAPS];

#[inline]
fn pack_state(head: u32, valid: u32) -> u64 {
    ((head as u64) << 32) | (valid as u64)
}

#[inline]
fn unpack_state(state: u64) -> (u32, u32) {
    ((state >> 32) as u32, state as u32)
}

/// `valid` after `written` more contiguous samples.
fn grow_valid(valid: u32, written: usize) -> u32 {
    valid
        .saturating_add(written as u32)
        .min(VIDEO_HISTORY_LEN as u32)
}

/// Engine position of slot 0 of the internal block being rendered, wrapping.
/// Written and read only on the audio thread.
static VIDEO_BLOCK_START: AtomicU32 = AtomicU32::new(0);

/// Moves the engine position past an internal block of `len` slots, before the
/// next block's slot 0 renders. Audio thread.
pub fn finish_video_block(len: usize) {
    let start = VIDEO_BLOCK_START.load(Ordering::Relaxed);
    VIDEO_BLOCK_START.store(start.wrapping_add(len as u32), Ordering::Relaxed);
}

/// The engine position of slot `slot` of the internal block being rendered.
fn position_of(slot: usize) -> u32 {
    VIDEO_BLOCK_START
        .load(Ordering::Relaxed)
        .wrapping_add(slot as u32)
}

/// Publishes a tap's skip to `position` when it writes there next without
/// having written the positions before it (after a stop, on startup, or when a
/// slot is newly assigned). Resets `valid` to 0 so readers never read stale or
/// unwritten ring slots across the gap, and returns the current `valid` count.
fn publish_skip(slot: usize, position: u32) -> u32 {
    let (cur_head, cur_valid) = unpack_state(VIDEO_HEADS[slot].load(Ordering::Relaxed));
    if cur_head != position {
        VIDEO_HEADS[slot].store(pack_state(position, 0), Ordering::Release);
        0
    } else {
        cur_valid
    }
}

/// Samples read from a tap, with the position just past the newest.
pub struct VideoTapChunk {
    /// One past the engine position of the newest sample, wrapping; pass it as
    /// `since` on the next read to continue exactly where this one ended. The
    /// samples sit at the positions just before it, so chunks of different taps
    /// line up by it.
    pub head: u32,
    /// The new samples, oldest first, in volts.
    pub samples: Vec<f32>,
}

/// Most samples a tap writes past its published head before publishing them,
/// so a reader treats that many of the oldest ring slots as possibly
/// overwritten.
const PUBLISH_CHUNK: usize = 64;

/// Samples returned the first time a tap is read.
const FIRST_READ_SAMPLES: usize = 1024;

/// Most samples one read returns. The rest of the ring is headroom for the
/// writer to advance into while a read is in progress.
pub const MAX_READ_SAMPLES: usize = VIDEO_HISTORY_LEN - 1024;

/// The samples tap `slot` has written since `since`, a `head` from an earlier
/// read, or its latest few when `since` is `None`. At most
/// [`MAX_READ_SAMPLES`] samples come back, so a reader that falls further
/// behind loses the oldest. `None` when `slot` is not a tap slot. Main thread.
pub fn read_video_since(slot: usize, since: Option<u32>) -> Option<VideoTapChunk> {
    let ring = VIDEO_HISTORY.get(slot)?;
    let (head, valid) = unpack_state(VIDEO_HEADS[slot].load(Ordering::Acquire));
    // A `since` past the head names samples the tap has not written yet.
    let wanted = since.map_or(FIRST_READ_SAMPLES, |since| {
        (head.wrapping_sub(since) as i32).max(0) as usize
    });
    let count = wanted.min(valid as usize).min(MAX_READ_SAMPLES);
    let first = head.wrapping_sub(count as u32);
    let mut samples: Vec<f32> = (0..count as u32)
        .map(|i| {
            let index = first.wrapping_add(i) as usize & (VIDEO_HISTORY_LEN - 1);
            f32::from_bits(ring[index].load(Ordering::Relaxed))
        })
        .collect();
    // A slot the writer overwrote during the read shows a head past it here
    // (the writer's Release stores pair with this fence), so those samples
    // are dropped rather than returned out of order.
    fence(Ordering::Acquire);
    let (after, _) = unpack_state(VIDEO_HEADS[slot].load(Ordering::Relaxed));
    let oldest_intact = after.wrapping_sub((VIDEO_HISTORY_LEN - 1 - PUBLISH_CHUNK) as u32);
    let torn = oldest_intact.wrapping_sub(first) as i32;
    if torn > 0 {
        samples.drain(..(torn as usize).min(count));
    }
    Some(VideoTapChunk { head, samples })
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = video_tap_validate_params -> ModuleParamErrors)]
struct VideoTapParams {
    #[input("signal published to the video renderer", type = audio)]
    input: LaneSum,
    #[input("tap slot the renderer reads it from", range = (0, 63))]
    slot: usize,
}

fn video_tap_validate_params(
    params: VideoTapParams,
    _location: deserr::ValuePointerRef,
) -> Result<VideoTapParams, ModuleParamErrors> {
    if params.slot < MAX_VIDEO_TAPS {
        return Ok(params);
    }
    let mut errors = ModuleParamErrors::default();
    errors.add(
        "slot".to_string(),
        format!("slot must be below {MAX_VIDEO_TAPS}"),
    );
    Err(errors)
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct VideoTapOutputs {
    #[output("output", "the input, passed through", type = cv, default)]
    sample: f32,
}

const VIDEO_TAP_DOCS: ModuleDocs = ModuleDocs {
    summary: "Audio signal for video",
    description: "Publishes an audio signal to the video renderer. The DSL inserts one \
                  for each audio signal a `$v` input reads.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[DocExample {
        title: "LFO driving a video oscillator",
        code: r#"
            const lfo = $sine('0.5hz')
            const visual = $v.out(
              $v.solid($v.osc(lfo.range(1, 10)), 0, 0),
            )
        "#,
    }],
};

#[module(name = "_videoTap", stereo = mono, docs = VIDEO_TAP_DOCS, args(input, slot), block)]
pub struct VideoTap {
    outputs: VideoTapOutputs,
    params: VideoTapParams,
}

impl VideoTap {
    fn update(&mut self, _sample_rate: f32) {
        let value = self.params.input.get_value();
        self.outputs.sample = value;
        let slot = self.params.slot.min(MAX_VIDEO_TAPS - 1);
        let position = position_of(self.current_block_index());
        let valid = publish_skip(slot, position);
        VIDEO_HISTORY[slot][position as usize & (VIDEO_HISTORY_LEN - 1)]
            .store(value.to_bits(), Ordering::Release);
        VIDEO_HEADS[slot].store(
            pack_state(position.wrapping_add(1), grow_valid(valid, 1)),
            Ordering::Release,
        );
    }

    fn process_block(
        &mut self,
        outputs: &mut VideoTapBlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let mut scratch = InputScratch::new();
        let poly = self.params.input.poly();
        let input = poly.block_input(range.clone(), poly.lanes(), &mut scratch)?;
        let slot = self.params.slot.min(MAX_VIDEO_TAPS - 1);
        let ring = &VIDEO_HISTORY[slot];
        let mut head = position_of(range.start);
        let mut valid = publish_skip(slot, head);
        let end = range.end;
        for start in range.step_by(PUBLISH_CHUNK) {
            // A reader that sees any write below synchronizes with this fence,
            // so it sees every head published before the chunk.
            fence(Ordering::Release);
            let chunk_end = (start + PUBLISH_CHUNK).min(end);
            for i in start..chunk_end {
                // Summed as `LaneSum::get_value` sums.
                let value = input.row(i).iter().sum();
                outputs.sample.slot_mut(i)[0] = value;
                ring[head as usize & (VIDEO_HISTORY_LEN - 1)]
                    .store(value.to_bits(), Ordering::Relaxed);
                head = head.wrapping_add(1);
            }
            valid = grow_valid(valid, chunk_end - start);
            VIDEO_HEADS[slot].store(pack_state(head, valid), Ordering::Release);
        }
        Some(())
    }
}

message_handlers!(impl VideoTap {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::poly::PolySignal;
    use modular_runtime::types::{OutputStruct, Signal};
    use std::sync::{Mutex, MutexGuard};

    const SR: f32 = 48_000.0;
    const BLOCK: usize = 256;

    /// The engine position is shared by every tap, so tests that render take
    /// turns.
    static ENGINE: Mutex<()> = Mutex::new(());

    fn engine() -> MutexGuard<'static, ()> {
        ENGINE
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn make(slot: usize, volts: f32) -> VideoTap {
        let mut outputs = VideoTapOutputs::default();
        outputs.set_all_lanes(1);
        VideoTap {
            params: VideoTapParams {
                input: LaneSum::from_poly(PolySignal::mono(Signal::Volts(volts))),
                slot,
            },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    fn read(slot: usize, since: Option<u32>) -> VideoTapChunk {
        read_video_since(slot, since).unwrap()
    }

    #[test]
    fn passes_its_input_through() {
        let mut tap = make(60, 2.5);
        tap.update(SR);
        assert_eq!(tap.outputs.sample, 2.5);
    }

    #[test]
    fn a_slot_beyond_the_taps_is_a_param_error() {
        let mut deserializers = std::collections::HashMap::new();
        crate::install_params_deserializers(&mut deserializers);
        let try_slot = |slot: usize| {
            deserializers["_videoTap"](serde_json::json!({ "input": 0.0, "slot": slot }))
        };
        assert!(try_slot(MAX_VIDEO_TAPS - 1).is_ok());
        assert!(try_slot(MAX_VIDEO_TAPS).is_err());
    }

    #[test]
    fn reading_a_slot_beyond_the_taps_is_none() {
        assert!(read_video_since(MAX_VIDEO_TAPS, None).is_none());
    }

    /// Renders `values` through `tap` one sample at a time, as Sample mode
    /// does, finishing a block every [`BLOCK`] slots.
    fn drive(tap: &mut VideoTap, values: impl Iterator<Item = f32>) {
        for v in values {
            tap.params.input = LaneSum::from_poly(PolySignal::mono(Signal::Volts(v)));
            tap.update(SR);
            let next = tap.current_block_index() + 1;
            if next == BLOCK {
                finish_video_block(BLOCK);
                tap._block_index.set(0);
            } else {
                tap._block_index.set(next);
            }
        }
    }

    #[test]
    fn first_read_returns_the_latest_samples_oldest_first() {
        let _engine = engine();
        let mut tap = make(50, 0.0);
        drive(&mut tap, (0..2048).map(|v| v as f32));
        let chunk = read(50, None);
        assert_eq!(chunk.samples.len(), FIRST_READ_SAMPLES);
        assert_eq!(*chunk.samples.last().unwrap(), 2047.0);
        assert_eq!(chunk.samples[0], 2048.0 - FIRST_READ_SAMPLES as f32);
    }

    #[test]
    fn later_reads_continue_where_the_last_ended() {
        let _engine = engine();
        let mut tap = make(52, 0.0);
        drive(&mut tap, (0..BLOCK).map(|v| v as f32));
        let first = read(52, None);
        drive(&mut tap, (0..6).map(|v| 1000.0 + v as f32));
        let second = read(52, Some(first.head));
        assert_eq!(
            second.samples,
            vec![1000.0, 1001.0, 1002.0, 1003.0, 1004.0, 1005.0]
        );
        assert!(read(52, Some(second.head)).samples.is_empty());
    }

    #[test]
    fn a_reader_that_falls_behind_gets_the_newest_samples() {
        let _engine = engine();
        let mut tap = make(53, 0.0);
        let origin = position_of(0);
        let total = VIDEO_HISTORY_LEN + 512;
        drive(&mut tap, (0..total).map(|v| v as f32));
        let chunk = read(53, Some(origin));
        assert_eq!(chunk.samples.len(), MAX_READ_SAMPLES);
        assert_eq!(*chunk.samples.last().unwrap(), (total - 1) as f32);
        assert_eq!(chunk.samples[0], (total - MAX_READ_SAMPLES) as f32);
    }

    #[test]
    fn reads_across_the_ring_boundary_stay_in_order() {
        let _engine = engine();
        let mut tap = make(54, 0.0);
        let to_edge =
            (VIDEO_HISTORY_LEN - 2).wrapping_sub(position_of(0) as usize) & (VIDEO_HISTORY_LEN - 1);
        drive(&mut tap, (0..to_edge).map(|v| v as f32));
        let before = read(54, None);
        drive(&mut tap, (0..6).map(|v| 100.0 + v as f32));
        let across = read(54, Some(before.head));
        assert_eq!(
            across.samples,
            vec![100.0, 101.0, 102.0, 103.0, 104.0, 105.0]
        );
    }

    #[test]
    fn samples_a_concurrent_writer_overwrites_are_never_returned_out_of_order() {
        let _engine = engine();
        let origin = position_of(0);
        let writer = std::thread::spawn(|| {
            let mut tap = make(55, 0.0);
            drive(&mut tap, (0..2_000_000).map(|v| v as f32));
        });
        while !writer.is_finished() {
            let chunk = read(55, Some(origin));
            for pair in chunk.samples.windows(2) {
                assert_eq!(pair[1], pair[0] + 1.0);
            }
        }
        writer.join().unwrap();
    }

    fn render_block(tap: &mut VideoTap, outputs: &mut VideoTapBlockOutputs, value: f32) {
        tap.params.input = LaneSum::from_poly(PolySignal::mono(Signal::Volts(value)));
        tap.process_block(outputs, 0..BLOCK, SR);
    }

    fn render_blocks(tap: &mut VideoTap, blocks: impl Iterator<Item = f32>) {
        let mut outputs = VideoTapBlockOutputs::new(BLOCK, 1, false);
        for v in blocks {
            render_block(tap, &mut outputs, v);
            finish_video_block(BLOCK);
        }
    }

    #[test]
    fn block_writes_read_back_like_sample_writes() {
        let _engine = engine();
        let mut tap = make(56, 0.0);
        render_blocks(&mut tap, [0.0].into_iter());
        let before = read(56, None);
        render_blocks(&mut tap, [1.0, 2.0].into_iter());
        drive(&mut tap, [3.0].into_iter());
        let chunk = read(56, Some(before.head));
        let mut want = vec![1.0; BLOCK];
        want.extend([2.0; BLOCK]);
        want.push(3.0);
        assert_eq!(chunk.samples, want);
    }

    #[test]
    fn block_writes_a_concurrent_reader_overtakes_are_never_returned() {
        let _engine = engine();
        let origin = position_of(0);
        let writer = std::thread::spawn(|| {
            let mut tap = make(57, 0.0);
            render_blocks(&mut tap, (0..100_000).map(|v| v as f32));
        });
        while !writer.is_finished() {
            let chunk = read(57, Some(origin));
            for pair in chunk.samples.windows(2) {
                assert!(pair[1] == pair[0] || pair[1] == pair[0] + 1.0, "{pair:?}");
            }
        }
        writer.join().unwrap();
    }

    #[test]
    fn taps_read_at_different_moments_line_up_by_position() {
        let _engine = engine();
        let mut x = make(58, 0.0);
        let mut y = make(59, 0.0);
        let mut outputs = VideoTapBlockOutputs::new(BLOCK, 1, false);
        let mut render = |value: f32| {
            render_block(&mut x, &mut outputs, value);
            render_block(&mut y, &mut outputs, -value);
            finish_video_block(BLOCK);
        };
        render(0.0);
        let (x0, y0) = (read(58, None).head, read(59, None).head);
        assert_eq!(x0, y0);
        render(1.0);
        // `x` is read a block before `y`, as a read that lands mid-render sees.
        let early = read(58, Some(x0));
        render(2.0);
        let late = read(59, Some(y0));
        assert_eq!(late.head.wrapping_sub(early.head), BLOCK as u32);
        assert_eq!(early.samples, vec![1.0; BLOCK]);
        let shared = &late.samples[..early.samples.len()];
        assert!(shared.iter().all(|&v| v == -1.0));
    }

    #[test]
    fn skipped_positions_never_leak_stale_samples_and_wrap_around_u32_max() {
        let _engine = engine();
        let mut tap = make(51, 0.0);
        // Simulate starting after a gap and reusing a slot with old ring data.
        render_blocks(&mut tap, [9.0, 9.0, 9.0, 9.0].into_iter());
        let before_stop = read(51, None);
        // Advance the engine clock while the tap is silent (e.g. engine stopped).
        finish_video_block(BLOCK * 2);
        render_blocks(&mut tap, [3.0].into_iter());
        let after_resume = read(51, Some(before_stop.head));
        assert_eq!(after_resume.samples, vec![3.0; BLOCK]);
        let fresh = read(51, None);
        assert_eq!(fresh.samples, vec![3.0; BLOCK]);

        // Crossing u32::MAX must keep returning FIRST_READ_SAMPLES on a fresh read.
        VIDEO_BLOCK_START.store(u32::MAX - 511, Ordering::Relaxed);
        render_blocks(&mut tap, [1.0, 2.0, 3.0, 4.0, 5.0].into_iter());
        let wrapped = read(51, None);
        assert_eq!(wrapped.samples.len(), FIRST_READ_SAMPLES);
        assert_eq!(*wrapped.samples.last().unwrap(), 5.0);
    }
}
