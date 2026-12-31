//! Decodes the audio track of a media file (mp4, m4v, mov, mkv, webm, ogg,
//! opus, mp3, flac, aiff, wav) into per-channel f32 samples.

use std::ffi::c_int;
use std::fs::File;
use std::path::Path;
use std::ptr::NonNull;

use modular_core::poly::PORT_MAX_LANES;
use opusic_c::{
    Channels as OpusChannels, Decoder as OpusDecoder, ErrorCode as OpusError,
    SampleRate as OpusSampleRate, sys as opus_sys,
};
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{
    CODEC_TYPE_MP3, CODEC_TYPE_NULL, CODEC_TYPE_OPUS, CODEC_TYPE_PCM_ALAW, CODEC_TYPE_PCM_F32BE,
    CODEC_TYPE_PCM_F32LE, CODEC_TYPE_PCM_F64BE, CODEC_TYPE_PCM_F64LE, CODEC_TYPE_PCM_MULAW,
    CodecParameters, DecoderOptions,
};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, Packet};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

use crate::audio_container::{Container, aiff_frames, ogg_audio_fits_one_page};

/// Longest media audio track that is decoded into memory, in seconds.
pub(crate) const MAX_MEDIA_DURATION_SECONDS: u64 = 600;

/// Opus always decodes at 48 kHz (RFC 7845 §5.1).
const OPUS_SAMPLE_RATE: u32 = 48_000;

/// Longest Opus packet: 120 ms at 48 kHz (RFC 6716 §2.1.4).
const OPUS_MAX_FRAME_SIZE: usize = 5760;

/// Cap on upfront sample-buffer reservation across all kept channels before any
/// packet is decoded, so untrusted container headers cannot trigger huge OOM
/// allocations; buffers still grow naturally as packets decode.
const MAX_INITIAL_RESERVE_BYTES: usize = 16 * 1024 * 1024;

/// The audio codecs that decode, as named in errors.
const SUPPORTED_CODECS: &str = "AAC, ALAC, FLAC, MP3, Opus, Vorbis and PCM";

pub(crate) struct DecodedAudio {
    pub channels: Vec<Vec<f32>>,
    pub sample_rate: u32,
    /// Bits per sample the file stores. `None` for a lossy codec, which has no
    /// fixed depth.
    pub bit_depth: Option<u32>,
}

/// Decodes the first audio track of `path`. `Ok(None)` means the file has no
/// audio track. Encoder delay is trimmed when the container records it, so the
/// first sample lines up with the first video frame. At most
/// [`PORT_MAX_LANES`] channels are kept. A track longer than
/// `max_duration_seconds` is an error; `None` decodes any length.
pub(crate) fn decode_audio(
    path: &Path,
    max_duration_seconds: Option<u64>,
) -> Result<Option<DecodedAudio>, String> {
    let read_error = |e: std::io::Error| format!("cannot read {}: {e}", path.display());
    let mut file = File::open(path).map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    let container = Container::of(&mut file).map_err(read_error)?;
    let one_page_ogg =
        container == Container::Ogg && ogg_audio_fits_one_page(&mut file).map_err(read_error)?;
    let aiff_frames = match container {
        Container::Aiff => aiff_frames(&mut file).map_err(read_error)?,
        _ => None,
    };
    let file_len = file.metadata().map_or(0, |m| m.len());
    let mut format = probe(path, true)?;
    // An MP3 that records no padding may state no length either, and its
    // estimated length must not cut the sound.
    if format.tracks().iter().any(|track| {
        track.codec_params.codec == CODEC_TYPE_MP3 && track.codec_params.delay.is_none()
    }) {
        format = probe(path, false)?;
    }

    let Some(track) = format.tracks().iter().find(|t| {
        t.codec_params.codec != CODEC_TYPE_NULL
            && (t.codec_params.codec == CODEC_TYPE_OPUS || t.codec_params.sample_rate.is_some())
    }) else {
        return Ok(None);
    };
    let track_id = track.id;
    if track.codec_params.codec == CODEC_TYPE_OPUS {
        let codec_params = track.codec_params.clone();
        return decode_opus(
            format.as_mut(),
            track_id,
            &codec_params,
            file_len,
            max_duration_seconds,
            one_page_ogg,
            path,
        );
    }
    let container_rate = track.codec_params.sample_rate.unwrap_or(0);
    let container_frames = track.codec_params.n_frames;
    let coded_bits_per_sample = track.codec_params.bits_per_coded_sample;
    let bit_depth = stored_bit_depth(&track.codec_params);
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| {
            format!(
                "cannot decode the audio of {}: {e} (supported codecs: {SUPPORTED_CODECS})",
                path.display()
            )
        })?;

    let mut channels: Vec<Vec<f32>> = Vec::new();
    let mut sample_rate = 0;
    let mut max_frames = u64::MAX;
    let mut scratch: Option<SampleBuffer<f32>> = None;

    while let Some(packet) = next_track_packet(format.as_mut(), track_id, path)? {
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            // A damaged packet is skipped; the rest of the track still plays.
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(e) => {
                return Err(format!(
                    "cannot decode the audio of {}: {e}",
                    path.display()
                ));
            }
        };
        let spec = *decoded.spec();
        let stride = spec.channels.count();
        if stride == 0 {
            continue;
        }
        if channels.is_empty() {
            // The decoded rate is authoritative; a container's header can
            // omit or misstate it.
            sample_rate = if spec.rate > 0 {
                spec.rate
            } else {
                container_rate
            };
            if sample_rate == 0 {
                return Ok(None);
            }
            max_frames = max_frames_for(max_duration_seconds, sample_rate);
            channels = allocate_channels(
                stride,
                container_frames,
                max_frames,
                file_len,
                coded_bits_per_sample,
            );
        }
        let samples =
            scratch.get_or_insert_with(|| SampleBuffer::new(decoded.capacity() as u64, spec));
        if samples.capacity() < decoded.capacity() * stride {
            *samples = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        samples.copy_interleaved_ref(decoded);
        append_frames(&mut channels, samples.samples(), stride);
        check_duration_limit(&channels, max_frames, max_duration_seconds, path)?;
    }

    let stated_frames = aiff_frames.or(container_frames.filter(|_| one_page_ogg));
    Ok(finish_decoded_audio(
        channels,
        sample_rate,
        bit_depth,
        stated_frames,
    ))
}

