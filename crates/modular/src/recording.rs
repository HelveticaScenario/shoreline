//! Off-audio-thread stereo recording (24-bit PCM WAV and live stereo stream).
//!
//! The audio callback must never touch the filesystem or allocate, so a
//! recording session is split across a pre-allocated lock-free ring buffer of
//! `(f32, f32)` stereo pairs: the callback pushes pairs into the ring (dropping
//! whole stereo frames when full so left and right can never swap), and either:
//! - a dedicated writer thread drains the ring and encodes a stereo 24-bit PCM
//!   WAV file via `hound`, or
//! - the main thread drains the ring periodically (`AudioRecordingStream`) to
//!   feed the video recorder's audio encoder.

use std::fs::File;
use std::io::BufWriter;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::thread::JoinHandle;
use std::time::Duration;

use hound::{WavSpec, WavWriter};
use rtrb::{Consumer, Producer, RingBuffer};

/// Maximum positive value representable in signed 24-bit PCM (`2^23 - 1`).
const I24_MAX: f32 = 8_388_607.0;

/// Convert a normalized `f32` sample in `[-1.0, 1.0]` to a signed 24-bit PCM
/// integer stored in an `i32` (as `hound::WavWriter` expects for 24-bit WAV).
/// Non-finite inputs clamp to 0 so corrupted samples never produce NaN casts.
#[inline]
pub(crate) fn f32_to_i24(sample: f32) -> i32 {
    let clamped = if sample.is_finite() {
        sample.clamp(-1.0, 1.0)
    } else {
        0.0
    };
    (clamped * I24_MAX).round() as i32
}

/// Four seconds of stereo frames at the stream rate (rounded up to a power of
/// two) — enough headroom that only a sustained disk or IPC stall drops frames.
fn ring_capacity(sample_rate: u32) -> usize {
    (sample_rate as usize * 4).next_power_of_two()
}

/// How long the WAV writer thread sleeps when the ring is empty.
const WRITER_POLL_INTERVAL: Duration = Duration::from_millis(5);

/// Audio-thread half of a recording session. `push_stereo` is wait-free and
/// allocation-free; overflow drops whole stereo frames (counted in
/// `dropped_frames`) so L/R channel alignment is guaranteed by construction.
pub(crate) struct RecordingFeed {
    producer: Producer<(f32, f32)>,
    dropped_frames: Arc<AtomicU64>,
}

impl RecordingFeed {
    /// Push one stereo frame `(left, right)` into the ring; when full, the
    /// frame is dropped and counted.
    #[inline]
    pub(crate) fn push_stereo(&mut self, left: f32, right: f32) {
        if self.producer.push((left, right)).is_err() {
            self.dropped_frames.fetch_add(1, Ordering::Relaxed);
        }
    }
}

/// A finished WAV recording: where it landed, and how many stereo frames never
/// made it. `dropped_frames > 0` means the writer could not keep up with the
/// stream and the file is shorter than the live take.
pub(crate) struct FinishedRecording {
    pub path: PathBuf,
    pub dropped_frames: u64,
}

/// Main-thread handle to an active WAV recording session's writer thread.
pub(crate) struct RecordingSession {
    path: PathBuf,
    stop: Arc<AtomicBool>,
    dropped_frames: Arc<AtomicU64>,
    handle: JoinHandle<Result<(), hound::Error>>,
}

impl RecordingSession {
    /// Stop the writer thread, draining every frame still in the ring to disk
    /// and finalizing the WAV header. The caller must drop the session's
    /// [`RecordingFeed`] first so the final drain observes every pushed frame.
    pub(crate) fn finish(self) -> Result<FinishedRecording, hound::Error> {
        self.stop.store(true, Ordering::Release);
        match self.handle.join() {
            Ok(Ok(())) => Ok(FinishedRecording {
                path: self.path,
                dropped_frames: self.dropped_frames.load(Ordering::Relaxed),
            }),
            Ok(Err(e)) => Err(e),
            Err(_) => Err(hound::Error::IoError(std::io::Error::other(
                "recording writer thread panicked",
            ))),
        }
    }
}