/// Opens `path` for demuxing. `gapless` trims the padding its headers record.
fn probe(path: &Path, gapless: bool) -> Result<Box<dyn FormatReader>, String> {
    let file = File::open(path).map_err(|e| format!("cannot open {}: {e}", path.display()))?;
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(extension);
    }
    let options = FormatOptions {
        enable_gapless: gapless,
        ..Default::default()
    };
    symphonia::default::get_probe()
        .format(&hint, stream, &options, &MetadataOptions::default())
        .map(|probed| probed.format)
        .map_err(|e| format!("cannot read {}: {e}", path.display()))
}

/// Bits per sample `params` states or its codec fixes, or `None` for a codec
/// with no fixed depth.
fn stored_bit_depth(params: &CodecParameters) -> Option<u32> {
    params.bits_per_sample.or(match params.codec {
        CODEC_TYPE_PCM_F64BE | CODEC_TYPE_PCM_F64LE => Some(64),
        CODEC_TYPE_PCM_F32BE | CODEC_TYPE_PCM_F32LE => Some(32),
        CODEC_TYPE_PCM_ALAW | CODEC_TYPE_PCM_MULAW => Some(8),
        _ => None,
    })
}

/// Reads the next packet belonging to `track_id`, returning `Ok(None)` at EOF
/// or stream reset.
fn next_track_packet(
    format: &mut dyn FormatReader,
    track_id: u32,
    path: &Path,
) -> Result<Option<Packet>, String> {
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                return Ok(None);
            }
            Err(SymphoniaError::ResetRequired) => return Ok(None),
            Err(e) => return Err(format!("cannot read {}: {e}", path.display())),
        };
        if packet.track_id() == track_id {
            return Ok(Some(packet));
        }
    }
}

fn max_frames_for(max_duration_seconds: Option<u64>, sample_rate: u32) -> u64 {
    max_duration_seconds.map_or(u64::MAX, |seconds| {
        seconds.saturating_mul(u64::from(sample_rate))
    })
}

/// Allocates per-channel sample buffers with a conservative upfront capacity
/// bounded by the container's frame hint, file size, duration cap, and
/// [`MAX_INITIAL_RESERVE_BYTES`].
fn allocate_channels(
    stride: usize,
    container_frames: Option<u64>,
    max_frames: u64,
    file_len: u64,
    coded_bits_per_sample: Option<u32>,
) -> Vec<Vec<f32>> {
    let kept = stride.min(PORT_MAX_LANES);
    let max_initial_frames =
        (MAX_INITIAL_RESERVE_BYTES / (kept * std::mem::size_of::<f32>())) as u64;
    let coded_bits = u64::from(coded_bits_per_sample.unwrap_or(1).max(1));
    let reserve = container_frames
        .unwrap_or(0)
        .min(max_frames)
        .min(file_len.saturating_mul(8) / coded_bits.saturating_mul(stride as u64))
        .min(max_initial_frames) as usize;
    (0..kept).map(|_| Vec::with_capacity(reserve)).collect()
}