/// A drained chunk of interleaved stereo `f32` audio from an active stream
/// recording, used to feed the video recorder's audio encoder.
pub(crate) struct DrainedRecordingAudio {
    pub samples: Vec<f32>,
    pub sample_rate: u32,
    pub dropped_frames: u64,
}

/// Main-thread consumer half of an active stereo stream recording.
pub(crate) struct AudioRecordingStream {
    consumer: Consumer<(f32, f32)>,
    dropped_frames: Arc<AtomicU64>,
    sample_rate: u32,
}

impl AudioRecordingStream {
    /// Drain all stereo frames currently queued in the ring into an interleaved
    /// `[L0, R0, L1, R1, ...]` buffer.
    pub(crate) fn drain(&mut self) -> DrainedRecordingAudio {
        let frames = self.consumer.slots();
        let mut samples = Vec::with_capacity(frames * 2);
        while let Ok((left, right)) = self.consumer.pop() {
            samples.push(left);
            samples.push(right);
        }
        DrainedRecordingAudio {
            samples,
            sample_rate: self.sample_rate,
            dropped_frames: self.dropped_frames.load(Ordering::Relaxed),
        }
    }
}

/// The single active recording consumer owned by `AudioState`.
pub(crate) enum ActiveRecording {
    Wav(RecordingSession),
    Stream(AudioRecordingStream),
}

/// Create the stereo 24-bit PCM WAV file at `path` and spawn the writer thread.
/// Returns the audio-thread feed and the main-thread session handle.
pub(crate) fn start(
    path: PathBuf,
    sample_rate: u32,
) -> Result<(RecordingFeed, RecordingSession), hound::Error> {
    let spec = WavSpec {
        channels: 2,
        sample_rate,
        bits_per_sample: 24,
        sample_format: hound::SampleFormat::Int,
    };
    let writer = WavWriter::create(&path, spec)?;
    let (producer, consumer) = RingBuffer::new(ring_capacity(sample_rate));
    let dropped_frames = Arc::new(AtomicU64::new(0));
    let stop = Arc::new(AtomicBool::new(false));
    let handle = std::thread::Builder::new()
        .name("wav-recording-writer".into())
        .spawn({
            let dropped_frames = Arc::clone(&dropped_frames);
            let stop = Arc::clone(&stop);
            move || write_loop(consumer, writer, &stop, &dropped_frames)
        })
        .map_err(hound::Error::IoError)?;
    Ok((
        RecordingFeed {
            producer,
            dropped_frames: Arc::clone(&dropped_frames),
        },
        RecordingSession {
            path,
            stop,
            dropped_frames,
            handle,
        },
    ))
}

/// Start a lock-free stereo audio stream for video recording. Returns the
/// audio-thread feed and the main-thread consumer handle.
pub(crate) fn start_stream(sample_rate: u32) -> (RecordingFeed, AudioRecordingStream) {
    let (producer, consumer) = RingBuffer::new(ring_capacity(sample_rate));
    let dropped_frames = Arc::new(AtomicU64::new(0));
    (
        RecordingFeed {
            producer,
            dropped_frames: Arc::clone(&dropped_frames),
        },
        AudioRecordingStream {
            consumer,
            dropped_frames,
            sample_rate,
        },
    )
}