fn check_duration_limit(
    channels: &[Vec<f32>],
    max_frames: u64,
    max_duration_seconds: Option<u64>,
    path: &Path,
) -> Result<(), String> {
    if channels.first().map_or(0, Vec::len) as u64 <= max_frames {
        return Ok(());
    }
    let limit = match max_duration_seconds {
        Some(secs) if secs >= 60 && secs.is_multiple_of(60) => {
            format!("{} minutes", secs / 60)
        }
        Some(secs) => format!("{secs} seconds"),
        None => "the maximum duration".to_string(),
    };
    Err(format!(
        "the audio of {} is longer than {limit}",
        path.display()
    ))
}

/// Cuts `channels` to `stated_frames`, the length the file states when the
/// demuxer reads past it.
fn finish_decoded_audio(
    mut channels: Vec<Vec<f32>>,
    sample_rate: u32,
    bit_depth: Option<u32>,
    stated_frames: Option<u64>,
) -> Option<DecodedAudio> {
    if let Some(frames) = stated_frames.filter(|&frames| frames > 0) {
        for channel in &mut channels {
            channel.truncate(frames as usize);
        }
    }
    if channels.first().is_none_or(Vec::is_empty) {
        return None;
    }
    Some(DecodedAudio {
        channels,
        sample_rate,
        bit_depth,
    })
}

/// Appends interleaved frames of `stride` channels to `channels`. A packet with
/// fewer channels than the track's first fills the missing ones with silence,
/// and one with more drops the extras, so every channel keeps the same length.
fn append_frames(channels: &mut [Vec<f32>], interleaved: &[f32], stride: usize) {
    for frame in interleaved.chunks_exact(stride) {
        for (channel, out) in channels.iter_mut().enumerate() {
            out.push(frame.get(channel).copied().unwrap_or(0.0));
        }
    }
}

struct OpusMultistreamConfig {
    streams: u8,
    coupled: u8,
    mapping: Vec<u8>,
}

struct OpusHeader {
    channels: usize,
    pre_skip: usize,
    output_gain: i16,
    multistream: Option<OpusMultistreamConfig>,
}

/// Parses an Opus identification header from container `extra_data`: RFC 7845
/// (`version` 1..=15, little-endian, used by Ogg and Matroska/WebM) or ISOBMFF
/// `dops` prefixed with `OpusHead` (`version` 0, big-endian, as Symphonia
/// exposes MP4 Opus tracks).
fn parse_opus_header(extra_data: &[u8]) -> Result<OpusHeader, String> {
    if extra_data.len() < 19 || &extra_data[..8] != b"OpusHead" {
        return Err("invalid Opus identification header".to_string());
    }
    let version = extra_data[8];
    if version >> 4 != 0 {
        return Err(format!("unsupported Opus header version {version}"));
    }
    let channels = usize::from(extra_data[9]);
    if channels == 0 {
        return Err("Opus header specifies zero channels".to_string());
    }
    let pre_skip_bytes = [extra_data[10], extra_data[11]];
    let gain_bytes = [extra_data[16], extra_data[17]];
    let (pre_skip, output_gain) = if version == 0 {
        (
            u16::from_be_bytes(pre_skip_bytes),
            i16::from_be_bytes(gain_bytes),
        )
    } else {
        (
            u16::from_le_bytes(pre_skip_bytes),
            i16::from_le_bytes(gain_bytes),
        )
    };
    let mapping_family = extra_data[18];
    let multistream = match mapping_family {
        0 => {
            if channels > 2 {
                return Err(format!(
                    "Opus channel mapping family 0 expects 1 or 2 channels, got {channels}"
                ));
            }
            None
        }
        1 | 2 | 255 => {
            if mapping_family == 1 && channels > 8 {
                return Err(format!(
                    "Opus channel mapping family 1 supports at most 8 channels, got {channels}"
                ));
            }
            let needed = 21 + channels;
            if extra_data.len() < needed {
                return Err("truncated Opus channel mapping table".to_string());
            }
            let streams = extra_data[19];
            let coupled = extra_data[20];
            if streams == 0 || coupled > streams {
                return Err(format!(
                    "invalid Opus multistream counts: streams={streams}, coupled={coupled}"
                ));
            }
            let decoded_channels = u16::from(streams) + u16::from(coupled);
            if decoded_channels > 255 {
                return Err(format!(
                    "Opus multistream decoded channels exceed 255: {decoded_channels}"
                ));
            }
            let mapping = extra_data[21..needed].to_vec();
            if mapping
                .iter()
                .any(|&idx| idx != 255 && u16::from(idx) >= decoded_channels)
            {
                return Err("Opus channel mapping index out of range".to_string());
            }
            Some(OpusMultistreamConfig {
                streams,
                coupled,
                mapping,
            })
        }
        other => {
            return Err(format!("unsupported Opus channel mapping family {other}"));
        }
    };
    Ok(OpusHeader {
        channels,
        pre_skip: usize::from(pre_skip),
        output_gain,
        multistream,
    })
}

/// Safe wrapper over libopus's `OpusMSDecoder` supporting arbitrary channel
/// counts (1..=255) for multistream channel mapping families.
struct MultistreamOpusDecoder {
    ptr: NonNull<opus_sys::OpusMSDecoder>,
    channels: usize,
}

impl MultistreamOpusDecoder {
    fn new(
        sample_rate: u32,
        channels: usize,
        streams: u8,
        coupled: u8,
        mapping: &[u8],
    ) -> Result<Self, OpusError> {
        let mut err: c_int = 0;
        let raw = unsafe {
            opus_sys::opus_multistream_decoder_create(
                sample_rate as i32,
                channels as c_int,
                c_int::from(streams),
                c_int::from(coupled),
                mapping.as_ptr(),
                &mut err,
            )
        };
        if err != opus_sys::OPUS_OK {
            return Err(OpusError::from(err));
        }
        let ptr = NonNull::new(raw).ok_or(OpusError::AllocFail)?;
        Ok(Self { ptr, channels })
    }

    fn decode_float(&mut self, packet: &[u8], pcm: &mut [f32]) -> Result<usize, OpusError> {
        let frame_size = pcm.len() / self.channels;
        let len = unsafe {
            opus_sys::opus_multistream_decode_float(
                self.ptr.as_ptr(),
                packet.as_ptr(),
                packet.len() as i32,
                pcm.as_mut_ptr(),
                frame_size as c_int,
                0,
            )
        };
        if len < 0 {
            Err(OpusError::from(len))
        } else {
            Ok(len as usize)
        }
    }
}

impl Drop for MultistreamOpusDecoder {
    fn drop(&mut self) {
        unsafe {
            opus_sys::opus_multistream_decoder_destroy(self.ptr.as_ptr());
        }
    }
}

enum OpusStreamDecoder {
    Single(OpusDecoder),
    Multistream(MultistreamOpusDecoder),
}

impl OpusStreamDecoder {
    fn from_header(header: &OpusHeader) -> Result<Self, String> {
        match &header.multistream {
            None => {
                let channels = match header.channels {
                    1 => OpusChannels::Mono,
                    2 => OpusChannels::Stereo,
                    n => {
                        return Err(format!(
                            "Opus single-stream expects 1 or 2 channels, got {n}"
                        ));
                    }
                };
                Ok(Self::Single(
                    OpusDecoder::new(channels, OpusSampleRate::Hz48000)
                        .map_err(|e| e.message().to_string())?,
                ))
            }
            Some(ms) => Ok(Self::Multistream(
                MultistreamOpusDecoder::new(
                    OPUS_SAMPLE_RATE,
                    header.channels,
                    ms.streams,
                    ms.coupled,
                    &ms.mapping,
                )
                .map_err(|e| e.message().to_string())?,
            )),
        }
    }

    fn decode_float(&mut self, packet: &[u8], pcm: &mut [f32]) -> Result<usize, OpusError> {
        match self {
            Self::Single(decoder) => decoder.decode_float_to_slice(packet, pcm, false),
            Self::Multistream(decoder) => decoder.decode_float(packet, pcm),
        }
    }
}