/// Drain the ring to disk until stopped. The stop flag is read before each
/// drain pass, so the pass that observes it still empties the ring — nothing
/// pushed before `finish` is lost.
fn write_loop(
    mut consumer: Consumer<(f32, f32)>,
    mut writer: WavWriter<BufWriter<File>>,
    stop: &AtomicBool,
    dropped_frames: &AtomicU64,
) -> Result<(), hound::Error> {
    let mut reported: u64 = 0;
    loop {
        let stopping = stop.load(Ordering::Acquire);
        let mut wrote_any = false;
        while let Ok((left, right)) = consumer.pop() {
            writer.write_sample(f32_to_i24(left))?;
            writer.write_sample(f32_to_i24(right))?;
            wrote_any = true;
        }
        let total = dropped_frames.load(Ordering::Relaxed);
        if total > reported {
            eprintln!(
                "[recording] ring buffer full — {} stereo frames dropped so far",
                total
            );
            reported = total;
        }
        if stopping {
            break;
        }
        if !wrote_any {
            std::thread::sleep(WRITER_POLL_INTERVAL);
        }
    }
    writer.finalize()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_wav_path(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "shoreline_recording_test_{tag}_{}.wav",
            std::process::id()
        ))
    }

    #[test]
    fn finished_recording_reads_back_as_stereo_24bit_pcm() {
        let path = temp_wav_path("stereo_24bit");
        let (mut feed, session) = start(path.clone(), 48_000).expect("start recording");
        let frames: Vec<(f32, f32)> = (0..2_000)
            .map(|i| {
                let t = i as f32 / 2_000.0;
                ((t * 2.0 - 1.0), (1.0 - t * 2.0) * 0.5)
            })
            .collect();
        for &(l, r) in &frames {
            feed.push_stereo(l, r);
        }
        drop(feed);
        let finished = session.finish().expect("finalize recording");
        assert_eq!(finished.path, path);
        assert_eq!(finished.dropped_frames, 0);

        let mut reader = hound::WavReader::open(&path).expect("open recording");
        let spec = reader.spec();
        assert_eq!(spec.sample_format, hound::SampleFormat::Int);
        assert_eq!(spec.bits_per_sample, 24);
        assert_eq!(spec.channels, 2);
        assert_eq!(spec.sample_rate, 48_000);
        let read: Vec<i32> = reader.samples::<i32>().map(|s| s.unwrap()).collect();
        assert_eq!(read.len(), frames.len() * 2);
        for (i, &(l, r)) in frames.iter().enumerate() {
            assert_eq!(read[i * 2], f32_to_i24(l));
            assert_eq!(read[i * 2 + 1], f32_to_i24(r));
        }

        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn f32_to_i24_clamps_and_handles_non_finite() {
        assert_eq!(f32_to_i24(0.0), 0);
        assert_eq!(f32_to_i24(1.0), 8_388_607);
        assert_eq!(f32_to_i24(-1.0), -8_388_607);
        assert_eq!(f32_to_i24(2.5), 8_388_607);
        assert_eq!(f32_to_i24(-2.5), -8_388_607);
        assert_eq!(f32_to_i24(f32::NAN), 0);
        assert_eq!(f32_to_i24(f32::INFINITY), 0);
    }

    #[test]
    fn full_ring_drops_whole_stereo_frames_without_swapping_channels() {
        let (producer, mut consumer) = RingBuffer::new(2);
        let dropped_frames = Arc::new(AtomicU64::new(0));
        let mut feed = RecordingFeed {
            producer,
            dropped_frames: Arc::clone(&dropped_frames),
        };
        feed.push_stereo(1.0, -1.0);
        feed.push_stereo(2.0, -2.0);
        feed.push_stereo(3.0, -3.0);
        feed.push_stereo(4.0, -4.0);
        assert_eq!(dropped_frames.load(Ordering::Relaxed), 2);
        let mut drained = Vec::new();
        while let Ok(pair) = consumer.pop() {
            drained.push(pair);
        }
        assert_eq!(drained, vec![(1.0, -1.0), (2.0, -2.0)]);
    }

    #[test]
    fn stereo_stream_drains_interleaved_pairs() {
        let (mut feed, mut stream) = start_stream(44_100);
        feed.push_stereo(0.25, -0.25);
        feed.push_stereo(0.5, -0.75);

        let chunk = stream.drain();
        assert_eq!(chunk.sample_rate, 44_100);
        assert_eq!(chunk.dropped_frames, 0);
        assert_eq!(chunk.samples, vec![0.25, -0.25, 0.5, -0.75]);

        let empty = stream.drain();
        assert!(empty.samples.is_empty());
    }
}