/// Decodes an Opus track demuxed by Symphonia into per-channel 48 kHz f32 samples.
fn decode_opus(
    format: &mut dyn FormatReader,
    track_id: u32,
    codec_params: &CodecParameters,
    file_len: u64,
    max_duration_seconds: Option<u64>,
    one_page_ogg: bool,
    path: &Path,
) -> Result<Option<DecodedAudio>, String> {
    let header = match codec_params.extra_data.as_deref() {
        Some(extra) => parse_opus_header(extra)
            .map_err(|e| format!("cannot decode the audio of {}: {e}", path.display()))?,
        None => {
            let channels = codec_params.channels.map_or(2, |c| c.count());
            if !(1..=2).contains(&channels) {
                return Err(format!(
                    "cannot decode the audio of {}: Opus track has {channels} channels without a channel map",
                    path.display()
                ));
            }
            OpusHeader {
                channels,
                pre_skip: codec_params.delay.unwrap_or(0) as usize,
                output_gain: 0,
                multistream: None,
            }
        }
    };

    let mut decoder = OpusStreamDecoder::from_header(&header)
        .map_err(|e| format!("cannot decode the audio of {}: {e}", path.display()))?;
    let stride = header.channels;
    let gain = if header.output_gain != 0 {
        10_f32.powf(f32::from(header.output_gain) / (20.0 * 256.0))
    } else {
        1.0
    };

    let max_frames = max_frames_for(max_duration_seconds, OPUS_SAMPLE_RATE);
    let mut channels = allocate_channels(stride, codec_params.n_frames, max_frames, file_len, None);
    let mut pcm = vec![0.0f32; OPUS_MAX_FRAME_SIZE * stride];
    let mut pre_skip_remaining = header.pre_skip;

    while let Some(packet) = next_track_packet(format, track_id, path)? {
        if packet.buf().is_empty() {
            continue;
        }
        let frames = match decoder.decode_float(packet.buf(), &mut pcm) {
            Ok(frames) => frames,
            // A damaged packet is skipped; the rest of the track still plays.
            Err(OpusError::InvalidPacket) => continue,
            Err(e) => {
                return Err(format!(
                    "cannot decode the audio of {}: {}",
                    path.display(),
                    e.message()
                ));
            }
        };
        if header.output_gain != 0 {
            for sample in &mut pcm[..frames * stride] {
                *sample *= gain;
            }
        }
        // Trim both header pre-skip and any container-supplied leading trim
        // without double-trimming when a container reports the same skip on
        // leading packets. When an Ogg stream's audio fits in one page, the
        // demuxer can report its end padding as a leading trim, so the header
        // and the stated length settle both ends.
        let (trim_start, trim_end) = if one_page_ogg {
            (0, 0)
        } else {
            (packet.trim_start() as usize, packet.trim_end() as usize)
        };
        let start = pre_skip_remaining.max(trim_start).min(frames);
        pre_skip_remaining = pre_skip_remaining.saturating_sub(start);
        let end = frames.saturating_sub(trim_end).max(start);
        append_frames(&mut channels, &pcm[start * stride..end * stride], stride);
        check_duration_limit(&channels, max_frames, max_duration_seconds, path)?;
    }

    // An Ogg Opus stream's stated length counts the pre-skip (RFC 7845 §4).
    let stated_frames = codec_params
        .n_frames
        .filter(|_| one_page_ogg)
        .map(|frames| frames.saturating_sub(header.pre_skip as u64));
    Ok(finish_decoded_audio(
        channels,
        OPUS_SAMPLE_RATE,
        None,
        stated_frames,
    ))
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use super::*;
    use opusic_c::{Application, Encoder as OpusEncoder, multistream};
    use symphonia::core::formats::{Cue, SeekMode, SeekTo, SeekedTo, Track};
    use symphonia::core::meta::Metadata;

    fn decode_audio_capped(path: &Path) -> Result<Option<DecodedAudio>, String> {
        decode_audio(path, Some(MAX_MEDIA_DURATION_SECONDS))
    }

    fn fixture(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures")
            .join(name)
    }

    struct VecFormatReader {
        packets: VecDeque<Packet>,
        tracks: Vec<Track>,
    }

    impl VecFormatReader {
        fn new(packets: Vec<Packet>) -> Self {
            Self {
                packets: packets.into(),
                tracks: Vec::new(),
            }
        }
    }

    impl FormatReader for VecFormatReader {
        fn try_new(
            _source: MediaSourceStream,
            _options: &FormatOptions,
        ) -> symphonia::core::errors::Result<Self> {
            unimplemented!()
        }

        fn cues(&self) -> &[Cue] {
            &[]
        }

        fn metadata(&mut self) -> Metadata<'_> {
            unimplemented!()
        }

        fn seek(
            &mut self,
            _mode: SeekMode,
            _to: SeekTo,
        ) -> symphonia::core::errors::Result<SeekedTo> {
            unimplemented!()
        }

        fn tracks(&self) -> &[Track] {
            &self.tracks
        }

        fn next_packet(&mut self) -> symphonia::core::errors::Result<Packet> {
            self.packets
                .pop_front()
                .ok_or_else(|| SymphoniaError::IoError(std::io::ErrorKind::UnexpectedEof.into()))
        }

        fn into_inner(self: Box<Self>) -> MediaSourceStream {
            unimplemented!()
        }
    }

    fn opus_head_v1(channels: u8, pre_skip: u16, output_gain: i16) -> Box<[u8]> {
        let mut h = Vec::with_capacity(19);
        h.extend_from_slice(b"OpusHead");
        h.push(1);
        h.push(channels);
        h.extend_from_slice(&pre_skip.to_le_bytes());
        h.extend_from_slice(&OPUS_SAMPLE_RATE.to_le_bytes());
        h.extend_from_slice(&output_gain.to_le_bytes());
        h.push(0);
        h.into_boxed_slice()
    }

    fn encode_mono_tone_packets(num_packets: usize, amplitude: f32) -> Vec<Vec<u8>> {
        let mut encoder = OpusEncoder::new(
            OpusChannels::Mono,
            OpusSampleRate::Hz48000,
            Application::Audio,
        )
        .unwrap();
        let frame_len = 960;
        let mut out = Vec::with_capacity(num_packets);
        for p in 0..num_packets {
            let pcm: Vec<f32> = (0..frame_len)
                .map(|i| {
                    let t = (p * frame_len + i) as f32 / OPUS_SAMPLE_RATE as f32;
                    (2.0 * std::f32::consts::PI * 440.0 * t).sin() * amplitude
                })
                .collect();
            let mut buf = vec![0u8; 4000];
            let n = encoder.encode_float_to_slice(&pcm, &mut buf).unwrap();
            buf.truncate(n);
            out.push(buf);
        }
        out
    }

    #[test]
    fn a_codec_that_fixes_its_bit_depth_reports_it() {
        let depth = |codec| stored_bit_depth(CodecParameters::new().for_codec(codec));
        assert_eq!(depth(CODEC_TYPE_PCM_F64BE), Some(64));
        assert_eq!(depth(CODEC_TYPE_PCM_MULAW), Some(8));
        assert_eq!(depth(CODEC_TYPE_MP3), None);
    }

    #[test]
    fn decodes_the_audio_track_of_an_mp4() {
        let audio = decode_audio_capped(&fixture("av.mp4")).unwrap().unwrap();
        assert_eq!(audio.sample_rate, 44_100);
        assert_eq!(audio.channels.len(), 2);
        // Half a second of audio, give or take the codec's frame granularity.
        let frames = audio.channels[0].len();
        assert!((20_000..=24_500).contains(&frames), "frames = {frames}");
        assert_eq!(audio.channels[1].len(), frames);
    }

    #[test]
    fn decoded_audio_carries_the_tone() {
        let audio = decode_audio_capped(&fixture("av.mp4")).unwrap().unwrap();
        let peak = audio.channels[0]
            .iter()
            .fold(0.0f32, |peak, s| peak.max(s.abs()));
        assert!(peak > 0.05 && peak <= 0.2, "peak = {peak}");
    }

    #[test]
    fn a_video_without_sound_has_no_audio() {
        assert!(
            decode_audio_capped(&fixture("silent.mp4"))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn a_packet_with_fewer_channels_pads_the_missing_ones_with_silence() {
        let mut channels = vec![Vec::new(), Vec::new()];
        append_frames(&mut channels, &[1.0, 2.0, 3.0, 4.0], 2);
        append_frames(&mut channels, &[5.0, 6.0], 1);
        assert_eq!(channels[0], vec![1.0, 3.0, 5.0, 6.0]);
        assert_eq!(channels[1], vec![2.0, 4.0, 0.0, 0.0]);
    }

    #[test]
    fn a_packet_with_more_channels_drops_the_extras() {
        let mut channels = vec![Vec::new()];
        append_frames(&mut channels, &[1.0, 2.0, 3.0, 4.0], 2);
        assert_eq!(channels[0], vec![1.0, 3.0]);
    }

    #[test]
    fn decodes_the_opus_audio_track_of_a_webm() {
        let audio = decode_audio_capped(&fixture("opus.webm")).unwrap().unwrap();
        assert_eq!(audio.sample_rate, OPUS_SAMPLE_RATE);
        assert_eq!(audio.channels.len(), 1);
        let frames = audio.channels[0].len();
        assert!(frames > 0, "frames = {frames}");
        let peak = audio.channels[0]
            .iter()
            .fold(0.0f32, |peak, s| peak.max(s.abs()));
        assert!(peak > 0.05 && peak <= 1.0, "peak = {peak}");
    }

    #[test]
    fn parses_rfc7845_and_isobmff_opus_headers() {
        // RFC 7845 (version 1, little-endian) stereo header with pre_skip=312, gain=-256 (-1 dB).
        let rfc = opus_head_v1(2, 312, -256);
        let header = parse_opus_header(&rfc).unwrap();
        assert_eq!(header.channels, 2);
        assert_eq!(header.pre_skip, 312);
        assert_eq!(header.output_gain, -256);
        assert!(header.multistream.is_none());

        // ISOBMFF dops (version 0, big-endian) 5.1 surround header (mapping family 1).
        let mut dops = Vec::new();
        dops.extend_from_slice(b"OpusHead");
        dops.push(0);
        dops.push(6);
        dops.extend_from_slice(&384u16.to_be_bytes());
        dops.extend_from_slice(&48_000u32.to_be_bytes());
        dops.extend_from_slice(&512i16.to_be_bytes());
        dops.push(1);
        dops.push(4);
        dops.push(2);
        dops.extend_from_slice(&[0, 4, 1, 2, 3, 5]);
        let surround = parse_opus_header(&dops).unwrap();
        assert_eq!(surround.channels, 6);
        assert_eq!(surround.pre_skip, 384);
        assert_eq!(surround.output_gain, 512);
        let ms = surround.multistream.unwrap();
        assert_eq!(ms.streams, 4);
        assert_eq!(ms.coupled, 2);
        assert_eq!(ms.mapping, vec![0, 4, 1, 2, 3, 5]);
    }

    #[test]
    fn rejects_invalid_and_unsupported_opus_headers() {
        // Short / invalid magic.
        assert!(parse_opus_header(b"OpusHead").is_err());
        assert!(parse_opus_header(b"NotOpus!01234567890").is_err());

        // Major version >= 1 (version byte >= 16).
        let mut bad_ver = opus_head_v1(2, 0, 0).into_vec();
        bad_ver[8] = 16;
        assert!(parse_opus_header(&bad_ver).is_err());

        // Zero channels.
        let zero_ch = opus_head_v1(0, 0, 0);
        assert!(parse_opus_header(&zero_ch).is_err());

        // Family 0 with > 2 channels.
        let fam0_3ch = opus_head_v1(3, 0, 0);
        assert!(parse_opus_header(&fam0_3ch).is_err());

        // Unsupported mapping family (RFC 8486 family 3 demixing matrix, reserved family 4).
        for fam in [3u8, 4, 254] {
            let mut h = opus_head_v1(4, 0, 0).into_vec();
            h[18] = fam;
            h.extend_from_slice(&[2, 2, 0, 1, 2, 3]);
            assert!(parse_opus_header(&h).is_err(), "family {fam}");
        }

        // Family 1 with > 8 channels.
        let mut fam1_9ch = opus_head_v1(9, 0, 0).into_vec();
        fam1_9ch[18] = 1;
        fam1_9ch.extend_from_slice(&[9, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
        assert!(parse_opus_header(&fam1_9ch).is_err());

        // Truncated mapping table.
        let mut truncated = opus_head_v1(4, 0, 0).into_vec();
        truncated[18] = 1;
        truncated.extend_from_slice(&[2, 2, 0, 1]);
        assert!(parse_opus_header(&truncated).is_err());

        // Zero streams, coupled > streams, streams + coupled > 255, out-of-range mapping index.
        let make_ms = |ch: u8, streams: u8, coupled: u8, mapping: &[u8]| {
            let mut h = opus_head_v1(ch, 0, 0).into_vec();
            h[18] = 255;
            h.push(streams);
            h.push(coupled);
            h.extend_from_slice(mapping);
            h
        };
        assert!(parse_opus_header(&make_ms(2, 0, 0, &[0, 1])).is_err());
        assert!(parse_opus_header(&make_ms(2, 1, 2, &[0, 1])).is_err());
        assert!(parse_opus_header(&make_ms(2, 200, 60, &[0, 1])).is_err());
        assert!(parse_opus_header(&make_ms(2, 1, 0, &[0, 1])).is_err());
        // 255 in mapping means silence and is valid.
        assert!(parse_opus_header(&make_ms(2, 1, 0, &[0, 255])).is_ok());
    }

    #[test]
    fn trims_opus_pre_skip_even_when_container_sets_delay_without_packet_trim() {
        let encoded = encode_mono_tone_packets(5, 0.25);
        // Simulate Ogg Opus where Symphonia sets `codec_params.delay` from
        // OpusHead but leaves `packet.trim_start() == 0` on leading packets.
        let packets: Vec<Packet> = encoded
            .into_iter()
            .enumerate()
            .map(|(i, buf)| Packet::new_from_boxed_slice(0, (i * 960) as u64, 960, buf.into()))
            .collect();
        let mut params = CodecParameters::new();
        params
            .for_codec(CODEC_TYPE_OPUS)
            .with_sample_rate(OPUS_SAMPLE_RATE)
            .with_delay(312)
            .with_extra_data(opus_head_v1(1, 312, 0));

        let mut reader = VecFormatReader::new(packets);
        let decoded = decode_opus(
            &mut reader,
            0,
            &params,
            1024,
            Some(10),
            false,
            Path::new("ogg.opus"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(decoded.channels[0].len(), 5 * 960 - 312);
    }

    #[test]
    fn does_not_double_trim_when_packet_carries_pre_skip_and_handles_trim_end() {
        let encoded = encode_mono_tone_packets(4, 0.25);
        let packets: Vec<Packet> = encoded
            .into_iter()
            .enumerate()
            .map(|(i, buf)| {
                let trim_start = if i == 0 { 312 } else { 0 };
                let trim_end = if i == 3 { 100 } else { 0 };
                Packet::new_trimmed_from_boxed_slice(
                    0,
                    (i * 960) as u64,
                    960,
                    trim_start,
                    trim_end,
                    buf.into(),
                )
            })
            .collect();
        let mut params = CodecParameters::new();
        params
            .for_codec(CODEC_TYPE_OPUS)
            .with_sample_rate(OPUS_SAMPLE_RATE)
            .with_delay(312)
            .with_extra_data(opus_head_v1(1, 312, 0));

        let mut reader = VecFormatReader::new(packets);
        let decoded = decode_opus(
            &mut reader,
            0,
            &params,
            1024,
            Some(10),
            false,
            Path::new("ogg.opus"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(decoded.channels[0].len(), 4 * 960 - 312 - 100);
    }

    #[test]
    fn opus_applies_output_gain_skips_bad_packets_and_enforces_duration_cap() {
        let encoded = encode_mono_tone_packets(6, 0.25);

        let decode_with = |gain_q78: i16, max_secs: Option<u64>, inject_bad: bool| {
            let mut packets = Vec::new();
            if inject_bad {
                packets.push(Packet::new_from_boxed_slice(0, 0, 0, Box::new([])));
                packets.push(Packet::new_from_boxed_slice(
                    0,
                    0,
                    960,
                    Box::new([0xff, 0x00]),
                ));
            }
            for (i, buf) in encoded.iter().enumerate() {
                packets.push(Packet::new_from_boxed_slice(
                    0,
                    (i * 960) as u64,
                    960,
                    buf.clone().into(),
                ));
            }
            let mut params = CodecParameters::new();
            params
                .for_codec(CODEC_TYPE_OPUS)
                .with_sample_rate(OPUS_SAMPLE_RATE)
                .with_extra_data(opus_head_v1(1, 0, gain_q78));
            let mut reader = VecFormatReader::new(packets);
            decode_opus(
                &mut reader,
                0,
                &params,
                2048,
                max_secs,
                false,
                Path::new("t.opus"),
            )
        };

        let unity = decode_with(0, Some(10), true).unwrap().unwrap();
        // -6 dB in Q7.8 is -6 * 256 = -1536 (factor ~0.501).
        let halved = decode_with(-1536, Some(10), false).unwrap().unwrap();
        assert_eq!(unity.channels[0].len(), 6 * 960);
        let peak_unity = unity.channels[0].iter().fold(0.0f32, |m, s| m.max(s.abs()));
        let peak_halved = halved.channels[0]
            .iter()
            .fold(0.0f32, |m, s| m.max(s.abs()));
        let ratio = peak_halved / peak_unity;
        assert!((ratio - 0.501).abs() < 0.02, "ratio = {ratio}");

        // Sub-minute cap formats in seconds (never "0 minutes").
        let err = decode_with(0, Some(0), false).err().unwrap();
        assert!(err.contains("0 seconds"), "{err}");
    }

    #[test]
    fn decodes_multistream_opus_and_clamps_channels_to_port_max_lanes() {
        // 4-channel stream (2 coupled stereo streams, mapping [0, 1, 2, 3]).
        let config = multistream::Config::new(2, 2, [0, 1, 2, 3]);
        let mut encoder =
            multistream::Encoder::new(config, OpusSampleRate::Hz48000, Application::Audio).unwrap();
        let frame_len = 960;
        let mut packets = Vec::new();
        for p in 0..4 {
            let mut pcm = vec![0.0f32; frame_len * 4];
            for i in 0..frame_len {
                let t = (p * frame_len + i) as f32 / OPUS_SAMPLE_RATE as f32;
                let s = (2.0 * std::f32::consts::PI * 440.0 * t).sin() * 0.25;
                pcm[i * 4] = s;
                pcm[i * 4 + 1] = -s;
                pcm[i * 4 + 2] = s * 0.5;
                pcm[i * 4 + 3] = -s * 0.5;
            }
            let mut buf = vec![0u8; 4000];
            let n = encoder.encode_float_to_slice(&pcm, &mut buf).unwrap();
            buf.truncate(n);
            packets.push(Packet::new_from_boxed_slice(
                0,
                (p * frame_len) as u64,
                frame_len as u64,
                buf.into(),
            ));
        }

        let mut head = Vec::new();
        head.extend_from_slice(b"OpusHead");
        head.push(1);
        head.push(4);
        head.extend_from_slice(&0u16.to_le_bytes());
        head.extend_from_slice(&OPUS_SAMPLE_RATE.to_le_bytes());
        head.extend_from_slice(&0i16.to_le_bytes());
        head.push(1);
        head.push(2);
        head.push(2);
        head.extend_from_slice(&[0, 1, 2, 3]);

        let mut params = CodecParameters::new();
        params
            .for_codec(CODEC_TYPE_OPUS)
            .with_sample_rate(OPUS_SAMPLE_RATE)
            .with_extra_data(head.into_boxed_slice());

        let mut reader = VecFormatReader::new(packets);
        let decoded = decode_opus(
            &mut reader,
            0,
            &params,
            4096,
            Some(10),
            false,
            Path::new("quad.opus"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(decoded.channels.len(), 4);
        assert_eq!(decoded.channels[0].len(), 4 * frame_len);
        assert!(decoded.channels[2].iter().any(|s| s.abs() > 0.05));
    }

    #[test]
    fn a_missing_file_is_an_error() {
        assert!(decode_audio_capped(&fixture("absent.mp4")).is_err());
    }

    #[test]
    fn a_file_that_is_not_media_is_an_error() {
        let error = decode_audio_capped(&fixture("../../Cargo.toml"));
        assert!(error.is_err());
    }
}
