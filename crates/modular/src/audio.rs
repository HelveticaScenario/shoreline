use cpal::FromSample;
use cpal::Host;
use cpal::HostId;
use cpal::Sample;
use cpal::SizedSample;
use cpal::traits::{DeviceTrait, HostTrait};

use modular_core::PORT_MAX_LANES;
use modular_core::PatchGraph;
use modular_core::dsp::schema;
use modular_core::dsp::utilities::video_tap;
use modular_core::dsp::utils::OUTPUT_FULL_SCALE_VOLTS;
use modular_core::profiling::{ModuleProfileAccum, ModuleProfileCollection};

use modular_core::types::ClockMessages;
use modular_core::types::Message;
use modular_core::types::OutputType;
#[cfg(test)]
use modular_core::types::ScopeMode;
use modular_core::types::{PreviousIds, SameIds};
use napi::Result;
use napi::bindgen_prelude::Float32Array;
use napi_derive::napi;
use parking_lot::Mutex;
use ringbuf::{
    HeapRb,
    traits::{Consumer, Producer, Split},
};
use rtrb::{Consumer as RtrbConsumer, Producer as RtrbProducer, RingBuffer};
use std::collections::HashMap;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::AtomicU16;
use std::sync::atomic::AtomicU32;
use std::sync::atomic::AtomicU64;
use std::sync::atomic::{AtomicBool, Ordering};

use modular_core::module_state::{ModuleLiveState, ModuleStateMeta};
use modular_core::patch::Patch;

use crate::stream_health::StreamHealth;
use modular_core::types::{ROOT_OUTPUT_PORT, ScopeBufferKey};
use std::time::Instant;

/// Shared map of live per-module editor state, keyed by module id. Each value is
/// a module's pre-allocated, type-erased live slot (see
/// [`modular_core::module_state`]). The audio thread writes into existing slots
/// (without allocating); the main thread reads them on poll and is the only side
/// that adds or removes keys (in `apply_patch`).
type ModuleStateMap = HashMap<String, Box<dyn ModuleLiveState>>;

type ModuleStateMetas = HashMap<String, Box<dyn ModuleStateMeta>>;

/// Main-thread-only cache of immutable per-module state metadata that doesn't
/// change while playing. Held behind a single lock (see
/// [`AudioState::module_state_meta`]) only because `AudioState` is shared by
/// `Arc` and so must be `Sync`; the audio thread never touches it.
#[derive(Default)]
struct ModuleStateMetaCache {
    /// Metadata for the patch currently playing on the audio thread, keyed by
    /// module id. Paired with the live slots in `get_module_states`.
    live: ModuleStateMetas,
    /// Metadata for patch updates sent to the audio thread but not yet swapped
    /// in, each tagged with its `update_id`, in submission (ascending-id)
    /// order. Multiple entries coexist because a superseded update can still
    /// swap in first — its quantized trigger may fire before the superseding
    /// command is popped. Once the audio thread reports an applied id, the
    /// newest entry at or below it promotes into `live`, so a poll never pairs
    /// one patch's metadata with another patch's still-live state.
    pending: Vec<(u64, ModuleStateMetas)>,
}

impl ModuleStateMetaCache {
    /// Promote pending metadata and prune dropped modules' slots once the swap
    /// applied. Called from the poll path and `apply_patch` so orphan slots can't
    /// accumulate while the editor isn't polling.
    fn promote_if_applied(&mut self, states: &mut ModuleStateMap, applied_update_id: u64) {
        // Entries are id-ascending, so the applied ones are exactly a prefix.
        // Only the newest applied entry promotes: an older one was superseded
        // and its patch is no longer the one playing.
        let applied = self
            .pending
            .iter()
            .take_while(|(id, _)| *id <= applied_update_id)
            .count();
        let Some((_, metas)) = self.pending.drain(..applied).next_back() else {
            return;
        };
        // Keep any slot a still-pending update pre-added — its patch may swap
        // in next and the audio thread only ever writes into existing slots.
        states.retain(|id, _| {
            metas.contains_key(id) || self.pending.iter().any(|(_, m)| m.contains_key(id))
        });
        self.live = metas;
    }
}

/// Structural signature of a module's params JSON used to decide whether an
/// isolated per-slot audio-thread swap can reuse the playing patch's Tarjan
/// SCC mode, polyphony lane count, bounds settlement, and resource tables.
/// Any change to cable objects, array lengths, object key sets, value kinds, or
/// bounds/resource-affecting keys produces a different signature and triggers a
/// safe fallback to full `apply_patch`.
#[derive(PartialEq)]
enum WiringShape {
    Null,
    Bool,
    Number,
    String,
    Exact(serde_json::Value),
    Array(Vec<WiringShape>),
    Object(std::collections::BTreeMap<String, WiringShape>),
}

const STRUCTURAL_PARAM_KEYS: &[&str] = &[
    "min", "max", "mode", "voices", "lanes", "channels", "wav", "drawing", "sample", "file",
    "path", "range",
];

fn param_wiring_signature(val: &serde_json::Value) -> WiringShape {
    match val {
        serde_json::Value::Null => WiringShape::Null,
        serde_json::Value::Bool(_) => WiringShape::Bool,
        serde_json::Value::Number(_) => WiringShape::Number,
        serde_json::Value::String(_) => WiringShape::String,
        serde_json::Value::Array(items) => {
            WiringShape::Array(items.iter().map(param_wiring_signature).collect())
        }
        serde_json::Value::Object(map) => {
            if map.contains_key("module") {
                return WiringShape::Exact(val.clone());
            }
            let mut entries = std::collections::BTreeMap::new();
            for (k, v) in map {
                let shape = if STRUCTURAL_PARAM_KEYS.contains(&k.as_str()) {
                    WiringShape::Exact(v.clone())
                } else {
                    param_wiring_signature(v)
                };
                entries.insert(k.clone(), shape);
            }
            WiringShape::Object(entries)
        }
    }
}

use crate::commands::{
    AudioError, COMMAND_QUEUE_CAPACITY, CommandSender, ERROR_QUEUE_CAPACITY,
    GARBAGE_QUEUE_CAPACITY, GarbageItem, GraphCommand, PatchUpdate, QueuedTrigger, SlotUpdate,
    TransferSourceIds, TransportMeta,
};
use crate::midi::MidiInputManager;
use crate::patch_edits::{PatchEditState, SettledPatch};
use crate::recording::{RecordingFeed, RecordingSession};
use crate::tap::Tap;

// ============================================================================
// Audio Host Information
// ============================================================================

/// Information about an audio host
#[derive(Debug, Clone)]
#[napi(object)]
pub(crate) struct HostInfo {
    /// Host identifier (e.g., "CoreAudio", "WASAPI", "ALSA")
    pub id: String,
    /// Human-readable host name
    pub name: String,
}

// ============================================================================
// Audio Device Information
// ============================================================================

/// Buffer size range for an audio device
#[derive(Debug, Clone)]
#[napi(object)]
pub struct BufferSizeRange {
    pub min: u32,
    pub max: u32,
}

/// Information about an audio device
#[derive(Debug, Clone)]
#[napi(object)]
pub struct AudioDeviceInfo {
    /// Stable Device ID
    pub id: String,
    /// Host ID this device belongs to
    pub host_id: String,
    /// Device name
    pub name: String,
    /// Number of input channels (0 if output-only)
    pub input_channels: u16,
    /// Number of output channels (0 if input-only)
    pub output_channels: u16,
    /// Whether this is the default device for this host
    pub is_default: bool,
    /// The system default itself rather than a device that is the default
    /// now: its stream moves to whatever device becomes the default. Shown
    /// only as System Default.
    pub follows_default: bool,
    /// Default sample rate in Hz
    pub sample_rate: u32,
    /// Supported sample rates (common rates that the device supports)
    pub supported_sample_rates: Vec<u32>,
    /// Buffer size range (min/max), or None if unknown
    pub buffer_size_range: Option<BufferSizeRange>,
}

/// Common sample rates to check for support
pub(crate) const COMMON_SAMPLE_RATES: &[u32] = &[44100, 48000, 88200, 96000, 176400, 192000];

/// The sample rate a device runs at when none is chosen, where it allows it.
const PREFERRED_DEFAULT_SAMPLE_RATE: u32 = 48_000;

/// The buffer size, in frames, the streams use when none is chosen, where
/// the devices allow it.
pub(crate) const PREFERRED_DEFAULT_BUFFER_SIZE: u32 = 256;

/// The sample rate a device runs at when none is chosen:
/// `PREFERRED_DEFAULT_SAMPLE_RATE` where `supported_rates` holds it,
/// otherwise the device's own default (`device_default`) if it is lower,
/// otherwise the highest supported rate below it. A device that supports
/// none of those runs at its own default.
pub(crate) fn preferred_default_sample_rate(device_default: u32, supported_rates: &[u32]) -> u32 {
    if supported_rates.contains(&PREFERRED_DEFAULT_SAMPLE_RATE) {
        return PREFERRED_DEFAULT_SAMPLE_RATE;
    }
    if device_default <= PREFERRED_DEFAULT_SAMPLE_RATE {
        return device_default;
    }
    supported_rates
        .iter()
        .copied()
        .filter(|&r| r <= PREFERRED_DEFAULT_SAMPLE_RATE)
        .max()
        .unwrap_or(device_default)
}

// ============================================================================
// Device Cache
// ============================================================================

/// Cache of all available audio hosts and devices
#[derive(Default)]
pub(crate) struct AudioDeviceCache {
    /// All available hosts
    pub hosts: Vec<HostInfo>,
    /// Output devices keyed by host_id
    pub output_devices: HashMap<String, Vec<AudioDeviceInfo>>,
    /// Input devices keyed by host_id
    pub input_devices: HashMap<String, Vec<AudioDeviceInfo>>,
}

impl AudioDeviceCache {
    pub(crate) fn new() -> Self {
        let mut cache = Self::default();
        cache.refresh(&[], true);
        cache
    }

    /// Re-enumerate every host's devices.
    ///
    /// `keep` names the devices a stream has open: ALSA cannot list an open
    /// `hw:` device (it answers busy), so a kept ALSA device keeps its previous
    /// entry. JACK is re-read only with `rescan_jack`, since listing it
    /// registers two JACK clients that patchbays show appearing and vanishing.
    pub(crate) fn refresh(&mut self, keep: &[&str], rescan_jack: bool) {
        let previous_outputs = std::mem::take(&mut self.output_devices);
        let previous_inputs = std::mem::take(&mut self.input_devices);
        self.hosts.clear();

        for host_id in cpal::available_hosts() {
            let host_id_str = host_key(host_id);

            self.hosts.push(HostInfo {
                id: host_id_str.clone(),
                name: host_id.name().to_owned(),
            });

            if host_id_str == JACK_HOST_ID
                && !rescan_jack
                && let (Some(outputs), Some(inputs)) = (
                    previous_outputs.get(&host_id_str),
                    previous_inputs.get(&host_id_str),
                )
            {
                self.output_devices
                    .insert(host_id_str.clone(), outputs.clone());
                self.input_devices.insert(host_id_str, inputs.clone());
                continue;
            }

            #[cfg(target_os = "macos")]
            if host_id == HostId::CoreAudio {
                let (output_devices, input_devices) =
                    crate::coreaudio_devices::enumerate_devices(&host_id_str);
                self.output_devices
                    .insert(host_id_str.clone(), output_devices);
                self.input_devices.insert(host_id_str, input_devices);
                continue;
            }

            // An empty listing falls through to cpal, which lists the same
            // endpoints more slowly.
            #[cfg(target_os = "windows")]
            if host_id == HostId::Wasapi {
                let (output_devices, input_devices) =
                    crate::wasapi_devices::enumerate_devices(&host_id_str);
                if !output_devices.is_empty() || !input_devices.is_empty() {
                    self.output_devices
                        .insert(host_id_str.clone(), output_devices);
                    self.input_devices.insert(host_id_str, input_devices);
                    continue;
                }
            }

            if let Ok(host) = cpal::host_from_id(host_id) {
                let mut output_devices = enumerate_devices(&host, &host_id_str, Direction::Output);
                let mut input_devices = enumerate_devices(&host, &host_id_str, Direction::Input);
                if host_id_str == PIPEWIRE_HOST_ID {
                    mark_pipewire_defaults(&mut output_devices);
                    mark_pipewire_defaults(&mut input_devices);
                }
                self.output_devices
                    .insert(host_id_str.clone(), output_devices);
                self.input_devices.insert(host_id_str, input_devices);
            }
        }

        for &id in keep {
            restore_missing(&mut self.output_devices, &previous_outputs, id);
            restore_missing(&mut self.input_devices, &previous_inputs, id);
        }
    }

    /// Find an output device by ID
    pub(crate) fn find_output_device(&self, device_id: &str) -> Option<&AudioDeviceInfo> {
        self.output_devices
            .values()
            .flatten()
            .find(|d| d.id == device_id)
    }

    /// Find an input device by ID
    pub(crate) fn find_input_device(&self, device_id: &str) -> Option<&AudioDeviceInfo> {
        self.input_devices
            .values()
            .flatten()
            .find(|d| d.id == device_id)
    }

    /// The name of the listed output device `device_id`.
    pub(crate) fn output_name(&self, device_id: &str) -> Option<String> {
        self.find_output_device(device_id).map(|d| d.name.clone())
    }

    /// The name of the listed input device `device_id`.
    pub(crate) fn input_name(&self, device_id: &str) -> Option<String> {
        self.find_input_device(device_id).map(|d| d.name.clone())
    }

    /// Get output devices for a specific host
    pub(crate) fn output_devices_for_host(&self, host_id: &str) -> Vec<AudioDeviceInfo> {
        self.output_devices
            .get(host_id)
            .cloned()
            .unwrap_or_default()
    }

    /// Get input devices for a specific host
    pub(crate) fn input_devices_for_host(&self, host_id: &str) -> Vec<AudioDeviceInfo> {
        self.input_devices.get(host_id).cloned().unwrap_or_default()
    }
}

/// The id the device cache and saved settings give a host: its `HostId`
/// variant name.
pub(crate) fn host_key(host_id: HostId) -> String {
    format!("{host_id:?}")
}

/// The host a cache id names, if this build has it. cpal reads host names
/// ignoring case, and every variant name is its host's name in some case.
pub(crate) fn parse_host_key(key: &str) -> Option<HostId> {
    key.parse().ok()
}

/// `host_key` of cpal's hosts that the engine treats specially.
pub(crate) const JACK_HOST_ID: &str = "Jack";
const ALSA_HOST_ID: &str = "Alsa";
const PIPEWIRE_HOST_ID: &str = "PipeWire";

/// Whether a host's default output can become another device while a stream
/// is open on it. ALSA's default is a PCM the sound server routes and
/// PipeWire's a node that follows the default sink itself, so their streams
/// move without the engine; JACK opens a client to answer. None is polled.
pub(crate) fn host_default_output_can_change(host_id: &str) -> bool {
    ![JACK_HOST_ID, ALSA_HOST_ID, PIPEWIRE_HOST_ID].contains(&host_id)
}

/// cpal's PipeWire host lists the default sink and source as devices of
/// their own that follow the defaults, and the default sink once more as a
/// duplex alias. The alias goes, and the followers show as System Default.
fn mark_pipewire_defaults(devices: &mut Vec<AudioDeviceInfo>) {
    devices.retain(|d| d.id != PIPEWIRE_DEFAULT_SINK_ALIAS);
    for device in devices.iter_mut().filter(|d| d.is_default) {
        device.follows_default = true;
        device.name = "System Default".to_owned();
    }
}

const PIPEWIRE_DEFAULT_SINK_ALIAS: &str = "pipewire:sink_default";

/// Put `id`'s previous ALSA entry back into `devices` if the new listing lacks
/// it. The restored entry is never the default; the new listing decides that.
fn restore_missing(
    devices: &mut HashMap<String, Vec<AudioDeviceInfo>>,
    previous: &HashMap<String, Vec<AudioDeviceInfo>>,
    id: &str,
) {
    if devices.values().flatten().any(|d| d.id == id) {
        return;
    }
    if let Some(entry) = previous
        .values()
        .flatten()
        .find(|d| d.id == id && d.host_id == ALSA_HOST_ID)
    {
        devices
            .entry(entry.host_id.clone())
            .or_default()
            .push(AudioDeviceInfo {
                is_default: false,
                ..entry.clone()
            });
    }
}

/// Per-host device info for the cache snapshot
#[derive(Debug, Clone)]
#[napi(object)]
pub struct HostDeviceInfo {
    pub host_id: String,
    pub host_name: String,
    pub output_devices: Vec<AudioDeviceInfo>,
    pub input_devices: Vec<AudioDeviceInfo>,
}

/// N-API compatible structure for the full device cache
#[derive(Debug, Clone)]
#[napi(object)]
pub struct DeviceCacheSnapshot {
    /// All hosts with their devices grouped together
    pub hosts: Vec<HostDeviceInfo>,
}

/// Current audio state information
#[derive(Debug, Clone)]
#[napi(object)]
pub struct CurrentAudioState {
    pub host_id: String,
    /// The device the output stream is open on.
    pub output_device_id: String,
    /// The output the user chose: `None` for System Default. It differs
    /// from `output_device_id` while the chosen device is not connected.
    pub chosen_output_device_id: Option<String>,
    /// The settings the user chose, which the saved config holds. The
    /// streams run at them wherever the output device allows.
    pub chosen_sample_rate: u32,
    pub chosen_buffer_size: Option<u32>,
    pub chosen_input_device_id: Option<String>,
    pub output_device_name: Option<String>,
    pub input_device_id: Option<String>,
    pub input_device_name: Option<String>,
    pub sample_rate: u32,
    pub buffer_size: Option<u32>,
    pub output_channels: u16,
    pub input_channels: u16,
    pub fallback_warning: Option<String>,
}

/// Extract supported sample rates and buffer size range from device configs
fn get_device_capabilities(
    configs: impl Iterator<Item = cpal::SupportedStreamConfigRange>,
) -> (Vec<u32>, Option<BufferSizeRange>) {
    let mut supported_rates = std::collections::HashSet::new();
    let mut min_buffer = u32::MAX;
    let mut max_buffer = 0u32;

    for config in configs {
        // Check which common sample rates are supported
        let min_rate = config.min_sample_rate();
        let max_rate = config.max_sample_rate();
        for &rate in COMMON_SAMPLE_RATES {
            if rate >= min_rate && rate <= max_rate {
                supported_rates.insert(rate);
            }
        }

        // Extract buffer size range
        match config.buffer_size() {
            cpal::SupportedBufferSize::Range { min, max } => {
                min_buffer = min_buffer.min(*min);
                max_buffer = max_buffer.max(*max);
            }
            cpal::SupportedBufferSize::Unknown => {}
        }
    }

    let mut rates: Vec<u32> = supported_rates.into_iter().collect();
    rates.sort();

    let buffer_range = if min_buffer <= max_buffer && max_buffer > 0 {
        Some(BufferSizeRange {
            min: min_buffer,
            max: max_buffer,
        })
    } else {
        None
    };

    (rates, buffer_range)
}

/// Which way a device streams.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Direction {
    Output,
    Input,
}

impl Direction {
    /// The default config of device `id` this way, if it streams this way.
    /// JACK answers configs both ways for each of its devices, so there its
    /// description decides; elsewhere the description is not read, as
    /// CoreAudio takes long to give one.
    fn default_config(
        self,
        device: &cpal::Device,
        id: &cpal::DeviceId,
    ) -> Option<cpal::SupportedStreamConfig> {
        let other = match self {
            Direction::Output => cpal::DeviceDirection::Input,
            Direction::Input => cpal::DeviceDirection::Output,
        };
        if id.host() == HostId::Jack && device.description().is_ok_and(|d| d.direction() == other) {
            return None;
        }
        match self {
            Direction::Output => device.default_output_config(),
            Direction::Input => device.default_input_config(),
        }
        .ok()
    }

    fn capabilities(self, device: &cpal::Device) -> (Vec<u32>, Option<BufferSizeRange>) {
        match self {
            Direction::Output => device
                .supported_output_configs()
                .map(get_device_capabilities),
            Direction::Input => device
                .supported_input_configs()
                .map(get_device_capabilities),
        }
        .unwrap_or_default()
    }

    fn host_default(self, host: &Host) -> Option<cpal::Device> {
        match self {
            Direction::Output => host.default_output_device(),
            Direction::Input => host.default_input_device(),
        }
    }
}

/// The devices of `host` that stream `direction`.
fn enumerate_devices(host: &Host, host_id: &str, direction: Direction) -> Vec<AudioDeviceInfo> {
    let default_device_id = direction.host_default(host).and_then(|d| d.id().ok());

    host.devices()
        .map(|devices| {
            devices
                .filter_map(|device| {
                    let id = device.id().ok()?;
                    let config = direction.default_config(&device, &id)?;
                    let (supported_sample_rates, buffer_size_range) =
                        direction.capabilities(&device);
                    let channels = config.channels();
                    let output = direction == Direction::Output;

                    Some(AudioDeviceInfo {
                        follows_default: false,
                        is_default: default_device_id.as_ref() == Some(&id),
                        id: id.to_string(),
                        host_id: host_id.to_string(),
                        name: device.description().ok()?.name().to_owned(),
                        input_channels: if output { 0 } else { channels },
                        output_channels: if output { channels } else { 0 },
                        sample_rate: config.sample_rate(),
                        supported_sample_rates,
                        buffer_size_range,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Find a device of `host` by id that streams `direction`. Only the matching
/// device is asked: `host.output_devices()` probes every device's configs,
/// which costs tens of milliseconds per device on CoreAudio.
fn find_device_in_host(host: &Host, id: &str, direction: Direction) -> Option<cpal::Device> {
    let target = cpal::DeviceId::from_str(id).ok()?;
    host.devices()
        .ok()?
        .find(|d| d.id().ok().as_ref() == Some(&target))
        .filter(|d| direction.default_config(d, &target).is_some())
}

pub(crate) fn find_output_device_in_host(host: &Host, id: &str) -> Option<cpal::Device> {
    find_device_in_host(host, id, Direction::Output)
}

pub(crate) fn find_input_device_in_host(host: &Host, id: &str) -> Option<cpal::Device> {
    find_device_in_host(host, id, Direction::Input)
}

// ============================================================================
// Audio Input Ring Buffer (using ringbuf crate)
// ============================================================================

/// Ring buffer size for audio input (in frames, where each frame has PORT_MAX_LANES samples)
const INPUT_RING_BUFFER_FRAMES: usize = 4096;

/// Total size of the ring buffer in samples
const INPUT_RING_BUFFER_SIZE: usize = INPUT_RING_BUFFER_FRAMES * PORT_MAX_LANES;

/// Producer half of the input ring buffer (used by input stream callback)
pub(crate) type InputBufferProducer = ringbuf::HeapProd<f32>;

/// Consumer half of the input ring buffer (used by output stream callback)
pub(crate) type InputBufferConsumer = ringbuf::HeapCons<f32>;

/// Writer for input audio - owns the producer, moved into input stream closure
pub(crate) struct InputBufferWriter {
    producer: InputBufferProducer,
}

impl InputBufferWriter {
    /// Write interleaved samples to the ring buffer
    pub(crate) fn write(&mut self, data: &[f32]) {
        for &sample in data {
            // Drop samples if buffer is full (better than blocking)
            let _ = self.producer.try_push(sample);
        }
    }
}

/// Reader for input audio - owns the consumer + channel count, moved into output stream closure
pub(crate) struct InputBufferReader {
    consumer: InputBufferConsumer,
    channels: usize,
}

impl InputBufferReader {
    /// Read one frame of input audio (up to PORT_MAX_LANES samples)
    pub(crate) fn read_frame(&mut self) -> [f32; PORT_MAX_LANES] {
        let mut result = [0.0f32; PORT_MAX_LANES];

        if self.channels == 0 {
            return result;
        }

        let samples_to_read = self.channels.min(PORT_MAX_LANES);

        for slot in &mut result[..samples_to_read] {
            if let Some(sample) = self.consumer.try_pop() {
                *slot = sample;
            }
        }

        // Skip extra channels if input has more than PORT_MAX_LANES
        for _ in samples_to_read..self.channels {
            let _ = self.consumer.try_pop();
        }

        result
    }
}

/// Create input ring buffer writer and reader
/// Pass writer to input stream, reader to output stream
pub(crate) fn create_input_ring_buffer(channels: usize) -> (InputBufferWriter, InputBufferReader) {
    let rb = HeapRb::<f32>::new(INPUT_RING_BUFFER_SIZE);
    let (producer, consumer) = rb.split();
    (
        InputBufferWriter { producer },
        InputBufferReader { consumer, channels },
    )
}

/// A patch graph to build on the main thread, with how and when the audio
/// thread applies it.
pub(crate) struct PatchSubmission {
    pub graph: PatchGraph,
    pub sample_rate: f32,
    pub trigger: QueuedTrigger,
    pub update_id: u64,
    pub wav_data: HashMap<String, Arc<modular_core::types::WavData>>,
    pub drawing_data: HashMap<String, Arc<modular_core::drawing::DrawingTable>>,
    pub transport_meta: Option<TransportMeta>,
    pub reset_clock: bool,
    pub at_bar: Option<f64>,
}

/// A fully constructed, resource-prepared patch staged on the main thread,
/// ready to be committed to the audio thread in sub-millisecond time.
/// Dropping a `PreparedPatch` without committing frees everything on the main
/// thread with zero side effects on the running audio engine.
pub(crate) struct PreparedPatch {
    pub(crate) update: PatchUpdate,
    pub(crate) settled: SettledPatch,
    pub(crate) state_metas: ModuleStateMetas,
    pub(crate) state_live: HashMap<String, Box<dyn ModuleLiveState>>,
}

#[napi(object)]
pub struct ApplyPatchError {
    pub message: String,
    pub errors: Option<Vec<ValidationError>>,
}

impl ApplyPatchError {
    fn validation(errors: Vec<ValidationError>) -> Self {
        ApplyPatchError {
            message: "Validation failed".to_string(),
            errors: Some(errors),
        }
    }
}

impl From<napi::Error> for ApplyPatchError {
    fn from(e: napi::Error) -> Self {
        ApplyPatchError {
            message: format!("Failed to apply patch: {}", e),
            errors: None,
        }
    }
}

use crate::validation::ValidationError;
use crate::validation::validate_patch;

/// Volts-to-full-scale factor for audio output.
const AUDIO_OUTPUT_ATTENUATION: f32 = 1.0 / OUTPUT_FULL_SCALE_VOLTS;

/// Volts per unit of audio input: a full-scale input reads as ±5 V, the level
/// of a single voice.
const AUDIO_INPUT_GAIN: f32 = 5.0;

/// Safety hard clip to full scale. Non-finite samples play as silence.
#[inline(always)]
fn safety_clip(x: f32) -> f32 {
    if x.is_finite() {
        x.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

pub(crate) use crate::scope_buffer::ScopeBuffer;
use crate::scope_buffer::{
    DEFAULT_CV_TIMEBASE_MS, MasterStep, SCOPE_RING_CAPACITY, ScanJob, ScopeMirrors,
    ScopeSnapshotPlan, align_group_followers, apply_auto_scale_group, prepare_auto_scale_group,
    scan_for_trigger,
};
use crate::scope_swap::{PendingScopeSwap, install_scope_membership};
use modular_core::types::{ScopeAutoScaleResult, ScopeStats};

/// Shared live scope buffers and multi-lane groups, protected by one mutex.
#[derive(Default)]
pub(crate) struct ScopeState {
    pub(crate) buffers: HashMap<ScopeBufferKey, ScopeBuffer>,
    pub(crate) groups: Vec<ScopeGroup>,
}

/// Interactive scope control update applied atomically to a scope group.
#[napi(object)]
#[derive(Default, Clone, Debug)]
pub struct ScopeControlUpdate {
    pub trigger_mode: Option<String>,
    pub trigger_threshold: Option<f64>,
    pub timebase_ms: Option<f64>,
    pub timebase_division: Option<String>,
    pub trigger_source: Option<ScopeBufferKey>,
    pub clear_trigger_source: Option<bool>,
}

/// All buffer keys belonging to a single multi-lane `.scope()` call, used on
/// the audio thread to lock every trace to one master lane's trigger crossings.
#[derive(Debug, Clone)]
pub(crate) struct ScopeGroup {
    pub keys: Vec<ScopeBufferKey>,
    /// Index into `keys` of the shared trigger master, or `None` for per-lane triggering.
    pub master_idx: Option<usize>,
}

impl ScopeGroup {
    pub(crate) fn master_key(&self) -> Option<&ScopeBufferKey> {
        self.master_idx.and_then(|i| self.keys.get(i))
    }

    fn matches(&self, keys: &[ScopeBufferKey]) -> bool {
        keys.len() == self.keys.len() && self.keys.iter().all(|k| keys.contains(k))
    }

    fn shares_key(&self, keys: &[ScopeBufferKey]) -> bool {
        keys.iter().any(|k| self.keys.contains(k))
    }
}

/// How [`push_scopes_grouped`] asks its caller to feed one buffer over a sub-range.
enum ScopePushMode<'a> {
    Master(&'a mut [MasterStep]),
    Follower(&'a [MasterStep]),
    Standalone,
}

fn push_with_mode(
    buf: &mut ScopeBuffer,
    sub: std::ops::Range<usize>,
    mode: ScopePushMode<'_>,
    sample: impl Fn(usize) -> f32,
) {
    match mode {
        ScopePushMode::Master(steps) => {
            for (j, i) in sub.enumerate() {
                steps[j] = buf.push_as_master(sample(i));
            }
        }
        ScopePushMode::Follower(steps) => {
            for (j, i) in sub.enumerate() {
                buf.push_as_follower(sample(i), steps[j]);
            }
        }
        ScopePushMode::Standalone => {
            buf.push_block(sub, sample);
        }
    }
}

/// Push slots `range` into every scope buffer in `scopes`, driving grouped
/// master/follower lanes in sample-exact lockstep in 256-sample chunks and
/// falling back to standalone pushing if a group's master cannot be resolved.
/// A key shared by overlapping groups is pushed once per chunk, by the first
/// group that drives it. Zero heap allocation (audio-thread safe).
fn push_scopes_grouped(
    scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
    groups: &[ScopeGroup],
    range: std::ops::Range<usize>,
    mut drive: impl FnMut(
        &ScopeBufferKey,
        &mut ScopeBuffer,
        std::ops::Range<usize>,
        ScopePushMode<'_>,
    ) -> bool,
) {
    static PASS: AtomicU64 = AtomicU64::new(1);
    if range.is_empty() {
        return;
    }
    let mut steps = [MasterStep::Waiting; 256];
    let mut pos = range.start;
    while pos < range.end {
        let chunk_end = range.end.min(pos + steps.len());
        let chunk_len = chunk_end - pos;
        let pass = PASS.fetch_add(1, Ordering::Relaxed);

        for group in groups {
            let Some(master_key) = group.master_key() else {
                continue;
            };
            let chunk_ok = scopes
                .get_mut(master_key)
                .filter(|b| b.push_mark != pass)
                .is_some_and(|master_buf| {
                    let ok = drive(
                        master_key,
                        master_buf,
                        pos..chunk_end,
                        ScopePushMode::Master(&mut steps[..chunk_len]),
                    );
                    if ok {
                        master_buf.push_mark = pass;
                    }
                    ok
                });
            if !chunk_ok {
                continue;
            }
            for key in &group.keys {
                if key == master_key {
                    continue;
                }
                if let Some(buf) = scopes.get_mut(key)
                    && buf.push_mark != pass
                {
                    drive(
                        key,
                        buf,
                        pos..chunk_end,
                        ScopePushMode::Follower(&steps[..chunk_len]),
                    );
                    buf.push_mark = pass;
                }
            }
        }

        for (key, buffer) in scopes.iter_mut() {
            if buffer.push_mark == pass {
                continue;
            }
            drive(key, buffer, pos..chunk_end, ScopePushMode::Standalone);
            buffer.push_mark = pass;
        }
        pos = chunk_end;
    }
}

/// Convert a detected audio frequency (Hz) to the nearest MIDI note number
/// (A4 = 440 Hz = MIDI 69, C4 = MIDI 60).
fn hz_to_midi(hz: f64) -> i32 {
    (69.0 + 12.0 * (hz / 440.0).log2()).round() as i32
}

/// Populate `chord_name` on every lane of each multi-lane scope group when 2+
/// distinct pitches sound across the group, using the same mini-notation chord
/// namer as `.pianoroll()`.
fn populate_scope_group_chords(
    entries: &mut [(ScopeBufferKey, Float32Array, ScopeStats)],
    group_keys: &[Vec<ScopeBufferKey>],
) {
    if group_keys.is_empty() || entries.is_empty() {
        return;
    }
    let index_by_key: HashMap<ScopeBufferKey, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, (k, _, _))| (k.clone(), i))
        .collect();

    let mut midis: Vec<i32> = Vec::new();
    let mut indices: Vec<usize> = Vec::new();
    for keys in group_keys {
        midis.clear();
        indices.clear();
        for key in keys {
            if let Some(&idx) = index_by_key.get(key) {
                indices.push(idx);
                if let Some(hz) = entries[idx].2.detected_hz
                    && hz >= 20.0
                    && hz.is_finite()
                {
                    let midi = hz_to_midi(hz);
                    if !midis.contains(&midi) {
                        midis.push(midi);
                    }
                }
            }
        }
        if midis.len() >= 2
            && let Some(name) = modular_core::dsp::chord_naming::name_notes(&midis)
        {
            for &idx in &indices {
                entries[idx].2.chord_name = Some(name.clone());
            }
        }
    }
}

/// Holds one block of scope samples taken while the renderer held the scope
/// collection lock, so the audio thread can push them on its next locked block
/// instead of leaving a gap. Built on the main thread with room for one block
/// per tap; the audio thread only writes into it.
#[derive(Default)]
pub(crate) struct ScopeStash {
    /// Scope keys in a fixed order: `samples` holds one block per key, in turn.
    taps: Vec<ScopeBufferKey>,
    samples: Vec<f32>,
    block_size: usize,
    /// Samples stashed per tap; 0 when nothing is waiting.
    len: usize,
    /// A second block was missed before the first could be pushed.
    overflowed: bool,
}

impl ScopeStash {
    pub(crate) fn new(taps: Vec<ScopeBufferKey>, block_size: usize) -> Self {
        Self {
            samples: vec![0.0; taps.len() * block_size],
            taps,
            block_size,
            len: 0,
            overflowed: false,
        }
    }

    /// Record `len` block slots while the collection is locked elsewhere.
    /// `fill` resolves one tap once and writes `len` samples into `dst`,
    /// returning `false` if its module is gone.
    pub(crate) fn stash(
        &mut self,
        len: usize,
        mut fill: impl FnMut(&ScopeBufferKey, &mut [f32]) -> bool,
    ) {
        if self.taps.is_empty() {
            return;
        }
        if self.len > 0 || len > self.block_size {
            self.overflowed = true;
            return;
        }
        for (key, dst) in self
            .taps
            .iter()
            .zip(self.samples.chunks_exact_mut(self.block_size))
        {
            if !fill(key, &mut dst[..len]) {
                self.overflowed = true;
                return;
            }
        }
        self.len = len;
    }

    /// Push whatever was stashed into `scopes`, which the caller holds locked,
    /// preserving master/follower lockstep across `groups`. If samples were
    /// lost outright, every buffer resyncs instead.
    pub(crate) fn settle(
        &mut self,
        scopes: &mut HashMap<ScopeBufferKey, ScopeBuffer>,
        groups: &[ScopeGroup],
    ) {
        if std::mem::take(&mut self.overflowed) {
            for buffer in scopes.values_mut() {
                buffer.resync();
            }
        } else if self.len > 0 {
            let taps = &self.taps;
            let samples = &self.samples;
            let block_size = self.block_size;
            push_scopes_grouped(scopes, groups, 0..self.len, |key, buf, sub, mode| {
                let Some(idx) = taps.iter().position(|k| k == key) else {
                    return false;
                };
                let base = idx * block_size;
                let slice = &samples[base + sub.start..base + sub.end];
                push_with_mode(buf, 0..slice.len(), mode, |i| slice[i]);
                true
            });
        }
        self.len = 0;
    }
}

/// Per-out-group loudness accumulator. Constructed on the main thread (the
/// strings allocate there); `accumulate` runs on the audio thread and must
/// not allocate.
pub(crate) struct VuMeterState {
    pub module_id: String,
    pub port_name: String,
    /// 1 (mono) or 2 (stereo).
    pub channels: usize,
    /// Signal-driven control taps, sampled so the panel's locked controls
    /// can track them live.
    pub control_sources: Vec<modular_core::types::ScopeLane>,
    levels: VuLevels,
    /// Most recent sample of each control tap, sized to `control_sources`
    /// on construction.
    control_values: Vec<f32>,
}

/// A VU meter's running levels, kept apart from its tap description so the
/// drain can read the tap while it accumulates.
struct VuLevels {
    /// One-pole EMA of x² per channel (300 ms time constant), in volts².
    rms_sq: [f32; 2],
    /// Max |x| per channel since the last `get_vu_meter_frames` read.
    window_peak: [f32; 2],
    rms_coeff: f32,
}

impl VuLevels {
    /// Accumulate slots `range` of channel `ch`'s tap in order.
    fn accumulate_block(
        &mut self,
        ch: usize,
        range: std::ops::Range<usize>,
        sample: impl Fn(usize) -> f32,
    ) {
        let coeff = self.rms_coeff;
        let mut rms_sq = self.rms_sq[ch];
        let mut peak = self.window_peak[ch];
        for i in range {
            let x = sample(i);
            rms_sq += coeff * (x * x - rms_sq);
            let a = x.abs();
            if a > peak {
                peak = a;
            }
        }
        self.rms_sq[ch] = rms_sq;
        self.window_peak[ch] = peak;
    }
}

impl VuMeterState {
    pub(crate) fn new(spec: &modular_core::types::VuMeterSpec, sample_rate: f32) -> Self {
        Self {
            module_id: spec.module_id.clone(),
            port_name: spec.port_name.clone(),
            channels: (spec.channels as usize).clamp(1, 2),
            control_sources: spec.control_sources.clone().unwrap_or_default(),
            levels: VuLevels {
                rms_sq: [0.0; 2],
                window_peak: [0.0; 2],
                rms_coeff: 1.0 - (-1.0f32 / (0.3 * sample_rate)).exp(),
            },
            control_values: vec![0.0; spec.control_sources.as_ref().map_or(0, Vec::len)],
        }
    }

    /// Carry running levels over from this meter's predecessor so a patch
    /// update doesn't blink the display.
    pub(crate) fn transfer_levels_from(&mut self, prev: &VuMeterState) {
        self.levels.rms_sq = prev.levels.rms_sq;
        self.levels.window_peak = prev.levels.window_peak;
    }

    /// Snapshot the current levels and reset the peak window. Main thread only.
    pub(crate) fn take_frame(&mut self) -> modular_core::types::VuMeterFrame {
        let frame = modular_core::types::VuMeterFrame {
            module_id: self.module_id.clone(),
            rms: (0..self.channels)
                .map(|c| self.levels.rms_sq[c].sqrt() as f64)
                .collect(),
            peak: (0..self.channels)
                .map(|c| self.levels.window_peak[c] as f64)
                .collect(),
            controls: (!self.control_sources.is_empty())
                .then(|| self.control_values.iter().map(|&v| v as f64).collect()),
        };
        self.levels.window_peak = [0.0; 2];
        frame
    }
}

#[cfg(test)]
mod device_cache_tests {
    use super::{
        ALSA_HOST_ID, AudioDeviceInfo, JACK_HOST_ID, PIPEWIRE_HOST_ID,
        host_default_output_can_change, host_key, mark_pipewire_defaults, parse_host_key,
        restore_missing,
    };
    use std::collections::HashMap;

    #[test]
    fn every_host_key_names_its_host() {
        for &host in cpal::ALL_HOSTS {
            assert_eq!(parse_host_key(&host_key(host)), Some(host), "{host:?}");
            assert_eq!(parse_host_key(host.name()), Some(host), "{host:?}");
        }
        assert_eq!(parse_host_key("NoSuchHost"), None);
    }

    #[test]
    fn pipewire_defaults_show_as_system_default() {
        let mut follower = device("pipewire:output_default", PIPEWIRE_HOST_ID);
        follower.is_default = true;
        let mut devices = vec![
            device("pipewire:sink_default", PIPEWIRE_HOST_ID),
            follower,
            device("pipewire:sink_a", PIPEWIRE_HOST_ID),
        ];

        mark_pipewire_defaults(&mut devices);

        let shown: Vec<_> = devices
            .iter()
            .map(|d| (d.id.as_str(), d.name.as_str(), d.follows_default))
            .collect();
        assert_eq!(
            shown,
            [
                ("pipewire:output_default", "System Default", true),
                ("pipewire:sink_a", "pipewire:sink_a", false),
            ]
        );
    }

    #[test]
    fn named_host_keys_match_their_hosts() {
        #[cfg(target_os = "linux")]
        {
            assert_eq!(host_key(cpal::HostId::Alsa), ALSA_HOST_ID);
            assert_eq!(host_key(cpal::HostId::PipeWire), PIPEWIRE_HOST_ID);
            assert!(host_default_output_can_change(&host_key(
                cpal::HostId::PulseAudio
            )));
        }
        assert_eq!(host_key(cpal::HostId::Jack), JACK_HOST_ID);
        for id in [JACK_HOST_ID, ALSA_HOST_ID, PIPEWIRE_HOST_ID] {
            assert!(!host_default_output_can_change(id), "{id}");
        }
    }

    fn device(id: &str, host_id: &str) -> AudioDeviceInfo {
        AudioDeviceInfo {
            id: id.to_string(),
            host_id: host_id.to_string(),
            name: id.to_string(),
            input_channels: 0,
            output_channels: 2,
            follows_default: false,
            is_default: false,
            sample_rate: 48_000,
            supported_sample_rates: vec![48_000],
            buffer_size_range: None,
        }
    }

    #[test]
    fn an_open_device_missing_from_a_rescan_keeps_its_entry() {
        let previous = HashMap::from([(
            "Alsa".to_string(),
            vec![device("alsa:hw:1", "Alsa"), device("alsa:hw:2", "Alsa")],
        )]);
        let mut devices = HashMap::from([("Alsa".to_string(), vec![device("alsa:hw:2", "Alsa")])]);

        restore_missing(&mut devices, &previous, "alsa:hw:1");

        let ids: Vec<&str> = devices["Alsa"].iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["alsa:hw:2", "alsa:hw:1"]);
    }

    #[test]
    fn a_restored_device_does_not_claim_the_default() {
        let mut open = device("alsa:hw:1", "Alsa");
        open.is_default = true;
        let previous = HashMap::from([("Alsa".to_string(), vec![open])]);
        let mut devices = HashMap::from([("Alsa".to_string(), vec![])]);

        restore_missing(&mut devices, &previous, "alsa:hw:1");

        assert!(!devices["Alsa"][0].is_default);
    }

    #[test]
    fn an_open_device_missing_on_another_host_is_gone() {
        let previous = HashMap::from([(
            "CoreAudio".to_string(),
            vec![device("coreaudio:Interface", "CoreAudio")],
        )]);
        let mut devices = HashMap::from([("CoreAudio".to_string(), vec![])]);

        restore_missing(&mut devices, &previous, "coreaudio:Interface");

        assert!(devices["CoreAudio"].is_empty());
    }

    #[test]
    fn a_listed_or_unknown_device_is_left_alone() {
        let previous = HashMap::from([("Alsa".to_string(), vec![device("alsa:hw:1", "Alsa")])]);
        let mut devices = HashMap::from([("Alsa".to_string(), vec![device("alsa:hw:1", "Alsa")])]);

        restore_missing(&mut devices, &previous, "alsa:hw:1");
        restore_missing(&mut devices, &previous, "alsa:hw:9");

        assert_eq!(devices["Alsa"].len(), 1);
    }
}

#[cfg(test)]
mod scope_buffer_tests {
    use super::{ScopeBuffer, ScopeMode};

    fn assert_same(a: &ScopeBuffer, b: &ScopeBuffer) {
        assert_eq!(a.total_written, b.total_written);
        assert_eq!(a.continuous_start, b.continuous_start);
        assert_eq!(a.pending_trigger, b.pending_trigger);
        assert_eq!(a.completed_capture, b.completed_capture);
        assert_eq!(a.awaiting_seed, b.awaiting_seed);
        assert_eq!(a.frozen, b.frozen);
        assert_eq!(a.prev_value.to_bits(), b.prev_value.to_bits());
        assert_eq!(a.get_buffer().to_vec(), b.get_buffer().to_vec());
    }

    #[test]
    fn push_block_matches_per_sample_push() {
        let sample_rate = 48_000.0f32;
        let signal = |n: usize| 3.0 * (n as f32 * 0.013).sin();
        for trigger in [
            None,
            Some((500, ScopeMode::Trig)),
            Some((500, ScopeMode::Single)),
        ] {
            for ms_per_frame in [10, 100] {
                let mut per_sample = ScopeBuffer::new_with_options(
                    ms_per_frame,
                    trigger,
                    None,
                    modular_core::types::OutputType::Cv,
                    sample_rate,
                );
                let mut per_block = ScopeBuffer::new_with_options(
                    ms_per_frame,
                    trigger,
                    None,
                    modular_core::types::OutputType::Cv,
                    sample_rate,
                );
                // Uneven block lengths so blocks straddle the ring wraparound.
                let mut start = 0;
                for len in [1, 256, 77, 1024, 513, 3, 2048]
                    .into_iter()
                    .cycle()
                    .take(40)
                {
                    let range = start..start + len;
                    for n in range.clone() {
                        per_sample.push(signal(n));
                    }
                    per_block.push_block(range, signal);
                    assert_same(&per_sample, &per_block);
                    start += len;
                }
            }
        }
    }
}

#[cfg(test)]
mod grouped_push_tests {
    use super::{ScopeBuffer, ScopeGroup, ScopePushMode, push_scopes_grouped};
    use modular_core::types::{OutputType, ScopeBufferKey};
    use std::collections::HashMap;

    fn key(id: &str) -> ScopeBufferKey {
        super::tests::scope_key(id)
    }

    /// Push one block, the master tap of `missing` unresolvable, and return
    /// each key's (master, follower, standalone) push counts.
    fn push_once(groups: &[ScopeGroup], missing: &str) -> HashMap<String, (usize, usize, usize)> {
        let mut scopes: HashMap<ScopeBufferKey, ScopeBuffer> = groups
            .iter()
            .flat_map(|g| g.keys.iter())
            .map(|k| {
                let buf = ScopeBuffer::new_with_options(100, None, None, OutputType::Cv, 48_000.0);
                (k.clone(), buf)
            })
            .collect();
        let mut counts: HashMap<String, (usize, usize, usize)> = HashMap::new();
        push_scopes_grouped(&mut scopes, groups, 0..64, |k, _, _, mode| {
            if k.module_id == missing {
                return false;
            }
            let entry = counts.entry(k.module_id.clone()).or_default();
            match mode {
                ScopePushMode::Master(_) => entry.0 += 1,
                ScopePushMode::Follower(_) => entry.1 += 1,
                ScopePushMode::Standalone => entry.2 += 1,
            }
            true
        });
        counts
    }

    fn pair(master: &str, follower: &str) -> ScopeGroup {
        ScopeGroup {
            keys: vec![key(master), key(follower)],
            master_idx: Some(0),
        }
    }

    #[test]
    fn every_key_is_pushed_once_however_many_groups() {
        let groups: Vec<ScopeGroup> = (0..200)
            .map(|i| pair(&format!("m{i}"), &format!("f{i}")))
            .collect();
        let counts = push_once(&groups, "m150");
        for i in 0..200 {
            let (m, f) = (&counts.get(&format!("m{i}")), &counts[&format!("f{i}")]);
            if i == 150 {
                assert_eq!(*m, None, "an unresolved master is never pushed");
                assert_eq!(*f, (0, 0, 1), "its follower falls back to standalone");
            } else {
                assert_eq!(*m, Some(&(1, 0, 0)), "m{i}");
                assert_eq!(*f, (0, 1, 0), "f{i}");
            }
        }
    }

    #[test]
    fn a_key_shared_by_two_groups_follows_the_first() {
        let groups = vec![pair("a", "shared"), pair("b", "shared")];
        let counts = push_once(&groups, "");
        assert_eq!(counts["shared"], (0, 1, 0));
        assert_eq!(counts["a"], (1, 0, 0));
        assert_eq!(counts["b"], (1, 0, 0));
    }
}

#[cfg(test)]
mod vu_meter_state_tests {
    use super::VuMeterState;
    use modular_core::types::VuMeterSpec;

    #[test]
    fn rms_converges_to_sine_rms_and_peak_resets() {
        let sample_rate = 48_000.0f32;
        let spec = VuMeterSpec {
            key: "t".to_string(),
            module_id: "t".to_string(),
            port_name: "output".to_string(),
            channels: 1,
            mute_module_id: Some("m".to_string()),
            control_sources: None,
        };
        let mut state = VuMeterState::new(&spec, sample_rate);
        let amp = 5.0f32;
        let freq = 440.0f32;
        state
            .levels
            .accumulate_block(0, 0..sample_rate as usize, |n| {
                amp * (2.0 * std::f32::consts::PI * freq * n as f32 / sample_rate).sin()
            });
        let mut frame = state.take_frame();
        let expected_rms = (amp / 2.0f32.sqrt()) as f64;
        assert!(
            (frame.rms[0] - expected_rms).abs() / expected_rms < 0.02,
            "rms {} not within 2% of {}",
            frame.rms[0],
            expected_rms
        );
        assert!(
            (frame.peak[0] - amp as f64).abs() < 0.01,
            "peak {} != {}",
            frame.peak[0],
            amp
        );
        // The peak window resets on read; RMS keeps its running level.
        frame = state.take_frame();
        assert_eq!(frame.peak[0], 0.0);
        assert!(frame.rms[0] > 0.0);
    }
}

// ============================================================================
// Command Queue Types
// ============================================================================

/// Producer end of the command queue (main thread → audio thread)
pub(crate) type CommandProducer = RtrbProducer<GraphCommand>;
/// Consumer end of the command queue (audio thread ← main thread)
pub(crate) type CommandConsumer = RtrbConsumer<GraphCommand>;

/// Producer end of the error queue (audio thread → main thread)
pub(crate) type ErrorProducer = RtrbProducer<AudioError>;
/// Consumer end of the error queue (main thread ← audio thread)
pub(crate) type ErrorConsumer = RtrbConsumer<AudioError>;

/// Producer end of the garbage queue (audio thread → main thread)
pub(crate) type GarbageProducer = RtrbProducer<GarbageItem>;
/// Consumer end of the garbage queue (main thread ← audio thread)
pub(crate) type GarbageConsumer = RtrbConsumer<GarbageItem>;

/// Create the command, error, and garbage queues for audio thread communication
pub(crate) fn create_audio_channels() -> (
    CommandProducer,
    CommandConsumer,
    ErrorProducer,
    ErrorConsumer,
    GarbageProducer,
    GarbageConsumer,
) {
    let (cmd_prod, cmd_cons) = RingBuffer::new(COMMAND_QUEUE_CAPACITY);
    let (err_prod, err_cons) = RingBuffer::new(ERROR_QUEUE_CAPACITY);
    let (garbage_prod, garbage_cons) = RingBuffer::new(GARBAGE_QUEUE_CAPACITY);
    (
        cmd_prod,
        cmd_cons,
        err_prod,
        err_cons,
        garbage_prod,
        garbage_cons,
    )
}

// ============================================================================
// AudioStateHandle - Main thread side
// ============================================================================

/// Main thread handle for audio state. Sends commands to audio thread.
pub(crate) struct AudioState {
    commands: Mutex<CommandSender>,
    /// Error queue consumer (main thread ← audio thread)
    error_rx: Mutex<ErrorConsumer>,
    /// Garbage queue consumer - drains deferred deallocations from audio thread
    garbage_rx: Mutex<GarbageConsumer>,
    /// Stopped flag - shared with audio thread for quick reads
    stopped: Arc<AtomicBool>,
    /// Live scope buffers and multi-lane groups - shared with audio thread
    scopes: Arc<Mutex<ScopeState>>,
    /// Main-thread copies of the scope rings that display snapshots render from.
    scope_mirrors: Mutex<ScopeMirrors>,
    /// Recycled 1 MiB scope rings reclaimed from displaced patch updates.
    scope_ring_pool: Mutex<Vec<Box<[f32]>>>,
    /// VU meter collection - shared with audio thread for UI reads. Replaced
    /// wholesale on patch updates; entries are in the patch's display order.
    vu_collection: Arc<Mutex<Vec<VuMeterState>>>,
    /// Audio-thread half of the active recording session, shared with the
    /// callback: a lock-free ring the callback pushes f32 samples into. All
    /// disk I/O happens on the session's writer thread.
    recording_feed: Arc<Mutex<Option<RecordingFeed>>>,
    /// Main-thread handle to the active recording session's writer thread.
    recording_session: Mutex<Option<RecordingSession>>,
    /// Sample rate
    sample_rate: f32,
    /// Output channels of the stream playing the engine
    channels: AtomicU16,
    /// Audio budget meter - written by audio thread, read by main thread
    audio_budget_meter: Arc<AudioBudgetMeter>,
    /// Live per-module editor state, written by the audio thread and read by the
    /// main thread. The audio thread only writes into existing slots; the main
    /// thread owns adding and removing keys.
    module_states: Arc<Mutex<ModuleStateMap>>,
    /// Main-thread cache of per-module state metadata (live + pending), used to
    /// build the editor JSON in `get_module_states`. Single lock for `&self`
    /// mutation; the audio thread never touches it. See [`ModuleStateMetaCache`].
    module_state_meta: Mutex<ModuleStateMetaCache>,
    /// The built patches an edit can still reach (the playing one first, then
    /// any queued), and the edits a patch update still compiling must apply
    /// again. Main thread only.
    patch_edits: Mutex<PatchEditState>,
    /// The last successfully built editor-state JSON, served when a poll loses
    /// the `module_states` try_lock race with the audio thread — so contention
    /// reads as an unchanged poll, never as "all modules removed". Shared via
    /// `Arc` so both retaining and serving it are pointer swaps, never deep
    /// clones of the map.
    module_states_snapshot: Mutex<Arc<HashMap<String, serde_json::Value>>>,
    /// MIDI input manager - shared with audio thread for polling
    midi_manager: Arc<MidiInputManager>,
    /// Transport state meter - written by audio thread, read by main thread
    pub transport_meter: Arc<TransportMeter>,
    /// Set true if the audio callback caught an unwinding panic. Once set the
    /// callback writes silence forever; the stream must be torn down and the
    /// Synthesizer recreated to recover.
    pub audio_thread_panicked: Arc<AtomicBool>,
    /// Internal block size used when constructing modules. Today the audio
    /// callback drives the inner loop at `block_size=1` regardless of the
    /// CPAL buffer size; the block-aware callback rewrite lands separately.
    /// Plumbed through `make_stream` so the audio thread can be flipped to
    /// a real block size without touching every constructor call site.
    pub block_size: usize,
    /// Per-module profile snapshot. Audio thread writes via try_lock at
    /// callback end (see `modular_core::profiling::flush_into`); main thread
    /// drains via `get_module_profile`.
    module_profile_collection: ModuleProfileCollection,
    /// Refcount of enable requests. The underlying profiling global is on
    /// iff this is > 0. Lets multiple consumers (UI panel, future telemetry
    /// hooks) coexist without one clobbering another's enable state.
    module_profiling_enable_count: Arc<AtomicU32>,
}

/// A module rebuilt on its own for one patch.
pub(crate) struct RebuiltModule {
    /// Its id in that patch.
    pub(crate) id: String,
    pub(crate) module: Box<dyn modular_core::types::Sampleable>,
    /// That patch's update id.
    pub(crate) update_id: u64,
    /// True when the patch is still waiting for a bar or beat rather than
    /// playing now.
    pub(crate) queued: bool,
    /// The params it was built from.
    pub(crate) params: serde_json::Value,
}

impl AudioState {
    /// Create a new AudioState with command queue channels
    pub(crate) fn new_with_channels(
        command_tx: CommandProducer,
        error_rx: ErrorConsumer,
        garbage_rx: GarbageConsumer,
        sample_rate: f32,
        channels: u16,
        midi_manager: Arc<MidiInputManager>,
        block_size: usize,
    ) -> Self {
        Self {
            commands: Mutex::new(CommandSender::new(command_tx)),
            error_rx: Mutex::new(error_rx),
            garbage_rx: Mutex::new(garbage_rx),
            stopped: Arc::new(AtomicBool::new(true)),
            scopes: Arc::new(Mutex::new(ScopeState::default())),
            scope_mirrors: Mutex::new(ScopeMirrors::default()),
            scope_ring_pool: Mutex::new(Vec::new()),
            vu_collection: Arc::new(Mutex::new(Vec::new())),
            recording_feed: Arc::new(Mutex::new(None)),
            recording_session: Mutex::new(None),
            sample_rate,
            channels: AtomicU16::new(channels),
            audio_budget_meter: Arc::new(AudioBudgetMeter::default()),
            module_states: Arc::new(Mutex::new(HashMap::new())),
            module_state_meta: Mutex::new(ModuleStateMetaCache::default()),
            patch_edits: Mutex::default(),
            module_states_snapshot: Mutex::new(Arc::new(HashMap::new())),
            midi_manager,
            transport_meter: Arc::new(TransportMeter::default()),
            audio_thread_panicked: Arc::new(AtomicBool::new(false)),
            block_size,
            module_profile_collection: modular_core::profiling::new_collection(),
            module_profiling_enable_count: Arc::new(AtomicU32::new(0)),
        }
    }

    /// Prune `state` against the updates the audio thread has applied or
    /// cancelled (see [`PatchEditState::prune`]). Returns false when no patch
    /// has taken over yet.
    fn prune_patches(&self, state: &mut PatchEditState) -> bool {
        state.prune(
            self.transport_meter.read_applied_update_id(),
            self.transport_meter.read_cancelled_update_id(),
        )
    }

    /// Mark any queued patch as cancelled, so no edit sent from now on
    /// reaches it.
    pub(crate) fn mark_queued_cancel(&self) {
        let mut state = self.patch_edits.lock();
        if self.prune_patches(&mut state) {
            state.cancel_queued();
        }
    }

    /// Rebuild module `id` (an id in the playing patch, or in an immediate
    /// update about to play) with `ops` applied, once for each patch the edit
    /// reaches (see [`PatchEditState::targets`]). Each copy starts from that
    /// patch's params for the module and is connected as that patch settled.
    /// A patch is skipped when it has no module of `module_type` at that id
    /// or `ops` change nothing in it. Empty before any patch has taken over.
    /// Main thread.
    fn rebuild_module_in(
        &self,
        state: &mut PatchEditState,
        id: &str,
        module_type: &str,
        ops: &[crate::param_edits::ParamOp],
        sample_rate: f32,
    ) -> std::result::Result<Vec<RebuiltModule>, String> {
        let constructors = modular_core::dsp::get_constructors();
        let constructor = constructors
            .get(module_type)
            .ok_or_else(|| format!("Unknown module type: {module_type}"))?;
        if !self.prune_patches(state) {
            return Ok(Vec::new());
        }
        let mut rebuilt = Vec::new();
        for (patch, target_id, queued) in state.targets(id) {
            let Some((target_id, params)) = patch.edited(target_id, module_type, ops) else {
                continue;
            };
            // A queued patch that cannot build the edited module keeps the
            // module it has; only a failure in the playing patch is an error.
            let module = match self.build_rebuilt(
                constructor,
                &patch.settlement,
                target_id,
                module_type,
                params.clone(),
                sample_rate,
            ) {
                Ok(module) => module,
                Err(_) if queued => continue,
                Err(e) => return Err(e),
            };
            patch.settlement.settle_rebuilt(target_id, module.as_ref());
            rebuilt.push(RebuiltModule {
                id: target_id.clone(),
                module,
                update_id: patch.update_id,
                queued,
                params,
            });
        }
        state.commit(&rebuilt);
        Ok(rebuilt)
    }

    /// Build module `id` of `module_type` from `params`, prepared as
    /// `settlement` prepared the module it replaces. Main thread.
    fn build_rebuilt(
        &self,
        constructor: &modular_core::types::SampleableConstructor,
        settlement: &modular_core::patch::Settlement,
        id: &str,
        module_type: &str,
        params: serde_json::Value,
        sample_rate: f32,
    ) -> std::result::Result<Box<dyn modular_core::types::Sampleable>, String> {
        let mut deserialized = crate::params_cache::deserialize_params(module_type, params, false)
            .map_err(|e| format!("Failed to deserialize params for {module_type}: {e}"))?;
        let mode = modular_core::prepare_rebuilt(settlement, id, &mut deserialized)?;
        constructor(id, sample_rate, deserialized, self.block_size, mode)
            .map_err(|e| format!("Failed to create module {id}: {e}"))
    }

    #[cfg(test)]
    pub(crate) fn rebuild_module(
        &self,
        id: &str,
        module_type: &str,
        ops: &[crate::param_edits::ParamOp],
        sample_rate: f32,
    ) -> std::result::Result<Vec<RebuiltModule>, String> {
        let mut state = self.patch_edits.lock();
        self.rebuild_module_in(&mut state, id, module_type, ops, sample_rate)
    }

    /// Rebuild module `id` with `ops` applied, and store the edit so a patch
    /// update still compiling (stamped earlier) applies it again when it
    /// arrives. Main thread.
    pub(crate) fn edit_module(
        &self,
        id: String,
        module_type: String,
        ops: Vec<crate::param_edits::ParamOp>,
        sample_rate: f32,
    ) -> std::result::Result<Vec<RebuiltModule>, String> {
        let mut state = self.patch_edits.lock();
        let rebuilt = self.rebuild_module_in(&mut state, &id, &module_type, &ops, sample_rate)?;
        state.edits.record(id, module_type, ops);
        Ok(rebuilt)
    }

    /// The current params, edits included, of each of `ids` in the patch that
    /// is playing, or that an immediate update is about to play. Ids with no
    /// module there are left out. Main thread.
    pub(crate) fn module_params(&self, ids: &[String]) -> HashMap<String, serde_json::Value> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return HashMap::new();
        }
        state.module_params(ids)
    }

    /// Take the next stamp for a patch update whose source is being read now;
    /// edits stamped later are applied over it when it arrives.
    pub(crate) fn begin_patch_update(&self) -> u64 {
        self.patch_edits.lock().edits.begin_update()
    }

    /// Apply to `graph` every stored edit stamped after `stamp`, where the
    /// edited params still deserialize for the module's type; elsewhere the
    /// module keeps `graph`'s params. `graph`'s id renames must be relative to
    /// the patch playing now. Main thread.
    pub(crate) fn apply_param_edits(&self, graph: &mut PatchGraph, stamp: u64) {
        let mut state = self.patch_edits.lock();
        self.prune_patches(&mut state);
        state
            .edits
            .apply_newer(graph, stamp, |module_type, params| {
                crate::params_cache::deserialize_params(module_type, params.clone(), true).is_ok()
            });
    }

    /// True if the audio callback has caught a panic and is now emitting silence.
    /// Recovery requires recreating the Synthesizer.
    pub(crate) fn is_audio_thread_panicked(&self) -> bool {
        self.audio_thread_panicked.load(Ordering::SeqCst)
    }

    /// Send a command to the audio thread, after any single-module updates
    /// waiting for room.
    pub(crate) fn send_command(&self, cmd: GraphCommand) -> Result<()> {
        self.commands.lock().send(cmd)
    }

    /// Send a rebuilt module to the audio thread. While the queue is short of
    /// room it waits, replaced by a later rebuild of the same module for the
    /// same patch update.
    pub(crate) fn send_module_update(
        &self,
        module_id: String,
        module: Box<dyn modular_core::types::Sampleable>,
        update_id: u64,
    ) {
        self.commands
            .lock()
            .send_module_update(module_id, module, update_id);
    }

    /// Send the single-module updates waiting for room, as far as it allows.
    pub(crate) fn flush_commands(&self) {
        self.commands.lock().flush();
    }

    /// Drain deferred deallocations from the audio thread.
    /// Items are simply dropped on the main thread where allocation/deallocation is safe.
    /// Also drains the error queue: an error's payload can carry a garbage item
    /// that overflowed the garbage queue, so dropping it here (with a log line)
    /// is part of the same off-audio-thread deallocation contract.
    pub(crate) fn drain_garbage(&self) {
        const MAX_POOLED_SCOPE_RINGS: usize = 32;
        let mut rx = self.garbage_rx.lock();
        let mut pool = self.scope_ring_pool.lock();
        while let Ok(item) = rx.pop() {
            if let GarbageItem::PatchUpdate(update) = item {
                for buf in update.scope_next.buffers.into_values() {
                    if pool.len() < MAX_POOLED_SCOPE_RINGS && buf.ring.len() == SCOPE_RING_CAPACITY
                    {
                        pool.push(buf.ring);
                    }
                }
            }
        }
        drop(pool);
        drop(rx);
        let mut errors = self.error_rx.lock();
        while let Ok(err) = errors.pop() {
            eprintln!("[audio] {}", err);
        }
    }

    pub(crate) fn take_audio_thread_budget_snapshot_and_reset(&self) -> AudioBudgetSnapshot {
        self.audio_budget_meter.take_snapshot(
            self.sample_rate as f64,
            self.channels.load(Ordering::Relaxed) as f64,
        )
    }

    /// Stop transport. Flips the atomic immediately (stop is synchronous by
    /// design — no quantize) and notifies the audio thread so it can tear down
    /// pending_start and propagate to Link.
    pub(crate) fn request_stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = self.send_command(GraphCommand::Stop);
        self.patch_edits.lock().patches.clear();
    }

    /// Try to apply an isolated per-slot update on the audio thread without a
    /// full patch swap. Returns `Ok(true)` when `slot_id` exists in the playing
    /// patch with an identical `(id, module_type)` module set, invariant cable
    /// wiring / polyphony / bounds-affecting params, and every module rebuilds
    /// under the playing patch's settlement; returns `Ok(false)` when the caller
    /// should fall back to a full `apply_patch`. Main thread only.
    pub(crate) fn try_apply_slot_update(
        &self,
        slot_id: &str,
        modules: &[modular_core::types::ModuleSpec],
        sample_rate: f32,
        wav_data: &HashMap<String, Arc<modular_core::types::WavData>>,
        trigger: QueuedTrigger,
        at_bar: Option<f64>,
    ) -> std::result::Result<bool, String> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return Ok(false);
        }
        // Only take the isolated per-slot path when no full patch swap is
        // already queued ahead of it, preserving strict update ordering.
        if state.patches.len() > 1 {
            return Ok(false);
        }
        let playing = &state.patches[0];
        let Some(ref structure) = playing.structure else {
            return Ok(false);
        };
        let Some(slot_spec) = structure.slots.iter().find(|s| s.id == slot_id) else {
            return Ok(false);
        };
        if slot_spec.module_ids.is_empty() || slot_spec.module_ids.len() != modules.len() {
            return Ok(false);
        }

        let is_immediate = matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none();
        let state_builders = modular_core::dsp::get_module_state_builders();
        let owned: std::collections::HashSet<&str> =
            slot_spec.module_ids.iter().map(String::as_str).collect();
        let mut seen: std::collections::HashSet<&str> =
            std::collections::HashSet::with_capacity(modules.len());
        let constructors = modular_core::dsp::get_constructors();
        struct BuiltSlotModule {
            id: String,
            module: Box<dyn modular_core::types::Sampleable>,
            params: serde_json::Value,
            skip_transfer: bool,
        }
        struct BuiltSlotState {
            id: String,
            live: Box<dyn ModuleLiveState>,
            meta: Box<dyn ModuleStateMeta>,
        }
        let mut built: Vec<BuiltSlotModule> = Vec::with_capacity(modules.len());
        let mut state_updates: Vec<BuiltSlotState> = Vec::new();

        for spec in modules {
            if !owned.contains(spec.id.as_str()) || !seen.insert(spec.id.as_str()) {
                return Ok(false);
            }
            let Some((existing_type, existing_params)) = playing.modules.get(&spec.id) else {
                return Ok(false);
            };
            if existing_type != &spec.module_type {
                return Ok(false);
            }
            // Reject any cable rewiring, lane-count change, or structural param
            // change (bounds/resources/voices) so Tarjan SCC, bounds, channels,
            // and connected outputs re-settle via a full patch swap.
            if param_wiring_signature(existing_params) != param_wiring_signature(&spec.params) {
                return Ok(false);
            }
            if let Some(builder) = state_builders.get(&spec.module_type) {
                // Quantized stateful modules need update_id-tied pending
                // metadata promotion; fall back to full apply_patch.
                if !is_immediate {
                    return Ok(false);
                }
                if let Some((live, meta)) = builder(&spec.params) {
                    state_updates.push(BuiltSlotState {
                        id: spec.id.clone(),
                        live,
                        meta,
                    });
                }
            }
            let Some(constructor) = constructors.get(spec.module_type.as_str()) else {
                return Ok(false);
            };
            let Ok(module) = self.build_rebuilt(
                constructor,
                &playing.settlement,
                &spec.id,
                &spec.module_type,
                spec.params.clone(),
                sample_rate,
            ) else {
                return Ok(false);
            };
            playing.settlement.settle_rebuilt(&spec.id, module.as_ref());
            module.prepare_resources(wav_data);
            let skip_transfer = spec.skip_state_transfer == Some(true);
            built.push(BuiltSlotModule {
                id: spec.id.clone(),
                module,
                params: spec.params.clone(),
                skip_transfer,
            });
        }

        let base_update_id = playing.update_id;
        let playing_mut = &mut state.patches[0];
        let mut slot_modules = Vec::with_capacity(built.len());
        for item in built {
            // Only overwrite main-thread stored params for immediate swaps;
            // quantized slot swaps may still be cancelled before firing.
            if is_immediate && let Some((_, stored_params)) = playing_mut.modules.get_mut(&item.id)
            {
                *stored_params = item.params;
            }
            slot_modules.push((item.id, item.module, item.skip_transfer));
        }

        if is_immediate && !state_updates.is_empty() {
            let mut states = self.module_states.lock();
            let mut meta = self.module_state_meta.lock();
            meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
            for item in state_updates {
                states.entry(item.id.clone()).or_insert(item.live);
                meta.live.insert(item.id, item.meta);
            }
        }

        let cmd = GraphCommand::QueuedSlotUpdate {
            update: Box::new(SlotUpdate {
                slot_id: slot_id.to_string(),
                base_update_id,
                modules: slot_modules,
                at_bar,
            }),
            trigger,
        };
        drop(state);
        self.send_command(cmd)
            .map_err(|e| format!("Failed to send slot update: {e}"))?;
        Ok(true)
    }

    pub(crate) fn get_patch_structure(
        &self,
    ) -> Option<modular_core::types::PatchStructureSnapshot> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return None;
        }
        state
            .patches
            .first()
            .and_then(|p| p.structure.as_ref())
            .map(crate::patch_slots::PatchStructureState::snapshot)
    }

    /// Atomically update a mixer strip's mute/solo flags in the live (and any
    /// non-cancelled queued) patch structure, rebuilding every affected
    /// `$signal` mute module before committing so a partial failure rolls back.
    pub(crate) fn edit_mixer_mute_solo(
        &self,
        key: &str,
        mute: Option<bool>,
        solo: Option<bool>,
        sample_rate: f32,
    ) -> std::result::Result<(HashMap<String, bool>, Vec<RebuiltModule>), String> {
        let mut state = self.patch_edits.lock();
        if !self.prune_patches(&mut state) {
            return Err("No active patch mixer".to_string());
        }
        let Some(mut next_structure) = state.patches[0].structure.clone() else {
            return Err("No active patch mixer".to_string());
        };
        let update = next_structure.set_mixer_mute_solo(key, mute, solo)?;

        let constructors = modular_core::dsp::get_constructors();
        let constructor = constructors
            .get("$signal")
            .ok_or_else(|| "Unknown module type: $signal".to_string())?;
        let mut all_rebuilt = Vec::new();
        let mut recorded_ops = Vec::new();
        for (mute_id, volts) in update.mute_module_updates {
            let ops = vec![crate::param_edits::ParamOp::Set {
                path: vec![crate::param_edits::PathKey::Key("value".to_string())],
                value: serde_json::json!(volts),
            }];
            for (patch, target_id, queued) in state.targets(&mute_id) {
                let Some((target_id, params)) = patch.edited(target_id, "$signal", &ops) else {
                    continue;
                };
                let module = match self.build_rebuilt(
                    constructor,
                    &patch.settlement,
                    target_id,
                    "$signal",
                    params.clone(),
                    sample_rate,
                ) {
                    Ok(module) => module,
                    Err(_) if queued => continue,
                    Err(e) => return Err(e),
                };
                patch.settlement.settle_rebuilt(target_id, module.as_ref());
                all_rebuilt.push(RebuiltModule {
                    id: target_id.clone(),
                    module,
                    update_id: patch.update_id,
                    queued,
                    params,
                });
            }
            recorded_ops.push((mute_id, ops));
        }

        state.patches[0].structure = Some(next_structure);
        if state.patches.len() > 1
            && let Some(queued_patch) = state.patches.last_mut().filter(|p| !p.cancel_requested)
            && let Some(ref mut queued_structure) = queued_patch.structure
        {
            let _ = queued_structure.set_mixer_mute_solo(key, mute, solo);
        }
        state.commit(&all_rebuilt);
        for (mute_id, ops) in recorded_ops {
            state.edits.record(mute_id, "$signal".to_string(), ops);
        }
        Ok((update.gates, all_rebuilt))
    }

    /// Request transport start. Does NOT flip the atomic — the audio thread's
    /// Start handler owns that, immediately in free-run and at the next bar
    /// boundary when Link or the session clock is active.
    pub(crate) fn request_start(&self, at_bar: Option<f64>) {
        let _ = self.send_command(GraphCommand::Start { at_bar });
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    /// Read the current transport state snapshot (lock-free)
    pub(crate) fn get_transport_state(&self) -> TransportSnapshot {
        self.transport_meter.snapshot()
    }

    /// The output channel count of the stream the engine plays on.
    pub(crate) fn set_channels(&self, channels: u16) {
        self.channels.store(channels, Ordering::Relaxed);
    }

    /// What a new output stream's callback needs to play `engine`, which
    /// this state's queues and meters belong to.
    pub(crate) fn stream_endpoints(
        &self,
        engine: EngineSlot,
        input_reader: InputBufferReader,
        health: Arc<StreamHealth>,
    ) -> AudioThreadEndpoints {
        AudioThreadEndpoints {
            engine,
            input_reader,
            health,
            recording_feed: self.recording_feed.clone(),
            audio_budget_meter: self.audio_budget_meter.clone(),
            panicked: self.audio_thread_panicked.clone(),
        }
    }

    /// The engine's shared state that the main thread reads, beside the
    /// per-stream endpoints of `stream_endpoints`.
    pub(crate) fn get_shared_state(&self) -> AudioSharedState {
        AudioSharedState {
            stopped: self.stopped.clone(),
            scopes: self.scopes.clone(),
            vu_collection: self.vu_collection.clone(),
            module_states: self.module_states.clone(),
            midi_manager: self.midi_manager.clone(),
            transport_meter: self.transport_meter.clone(),
            module_profile_collection: self.module_profile_collection.clone(),
        }
    }

    /// Enable / disable per-module profiling. Refcounted: each `true` must
    /// be balanced by a `false`. The underlying profiling global is on iff
    /// the refcount is > 0, so multiple consumers (UI panel + future
    /// telemetry, etc.) can coexist without one clobbering another's state.
    pub(crate) fn set_module_profiling_enabled(&self, on: bool) {
        if on {
            let prev = self
                .module_profiling_enable_count
                .fetch_add(1, Ordering::Relaxed);
            if prev == 0 {
                modular_core::profiling::set_enabled(true);
            }
        } else {
            let prev = self
                .module_profiling_enable_count
                .fetch_sub(1, Ordering::Relaxed);
            if prev == 1 {
                modular_core::profiling::set_enabled(false);
            } else if prev == 0 {
                // Unbalanced disable — restore the counter and ignore so callers
                // who forget a prior enable don't underflow the global.
                self.module_profiling_enable_count
                    .store(0, Ordering::Relaxed);
            }
        }
    }

    /// Profile 1-of-N audio callbacks. 1 = every callback.
    pub(crate) fn set_module_profiling_sample_rate(&self, rate: u32) {
        modular_core::profiling::set_sample_rate(rate);
    }

    /// Drain the accumulated per-module profile data. Returns one entry per
    /// module that had activity since the last drain.
    pub(crate) fn get_module_profile(&self) -> Vec<(String, ModuleProfileAccum)> {
        modular_core::profiling::drain_collection(&self.module_profile_collection)
    }

    pub(crate) fn start_recording(&self, filename: Option<String>) -> Result<String> {
        let filename =
            filename.unwrap_or_else(|| format!("recording_{}.wav", chrono_simple_timestamp()));
        let path = PathBuf::from(&filename);

        let (feed, session) = crate::recording::start(path, self.sample_rate as u32)
            .map_err(|e| napi::Error::from_reason(format!("Failed to start file write: {}", e)))?;
        *self.recording_feed.lock() = Some(feed);
        *self.recording_session.lock() = Some(session);

        Ok(filename)
    }

    pub(crate) fn stop_recording(&self) -> Result<Option<crate::recording::FinishedRecording>> {
        // Remove the callback's feed first: dropping it closes the ring's write
        // side, so the writer thread's final drain sees every pushed sample.
        drop(self.recording_feed.lock().take());
        let session = self.recording_session.lock().take();

        match session {
            Some(session) => {
                let finished = session.finish().map_err(|e| {
                    napi::Error::from_reason(format!("Failed to finalize file writer: {}", e))
                })?;
                Ok(Some(finished))
            }
            None => Ok(None),
        }
    }

    pub(crate) fn get_audio_buffers(&self) -> Vec<(ScopeBufferKey, Float32Array, ScopeStats)> {
        // Under the lock, plan each snapshot and copy only the samples written
        // since the last poll into the main-thread ring mirrors; the envelopes,
        // stats and pitch then render from the mirrors off-lock, so the audio
        // thread's `try_lock` is never held off for a window-sized scan.
        // Served while stopped too so Auto, timebase zoom, and trigger
        // controls keep working on the frozen ring.
        let mut mirrors = self.scope_mirrors.lock();
        let (plans, group_keys): (
            Vec<(ScopeBufferKey, ScopeSnapshotPlan)>,
            Vec<Vec<ScopeBufferKey>>,
        ) = {
            let scopes = match self.scopes.try_lock() {
                Some(sc) => sc,
                None => return Vec::new(),
            };
            if scopes.buffers.is_empty() {
                drop(scopes);
                mirrors.prune();
                return Vec::new();
            }
            let plans = scopes
                .buffers
                .iter()
                .map(|(key, buffer)| {
                    mirrors.sync(buffer);
                    (key.clone(), buffer.snapshot_plan())
                })
                .collect();
            let group_keys = scopes.groups.iter().map(|g| g.keys.clone()).collect();
            (plans, group_keys)
        };
        mirrors.prune();

        let mut entries: Vec<(ScopeBufferKey, Float32Array, ScopeStats)> = plans
            .into_iter()
            .filter_map(|(key, plan)| {
                let ring = mirrors.ring(plan.ring_id)?;
                let (data, stats) = plan.render(ring);
                Some((key, data, stats))
            })
            .collect();
        drop(mirrors);

        populate_scope_group_chords(&mut entries, &group_keys);
        entries
    }

    /// Resolve `keys` to the full group they belong to (or `keys` standalone).
    /// The renderer may name only the lanes it has drawn, so any shared key
    /// picks the group.
    fn resolve_group_in_state(
        scopes: &ScopeState,
        keys: &[ScopeBufferKey],
    ) -> (Vec<ScopeBufferKey>, Option<ScopeBufferKey>) {
        scopes
            .groups
            .iter()
            .find(|g| g.shares_key(keys))
            .map_or_else(
                || (keys.to_vec(), None),
                |g| (g.keys.clone(), g.master_key().cloned()),
            )
    }

    /// Align `keys`' followers to `master`, read under an earlier hold of the
    /// scope lock, unless the audio thread has since installed a membership
    /// that changed the group; that install sets the follower roles itself.
    fn align_unless_regrouped(
        scopes: &mut ScopeState,
        keys: &[ScopeBufferKey],
        master: Option<&ScopeBufferKey>,
    ) {
        let unchanged = match master {
            Some(_) => scopes
                .groups
                .iter()
                .any(|g| g.keys == keys && g.master_key() == master),
            None => !scopes
                .groups
                .iter()
                .any(|g| g.shares_key(keys) && g.master_key().is_some()),
        };
        if unchanged {
            align_group_followers(keys, master, &mut scopes.buffers);
        }
    }

    /// Scan ring mirrors off-lock for every job, then apply the results and
    /// align followers under one brief lock.
    fn finish_trigger_scans(
        &self,
        jobs: Vec<(ScopeBufferKey, ScanJob)>,
        mirrors: parking_lot::MutexGuard<'_, ScopeMirrors>,
        keys: &[ScopeBufferKey],
        master: Option<&ScopeBufferKey>,
    ) {
        let results: Vec<_> = jobs
            .iter()
            .map(|(_, job)| {
                mirrors
                    .ring(job.ring_id)
                    .and_then(|ring| scan_for_trigger(ring, job))
            })
            .collect();
        drop(mirrors);
        let mut scopes = self.scopes.lock();
        for ((key, job), found) in jobs.iter().zip(results) {
            if let Some(buffer) = scopes.buffers.get_mut(key) {
                buffer.finish_scan(job, found);
            }
        }
        Self::align_unless_regrouped(&mut scopes, keys, master);
    }

    pub(crate) fn update_scope(&self, keys: &[ScopeBufferKey], update: &ScopeControlUpdate) {
        let mut mirrors = self.scope_mirrors.lock();
        let (group_keys, master, jobs) = {
            let mut scopes = self.scopes.lock();
            let source_changed =
                update.trigger_source.is_some() || update.clear_trigger_source == Some(true);
            let (group_keys, master) = if source_changed {
                let desired = if update.clear_trigger_source == Some(true) {
                    None
                } else {
                    update.trigger_source.as_ref()
                };
                match scopes.groups.iter_mut().find(|g| g.shares_key(keys)) {
                    Some(group) => {
                        group.master_idx =
                            desired.and_then(|m| group.keys.iter().position(|k| k == m));
                        (group.keys.clone(), group.master_key().cloned())
                    }
                    None => (keys.to_vec(), None),
                }
            } else {
                Self::resolve_group_in_state(&scopes, keys)
            };

            let mut jobs: Vec<(ScopeBufferKey, ScanJob)> = Vec::new();
            for key in &group_keys {
                let Some(buf) = scopes.buffers.get_mut(key) else {
                    continue;
                };
                let promoted = source_changed
                    && buf.set_trigger_follower(master.as_ref().is_some_and(|mk| mk != key));
                let mut job: Option<ScanJob> = None;
                let mut record = |next: Option<ScanJob>| {
                    if let Some(mut n) = next {
                        if let Some(prev) = job
                            && !prev.widen
                        {
                            n.widen = false;
                        }
                        job = Some(n);
                    }
                };
                if update.timebase_ms.is_some() || update.timebase_division.is_some() {
                    record(buf.set_timebase_override(
                        update.timebase_ms.map(|v| v as f32),
                        update.timebase_division.as_deref(),
                    ));
                }
                if let Some(threshold) = update.trigger_threshold {
                    record(buf.set_trigger_threshold(threshold as f32));
                }
                if let Some(mode) = update.trigger_mode.as_deref() {
                    job = buf.set_trigger_mode(mode);
                }
                if source_changed && job.is_none() {
                    job = buf.scan_job_for_role_change(master.is_none(), promoted);
                }
                if let Some(j) = job {
                    mirrors.sync(buf);
                    jobs.push((key.clone(), j));
                }
            }

            if jobs.is_empty() {
                align_group_followers(&group_keys, master.as_ref(), &mut scopes.buffers);
                return;
            }
            (group_keys, master, jobs)
        };
        self.finish_trigger_scans(jobs, mirrors, &group_keys, master.as_ref());
    }

    pub(crate) fn auto_scale_scope(&self, keys: &[ScopeBufferKey]) -> ScopeAutoScaleResult {
        let mut mirrors = self.scope_mirrors.lock();
        let (group_keys, master, work) = {
            let scopes = self.scopes.lock();
            let (group_keys, master) = Self::resolve_group_in_state(&scopes, keys);
            let work = prepare_auto_scale_group(
                &group_keys,
                master.as_ref(),
                &scopes.buffers,
                &mut mirrors,
            );
            (group_keys, master, work)
        };
        let plan = work.compute(&mirrors);
        let (result, jobs) = {
            let mut scopes = self.scopes.lock();
            let (result, jobs) = apply_auto_scale_group(
                &group_keys,
                master.as_ref(),
                plan,
                &mut scopes.buffers,
                &mut mirrors,
            );
            if jobs.is_empty() {
                Self::align_unless_regrouped(&mut scopes, &group_keys, master.as_ref());
                return result;
            }
            (result, jobs)
        };
        self.finish_trigger_scans(jobs, mirrors, &group_keys, master.as_ref());
        result
    }

    /// Snapshot every VU meter's current levels, resetting each peak window.
    /// Skipped while stopped and never blocks on the audio-thread mutex.
    pub(crate) fn get_vu_meter_frames(&self) -> Vec<modular_core::types::VuMeterFrame> {
        if self.is_stopped() {
            return Vec::new();
        }
        let mut vu_collection = match self.vu_collection.try_lock() {
            Some(vc) => vc,
            None => return Vec::new(),
        };
        vu_collection.iter_mut().map(|m| m.take_frame()).collect()
    }

    pub(crate) fn get_module_states(&self) -> Arc<HashMap<String, serde_json::Value>> {
        // Snapshot under the lock, then build JSON after releasing it, so the audio
        // thread's `try_lock` never fails across JSON construction.
        let mut states_guard = match self.module_states.try_lock() {
            Some(guard) => guard,
            // The audio thread is writing; serve the previous snapshot so the
            // renderer never mistakes contention for module removal.
            None => return Arc::clone(&self.module_states_snapshot.lock()),
        };
        let mut meta = self.module_state_meta.lock();
        // Promotion (and the slot prune it drives) happens once the swap applies, so
        // a removed module keeps highlighting until its swap lands. The applied-id
        // gate keeps new metadata from pairing with old state.
        meta.promote_if_applied(
            &mut states_guard,
            self.transport_meter.read_applied_update_id(),
        );
        // Clone only the slots that have paired metadata; an unpaired slot (a freshly
        // added module whose metadata is still pending) would be discarded below, so
        // skip its `clone_box` entirely.
        let states: Vec<(String, Box<dyn ModuleLiveState>)> = states_guard
            .iter()
            .filter(|(id, _)| meta.live.contains_key(*id))
            .map(|(id, s)| (id.clone(), s.clone_box()))
            .collect();
        drop(states_guard);
        let mut out = HashMap::with_capacity(states.len());
        for (id, live) in states {
            if let Some(m) = meta.live.get(&id) {
                out.insert(id, m.build_json(live.as_ref()));
            }
        }
        let out = Arc::new(out);
        *self.module_states_snapshot.lock() = Arc::clone(&out);
        out
    }

    /// `set_module_param` swaps a module bypassing `apply_patch`'s promote path,
    /// so refresh its editor state here. `None` drops any existing state for `id`.
    pub(crate) fn refresh_single_module_state(
        &self,
        id: String,
        refreshed: Option<(Box<dyn ModuleLiveState>, Box<dyn ModuleStateMeta>)>,
    ) {
        let mut states = self.module_states.lock();
        let mut meta = self.module_state_meta.lock();
        // Promote any already-applied pending first: a swap that landed since the last
        // poll must clear `pending` before this insert, otherwise the next promotion
        // would overwrite the entry written here with the patch's apply-time metadata.
        meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
        match refreshed {
            Some((live, m)) => {
                // Keep a slot the audio thread is already filling: the replacement
                // module rewrites it on its first callback, and polls until then see
                // the previous values rather than a blank frame.
                states.entry(id.clone()).or_insert(live);
                meta.live.insert(id, m);
            }
            None => {
                states.remove(&id);
                meta.live.remove(&id);
            }
        }
    }

    /// Build a `PreparedPatch` on the main thread (module construction, bounds
    /// and connection settlement, resource preparation such as FFT mipmaps and
    /// impulse responses) without mutating live audio state or sending any
    /// commands to the audio thread.
    pub(crate) fn build_prepared_patch(
        &self,
        submission: PatchSubmission,
    ) -> std::result::Result<PreparedPatch, ApplyPatchError> {
        let PatchSubmission {
            graph: desired_graph,
            sample_rate,
            trigger,
            update_id,
            wav_data,
            drawing_data,
            transport_meta,
            reset_clock,
            at_bar,
        } = submission;
        let PatchGraph {
            modules,
            module_id_remaps,
            scopes,
            vu_meters,
            slots,
            mixer,
            control_groups,
        } = desired_graph;

        // Build PatchUpdate with all the info needed
        let mut update = PatchUpdate {
            update_id,
            ..Default::default()
        };

        // Resolve id renames into the per-module transfer-source map the audio
        // thread reads during the swap.
        let remaps = module_id_remaps.unwrap_or_default();
        update.set_remaps(&remaps);

        update.closing_gates = crate::track_gates::gates_closed_by(&modules);
        let next_structure =
            crate::patch_slots::PatchStructureState::from_graph(slots, mixer, control_groups);

        // Runs after `set_remaps` so the forced `None` wins over any remap
        // pairing the flagged module with a predecessor.
        for m in &modules {
            if m.skip_state_transfer == Some(true) {
                update.transfer_sources.insert(m.id.clone(), None);
            }
        }

        let settled_modules: HashMap<String, (String, serde_json::Value)> = modules
            .iter()
            .map(|m| (m.id.clone(), (m.module_type.clone(), m.params.clone())))
            .collect();

        // Build maps for efficient lookup
        let desired_modules: HashMap<String, _> =
            modules.into_iter().map(|m| (m.id.clone(), m)).collect();

        // Build the complete next scope membership: one buffer per desired
        // per-lane key (a key includes the scope's config, so a config change
        // is a new key), reusing recycled 1 MiB rings from displaced updates.
        // At apply time the audio thread moves each carried-over key's live
        // buffer state into this state and swaps it in wholesale.
        self.drain_garbage();
        let output_types = modular_core::dsp::output_types();
        let mut ring_pool = self.scope_ring_pool.lock();
        for scope in &scopes {
            let is_headless = scope.headless.unwrap_or(false);
            let mut group_keys: Vec<ScopeBufferKey> = Vec::with_capacity(scope.lanes.len());
            for lane in &scope.lanes {
                let key = ScopeBufferKey {
                    module_id: lane.module_id.clone(),
                    port_name: lane.port_name.clone(),
                    lane: lane.lane,
                    side: lane.side,
                    ms_per_frame: scope.ms_per_frame,
                    trigger_threshold: scope.trigger_threshold,
                    timebase_division: scope.timebase_division.clone(),
                    trigger_source: scope.trigger_source.clone(),
                    headless: is_headless.then_some(true),
                };
                if !group_keys.contains(&key) {
                    group_keys.push(key);
                }
            }
            let master_idx = if group_keys.len() >= 2 {
                scope.trigger_source.as_ref().and_then(|src| {
                    group_keys.iter().position(|k| {
                        k.module_id == src.module_id
                            && k.port_name == src.port_name
                            && k.lane == src.lane
                            && k.side.unwrap_or(0) == src.side.unwrap_or(0)
                    })
                })
            } else {
                None
            };
            if group_keys.len() >= 2
                && !update
                    .scope_next
                    .groups
                    .iter()
                    .any(|g| g.matches(&group_keys))
            {
                update.scope_next.groups.push(ScopeGroup {
                    keys: group_keys.clone(),
                    master_idx,
                });
            }
            // Keep all lanes of a single scope on the same initial window even
            // when mixing CV and Gate/Trig outputs with no explicit timebase.
            let lane_types: Vec<OutputType> = group_keys
                .iter()
                .map(|key| {
                    desired_modules
                        .get(&key.module_id)
                        .and_then(|m| output_types.get(&m.module_type))
                        .and_then(|ports| ports.get(&key.port_name))
                        .copied()
                        .unwrap_or(OutputType::Cv)
                })
                .collect();
            let all_gate_or_trig = lane_types
                .iter()
                .all(|t| matches!(t, OutputType::Gate | OutputType::Trig));

            for (key, output_type) in group_keys.into_iter().zip(lane_types) {
                if update.scope_next.buffers.contains_key(&key) {
                    continue;
                }
                let init_ms = if key.ms_per_frame == 0
                    && key.timebase_division.is_none()
                    && !all_gate_or_trig
                {
                    DEFAULT_CV_TIMEBASE_MS as u32
                } else {
                    key.ms_per_frame
                };
                let ring = ring_pool
                    .pop()
                    .unwrap_or_else(|| vec![0.0; SCOPE_RING_CAPACITY].into_boxed_slice());
                let mut buffer = ScopeBuffer::new_with_ring(
                    init_ms,
                    key.trigger_threshold,
                    key.timebase_division.as_deref(),
                    output_type,
                    sample_rate,
                    ring,
                );
                buffer.set_raw_full_rate(is_headless);
                update.scope_next.buffers.insert(key, buffer);
            }
        }
        drop(ring_pool);
        update.scope_stash_next = ScopeStash::new(
            update.scope_next.buffers.keys().cloned().collect(),
            self.block_size,
        );

        // Build the complete next VU meter membership. Running levels are
        // transferred at commit time (`commit_prepared_patch_with_start`) so
        // they stay fresh even when a patch is prepared ahead of commit.
        update.vu_next = vu_meters
            .iter()
            .map(|spec| VuMeterState::new(spec, sample_rate))
            .collect();

        // Pass 1 — deserialize every module's params and collect the cable
        // adjacency. Keep the deserialized params alongside the module type so
        // pass 2 can pick the right constructor without re-deserializing.
        let mut deserialized_modules: Vec<(
            String,
            String,
            modular_core::params::DeserializedParams,
        )> = Vec::with_capacity(desired_modules.len());
        let mut adjacency: HashMap<String, Vec<String>> = HashMap::new();
        let mut cables: HashMap<String, Vec<modular_core::types::CableSource>> = HashMap::new();
        // Build each stateful module's editor-state halves from the raw params now,
        // before the deserialize step below consumes them: the immutable metadata
        // (cached to build the editor JSON on poll) and the pre-allocated live slot
        // the audio thread will fill. Only modules registered in
        // `get_module_state_builders` produce any.
        let state_builders = modular_core::dsp::get_module_state_builders();
        let mut state_metas: ModuleStateMetas = HashMap::new();
        let mut state_live: HashMap<String, Box<dyn ModuleLiveState>> = HashMap::new();
        for (id, module_state) in desired_modules {
            if let Some(builder) = state_builders.get(&module_state.module_type)
                && let Some((live, meta)) = builder(&module_state.params)
            {
                state_metas.insert(id.clone(), meta);
                state_live.insert(id.clone(), live);
            }
            let location = crate::validation::format_module_location(&module_state);
            let deserialized =
                crate::deserialize_params(&module_state.module_type, module_state.params, true)
                    .map_err(|e| {
                        ApplyPatchError::validation(vec![ValidationError {
                            field: "params".to_string(),
                            message: e.to_string(),
                            location: Some(location),
                            expected_type: None,
                            actual_value: None,
                            module_id: Some(id.clone()),
                        }])
                    })?;
            let mut sources = Vec::new();
            deserialized.params.collect_cables(&mut sources);
            adjacency.insert(
                id.clone(),
                sources.iter().map(|source| source.module.clone()).collect(),
            );
            cables.insert(id.clone(), sources);
            deserialized_modules.push((id, module_state.module_type, deserialized));
        }

        // One Tarjan SCC pass over the adjacency map yields both the per-module
        // processing mode and a cache-efficient processing order. Cycle
        // participants get `Sample` mode so the wrapper computes one sample at a
        // time and the 1-sample feedback delay invariant holds; everyone else
        // gets `Block`. The order lists producers before consumers.
        let analysis = crate::graph_analysis::analyze(&adjacency);
        let module_types: HashMap<&str, &str> = deserialized_modules
            .iter()
            .map(|(id, module_type, _)| (id.as_str(), module_type.as_str()))
            .collect();
        let f64_readers = crate::graph_analysis::f64_modules(&cables, &module_types);
        let mode_map = analysis.modes;
        update.process_order_ids = analysis.order;
        // Empty storage, allocated here, that the audio thread swaps in for its
        // pointer list so resolving every order id never grows a Vec there.
        update.process_order_scratch = Vec::with_capacity(update.process_order_ids.len());

        // Pass 2 — resolve each module's processing mode, then construct on the
        // main thread into the unconnected `new_patch`. The audio thread copies
        // runtime state from the live patch into these modules, connects, then
        // swaps the whole patch in. `block_ids`/`sample_ids` partition the
        // constructed set by mode to seed the profiler maps below.
        let mut to_construct: Vec<(
            String,
            String,
            modular_core::params::DeserializedParams,
            modular_core::types::ProcessingMode,
        )> = Vec::with_capacity(deserialized_modules.len());
        let mut block_ids: Vec<String> = Vec::new();
        let mut sample_ids: Vec<String> = Vec::new();
        for (id, module_type, mut deserialized) in deserialized_modules {
            deserialized.f64_inputs = f64_readers.contains(&id);
            // ROOT_CLOCK is always Sample mode: the block-aware audio callback
            // (when it lands) needs to eager-fill its trigger outputs one sample
            // at a time so the queued-update trigger check can fire on an exact
            // sample boundary, not a block boundary. At today's effective
            // `block_size=1` the choice is moot, but baking the override in here
            // keeps it correct once the audio loop flips.
            let mode = if id == *modular_core::types::ROOT_CLOCK_ID {
                modular_core::types::ProcessingMode::Sample
            } else {
                mode_map
                    .get(&id)
                    .copied()
                    .unwrap_or(modular_core::types::ProcessingMode::Block)
            };
            match mode {
                modular_core::types::ProcessingMode::Block => block_ids.push(id.clone()),
                modular_core::types::ProcessingMode::Sample => sample_ids.push(id.clone()),
            }
            to_construct.push((id, module_type, deserialized, mode));
        }
        let mut settlement = modular_core::insert_modules(
            &mut update.new_patch,
            to_construct,
            sample_rate,
            self.block_size,
        )
        .map_err(napi::Error::from_reason)?;
        let scope_taps: Vec<(&str, &str)> = update
            .scope_next
            .buffers
            .keys()
            .map(|key| (key.module_id.as_str(), key.port_name.as_str()))
            .collect();
        let meter_taps = update.vu_next.iter().flat_map(|meter| {
            std::iter::once((meter.module_id.as_str(), meter.port_name.as_str())).chain(
                meter
                    .control_sources
                    .iter()
                    .map(|src| (src.module_id.as_str(), src.port_name.as_str())),
            )
        });
        update.new_patch.settle_connections(
            &mut settlement,
            scope_taps.iter().copied().chain(meter_taps),
        );
        update
            .new_patch
            .store_bounds_for_taps(&mut settlement, scope_taps);
        let settled = SettledPatch {
            update_id: update.update_id,
            immediate: matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none(),
            cancel_requested: false,
            settlement,
            modules: settled_modules,
            remaps,
            structure: next_structure,
        };
        block_ids.sort();
        sample_ids.sort();
        println!(
            "[patch] update_id={} modules:\n  block=[\n    {}\n  ]\n  sample=[\n    {}\n  ]",
            update.update_id,
            block_ids.join(",\n    "),
            sample_ids.join(",\n    ")
        );

        update.new_patch.rebuild_message_listeners();

        // Profiler seed maps for the audio thread's TLS records and shared map.
        // One entry per constructed id (HIDDEN_AUDIO_IN carries no record), two
        // maps because each `swap_*` consumes its operand. `block_ids` and
        // `sample_ids` together are exactly the constructed set.
        update.profile_records_seed =
            modular_core::profiling::build_seed(block_ids.iter().chain(&sample_ids).cloned());
        update.profile_shared_seed =
            modular_core::profiling::build_seed(block_ids.iter().chain(&sample_ids).cloned());

        // Run main-thread resource preparation (e.g. FFT-based mipmap generation for
        // wavetable oscillators). Called here because allocation and file-backed
        // data access must not happen on the audio thread.
        for module in update.new_patch.sampleables.values() {
            module.prepare_resources(&wav_data);
        }

        // Populate wav_data from the cache snapshot
        update.new_patch.wav_data = wav_data;
        update.new_patch.drawing_data = drawing_data;

        // Carry tempo/time-sig to apply time: the meter write and (when $setTempo
        // was called) the Link tempo push happen in apply_patch_update, atomically
        // with the module swap.
        update.transport_meta = transport_meta;

        // Restart the transport when applying this update (set on a buffer switch)
        update.reset_clock = reset_clock;
        update.at_bar = at_bar;

        Ok(PreparedPatch {
            update,
            settled,
            state_metas,
            state_live,
        })
    }

    /// Validate a patch graph and prepare all modules and resources on the
    /// main thread without applying it to the audio engine yet.
    pub(crate) fn prepare_patch(
        &self,
        submission: PatchSubmission,
    ) -> std::result::Result<PreparedPatch, ApplyPatchError> {
        let schemas = schema();
        if let Err(errors) = validate_patch(&submission.graph, &schemas) {
            return Err(ApplyPatchError::validation(errors));
        }
        self.build_prepared_patch(submission)
    }

    /// Commit a previously prepared patch to the audio thread with the final
    /// quantization trigger and bar anchor. This only locks tiny metadata maps
    /// and pushes commands onto the lock-free ring buffer (sub-millisecond).
    pub(crate) fn commit_prepared_patch(
        &self,
        prepared: PreparedPatch,
        mut trigger: QueuedTrigger,
        reset_clock: bool,
        mut at_bar: Option<f64>,
    ) -> std::result::Result<(), ApplyPatchError> {
        // When starting from stopped with an explicit session `at_bar`,
        // `Start { at_bar }` owns waiting for the target bar while the initial
        // patch itself installs immediately.
        let start_from_stopped = if self.is_stopped() {
            let start_at_bar = at_bar.take().filter(|b| b.is_finite());
            if start_at_bar.is_some() {
                trigger = QueuedTrigger::Immediate;
            }
            Some(start_at_bar)
        } else {
            None
        };
        self.commit_prepared_patch_with_start(
            prepared,
            trigger,
            reset_clock,
            at_bar,
            start_from_stopped,
        )
    }

    fn commit_prepared_patch_with_start(
        &self,
        prepared: PreparedPatch,
        trigger: QueuedTrigger,
        reset_clock: bool,
        at_bar: Option<f64>,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<(), ApplyPatchError> {
        let PreparedPatch {
            mut update,
            mut settled,
            state_metas,
            state_live,
        } = prepared;
        let update_id = update.update_id;
        update.reset_clock = reset_clock;
        update.at_bar = at_bar;
        settled.immediate = matches!(trigger, QueuedTrigger::Immediate) && at_bar.is_none();

        // Carry over running VU levels from any current entry metering the same
        // tap so a patch update doesn't blink the display (skipped when
        // starting from stopped, which clears all VU state immediately below).
        if start_from_stopped.is_none() {
            let vu_collection = self.vu_collection.lock();
            let previous_ids = TransferSourceIds(&update.transfer_sources);
            for meter in update.vu_next.iter_mut() {
                if let Some(source_id) = previous_ids.previous(&meter.module_id)
                    && let Some(prev) = vu_collection
                        .iter()
                        .find(|p| p.module_id == source_id && p.port_name == meter.port_name)
                {
                    meter.transfer_levels_from(prev);
                }
            }
        }

        // Add-only: the audio thread must write only into pre-existing slots, so a
        // dropped module's removal is deferred until its swap lands. Promote any
        // prior applied update first (bounds slots if the editor isn't polling).
        {
            let mut states = self.module_states.lock();
            let mut meta = self.module_state_meta.lock();
            meta.promote_if_applied(&mut states, self.transport_meter.read_applied_update_id());
            for (id, live) in state_live {
                states.entry(id).or_insert(live);
            }
            meta.pending.push((update_id, state_metas));
        }

        // If starting from stopped, clear the old audio-thread state right
        // before sending the new patch and Start command back-to-back, only
        // after module construction and resource preparation succeeded.
        if let Some(start_at_bar) = start_from_stopped {
            let _ = self.send_command(GraphCommand::ClearPatch {
                fresh_patch: Patch::new(),
            });
            {
                let mut scopes = self.scopes.lock();
                scopes.buffers.clear();
                scopes.groups.clear();
            }
            self.scope_ring_pool.lock().clear();
            self.vu_collection.lock().clear();
            self.send_command(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger,
            })?;
            self.request_start(start_at_bar);
        } else {
            self.send_command(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger,
            })?;
        }
        let mut state = self.patch_edits.lock();
        // Prune first so an already-applied queued patch is promoted to live
        // `patches[0]` before `push_patch` replaces any still-queued entry.
        self.prune_patches(&mut state);
        state.push_patch(settled);
        self.prune_patches(&mut state);
        Ok(())
    }

    /// Build a PatchUpdate from desired graph and send to audio thread.
    /// This computes the diff using the shadow state and constructs new modules on the main thread.
    #[cfg(test)]
    pub(crate) fn apply_patch(
        &self,
        mut submission: PatchSubmission,
        start_from_stopped: Option<Option<f64>>,
    ) -> std::result::Result<(), ApplyPatchError> {
        let trigger = std::mem::replace(&mut submission.trigger, QueuedTrigger::Immediate);
        let reset_clock = submission.reset_clock;
        let at_bar = submission.at_bar;
        let prepared = self.build_prepared_patch(submission)?;
        self.commit_prepared_patch_with_start(
            prepared,
            trigger,
            reset_clock,
            at_bar,
            start_from_stopped,
        )
    }

    pub(crate) fn handle_set_patch(&self, mut submission: PatchSubmission) -> Vec<ApplyPatchError> {
        let trigger = std::mem::replace(&mut submission.trigger, QueuedTrigger::Immediate);
        let reset_clock = submission.reset_clock;
        let at_bar = submission.at_bar;
        let prepared = match self.prepare_patch(submission) {
            Ok(p) => p,
            Err(e) => return vec![e],
        };
        if let Err(e) = self.commit_prepared_patch(prepared, trigger, reset_clock, at_bar) {
            return vec![e];
        }
        vec![]
    }
}

/// Shared state that both AudioState (main thread) and AudioProcessor (audio thread) can access
pub(crate) struct AudioSharedState {
    pub stopped: Arc<AtomicBool>,
    pub scopes: Arc<Mutex<ScopeState>>,
    pub vu_collection: Arc<Mutex<Vec<VuMeterState>>>,
    /// Live per-module editor state - written by audio thread, read by main thread
    pub module_states: Arc<Mutex<ModuleStateMap>>,
    /// MIDI input manager for polling MIDI messages
    pub midi_manager: Arc<MidiInputManager>,
    /// Transport state meter - written by audio thread, read by main thread
    pub transport_meter: Arc<TransportMeter>,
    /// Per-module profiler snapshot — audio thread flushes here via try_lock
    /// at the end of every callback.
    pub module_profile_collection: ModuleProfileCollection,
}

fn chrono_simple_timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let duration = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    format!("{}", duration.as_secs())
}

// ============================================================================
// ExternalClock - Coordinates multiplayer session clock & Ableton Link
// ============================================================================

/// Audio-thread coordinator for external transport clocks.
///
/// The multiplayer session clock always takes precedence over Ableton Link when
/// both are configured; all capture, release, meter, and timing-reset operations
/// flow through this single wrapper so precedence cannot drift across sites.
struct ExternalClock {
    link: crate::link::LinkState,
    session: crate::session_clock::SessionClockState,
}

impl ExternalClock {
    fn new() -> Self {
        Self {
            link: crate::link::LinkState::new(),
            session: crate::session_clock::SessionClockState::new(),
        }
    }

    #[inline]
    fn is_active(&self) -> bool {
        self.session.is_active() || self.link.is_active()
    }

    #[inline]
    fn is_session_active(&self) -> bool {
        self.session.is_active()
    }

    fn install_link(
        &mut self,
        resources: Option<Box<crate::link::LinkResources>>,
    ) -> Option<Box<crate::link::LinkResources>> {
        self.link.install(resources)
    }

    fn install_session_clock(&mut self, config: Option<crate::session_clock::SessionClockConfig>) {
        self.session.install(config);
    }

    fn set_link_tempo_now(&mut self, bpm: f64) {
        self.link.set_tempo_now(bpm);
    }

    fn reset_timing(&mut self) {
        self.link.reset_timing();
        self.session.reset_timing();
    }

    /// Arm a quantized start if an external clock should delay playback.
    /// Returns `true` when playback stays stopped until `check_pending_start_release`.
    fn request_start(&mut self, at_bar: Option<f64>) -> bool {
        self.session.clear_pending_start();
        self.link.clear_pending_start();
        if let Some(target_bar) = at_bar.filter(|b| b.is_finite())
            && self.session.is_active()
        {
            self.session.request_start_at_bar(target_bar);
            true
        } else if self.link.is_active() && !self.session.is_active() {
            self.link.request_quantized_start();
            true
        } else {
            false
        }
    }

    fn on_stop(&mut self) {
        self.link.clear_pending_start();
        self.link.signal_stop();
        self.session.clear_pending_start();
    }

    fn capture_buffer_state(&mut self, sample_rate: f32, num_frames: usize, is_playing: bool) {
        self.session
            .capture_buffer_state(sample_rate, num_frames, is_playing);
        if !self.session.is_active() {
            self.link.capture_buffer_state(sample_rate);
        }
    }

    fn check_pending_start_release(&mut self) -> bool {
        let released = if self.session.is_active() {
            self.session.check_pending_start_release()
        } else {
            self.link.check_pending_start_release()
        };
        if released {
            self.session.clear_pending_start();
            self.link.clear_pending_start();
        }
        released
    }

    #[inline]
    fn external_clock_at_frame(
        &self,
        cb_frame: usize,
    ) -> Option<modular_core::types::ExternalClockState> {
        self.session
            .external_clock_at_frame(cb_frame)
            .or_else(|| self.link.external_clock_at_frame(cb_frame))
    }

    #[inline]
    fn session_bar_at_frame(&self, cb_frame: usize) -> Option<f64> {
        self.session.bar_at_frame(cb_frame)
    }

    #[inline]
    fn slots_until_session_bar(&self, target_bar: f64, cb_frame: usize) -> Option<usize> {
        self.session.slots_until_bar(target_bar, cb_frame)
    }

    fn write_meter(&self, meter: &TransportMeter) {
        // Write Link first so an active session clock owns the meter tempo/time-sig.
        self.link.write_meter(meter);
        self.session.write_meter(meter);
    }

    #[inline]
    fn add_samples(&mut self, n: u64) {
        self.link.add_samples(n);
    }
}

// ============================================================================
// AudioProcessor - Audio thread side
// ============================================================================

/// Audio processor that runs on the audio thread.
/// Owns the Patch directly and processes commands from the main thread.
/// A raw handle into an audio-thread-owned module box, used to drive every
/// module's processing in a cache-efficient order without a per-module hash
/// lookup. SAFETY mirrors the cable `cached_source_ptr` (see
/// `modular_core::types::SampleablePtr`): the pointer is resolved from a box
/// in `AudioProcessor::patch.sampleables` after `connect()`, rebuilt on every
/// structural patch change (insert/remove/remap/replace), and dereferenced
/// only on the audio thread, which has exclusive access to the patch.
/// `ensure_processed_to` takes `&self` and mutates only through the module's
/// `UnsafeCell`, so shared aliasing with the owning `Box` is sound.
pub(crate) struct ProcessHandle(modular_core::types::SampleablePtr);

// SAFETY: the pointed-to module is `Send` (Sampleable: Send) and is only ever
// dereferenced on the audio thread that owns the patch. This mirrors the
// `unsafe impl Send` on `Signal`/`Buffer`, which cache the same pointer type.
unsafe impl Send for ProcessHandle {}

/// Maximum number of concurrently queued independent per-slot updates on the
/// audio thread. Pre-sized inline so enqueuing/dequeuing never allocates.
const MAX_QUEUED_SLOT_UPDATES: usize = 32;

struct AudioProcessor {
    /// The DSP patch graph - owned directly, no mutex needed
    patch: Patch,
    /// Cache-efficient processing order: raw handles into every module box in
    /// `patch.sampleables`, ordered producers-before-consumers. Walked once per
    /// block by `process_all_modules_to` so every module advances each block,
    /// whether or not it is reachable from the output or a scope. Rebuilt from
    /// `process_order_ids` on every structural patch change.
    process_order: Vec<ProcessHandle>,
    /// The module IDs behind `process_order`, in the same order, kept so the
    /// pointer list can be rebuilt after a box moves (e.g. `SingleModuleUpdate`)
    /// without re-running graph analysis.
    process_order_ids: Vec<String>,
    /// Command queue consumer
    command_rx: CommandConsumer,
    /// Error queue producer
    error_tx: ErrorProducer,
    /// Garbage queue producer (audio thread → main thread)
    garbage_tx: GarbageProducer,
    /// Shared stopped flag
    stopped: Arc<AtomicBool>,
    /// Shared scope buffers and multi-lane groups
    scopes: Arc<Mutex<ScopeState>>,
    /// Scope samples from a block whose `try_lock` lost to the renderer.
    scope_stash: ScopeStash,
    /// Scope membership of the playing patch, waiting for the scope lock.
    pending_scope_swap: Option<PendingScopeSwap>,
    /// Shared VU meter collection. Membership is swapped in wholesale on patch
    /// updates (built on the main thread); the per-sample path only mutates
    /// entries in place under a per-block `try_lock`.
    vu_collection: Arc<Mutex<Vec<VuMeterState>>>,
    /// Shared live per-module editor state. Written into existing slots each
    /// callback; never adds or removes keys (the main thread owns those).
    module_states: Arc<Mutex<ModuleStateMap>>,
    /// MIDI input manager for polling
    midi_manager: Arc<MidiInputManager>,
    /// Queued patch update waiting for its trigger condition
    queued_update: Option<(Box<PatchUpdate>, QueuedTrigger)>,
    /// Independent per-slot queued updates with per-slot quantization triggers.
    /// Fixed inline array so enqueuing, superseding, and applying never allocate.
    queued_slot_updates: [Option<(Box<SlotUpdate>, QueuedTrigger)>; MAX_QUEUED_SLOT_UPDATES],
    /// Transport state meter - written each frame, read by main thread
    transport_meter: Arc<TransportMeter>,
    /// Sample rate of the audio stream
    sample_rate: f32,
    /// Internal block size used for module construction (matches the
    /// `block_size` each wrapper allocates `BlockPort`s for). The audio
    /// callback drains `block_size` cpal frames per block-level pass.
    block_size: usize,
    /// Position within the current internal block. Persists across CPAL
    /// callbacks. Initialised to `block_size` so the first cpal frame
    /// triggers block-level work immediately.
    block_pos: usize,
    /// Pre-allocated scratch buffer for one internal block's worth of host
    /// audio input. Filled slot range by slot range from `input_reader` and
    /// injected into `HiddenAudioIn` via `inject_audio_in`. Sized to
    /// `block_size` once in `new()` so the audio thread never allocates.
    input_block_scratch: Vec<[f32; PORT_MAX_LANES]>,
    /// Coordinates external transport clocks (multiplayer session clock and
    /// Ableton Link) on the audio thread with single-point precedence.
    external_clock: ExternalClock,
    /// Shared per-module profile snapshot — flushed at end of each callback.
    module_profile_collection: ModuleProfileCollection,
    /// Profiler shared-map seed whose swap lost the `try_lock` race with the
    /// main-thread drain. Retried on a later callback (see
    /// `retry_pending_profile_seed`) so the audio thread never blocks on the
    /// profiler mutex. Normally `None`.
    pending_profile_shared_seed: Option<HashMap<String, ModuleProfileAccum>>,
    /// Profiler records for the playing patch, built on the main thread when
    /// the engine moves to another stream. The profiler keeps its records per
    /// audio thread, so the new stream's thread installs these on its first
    /// callback.
    pending_profile_records_seed: Option<HashMap<String, ModuleProfileAccum>>,
    /// Pre-allocated buffer the pending MIDI queue is swapped into each
    /// callback (see `MidiInputManager::take_messages_into`), sorted in place,
    /// dispatched, and cleared. `Message` is drop-free (its device name is
    /// interned), so the clear never deallocates here.
    midi_scratch: Vec<crate::midi::TimestampedMessage>,
}

impl AudioProcessor {
    fn new(
        command_rx: CommandConsumer,
        error_tx: ErrorProducer,
        garbage_tx: GarbageProducer,
        shared: AudioSharedState,
        sample_rate: f32,
        block_size: usize,
    ) -> Self {
        // Force the lazy module-id statics while still on the main thread:
        // their first deref allocates, and the audio callback derefs them
        // every buffer.
        {
            use modular_core::types::{ROOT_CLOCK_ID, ROOT_ID, ROOT_OUTPUT_PORT};
            let _ = (&*ROOT_ID, &*ROOT_CLOCK_ID, &*ROOT_OUTPUT_PORT);
        }
        Self {
            patch: Patch::new(),
            process_order: Vec::new(),
            process_order_ids: Vec::new(),
            command_rx,
            error_tx,
            garbage_tx,
            stopped: shared.stopped,
            scopes: shared.scopes,
            scope_stash: ScopeStash::default(),
            pending_scope_swap: None,
            vu_collection: shared.vu_collection,
            module_states: shared.module_states,
            midi_manager: shared.midi_manager,
            queued_update: None,
            queued_slot_updates: std::array::from_fn(|_| None),
            transport_meter: shared.transport_meter,
            sample_rate,
            block_size,
            block_pos: block_size,
            input_block_scratch: vec![[0.0f32; PORT_MAX_LANES]; block_size],
            external_clock: ExternalClock::new(),
            module_profile_collection: shared.module_profile_collection,
            pending_profile_shared_seed: None,
            pending_profile_records_seed: None,
            midi_scratch: Vec::with_capacity(crate::midi::MIDI_BUFFER_SIZE),
        }
    }

    /// Route an evicted profiler map to the garbage queue for drop on the
    /// main thread.
    fn drop_profile_map(&mut self, map: HashMap<String, ModuleProfileAccum>) {
        self.try_push_garbage_item(GarbageItem::ProfileMap(map));
    }

    /// Retry a deferred profiler shared-map swap. A swap is deferred when
    /// [`modular_core::profiling::try_swap_shared`] loses the `try_lock` race
    /// with the main-thread drain; retrying here keeps the audio thread from
    /// ever blocking on the profiler mutex. No-op when nothing is pending.
    fn retry_pending_profile_seed(&mut self) {
        let Some(seed) = self.pending_profile_shared_seed.take() else {
            return;
        };
        match modular_core::profiling::try_swap_shared(&self.module_profile_collection, seed) {
            Ok(old) => self.drop_profile_map(old),
            Err(seed) => {
                self.pending_profile_shared_seed = Some(seed);
            }
        }
    }

    /// Seed the profiler records for the playing patch, for the thread of the
    /// next stream this processor plays on. Main thread only: it allocates.
    fn seed_profile_records_for_new_thread(&mut self) {
        self.pending_profile_records_seed = Some(modular_core::profiling::build_seed(
            self.patch.sampleables.keys().cloned(),
        ));
    }

    /// Install records seeded by `seed_profile_records_for_new_thread` on
    /// this audio thread. No-op when nothing is pending.
    fn install_pending_profile_records(&mut self) {
        if let Some(seed) = self.pending_profile_records_seed.take() {
            let old = modular_core::profiling::swap_records(seed);
            self.drop_profile_map(old);
        }
    }

    /// Ship `item` to the main thread for deallocation. On a full garbage
    /// queue the item reroutes through the error queue, which the main thread
    /// also drains and drops; only with both queues saturated does the drop
    /// land here (memory-safe but a violation of the no-audio-thread-dealloc
    /// invariant, so both capacities are sized to make that unreachable).
    fn try_push_garbage_item(&mut self, item: GarbageItem) {
        if let Err(err) = self.garbage_tx.push(item) {
            let _ = self
                .error_tx
                .push(AudioError::GarbageQueueFull { message: err });
        }
    }

    /// Process all pending commands from the main thread and poll MIDI.
    /// Called at the start of each audio callback before processing frames.
    fn process_commands(&mut self) {
        // Poll MIDI and dispatch directly to the patch — on the audio thread
        // for low-latency response. The pending queue is swapped into the
        // pre-allocated scratch and sorted in place; devices interleave, so
        // temporal order is (timestamp, arrival seq).
        self.midi_manager.take_messages_into(&mut self.midi_scratch);
        self.midi_scratch
            .sort_unstable_by_key(|tm| (tm.timestamp_us, tm.seq));
        for tm in self.midi_scratch.iter() {
            if let Err(e) = self.patch.dispatch_message(&tm.message) {
                let _ = self
                    .error_tx
                    .push(AudioError::MessageDispatchFailed { message: e });
            }
        }
        self.midi_scratch.clear();

        // Process commands from the main thread
        while let Ok(cmd) = self.command_rx.pop() {
            match cmd {
                GraphCommand::QueuedPatchUpdate { update, trigger } => {
                    // The Link tempo push and meter write are applied in
                    // `apply_patch_update`, atomically with the module swap. Pushing the
                    // tempo while the update is only queued would advance the
                    // still-playing patch's phase at the new tempo before its swap.

                    // Discard any previous queued update. Under an active
                    // session clock with an explicit `at_bar`, keep the new
                    // target bar (cancelling the old update's closing gates);
                    // otherwise apply the superseding update immediately.
                    if let Some((old_update, _)) = self.queued_update.take() {
                        let next_trigger =
                            if update.at_bar.is_some() && self.external_clock.is_session_active() {
                                message_closing_gates(
                                    &self.patch,
                                    &old_update,
                                    |_| true,
                                    &Message::CloseGate(None),
                                );
                                trigger
                            } else {
                                QueuedTrigger::Immediate
                            };
                        self.try_push_garbage_item(GarbageItem::PatchUpdate(old_update));
                        self.queued_update = Some((update, next_trigger));
                    } else {
                        self.queued_update = Some((update, trigger));
                    }
                }
                GraphCommand::QueuedSlotUpdate { update, trigger } => {
                    self.enqueue_slot_update(update, trigger);
                }
                GraphCommand::CancelQueuedUpdate => {
                    self.discard_queued_slot_updates();
                    if let Some((update, _)) = self.queued_update.take() {
                        message_closing_gates(
                            &self.patch,
                            &update,
                            |_| true,
                            &Message::CloseGate(None),
                        );
                        self.transport_meter
                            .write_cancelled_update_id(update.update_id);
                        self.try_push_garbage_item(GarbageItem::PatchUpdate(update));
                    }
                }
                GraphCommand::SingleModuleUpdate {
                    module_id,
                    module: new_module,
                    update_id,
                } => {
                    // Settled for a queued update: it takes its predecessor's
                    // place in that patch, before the swap carries state in.
                    if let Some((queued, _)) = self
                        .queued_update
                        .as_mut()
                        .filter(|(queued, _)| queued.update_id == update_id)
                    {
                        // A mixer mute or solo toggle lands in both patches, so
                        // a gate whose mute `$signal` it rebuilt no longer
                        // waits on this update to close.
                        let rebuilt = |gate: &crate::track_gates::ClosingGate| {
                            gate.held_by.as_deref() == Some(module_id.as_str())
                        };
                        message_closing_gates(
                            &self.patch,
                            queued,
                            rebuilt,
                            &Message::CloseGate(None),
                        );
                        for gate in queued.closing_gates.iter_mut().filter(|gate| rebuilt(gate)) {
                            gate.released = true;
                        }
                        let replaced = match queued.new_patch.sampleables.remove_entry(&module_id) {
                            Some((key, old_module)) => {
                                queued.new_patch.sampleables.insert(key, new_module);
                                old_module
                            }
                            None => new_module,
                        };
                        self.try_push_garbage_item(GarbageItem::Module((module_id, replaced)));
                        continue;
                    }
                    // Settled for a patch no longer playing, its channels and
                    // lane layout may not fit the one that is.
                    if update_id != self.transport_meter.read_applied_update_id() {
                        self.try_push_garbage_item(GarbageItem::Module((module_id, new_module)));
                        continue;
                    }
                    // State transfer + replace, then reconnect. `remove_entry`
                    // keeps the map's owned key so the re-insert reuses it (no
                    // clone, and no growth after a same-key remove); the key's
                    // strings never drop here. Message listeners are untouched:
                    // they are keyed by id, and the replacement has the same id
                    // and type — hence the same static `handled_message_tags` —
                    // so the existing entries already route to the new box.
                    if let Some((key, old_module)) = self.patch.sampleables.remove_entry(&module_id)
                    {
                        new_module.transfer_state_from(old_module.as_ref(), &SameIds);
                        self.patch.sampleables.insert(key, new_module);
                        self.try_push_garbage_item(GarbageItem::Module((module_id, old_module)));
                        // Reconnect all modules so the new module picks up its
                        // connections, then refresh module-local caches rebuilt
                        // from params.
                        self.patch.connect_all();
                        // The old box was dropped and a fresh one inserted at this id, so its
                        // cached pointer now dangles. The graph shape is unchanged (same
                        // modules and cables — only this module's params differ), so reuse
                        // `process_order_ids` and just re-resolve the pointers.
                        self.rebuild_process_order_ptrs();
                    } else {
                        // No module at this id (it raced a removal in a patch
                        // swap). Inserting would grow the map and register a
                        // module absent from the processing order, so ship the
                        // unmatched replacement straight back for deallocation.
                        self.try_push_garbage_item(GarbageItem::Module((module_id, new_module)));
                    }
                }
                GraphCommand::Start { at_bar } => {
                    if self.external_clock.request_start(at_bar) {
                        self.stopped
                            .store(true, std::sync::atomic::Ordering::SeqCst);
                    } else {
                        self.stopped
                            .store(false, std::sync::atomic::Ordering::SeqCst);
                        let _ = self
                            .patch
                            .dispatch_message(&Message::Clock(ClockMessages::Start));
                    }
                }
                GraphCommand::Stop => {
                    // Store stopped on the audio thread too so a Start + Stop
                    // drained in the same callback always ends stopped.
                    self.stopped
                        .store(true, std::sync::atomic::Ordering::SeqCst);
                    self.external_clock.on_stop();
                    self.discard_queued_slot_updates();
                    if let Some((update, _)) = self.queued_update.take() {
                        message_closing_gates(
                            &self.patch,
                            &update,
                            |_| true,
                            &Message::CloseGate(None),
                        );
                        self.transport_meter
                            .write_cancelled_update_id(update.update_id);
                        self.try_push_garbage_item(GarbageItem::PatchUpdate(update));
                    }
                }
                GraphCommand::ClearPatch { mut fresh_patch } => {
                    // Discard any pending queued update and any scope
                    // membership still waiting for the cleared patch.
                    self.discard_queued_slot_updates();
                    if let Some((old_update, _)) = self.queued_update.take() {
                        self.try_push_garbage_item(GarbageItem::PatchUpdate(old_update));
                    }
                    if let Some(pending) = self.pending_scope_swap.take() {
                        self.try_push_garbage_item(GarbageItem::PatchUpdate(pending.update));
                    }
                    // Swap in the main-thread-built empty patch (hidden audio-in
                    // and message listeners already registered) and ship the
                    // whole old patch off for main-thread deallocation.
                    std::mem::swap(&mut self.patch, &mut fresh_patch);
                    self.try_push_garbage_item(GarbageItem::Patch(fresh_patch));
                    // No user modules remain (only the hidden audio-in, which is driven
                    // by injection), so there is nothing to force-process. The
                    // pointer list has no heap contents (`ProcessHandle` is a raw
                    // pointer), so clearing it deallocates nothing; the id list's
                    // strings must drop on the main thread.
                    self.process_order.clear();
                    let order_ids = std::mem::take(&mut self.process_order_ids);
                    self.try_push_garbage_item(GarbageItem::OrderIds(order_ids));
                }
                GraphCommand::SetLink(new_resources) => {
                    let was_active = self.external_clock.is_active();
                    if let Some(old) = self.external_clock.install_link(new_resources) {
                        self.try_push_garbage_item(GarbageItem::Link(old));
                    }
                    if was_active && !self.external_clock.is_active() {
                        use modular_core::types::ROOT_CLOCK_ID;
                        if let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) {
                            root_clock.clear_external_sync();
                        }
                    }
                }
                GraphCommand::SetSessionClock(config) => {
                    let was_active = self.external_clock.is_active();
                    self.external_clock.install_session_clock(config);
                    if was_active && !self.external_clock.is_active() {
                        use modular_core::types::ROOT_CLOCK_ID;
                        if let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) {
                            root_clock.clear_external_sync();
                        }
                    }
                }
            }
        }
    }

    /// Enqueue a per-slot update in the fixed inline array (zero allocation).
    /// Supersedes any pending update for the same `slot_id`, shipping the
    /// displaced husk back to the main thread.
    fn enqueue_slot_update(&mut self, update: Box<SlotUpdate>, trigger: QueuedTrigger) {
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if self.queued_slot_updates[idx]
                .as_ref()
                .is_some_and(|(u, _)| u.slot_id == update.slot_id)
            {
                if let Some((old, _)) = self.queued_slot_updates[idx].replace((update, trigger)) {
                    self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
                }
                return;
            }
        }
        if let Some(empty) = self.queued_slot_updates.iter_mut().find(|s| s.is_none()) {
            *empty = Some((update, trigger));
            return;
        }
        // Capacity saturated: evict index 0 to garbage without allocating.
        if let Some((old, _)) = self.queued_slot_updates[0].replace((update, trigger)) {
            self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
        }
    }

    fn discard_queued_slot_updates(&mut self) {
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            if let Some((old, _)) = self.queued_slot_updates[idx].take() {
                self.try_push_garbage_item(GarbageItem::SlotUpdate(old));
            }
        }
    }

    fn has_queued_slot_updates(&self) -> bool {
        self.queued_slot_updates.iter().any(Option::is_some)
    }

    /// Scan already-filled `ROOT_CLOCK` outputs (or session bar) across
    /// `[from, limit)` to find the earliest sample index where any armed
    /// `queued_slot_updates` entry triggers. Pure read-only, zero alloc.
    fn earliest_slot_trigger_sample(
        &self,
        from: usize,
        limit: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        let mut earliest: Option<usize> = None;
        for entry in &self.queued_slot_updates {
            let Some((update, trigger)) = entry.as_ref() else {
                continue;
            };
            let hit =
                self.slot_update_trigger_in_range(update, trigger, from, limit, written_at_call);
            if let Some(pos) = hit {
                earliest = Some(earliest.map_or(pos, |cur| cur.min(pos)));
                if pos == from {
                    break;
                }
            }
        }
        earliest
    }

    fn slot_update_trigger_in_range(
        &self,
        update: &SlotUpdate,
        trigger: &QueuedTrigger,
        from: usize,
        limit: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        use modular_core::types::ROOT_CLOCK_ID;
        if let Some(target_bar) = update.at_bar
            && self.external_clock.is_session_active()
        {
            if !target_bar.is_finite() {
                return Some(from);
            }
            for i in from..limit {
                let cb_frame = written_at_call + (i - from);
                let reached = self
                    .external_clock
                    .session_bar_at_frame(cb_frame)
                    .map(|bar| bar >= target_bar)
                    .unwrap_or(true);
                if reached {
                    return Some(i);
                }
            }
            return None;
        }
        match trigger {
            QueuedTrigger::Immediate => Some(from),
            QueuedTrigger::NextBar | QueuedTrigger::NextBeat => {
                let port = if matches!(trigger, QueuedTrigger::NextBar) {
                    "barTrigger"
                } else {
                    "beatTrigger"
                };
                let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) else {
                    return Some(from);
                };
                for i in from..limit {
                    if root_clock.get_value_at(port, 0, i) >= 1.0 {
                        return Some(i);
                    }
                }
                None
            }
        }
    }

    /// Apply every armed `queued_slot_updates` entry whose trigger fires at
    /// `swap_pos`. Returns `true` if at least one slot swapped. Zero alloc.
    fn apply_ready_slot_updates(&mut self, swap_pos: usize, written_at_call: usize) -> bool {
        let mut swapped_any = false;
        for idx in 0..MAX_QUEUED_SLOT_UPDATES {
            let ready = match self.queued_slot_updates[idx].as_ref() {
                Some((update, trigger)) => {
                    self.slot_update_trigger_in_range(
                        update,
                        trigger,
                        swap_pos,
                        swap_pos + 1,
                        written_at_call,
                    ) == Some(swap_pos)
                }
                None => false,
            };
            if ready
                && let Some((update, _)) = self.queued_slot_updates[idx].take()
                && self.apply_slot_update(update, swap_pos)
            {
                swapped_any = true;
            }
        }
        swapped_any
    }

    /// Swap a single isolated slot's modules in place with zero allocation,
    /// transferring state from each predecessor, reconnecting, rebuilding
    /// process-order pointers, and shipping displaced modules to garbage.
    fn apply_slot_update(&mut self, mut update: Box<SlotUpdate>, swap_pos: usize) -> bool {
        if update.base_update_id != self.transport_meter.read_applied_update_id() {
            self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
            return false;
        }
        let mut swapped_any = false;
        for (mod_id, new_mod, skip_transfer) in &mut update.modules {
            if let Some((key, mut old_mod)) = self.patch.sampleables.remove_entry(mod_id.as_str()) {
                if !*skip_transfer {
                    new_mod.transfer_state_from(old_mod.as_ref(), &SameIds);
                }
                if swap_pos > 0 {
                    new_mod.set_initial_index(swap_pos);
                }
                std::mem::swap(new_mod, &mut old_mod);
                // Re-insert using the removed owned key (no clone, no growth).
                self.patch.sampleables.insert(key, old_mod);
                swapped_any = true;
            }
        }
        if swapped_any {
            self.patch.connect_all();
            self.rebuild_process_order_ptrs();
        }
        self.try_push_garbage_item(GarbageItem::SlotUpdate(update));
        swapped_any
    }

    /// Apply a queued patch update. `swap_pos` is the per-block slot index at
    /// which the swap is happening; every newly-inserted module's per-block
    /// cursor is set to `swap_pos` so subsequent `ensure_processed_to(i)`
    /// calls within this block fill slots `[swap_pos, block_size)` only.
    /// Slots `[0, swap_pos)` were already emitted by the pre-swap modules.
    ///
    /// Everything the update displaces — the old patch, processing order and
    /// pointer capacity, scope map and groups, evicted profiler maps — is
    /// stowed back into the consumed `update` (the "husk") and shipped to the
    /// garbage queue in a single push once its scope membership installs, so
    /// applying a patch neither allocates nor deallocates on the audio thread.
    fn apply_patch_update(&mut self, mut update: Box<PatchUpdate>, swap_pos: usize) {
        // Any pending per-slot updates were settled for the outgoing patch;
        // ship them to garbage before swapping in the new patch.
        self.discard_queued_slot_updates();
        // The new patch arrives fully constructed but unconnected. Bring it to liveness
        // without ever touching the live patch's map, then swap.

        // Copy runtime state from the live (old) patch into each new module.
        let previous_ids = TransferSourceIds(&update.transfer_sources);
        for (id, module) in update.new_patch.sampleables.iter() {
            if let Some(old_id) = previous_ids.previous(id)
                && let Some(old) = self.patch.sampleables.get(old_id)
            {
                module.transfer_state_from(old.as_ref(), &previous_ids);
            }
        }

        // `connect` resolves raw pointers into upstream modules' just-transferred
        // output buffers, so it MUST run after the state copy above.
        update.new_patch.connect_all();

        if swap_pos > 0 {
            for module in update.new_patch.sampleables.values() {
                module.set_initial_index(swap_pos);
            }
        }

        std::mem::swap(&mut self.patch, &mut update.new_patch);
        std::mem::swap(&mut self.process_order_ids, &mut update.process_order_ids);
        // The scratch arrives empty with capacity for every order id, so the
        // rebuild below fills the pointer list without growing it.
        std::mem::swap(&mut self.process_order, &mut update.process_order_scratch);
        // run after every structural change above so no pointer dangles
        self.rebuild_process_order_ptrs();

        // Profiler-map swap: `swap_records` updates the audio thread's TLS
        // records, `try_swap_shared` updates the cross-thread snapshot. Both
        // operands were allocated on the main thread; the evicted maps ride
        // the husk back for a main-thread drop. Counters accumulated since the
        // last UI drain do not survive the swap — a patch swap is a graph
        // discontinuity, and pre-swap stats are not comparable to post-swap
        // ones.
        {
            let records_seed = std::mem::take(&mut update.profile_records_seed);
            update.profile_records_seed = modular_core::profiling::swap_records(records_seed);
            // Non-blocking shared-map swap. On `try_lock` contention with the
            // main-thread drain, stash the seed and retry on a later callback
            // (see `retry_pending_profile_seed`) so the audio thread never blocks.
            let shared_seed = std::mem::take(&mut update.profile_shared_seed);
            match modular_core::profiling::try_swap_shared(
                &self.module_profile_collection,
                shared_seed,
            ) {
                Ok(old_shared) => update.profile_shared_seed = old_shared,
                Err(seed) => {
                    if let Some(superseded) = self.pending_profile_shared_seed.replace(seed) {
                        update.profile_shared_seed = superseded;
                    }
                }
            }
        }

        // Swap in the complete new VU meter membership built on the main
        // thread (running levels already carried over there); the displaced
        // Vec rides the husk back for a main-thread drop.
        {
            let mut vu = self.vu_collection.lock();
            std::mem::swap(&mut *vu, &mut update.vu_next);
        }

        // Restart the transport when this update switches playback to a different
        // buffer (song). Runs after the inserts/transfer/connect above so
        // ROOT_CLOCK's message listener is registered; the swap-site eager-fill
        // then refills the block.
        if update.reset_clock {
            if self.external_clock.is_session_active() {
                // Under a multiplayer session clock, the shared timeline owns
                // both bar phase and bar index — no local reset needed.
            } else if self.external_clock.is_active() {
                // Under Ableton Link the shared timeline owns the bar phase —
                // reset only the local bar index so the incoming song restarts
                // its bar count cleanly.
                use modular_core::types::ROOT_CLOCK_ID;
                if let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) {
                    root_clock.reset_loop_index();
                }
            } else {
                // Free-run: restart the whole transport (phase, beat, bar count) from
                // zero. The swap-site eager-fill then refills the block from phase 0.
                let _ = self
                    .patch
                    .dispatch_message(&Message::Clock(ClockMessages::Start));
            }
        }

        // Apply tempo/time-sig now, atomically with the swap (unless an active
        // session clock owns the meter tempo/time-sig).
        if let Some(t) = &update.transport_meta
            && !self.external_clock.is_session_active()
        {
            self.transport_meter
                .write_tempo(t.tempo, t.numerator, t.denominator);
            if t.tempo_set {
                self.external_clock.set_link_tempo_now(t.tempo);
            }
        }

        // The scope membership installs last: the husk — old patch, old order
        // ids and pointer capacity, the displaced scope map and groups,
        // evicted profiler maps — ships for main-thread deallocation in a
        // single push once it has.
        self.queue_scope_swap(update);
    }

    /// Install `update`'s scope membership now if both scope locks are free,
    /// else leave it pending. An update superseding one still pending ships
    /// the older one and installs without carrying history.
    fn queue_scope_swap(&mut self, update: Box<PatchUpdate>) {
        let carry_history = self.try_install_pending_scope_swap()
            || match self.pending_scope_swap.take() {
                Some(superseded) => {
                    self.try_push_garbage_item(GarbageItem::PatchUpdate(superseded.update));
                    false
                }
                None => true,
            };
        self.pending_scope_swap = Some(PendingScopeSwap {
            update,
            carry_history,
        });
        self.try_install_pending_scope_swap();
    }

    /// Install the pending scope membership if the scope lock is free,
    /// never blocking. Returns whether nothing is left pending.
    fn try_install_pending_scope_swap(&mut self) -> bool {
        let Some(pending) = self.pending_scope_swap.as_mut() else {
            return true;
        };
        let Some(mut scopes) = self.scopes.try_lock() else {
            return false;
        };
        install_scope_membership(
            &mut pending.update,
            pending.carry_history,
            &mut scopes,
            &mut self.scope_stash,
        );
        drop(scopes);
        if let Some(done) = self.pending_scope_swap.take() {
            self.try_push_garbage_item(GarbageItem::PatchUpdate(done.update));
        }
        true
    }

    /// Pull one frame of host audio input per slot in `slots` from
    /// `input_reader` and hand them to `HiddenAudioIn`. Called just before
    /// those slots render, so the input is consumed one frame per emitted
    /// frame whatever the block size.
    fn pull_input_frames(
        &mut self,
        input_reader: &mut InputBufferReader,
        slots: std::ops::Range<usize>,
    ) {
        use modular_core::types::WellKnownModule;
        for slot in &mut self.input_block_scratch[slots.clone()] {
            let frame = input_reader.read_frame();
            for ch in 0..PORT_MAX_LANES {
                slot[ch] = frame[ch] * AUDIO_INPUT_GAIN;
            }
        }
        if let Some(audio_in) = self
            .patch
            .sampleables
            .get(WellKnownModule::HiddenAudioIn.id())
        {
            audio_in.inject_audio_in(slots.start, &self.input_block_scratch[slots]);
        }
    }

    /// Rebuild the cache-efficient processing-order pointer list from the
    /// stored `process_order_ids`. Each `SampleablePtr` targets a module's heap
    /// pointee (via `module.as_ref()`), which stays put when its `Box` is moved
    /// (a HashMap rehash relocates the fat pointer, not the allocation) — that
    /// stability is exactly what makes the cached-pointer scheme sound. A handle
    /// only dangles when its module is dropped or replaced (the pointee is
    /// freed), so this must run after ANY mutation of `patch.sampleables` that
    /// removes/replaces a module — the same discipline the cable
    /// `cached_source_ptr`s follow, which is why every such site also re-runs
    /// `connect()`. IDs absent from the patch (e.g. dangling cable targets) are
    /// skipped. Never grows the list on this thread: every patch update swaps
    /// in main-thread-allocated storage with capacity for its full id set
    /// (`PatchUpdate::process_order_scratch`), and the other caller
    /// (`SingleModuleUpdate`) reuses the same ids, so the `reserve` is always
    /// satisfied by existing capacity.
    fn rebuild_process_order_ptrs(&mut self) {
        let AudioProcessor {
            patch,
            process_order,
            process_order_ids,
            ..
        } = self;
        process_order.clear();
        process_order.reserve(process_order_ids.len());
        for id in process_order_ids.iter() {
            if let Some(module) = patch.sampleables.get(id) {
                process_order.push(ProcessHandle(modular_core::types::SampleablePtr::from(
                    module.as_ref(),
                )));
            }
        }
    }

    /// Force every module — including those not reachable from the output or any
    /// scope — to advance to slot `end` within the current internal block, in
    /// cache-efficient producer-before-consumer order. Each wrapper memoises per
    /// slot, so this is idempotent and any later root/scope `get_value_at` read
    /// of an already-advanced slot is a pure cache hit. Cycles stay correct
    /// regardless of which member is reached first: the wrapper's reentrancy
    /// guard preserves the 1-sample feedback delay.
    #[inline]
    fn process_all_modules_to(&self, end: usize) {
        for handle in &self.process_order {
            // SAFETY: see `ProcessHandle`. Audio-thread-exclusive access; the
            // pointer is live (rebuilt on every structural patch change) and
            // `ensure_processed_to` mutates only through the module's UnsafeCell.
            unsafe { handle.0.as_ref().ensure_processed_to(end) };
        }
    }

    /// Feed slots `range` of every scope and VU meter tap. Runs only after
    /// `process_all_modules_to` has advanced the whole patch through
    /// `range.end`, so every tap read is of a computed slot; while stopped the
    /// patch is frozen and the taps are not fed.
    fn drain_taps(&mut self, range: std::ops::Range<usize>) {
        if range.is_empty() {
            return;
        }
        let membership_ready = self.try_install_pending_scope_swap();
        let sampleables = &self.patch.sampleables;
        let bpm = self.transport_meter.read_bpm() as f32;
        let beats_per_bar = self.transport_meter.snapshot().time_sig_numerator;
        let last_slot = range.end - 1;

        let mut drained = false;
        if membership_ready && let Some(mut scopes) = self.scopes.try_lock() {
            let ScopeState { buffers, groups } = &mut *scopes;
            self.scope_stash.settle(buffers, groups);
            push_scopes_grouped(buffers, groups, range.clone(), |key, buf, sub, mode| {
                let Some((tap, bounds)) = Tap::resolve_with_bounds(
                    sampleables,
                    &key.module_id,
                    &key.port_name,
                    key.lane as usize,
                    key.side.unwrap_or(0) as usize,
                    last_slot,
                ) else {
                    return false;
                };
                buf.set_transport(bpm, beats_per_bar);
                buf.set_bounds(bounds);
                push_with_mode(buf, sub, mode, |i| tap.get(i));
                true
            });
            drained = true;
        }
        if !drained {
            // A pending membership belongs to the patch now playing, so its
            // stash takes the samples the live membership cannot.
            let stash = match self.pending_scope_swap.as_mut() {
                Some(pending) => &mut pending.update.scope_stash_next,
                None => &mut self.scope_stash,
            };
            stash.stash(range.len(), |key, dst| {
                let Some(tap) = Tap::resolve(
                    sampleables,
                    &key.module_id,
                    &key.port_name,
                    key.lane as usize,
                    key.side.unwrap_or(0) as usize,
                ) else {
                    return false;
                };
                for (d, i) in dst.iter_mut().zip(range.clone()) {
                    *d = tap.get(i);
                }
                true
            });
        }
        if let Some(mut meters) = self.vu_collection.try_lock() {
            for meter in meters.iter_mut() {
                for ch in 0..meter.channels {
                    if let Some(tap) =
                        Tap::resolve_physical(sampleables, &meter.module_id, &meter.port_name, ch)
                    {
                        meter
                            .levels
                            .accumulate_block(ch, range.clone(), |i| tap.get(i));
                    }
                }
                // Signal-driven controls are display-only and each write
                // overwrites the last, so only the block's final slot is read.
                let last = range.end - 1;
                let sample = |src: &modular_core::types::ScopeLane| {
                    Tap::resolve(
                        sampleables,
                        &src.module_id,
                        &src.port_name,
                        src.lane as usize,
                        src.side.unwrap_or(0) as usize,
                    )
                    .map(|tap| tap.get(last))
                };
                for (src, value) in meter.control_sources.iter().zip(&mut meter.control_values) {
                    if let Some(v) = sample(src) {
                        *value = v;
                    }
                }
            }
        }
    }

    /// Sync and process `ROOT_CLOCK` for a single in-block slot `slot` at callback
    /// frame `cb_frame`.
    #[inline]
    fn step_root_clock(
        &self,
        clock: &dyn modular_core::types::Sampleable,
        slot: usize,
        cb_frame: usize,
    ) {
        if let Some(state) = self.external_clock.external_clock_at_frame(cb_frame) {
            clock.sync_external_clock(state);
        }
        clock.ensure_processed_to(slot + 1);
    }

    /// Eager-fill ROOT_CLOCK from per-block slot `from` (inclusive) to `end`
    /// (exclusive) under the active external clock (if any).
    fn eager_fill_clock(&self, from: usize, end: usize, written_at_call: usize) {
        use modular_core::types::ROOT_CLOCK_ID;
        let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) else {
            return;
        };
        for i in from..end {
            self.step_root_clock(root_clock.as_ref(), i, written_at_call + (i - from));
        }
    }

    /// Advance ROOT_CLOCK one slot at a time through `[from, end)`, watching
    /// its `port` trigger output for the first slot that goes `>= 1.0`, and
    /// stop filling the moment it fires.
    fn fill_and_scan_trigger(
        &self,
        port: &str,
        from: usize,
        end: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        use modular_core::types::ROOT_CLOCK_ID;
        let Some(root_clock) = self.patch.sampleables.get(&*ROOT_CLOCK_ID) else {
            return Some(from);
        };
        for i in from..end {
            self.step_root_clock(root_clock.as_ref(), i, written_at_call + (i - from));
            if root_clock.get_value_at(port, 0, i) >= 1.0 {
                return Some(i);
            }
        }
        None
    }

    /// Advance ROOT_CLOCK slot-by-slot until the active session clock reaches
    /// `target_bar`. Fires immediately at `from` when already at or past it.
    fn fill_and_scan_target_bar(
        &self,
        target_bar: f64,
        from: usize,
        end: usize,
        written_at_call: usize,
    ) -> Option<usize> {
        use modular_core::types::ROOT_CLOCK_ID;
        if !target_bar.is_finite() {
            return Some(from);
        }
        let root_clock = self.patch.sampleables.get(&*ROOT_CLOCK_ID);
        for i in from..end {
            let cb_frame = written_at_call + (i - from);
            let reached = self
                .external_clock
                .session_bar_at_frame(cb_frame)
                .map(|bar| bar >= target_bar)
                .unwrap_or(true);
            // Return BEFORE stepping ROOT_CLOCK at the swap slot so the
            // incoming patch's post-swap eager-fill steps slot `i` once.
            if reached {
                return Some(i);
            }
            if let Some(clock) = root_clock {
                self.step_root_clock(clock.as_ref(), i, cb_frame);
            }
        }
        None
    }

    /// Tells the gates the queued update closes how many samples of the
    /// playing patch remain from slot `from`, so they fade to land shut on
    /// the swap: exactly when the scan found its slot (`trigger`), else as
    /// the active session clock or ROOT_CLOCK predicts from `scanned_to - 1`.
    fn announce_closing_gates(
        &self,
        from: usize,
        trigger: Option<usize>,
        scanned_to: usize,
        written_at_call: usize,
    ) {
        debug_assert!(scanned_to > from);
        let Some((update, trigger_kind)) = self.queued_update.as_ref() else {
            return;
        };
        if update.closing_gates.is_empty() || self.is_stopped() {
            return;
        }
        let samples = match trigger {
            Some(slot) => slot - from,
            None => {
                let last = scanned_to - 1;
                if let Some(target_bar) = update.at_bar
                    && self.external_clock.is_session_active()
                {
                    let cb_frame = written_at_call + (last - from);
                    let Some(ahead) = self
                        .external_clock
                        .slots_until_session_bar(target_bar, cb_frame)
                    else {
                        return;
                    };
                    (last - from).saturating_add(ahead)
                } else {
                    let period = match trigger_kind {
                        QueuedTrigger::Immediate => return,
                        QueuedTrigger::NextBar => 1.0,
                        QueuedTrigger::NextBeat => {
                            1.0 / self.transport_meter.snapshot().time_sig_numerator.max(1) as f64
                        }
                    };
                    let Some(ahead) = self.slots_to_next_boundary(period, last) else {
                        return;
                    };
                    (last - from).saturating_add(ahead)
                }
            }
        };
        if samples == 0 || samples as f32 > CLOSING_GATE_NOTICE_SECONDS * self.sample_rate {
            return;
        }
        message_closing_gates(
            &self.patch,
            update,
            |gate| !gate.released,
            &Message::CloseGate(Some(samples as u32)),
        );
    }

    /// Slots after `slot` until ROOT_CLOCK next crosses a multiple of
    /// `period` bars, from its phase and tempo at `slot`: the slot its bar
    /// (period 1) or beat trigger fires on, give or take a sample.
    fn slots_to_next_boundary(&self, period: f64, slot: usize) -> Option<usize> {
        use modular_core::types::ROOT_CLOCK_ID;
        let clock = self.patch.sampleables.get(&*ROOT_CLOCK_ID)?;
        let phase = clock.get_value_at_f64("playhead", 0, slot).fract();
        let tempo = clock.get_value_at("tempo", 0, slot) as f64;
        let quarters_per_bar = clock.get_value_at("barLength", 0, slot) as f64;
        let bars_per_sample = tempo / 60.0 / quarters_per_bar / self.sample_rate as f64;
        if !(bars_per_sample > 0.0 && bars_per_sample.is_finite()) {
            return None;
        }
        let left = period - phase % period;
        Some((left / bars_per_sample).ceil().max(1.0) as usize)
    }

    fn collect_module_states(&self) {
        if let Some(mut states) = self.module_states.try_lock() {
            for (id, slot) in states.iter_mut() {
                match self.patch.sampleables.get(id) {
                    Some(module) => module.write_module_state(&mut **slot),
                    None => slot.reset(),
                }
            }
        }
    }

    fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }
}

/// The part of the audio callback that plays the patch. It outlives any one
/// output stream, so moving to another device at the same sample rate and
/// buffer size keeps the patch, its state and anything recording it.
pub(crate) struct Engine {
    processor: AudioProcessor,
    final_state: FinalStateProcessor,
}

impl Engine {
    pub(crate) fn new(
        command_rx: CommandConsumer,
        error_tx: ErrorProducer,
        garbage_tx: GarbageProducer,
        shared: AudioSharedState,
        sample_rate: f32,
        block_size: usize,
    ) -> Self {
        Self {
            processor: AudioProcessor::new(
                command_rx,
                error_tx,
                garbage_tx,
                shared,
                sample_rate,
                block_size,
            ),
            final_state: FinalStateProcessor::new(sample_rate),
        }
    }

    /// Ready the engine for a new output stream, whose first sample follows
    /// the last one the old stream played after a gap. Main thread only: it
    /// allocates.
    pub(crate) fn resume_on_new_stream(&mut self) {
        self.processor.external_clock.reset_timing();
        self.processor.seed_profile_records_for_new_thread();
        self.final_state.resume_gain = 0.0;
    }
}

/// Sends `message` to the playing patch's gate for each of `update`'s
/// closing gates that `pick` selects, found through the update's remaps.
fn message_closing_gates(
    patch: &Patch,
    update: &PatchUpdate,
    pick: impl Fn(&crate::track_gates::ClosingGate) -> bool,
    message: &Message,
) {
    let previous_ids = TransferSourceIds(&update.transfer_sources);
    for closing in update.closing_gates.iter().filter(|gate| pick(gate)) {
        if let Some(gate) = previous_ids
            .previous(&closing.gate)
            .and_then(|live| patch.sampleables.get(live))
        {
            let _ = gate.handle_message(message);
        }
    }
}

/// Where an output stream's callback finds its [`Engine`], and where the
/// engine goes back when the stream is dropped.
pub(crate) type EngineSlot = Arc<Mutex<Option<Box<Engine>>>>;

/// The callback's hold on its [`Engine`]. The callback takes the engine from
/// the slot without blocking, so a stream can start before its engine is
/// handed over and plays silence until then.
struct EngineLease {
    engine: Option<Box<Engine>>,
    slot: EngineSlot,
}

impl EngineLease {
    fn engine(&mut self) -> Option<&mut Engine> {
        if self.engine.is_none()
            && let Some(mut slot) = self.slot.try_lock()
        {
            self.engine = slot.take();
        }
        self.engine.as_deref_mut()
    }
}

impl Drop for EngineLease {
    fn drop(&mut self) {
        if let Some(engine) = self.engine.take() {
            *self.slot.lock() = Some(engine);
        }
    }
}

/// What an output stream's callback shares with the main thread besides its
/// engine: the input ring buffer it reads, the recording feed it writes, its
/// load meter and its panic flag.
pub(crate) struct AudioThreadEndpoints {
    pub engine: EngineSlot,
    pub input_reader: InputBufferReader,
    pub recording_feed: Arc<Mutex<Option<RecordingFeed>>>,
    pub audio_budget_meter: Arc<AudioBudgetMeter>,
    pub panicked: Arc<AtomicBool>,
    pub health: Arc<StreamHealth>,
}

pub(crate) fn make_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    endpoints: AudioThreadEndpoints,
) -> Result<cpal::Stream>
where
    T: SizedSample + FromSample<f32>,
{
    let AudioThreadEndpoints {
        engine,
        mut input_reader,
        recording_feed,
        audio_budget_meter,
        panicked: panicked_flag,
        health,
    } = endpoints;
    let num_channels = config.channels as usize;
    let mut lease = EngineLease {
        engine: None,
        slot: engine,
    };

    let err_health = health.clone();
    let err_fn = move |err| err_health.report(&err);

    let stream = device
        .build_output_stream(
            *config,
            move |output: &mut [T], _info: &cpal::OutputCallbackInfo| {
                health.beat();
                // If a previous callback panicked, never touch the captured state
                // again — it may be in an inconsistent state. Emit silence until the
                // stream is torn down and the Synthesizer recreated.
                if panicked_flag.load(std::sync::atomic::Ordering::Relaxed) {
                    for s in output.iter_mut() {
                        *s = T::from_sample(0.0);
                    }
                    return;
                }
                let Some(Engine {
                    processor: audio_processor,
                    final_state: final_state_processor,
                }) = lease.engine()
                else {
                    for s in output.iter_mut() {
                        *s = T::from_sample(0.0);
                    }
                    return;
                };
                // Dev-only: mark this thread as the audio thread so the global
                // allocation detector records (and attributes) any alloc/dealloc
                // made below. Placed after the panicked-flag early return and
                // outside `catch_unwind`, so the guard's `Drop` runs even on a
                // caught unwind. Compiles to nothing without `--features=alloc-detector`.
                #[cfg(feature = "alloc-detector")]
                let _alloc_scope = crate::alloc_detector::AudioThreadScope::enter();
                // Outside `catch_unwind` too, so a caught unwind still restores
                // the host's mode.
                let _flush_denormals = crate::denormals::FlushDenormals::enter();
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    use modular_core::types::{ROOT_CLOCK_ID, ROOT_ID};
                    profiling::scope!("audio_callback");

                    let callback_start = Instant::now();

                    // Mirror the main-thread enable atomic into the audio thread's
                    // profiler TLS. Cheap relaxed load once per callback.
                    modular_core::profiling::refresh_enabled();

                    // Process any pending commands from the main thread
                    {
                        profiling::scope!("process_commands");
                        audio_processor.process_commands();
                    }

                    let num_frames = output.len() / num_channels;

                    let is_playing = !audio_processor.is_stopped();
                    audio_processor.external_clock.capture_buffer_state(
                        audio_processor.sample_rate,
                        num_frames,
                        is_playing,
                    );

                    if audio_processor.external_clock.check_pending_start_release() {
                        audio_processor
                            .stopped
                            .store(false, std::sync::atomic::Ordering::SeqCst);
                        audio_processor.block_pos = audio_processor.block_size;
                        let msg = modular_core::types::Message::Clock(ClockMessages::Start);
                        let _ = audio_processor.patch.dispatch_message(&msg);
                    }

                    audio_processor
                        .external_clock
                        .write_meter(&audio_processor.transport_meter);

                    let block_size = audio_processor.block_size;

                    // Initial block-boundary entry: either fresh callback at a clean
                    // boundary, or resuming mid-block from the previous callback.
                    // Either way, eager-fill ROOT_CLOCK under THIS callback's
                    // host-time anchor for the samples we will emit.
                    if audio_processor.block_pos >= block_size {
                        video_tap::finish_video_block(block_size);
                        for module in audio_processor.patch.sampleables.values() {
                            module.start_block();
                        }
                        audio_processor.block_pos = 0;
                    }

                    let mut written: usize = 0;

                    // While a queued update is armed the clock is advanced
                    // inside the trigger scan instead, one slot at a time, so
                    // its state never passes the eventual swap point.
                    if audio_processor.queued_update.is_none() {
                        let eager_end = block_size.min(audio_processor.block_pos + num_frames);
                        audio_processor.eager_fill_clock(
                            audio_processor.block_pos,
                            eager_end,
                            written,
                        );
                    }

                    {
                        profiling::scope!("process_frames");
                        while written < num_frames {
                            // Cross internal block boundary mid-callback.
                            if audio_processor.block_pos >= block_size {
                                video_tap::finish_video_block(block_size);
                                for module in audio_processor.patch.sampleables.values() {
                                    module.start_block();
                                }
                                audio_processor.block_pos = 0;
                                if audio_processor.queued_update.is_none() {
                                    let eager_end = block_size.min(num_frames - written);
                                    audio_processor.eager_fill_clock(0, eager_end, written);
                                }
                            }

                            let scan_end =
                                block_size.min(audio_processor.block_pos + (num_frames - written));

                            // Resolve trigger sample for queued patch swap. The
                            // quantized scans fill ROOT_CLOCK as they go and
                            // stop at the trigger slot; an armed Immediate
                            // update leaves the clock untouched (the post-swap
                            // refill fills it under the new patch).
                            let trigger_sample: Option<usize> = match audio_processor
                                .queued_update
                                .as_ref()
                                .map(|(u, t)| (u.at_bar, t))
                            {
                                Some((Some(target_bar), _))
                                    if audio_processor.external_clock.is_session_active() =>
                                {
                                    audio_processor.fill_and_scan_target_bar(
                                        target_bar,
                                        audio_processor.block_pos,
                                        scan_end,
                                        written,
                                    )
                                }
                                Some((_, QueuedTrigger::Immediate)) => {
                                    Some(audio_processor.block_pos)
                                }
                                Some((_, QueuedTrigger::NextBar)) => audio_processor
                                    .fill_and_scan_trigger(
                                        "barTrigger",
                                        audio_processor.block_pos,
                                        scan_end,
                                        written,
                                    ),
                                Some((_, QueuedTrigger::NextBeat)) => audio_processor
                                    .fill_and_scan_trigger(
                                        "beatTrigger",
                                        audio_processor.block_pos,
                                        scan_end,
                                        written,
                                    ),
                                None => None,
                            };

                            let patch_end =
                                trigger_sample.map(|n| n.min(scan_end)).unwrap_or(scan_end);
                            let slot_trigger_sample = if audio_processor.queued_update.is_none() {
                                audio_processor.earliest_slot_trigger_sample(
                                    audio_processor.block_pos,
                                    patch_end,
                                    written,
                                )
                            } else {
                                None
                            };
                            let end = slot_trigger_sample
                                .map(|n| n.min(patch_end))
                                .unwrap_or(patch_end);

                            audio_processor.announce_closing_gates(
                                audio_processor.block_pos,
                                trigger_sample,
                                scan_end,
                                written,
                            );

                            // Nothing may render past the emit boundary: a
                            // queued update command can arrive between
                            // callbacks and swap at any sample, and
                            // `transfer_state_from` must hand the new patch
                            // state that sits exactly at the swap point. The
                            // ceiling clamps the drain's block-mode reads
                            // below, which otherwise fill to the block end.
                            modular_core::types::set_block_render_ceiling(end);

                            // Force every module to advance to `end`, in cache-efficient
                            // producer-before-consumer order, so modules not reachable from
                            // the output or any scope still process. The root reads in the
                            // drain below then become pure cache hits. Skipped while stopped
                            // so the patch freezes on stop — the drain still ramps connected
                            // modules out via the root pull during the fade, and feeds the
                            // scope and meter taps only on blocks where this ran.
                            if end > audio_processor.block_pos {
                                let slots = audio_processor.block_pos..end;
                                audio_processor.pull_input_frames(&mut input_reader, slots);
                            }
                            let processed_all =
                                end > audio_processor.block_pos && !audio_processor.is_stopped();
                            if processed_all {
                                audio_processor.process_all_modules_to(end);
                            }

                            // Drain [block_pos, end) into cpal output, inlining the
                            // volume-change state machine + safety clip that
                            // `FinalStateProcessor` used to provide per-frame.
                            if end > audio_processor.block_pos {
                                let mut recording_guard = recording_feed.try_lock();
                                for i in audio_processor.block_pos..end {
                                    let is_stopped = audio_processor.is_stopped();
                                    match (final_state_processor.prev_is_stopped, is_stopped) {
                                        (true, false) => {
                                            final_state_processor.volume_change =
                                                VolumeChange::None;
                                            final_state_processor.attenuation_factor = 1.0;
                                        }
                                        (false, true) => {
                                            final_state_processor.volume_change =
                                                VolumeChange::Decrease;
                                        }
                                        _ => {}
                                    }
                                    final_state_processor.prev_is_stopped = is_stopped;
                                    if matches!(
                                        final_state_processor.volume_change,
                                        VolumeChange::Decrease
                                    ) {
                                        final_state_processor.attenuation_factor *= 0.999;
                                        if final_state_processor.attenuation_factor < 0.0001 {
                                            final_state_processor.attenuation_factor = 0.0;
                                            final_state_processor.volume_change =
                                                VolumeChange::None;
                                        }
                                    }

                                    let frame_start = written * num_channels;

                                    if final_state_processor.attenuation_factor < f32::EPSILON {
                                        final_state_processor.reset_declick();
                                        for ch in 0..num_channels {
                                            output[frame_start + ch] = T::from_sample(0.0f32);
                                        }
                                        written += 1;
                                        continue;
                                    }

                                    if let Some(root) =
                                        audio_processor.patch.sampleables.get(&*ROOT_ID)
                                    {
                                        let mut any_audible = false;
                                        let mut samples = [0.0f32; PORT_MAX_LANES];
                                        // Compensated ch-0 volts, reused by the
                                        // recording tap below so the file captures
                                        // exactly what the declick emitted.
                                        let mut declicked_ch0 = 0.0f32;
                                        for (ch, slot) in
                                            samples.iter_mut().enumerate().take(num_channels)
                                        {
                                            // Non-cycling: the root port is only
                                            // as wide as the highest channel the
                                            // patch's out groups name, and device
                                            // channels above that are speakers to
                                            // leave silent. The silence still goes
                                            // through the declick, so an edit that
                                            // narrows the output fades them out
                                            // rather than cutting them.
                                            let raw = root.get_value_at_no_cycle(
                                                &ROOT_OUTPUT_PORT,
                                                ch,
                                                i,
                                            );
                                            let v = final_state_processor.declick(ch, raw);
                                            if ch == 0 {
                                                declicked_ch0 = v;
                                            }
                                            let sample = safety_clip(
                                                v * AUDIO_OUTPUT_ATTENUATION
                                                    * final_state_processor.attenuation_factor,
                                            );
                                            *slot = sample;
                                            if sample.abs() >= 0.0005 {
                                                any_audible = true;
                                            }
                                        }
                                        if is_stopped && !any_audible {
                                            final_state_processor.attenuation_factor = 0.0;
                                            final_state_processor.volume_change =
                                                VolumeChange::None;
                                            final_state_processor.reset_declick();
                                            for ch in 0..num_channels {
                                                output[frame_start + ch] = T::from_sample(0.0f32);
                                            }
                                        } else {
                                            let gain = final_state_processor.resume_gain;
                                            for ch in 0..num_channels {
                                                let v = if ch < PORT_MAX_LANES {
                                                    samples[ch]
                                                } else {
                                                    0.0
                                                };
                                                output[frame_start + ch] = T::from_sample(v * gain);
                                            }
                                            final_state_processor.resume_gain =
                                                (gain + final_state_processor.resume_step).min(1.0);
                                        }
                                        // Recorded samples stay f32 — the WAV
                                        // header declares Float32 regardless of
                                        // the stream's sample type `T`.
                                        if let Some(feed_lock) = recording_guard.as_mut()
                                            && let Some(feed) = feed_lock.as_mut()
                                        {
                                            let v = declicked_ch0
                                                * AUDIO_OUTPUT_ATTENUATION
                                                * final_state_processor.attenuation_factor;
                                            feed.push(safety_clip(v));
                                        }
                                    } else {
                                        final_state_processor.reset_declick();
                                        for ch in 0..num_channels {
                                            output[frame_start + ch] = T::from_sample(0.0f32);
                                        }
                                    }

                                    written += 1;
                                }
                                if processed_all {
                                    audio_processor.drain_taps(audio_processor.block_pos..end);
                                }
                                audio_processor.block_pos = end;
                            }

                            // Apply queued swap if we stopped at the trigger sample.
                            if trigger_sample == Some(audio_processor.block_pos)
                                && audio_processor.block_pos < block_size
                            {
                                let (update, _) = audio_processor.queued_update.take().unwrap();
                                let applied_id = update.update_id;
                                let swap_pos = audio_processor.block_pos;
                                audio_processor.apply_patch_update(update, swap_pos);
                                // The swap may step the output (a muted patch
                                // replacing a loud one, a track removed);
                                // release the step at the emit stage.
                                final_state_processor.arm_declick();
                                audio_processor
                                    .transport_meter
                                    .write_applied_update_id(applied_id);
                                // ROOT_CLOCK's transport state carries across the swap via
                                // `transfer_state_from`. Fill this callback's remaining range
                                // from `swap_pos` forward under the NEW patch's params. On a
                                // quantized swap the trigger slot was already computed while
                                // scanning, so recomputing it here runs the clock one sample
                                // ahead — a bounded, sub-0.03 ms offset; an Immediate swap's
                                // clock arrives untouched and fills exactly once.
                                if let Some(root_clock) =
                                    audio_processor.patch.sampleables.get(&*ROOT_CLOCK_ID)
                                {
                                    root_clock.set_initial_index(swap_pos);
                                }
                                let eager_end = block_size
                                    .min(audio_processor.block_pos + (num_frames - written));
                                audio_processor.eager_fill_clock(swap_pos, eager_end, written);
                            } else if slot_trigger_sample == Some(audio_processor.block_pos)
                                && audio_processor.block_pos < block_size
                            {
                                let swap_pos = audio_processor.block_pos;
                                if audio_processor.apply_ready_slot_updates(swap_pos, written) {
                                    final_state_processor.arm_declick();
                                }
                            }
                        }
                    }

                    // Transport meter — read at the last sample we just consumed.
                    {
                        let last = audio_processor.block_pos.saturating_sub(1);
                        let has_queued = audio_processor.queued_update.is_some()
                            || audio_processor.has_queued_slot_updates();
                        if let Some(clock) = audio_processor.patch.sampleables.get(&*ROOT_CLOCK_ID)
                        {
                            let bars = clock.get_value_at_f64("playhead", 0, last);
                            let bar_phase = bars.fract();
                            let bar_count = bars.floor() as u64;
                            let beat_in_bar = clock.get_value_at("beatInBar", 0, last) as u32;
                            let is_playing = !audio_processor.is_stopped();
                            audio_processor.transport_meter.write_from_audio(
                                bar_phase,
                                bar_count,
                                beat_in_bar,
                                is_playing,
                                has_queued,
                            );
                        } else {
                            audio_processor
                                .transport_meter
                                .write_from_audio(0.0, 0, 0, false, has_queued);
                        }
                    }

                    // Increment Link sample count for HostTimeFilter
                    audio_processor
                        .external_clock
                        .add_samples(num_frames as u64);

                    // Collect module states for UI (e.g., seq step highlighting)
                    // Done once per buffer, not per frame, to minimize overhead
                    {
                        profiling::scope!("collect_module_states");
                        audio_processor.collect_module_states();
                    }

                    // Retry any deferred profiler shared-map swap, then flush this
                    // callback's per-module profile data into the cross-thread
                    // snapshot. Both are no-ops when nothing is pending / profiling
                    // is disabled (early-out inside the calls).
                    audio_processor.install_pending_profile_records();
                    audio_processor.retry_pending_profile_seed();
                    audio_processor.try_install_pending_scope_swap();
                    modular_core::profiling::flush_into(&audio_processor.module_profile_collection);

                    let elapsed_ns = callback_start.elapsed().as_nanos() as u64;

                    audio_budget_meter.record_chunk(output.len() as u64, elapsed_ns);
                }));
                if result.is_err() {
                    // Panic hook (panic_log::install_panic_hook) has already written
                    // a log file with payload + backtrace. Mark the audio thread as
                    // poisoned and emit silence for this and every future buffer.
                    panicked_flag.store(true, std::sync::atomic::Ordering::SeqCst);
                    for s in output.iter_mut() {
                        *s = T::from_sample(0.0);
                    }
                }
            },
            err_fn,
            None,
        )
        .map_err(|e| napi::Error::from_reason(format!("Failed to build output stream: {}", e)))?;

    Ok(stream)
}

/// Build an input stream that writes to the input buffer
pub(crate) fn make_input_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    mut input_writer: InputBufferWriter,
    health: Arc<StreamHealth>,
) -> Result<cpal::Stream>
where
    T: SizedSample + cpal::Sample,
    f32: FromSample<T>,
{
    let err_fn = move |err| health.report(&err);

    let mut f32_buffer: Vec<f32> = Vec::new();
    let stream = device
        .build_input_stream(
            *config,
            move |data: &[T], _info: &cpal::InputCallbackInfo| {
                // Convert to f32 and write to ring buffer (reuse allocation)
                f32_buffer.clear();
                f32_buffer.extend(data.iter().map(|&s| f32::from_sample(s)));
                input_writer.write(&f32_buffer);
            },
            err_fn,
            None,
        )
        .map_err(|e| napi::Error::from_reason(format!("Failed to build input stream: {}", e)))?;

    Ok(stream)
}

/// The host a synthesizer opens on when none is asked for: JACK where a
/// server answers on Linux, so a session's patchbay sees Shoreline, and
/// otherwise cpal's default (PipeWire, then PulseAudio, then ALSA on Linux).
pub(crate) fn get_host_by_preference() -> Host {
    #[cfg(target_os = "linux")]
    if let Ok(jack_host) = cpal::host_from_id(HostId::Jack)
        && jack_host.default_output_device().is_some()
    {
        println!("Using JACK");
        return jack_host;
    }

    let default_host = cpal::default_host();
    println!("Using {}", default_host.id().name());
    default_host
}

enum VolumeChange {
    Decrease,
    None,
}

/// Seconds before a quantized swap that the gates it closes start hearing
/// its countdown. Must exceed a gate's fade plus one callback's range.
const CLOSING_GATE_NOTICE_SECONDS: f32 = 0.05;

/// Patch-swap output declick time constant. The first sample emitted after a
/// swap measures, per channel, the step between the last emitted sample and
/// the new patch's first — a track-and-hold of the discontinuity — and
/// releases it to zero exponentially. A swap whose output is continuous
/// (state transferred cleanly) measures ≈0 and the tail is a no-op. 1 ms
/// keeps the release's per-sample step of a full-scale tone below a low
/// tone's own natural slope while landing the change within ~5 ms of the
/// swap.
const SWAP_DECLICK_TAU_SECONDS: f32 = 0.001;
/// Tail magnitude (raw output volts) below which the declick tail snaps to
/// zero and stops ticking.
const SWAP_DECLICK_EPSILON: f32 = 1e-5;

/// How long the output fades in on a new stream that picks up a running
/// engine, where the device starts from silence.
const RESUME_FADE_SECONDS: f32 = 0.005;

/// Attenuation state for fade-in/fade-out on stop/start transitions, plus the
/// patch-swap output declick. Part of the [`Engine`], so it carries over when
/// the engine moves to another stream, and gets ticked once per emitted
/// sample by the per-sample drain loop.
struct FinalStateProcessor {
    attenuation_factor: f32,
    volume_change: VolumeChange,
    prev_is_stopped: bool,
    /// Raw (pre-attenuation) output volts actually emitted last sample, per
    /// channel, including any live declick tail — the reference the next
    /// patch swap declicks against.
    last_emitted: [f32; PORT_MAX_LANES],
    /// Additive declick tail per channel; decays toward zero each sample.
    declick_level: [f32; PORT_MAX_LANES],
    /// Set on every channel when a swap applies; a channel's next emitted
    /// sample resolves its tail and clears its flag, so resolution is
    /// per-channel and immune to the drain splitting a block.
    declick_armed: [bool; PORT_MAX_LANES],
    /// Per-sample decay coefficient derived from `SWAP_DECLICK_TAU_SECONDS`.
    declick_decay: f32,
    /// Gain on what the device plays, rising to 1 after the engine moves to
    /// a new stream. The recording leaves it out: the engine renders no gap,
    /// so neither does the file.
    resume_gain: f32,
    /// Per-sample rise of `resume_gain`.
    resume_step: f32,
}

impl FinalStateProcessor {
    fn new(sample_rate: f32) -> Self {
        Self {
            attenuation_factor: 0.0,
            volume_change: VolumeChange::None,
            prev_is_stopped: true,
            last_emitted: [0.0; PORT_MAX_LANES],
            declick_level: [0.0; PORT_MAX_LANES],
            declick_armed: [false; PORT_MAX_LANES],
            declick_decay: (-1.0f32 / (SWAP_DECLICK_TAU_SECONDS * sample_rate)).exp(),
            resume_gain: 1.0,
            resume_step: 1.0 / (RESUME_FADE_SECONDS * sample_rate),
        }
    }

    /// Arm every channel's declick for its next emitted sample. Called at the
    /// instant a patch swap applies.
    fn arm_declick(&mut self) {
        self.declick_armed = [true; PORT_MAX_LANES];
    }

    /// Drop the tail and reference level. Called on paths that emit hard
    /// silence, so a later swap declicks against what the listener actually
    /// hears rather than a stale loud sample.
    fn reset_declick(&mut self) {
        self.last_emitted = [0.0; PORT_MAX_LANES];
        self.declick_level = [0.0; PORT_MAX_LANES];
        self.declick_armed = [false; PORT_MAX_LANES];
    }

    /// Compensate one channel's raw output sample across patch swaps. Must be
    /// called exactly once per channel per emitted sample: it ticks the tail
    /// and records the emitted value. Operates in raw volts so the tail
    /// composes with output attenuation and the safety clip exactly like patch
    /// audio.
    #[inline]
    fn declick(&mut self, ch: usize, raw: f32) -> f32 {
        if self.declick_armed[ch] {
            self.declick_armed[ch] = false;
            self.declick_level[ch] = self.last_emitted[ch] - raw;
        }
        let v = raw + self.declick_level[ch];
        self.declick_level[ch] *= self.declick_decay;
        if self.declick_level[ch].abs() < SWAP_DECLICK_EPSILON {
            self.declick_level[ch] = 0.0;
        }
        self.last_emitted[ch] = v;
        v
    }
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct AudioBudgetSnapshot {
    pub total_samples: napi::bindgen_prelude::BigInt,
    pub total_time_ns: napi::bindgen_prelude::BigInt,

    /// Average nanoseconds per sample over snapshot window
    pub avg_ns_per_sample: f64,

    /// Average real-time usage (1.0 == real-time)
    pub avg_usage: f64,

    /// Worst-case nanoseconds per sample (peak density)
    pub peak_ns_per_sample: f64,

    /// Worst-case real-time usage (1.0 == real-time)
    pub peak_usage: f64,
}

#[derive(Debug, Default)]
pub(crate) struct AudioBudgetMeter {
    total_samples: AtomicU64,
    total_time_ns: AtomicU64,

    /// Q32 fixed-point: (ns / sample)
    max_ns_per_sample_q32: AtomicU64,
}

impl AudioBudgetMeter {
    /// Call from audio callback
    #[inline(always)]
    pub(crate) fn record_chunk(&self, samples: u64, time_ns: u64) {
        if samples == 0 {
            return;
        }

        self.total_samples.fetch_add(samples, Ordering::Relaxed);
        self.total_time_ns.fetch_add(time_ns, Ordering::Relaxed);

        let ns_per_sample_q32 = (time_ns << 32) / samples;

        let mut prev = self.max_ns_per_sample_q32.load(Ordering::Relaxed);

        while ns_per_sample_q32 > prev {
            match self.max_ns_per_sample_q32.compare_exchange_weak(
                prev,
                ns_per_sample_q32,
                Ordering::Relaxed,
                Ordering::Relaxed,
            ) {
                Ok(_) => break,
                Err(v) => prev = v,
            }
        }
    }

    /// Call from non-audio thread
    pub(crate) fn take_snapshot(&self, sample_rate: f64, channels: f64) -> AudioBudgetSnapshot {
        let total_samples = self.total_samples.swap(0, Ordering::Relaxed);
        let total_time_ns = self.total_time_ns.swap(0, Ordering::Relaxed);
        let max_q32 = self.max_ns_per_sample_q32.swap(0, Ordering::Relaxed);

        let budget_ns_per_sample = 1e9 / (sample_rate * channels);

        let avg_ns_per_sample = if total_samples > 0 {
            total_time_ns as f64 / total_samples as f64
        } else {
            0.0
        };

        let peak_ns_per_sample = (max_q32 as f64) / (1u64 << 32) as f64;

        AudioBudgetSnapshot {
            total_samples: napi::bindgen_prelude::BigInt::from(total_samples),
            total_time_ns: napi::bindgen_prelude::BigInt::from(total_time_ns),

            avg_ns_per_sample,
            avg_usage: avg_ns_per_sample / budget_ns_per_sample,

            peak_ns_per_sample,
            peak_usage: peak_ns_per_sample / budget_ns_per_sample,
        }
    }
}

// ============================================================================
// TransportMeter - Lock-free transport state shared between threads
// ============================================================================

/// Lock-free transport state shared between audio thread and main thread.
/// Audio thread writes each frame, main thread reads for UI display.
#[derive(Debug)]
pub(crate) struct TransportMeter {
    /// Current bar phase (0..1), stored as f64 bits
    bar_phase_bits: AtomicU64,
    /// Completed bar count (0-indexed)
    bar_count: AtomicU64,
    /// Current beat within the bar (0-indexed)
    beat_in_bar: AtomicU64,
    /// Tempo in BPM, stored as f64 bits
    bpm_bits: AtomicU64,
    /// Time signature numerator (beats per bar)
    time_sig_numerator: AtomicU64,
    /// Time signature denominator (beat value)
    time_sig_denominator: AtomicU64,
    /// Whether the clock is running
    is_playing: AtomicBool,
    /// Whether a queued patch update is pending
    has_queued_update: AtomicBool,
    /// The update_id of the most recently applied patch update
    last_applied_update_id: AtomicU64,
    /// The update_id of the most recently cancelled queued patch update
    last_cancelled_update_id: AtomicU64,
    /// Whether Ableton Link is currently enabled
    link_enabled: AtomicBool,
    /// Number of Link peers in the session
    link_peers: AtomicU32,
    /// Free-running Link bar phase (0..1), always updated when Link is enabled
    link_phase_bits: AtomicU64,
    /// Armed for a quantized start — waiting for a Link bar boundary before
    /// playback actually begins. While true, `is_playing` is still false.
    link_pending_start: AtomicBool,
    /// Whether the networked multiplayer session clock is active
    session_clock_active: AtomicBool,
    /// Current session bar position (f64 bits), updated while session clock is active
    session_bar_bits: AtomicU64,
    /// Armed for a session-clock quantized start
    session_pending_start: AtomicBool,
}

impl Default for TransportMeter {
    fn default() -> Self {
        Self {
            bar_phase_bits: AtomicU64::new(0f64.to_bits()),
            bar_count: AtomicU64::new(0),
            beat_in_bar: AtomicU64::new(0),
            bpm_bits: AtomicU64::new(120f64.to_bits()),
            time_sig_numerator: AtomicU64::new(4),
            time_sig_denominator: AtomicU64::new(4),
            is_playing: AtomicBool::new(false),
            has_queued_update: AtomicBool::new(false),
            last_applied_update_id: AtomicU64::new(0),
            last_cancelled_update_id: AtomicU64::new(0),
            link_enabled: AtomicBool::new(false),
            link_peers: AtomicU32::new(0),
            link_phase_bits: AtomicU64::new(0f64.to_bits()),
            link_pending_start: AtomicBool::new(false),
            session_clock_active: AtomicBool::new(false),
            session_bar_bits: AtomicU64::new(0f64.to_bits()),
            session_pending_start: AtomicBool::new(false),
        }
    }
}

impl TransportMeter {
    /// Write transport state from the audio thread.
    /// Called once per frame after ROOT_CLOCK update.
    #[inline]
    pub(crate) fn write_from_audio(
        &self,
        bar_phase: f64,
        bar_count: u64,
        beat_in_bar: u32,
        is_playing: bool,
        has_queued_update: bool,
    ) {
        self.bar_phase_bits
            .store(bar_phase.to_bits(), Ordering::Relaxed);
        self.bar_count.store(bar_count, Ordering::Relaxed);
        self.beat_in_bar
            .store(beat_in_bar as u64, Ordering::Relaxed);
        self.is_playing.store(is_playing, Ordering::Relaxed);
        self.has_queued_update
            .store(has_queued_update, Ordering::Relaxed);
    }

    /// Write tempo and time signature. Called when params change (less frequently).
    #[inline]
    pub(crate) fn write_tempo(&self, bpm: f64, numerator: u32, denominator: u32) {
        self.bpm_bits.store(bpm.to_bits(), Ordering::Relaxed);
        self.time_sig_numerator
            .store(numerator as u64, Ordering::Relaxed);
        self.time_sig_denominator
            .store(denominator as u64, Ordering::Relaxed);
    }

    /// Record that the audio thread applied a patch update with this ID.
    #[inline]
    pub(crate) fn write_applied_update_id(&self, update_id: u64) {
        self.last_applied_update_id
            .store(update_id, Ordering::Relaxed);
    }

    /// Record that the audio thread discarded a queued patch update with this ID.
    #[inline]
    pub(crate) fn write_cancelled_update_id(&self, update_id: u64) {
        self.last_cancelled_update_id
            .store(update_id, Ordering::Relaxed);
    }

    /// Read the ID of the most recently applied patch update (used by the main
    /// thread to prune deferred MIDI disconnects once their update has applied).
    #[inline]
    pub(crate) fn read_applied_update_id(&self) -> u64 {
        self.last_applied_update_id.load(Ordering::Relaxed)
    }

    /// Read the ID of the most recently cancelled queued patch update.
    #[inline]
    pub(crate) fn read_cancelled_update_id(&self) -> u64 {
        self.last_cancelled_update_id.load(Ordering::Relaxed)
    }

    /// Write just the BPM (e.g. when Link tempo changes externally).
    #[inline]
    pub(crate) fn write_bpm(&self, bpm: f64) {
        self.bpm_bits.store(bpm.to_bits(), Ordering::Relaxed);
    }

    /// Write Link enabled state and peer count (called from audio thread or main thread).
    #[inline]
    pub(crate) fn write_link_state(&self, enabled: bool, peers: u32) {
        self.link_enabled.store(enabled, Ordering::Relaxed);
        self.link_peers.store(peers, Ordering::Relaxed);
    }

    /// Write the free-running Link bar phase (0..1), always updated when Link is enabled.
    #[inline]
    pub(crate) fn write_link_phase(&self, phase: f64) {
        self.link_phase_bits
            .store(phase.to_bits(), Ordering::Relaxed);
    }

    /// Write the pending-start flag (armed, waiting for bar boundary).
    #[inline]
    pub(crate) fn write_link_pending_start(&self, armed: bool) {
        self.link_pending_start.store(armed, Ordering::Relaxed);
    }

    #[inline]
    pub(crate) fn write_session_clock(&self, active: bool, bar: f64, pending_start: bool) {
        self.session_clock_active.store(active, Ordering::Relaxed);
        self.session_bar_bits
            .store(bar.to_bits(), Ordering::Relaxed);
        self.session_pending_start
            .store(pending_start, Ordering::Relaxed);
    }

    /// Read the current BPM (used by the main thread when constructing a new
    /// `AblLink` so we initialise the session at the user's last known tempo
    /// rather than always 120).
    #[inline]
    pub(crate) fn read_bpm(&self) -> f64 {
        f64::from_bits(self.bpm_bits.load(Ordering::Relaxed))
    }

    /// Read transport snapshot from the main thread.
    pub(crate) fn snapshot(&self) -> TransportSnapshot {
        TransportSnapshot {
            bar_phase: f64::from_bits(self.bar_phase_bits.load(Ordering::Relaxed)),
            bar: self.bar_count.load(Ordering::Relaxed) as i64,
            beat_in_bar: self.beat_in_bar.load(Ordering::Relaxed) as u32,
            bpm: f64::from_bits(self.bpm_bits.load(Ordering::Relaxed)),
            time_sig_numerator: self.time_sig_numerator.load(Ordering::Relaxed) as u32,
            time_sig_denominator: self.time_sig_denominator.load(Ordering::Relaxed) as u32,
            is_playing: self.is_playing.load(Ordering::Relaxed),
            has_queued_update: self.has_queued_update.load(Ordering::Relaxed),
            last_applied_update_id: self.last_applied_update_id.load(Ordering::Relaxed) as f64,
            last_cancelled_update_id: self.last_cancelled_update_id.load(Ordering::Relaxed) as f64,
            link_enabled: self.link_enabled.load(Ordering::Relaxed),
            link_peers: self.link_peers.load(Ordering::Relaxed),
            link_phase: f64::from_bits(self.link_phase_bits.load(Ordering::Relaxed)),
            link_pending_start: self.link_pending_start.load(Ordering::Relaxed),
            session_clock_active: self.session_clock_active.load(Ordering::Relaxed),
            session_bar: f64::from_bits(self.session_bar_bits.load(Ordering::Relaxed)),
            session_pending_start: self.session_pending_start.load(Ordering::Relaxed),
        }
    }
}

#[napi(object)]
#[derive(Debug, Clone)]
pub struct TransportSnapshot {
    /// Current bar phase (0..1 over one bar)
    pub bar_phase: f64,
    /// Completed bar count (0-indexed; display as bar + 1)
    pub bar: i64,
    /// Current beat within the bar (0-indexed)
    pub beat_in_bar: u32,
    /// Tempo in BPM
    pub bpm: f64,
    /// Time signature numerator (beats per bar)
    pub time_sig_numerator: u32,
    /// Time signature denominator (beat value)
    pub time_sig_denominator: u32,
    /// Whether the clock is running
    pub is_playing: bool,
    /// Whether a queued patch update is pending
    pub has_queued_update: bool,
    /// The update_id of the most recently applied patch update (as f64 for N-API compatibility)
    pub last_applied_update_id: f64,
    /// The update_id of the most recently cancelled queued patch update (as f64
    /// for N-API compatibility). An update with this id never applies.
    pub last_cancelled_update_id: f64,
    /// Whether Ableton Link is currently enabled
    pub link_enabled: bool,
    /// Number of Link peers in the session
    pub link_peers: u32,
    /// Free-running Link bar phase (0..1), always updated when Link is enabled
    pub link_phase: f64,
    /// Armed for a quantized start — a start has been requested and the audio
    /// thread is waiting for the next Link bar boundary before actually
    /// flipping `is_playing`. Only meaningful when `link_enabled` is true.
    pub link_pending_start: bool,
    /// Whether the networked multiplayer session clock is active
    pub session_clock_active: bool,
    /// Free-running session bar position while `session_clock_active` is true
    pub session_bar: f64,
    /// Armed for a quantized start on the session clock
    pub session_pending_start: bool,
}

#[cfg(test)]
#[path = "scope_swap_tests.rs"]
mod scope_swap_tests;

#[cfg(test)]
#[path = "closing_gate_tests.rs"]
mod closing_gate_tests;

#[cfg(test)]
#[path = "patch_edits_tests.rs"]
mod patch_edits_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use modular_core::Signal;
    use modular_core::types::ModuleIdRemap;
    use modular_core::types::{Message, MessageHandler, MessageTag, MidiNoteOn};
    use std::sync::atomic::AtomicUsize;

    // ============================================================================
    // AudioProcessor + command queue tests
    // ============================================================================

    /// Test double for the whole-patch swap.
    struct MockModule {
        label: String,
        current_id: String,
        state: std::cell::Cell<f32>,
        /// The last `swap_pos` passed to `set_initial_index`, so tests can assert
        /// a mid-block swap moves every module's per-block cursor.
        last_initial_index: std::cell::Cell<Option<usize>>,
    }

    impl MockModule {
        fn tagged(label: &str, state: f32) -> Box<dyn modular_core::types::Sampleable> {
            Box::new(Self {
                label: label.to_string(),
                current_id: label.to_string(),
                state: std::cell::Cell::new(state),
                last_initial_index: std::cell::Cell::new(None),
            })
        }
    }

    impl modular_core::types::MessageHandler for MockModule {}

    impl modular_core::types::Sampleable for MockModule {
        fn get_id(&self) -> &str {
            &self.current_id
        }
        fn get_module_type(&self) -> &str {
            &self.label
        }
        fn connect(&self, _patch: &modular_core::patch::Patch) {}
        fn transfer_state_from(
            &self,
            old: &dyn modular_core::types::Sampleable,
            _ids: &dyn modular_core::types::PreviousIds,
        ) {
            if let Some(old) = old.as_any().downcast_ref::<MockModule>() {
                self.state.set(old.state.get());
            }
        }
        fn set_initial_index(&self, slot: usize) {
            self.last_initial_index.set(Some(slot));
        }
        fn start_block(&self) {}
        fn ensure_processed_to(&self, _target: usize) {}
        fn ensure_processed(&self) {}
        fn get_value_at(&self, _port: &str, _ch: usize, _index: usize) -> f32 {
            self.state.get()
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    pub(super) struct CountingMessageModule {
        current_id: String,
        label: String,
        hits: Arc<AtomicUsize>,
    }

    impl CountingMessageModule {
        pub(super) fn boxed(
            label: &str,
            hits: Arc<AtomicUsize>,
        ) -> Box<dyn modular_core::types::Sampleable> {
            Box::new(Self {
                current_id: label.to_string(),
                label: label.to_string(),
                hits,
            })
        }
    }

    impl MessageHandler for CountingMessageModule {
        fn handled_message_tags(&self) -> &'static [MessageTag] {
            &[MessageTag::MidiNoteOn]
        }

        fn handle_message(&self, _message: &Message) -> napi::Result<()> {
            self.hits.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    impl modular_core::types::Sampleable for CountingMessageModule {
        fn get_id(&self) -> &str {
            &self.current_id
        }
        fn get_module_type(&self) -> &str {
            &self.label
        }
        fn connect(&self, _patch: &modular_core::patch::Patch) {}
        fn start_block(&self) {}
        fn ensure_processed_to(&self, _target: usize) {}
        fn ensure_processed(&self) {}
        fn get_value_at(&self, _port: &str, _ch: usize, _index: usize) -> f32 {
            0.0
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    struct ConstantOutputModule {
        current_id: String,
        value: f32,
    }

    impl ConstantOutputModule {
        fn boxed(id: &str, value: f32) -> Box<dyn modular_core::types::Sampleable> {
            Box::new(Self {
                current_id: id.to_string(),
                value,
            })
        }
    }

    impl MessageHandler for ConstantOutputModule {}

    impl modular_core::types::Sampleable for ConstantOutputModule {
        fn get_id(&self) -> &str {
            &self.current_id
        }
        fn get_module_type(&self) -> &str {
            "constant-output"
        }
        fn connect(&self, _patch: &modular_core::patch::Patch) {}
        fn start_block(&self) {}
        fn ensure_processed_to(&self, _target: usize) {}
        fn ensure_processed(&self) {}
        fn get_value_at(&self, _port: &str, _ch: usize, _index: usize) -> f32 {
            self.value
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    struct PatchUpdateSensitiveModule {
        current_id: String,
        params_signal: Mutex<Signal>,
        cached_signal: Mutex<Signal>,
    }

    impl PatchUpdateSensitiveModule {
        fn boxed(id: &str, signal: Signal) -> Box<dyn modular_core::types::Sampleable> {
            Box::new(Self {
                current_id: id.to_string(),
                params_signal: Mutex::new(signal),
                cached_signal: Mutex::new(Signal::Volts(0.0)),
            })
        }
    }

    impl MessageHandler for PatchUpdateSensitiveModule {}

    impl modular_core::types::Sampleable for PatchUpdateSensitiveModule {
        fn get_id(&self) -> &str {
            &self.current_id
        }
        fn get_module_type(&self) -> &str {
            "patch-update-sensitive"
        }
        fn connect(&self, patch: &modular_core::patch::Patch) {
            modular_core::types::Connect::connect(&mut *self.params_signal.lock(), patch);
        }
        fn on_patch_update(&self) {
            let signal = self.params_signal.lock().clone();
            *self.cached_signal.lock() = signal;
        }
        fn start_block(&self) {}
        fn ensure_processed_to(&self, _target: usize) {}
        fn ensure_processed(&self) {}
        fn get_value_at(&self, _port: &str, _ch: usize, _index: usize) -> f32 {
            self.cached_signal.lock().get_value()
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    /// A module whose `ensure_processed_to` bumps a shared counter, so tests can
    /// verify the audio thread force-processes it even with no connections.
    struct CountingProcessModule {
        current_id: String,
        processed: Arc<AtomicUsize>,
    }

    impl CountingProcessModule {
        fn boxed(
            id: &str,
            processed: Arc<AtomicUsize>,
        ) -> Box<dyn modular_core::types::Sampleable> {
            Box::new(Self {
                current_id: id.to_string(),
                processed,
            })
        }
    }

    impl MessageHandler for CountingProcessModule {}

    impl modular_core::types::Sampleable for CountingProcessModule {
        fn get_id(&self) -> &str {
            &self.current_id
        }
        fn get_module_type(&self) -> &str {
            "counting-process"
        }
        fn connect(&self, _patch: &modular_core::patch::Patch) {}
        fn start_block(&self) {}
        fn ensure_processed_to(&self, _target: usize) {
            self.processed.fetch_add(1, Ordering::SeqCst);
        }
        fn ensure_processed(&self) {
            self.ensure_processed_to(1);
        }
        fn get_value_at(&self, _port: &str, _ch: usize, _index: usize) -> f32 {
            0.0
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
    }

    /// One module for `modular_core::insert_modules`, its params deserialized
    /// as the main thread would.
    pub(super) fn test_module(
        id: &str,
        module_type: &str,
        params: serde_json::Value,
        mode: modular_core::types::ProcessingMode,
    ) -> (
        String,
        String,
        modular_core::params::DeserializedParams,
        modular_core::types::ProcessingMode,
    ) {
        let cached = modular_core::dsp::get_params_deserializers()[module_type](params).unwrap();
        (
            id.to_string(),
            module_type.to_string(),
            modular_core::params::DeserializedParams {
                params: cached.params,
                lane_count: cached.lane_count,
                f64_inputs: false,
                channels: 1,
            },
            mode,
        )
    }

    fn create_test_processor() -> (CommandProducer, AudioProcessor) {
        create_test_processor_with_block_size(1)
    }

    pub(super) fn create_test_processor_with_block_size(
        block_size: usize,
    ) -> (CommandProducer, AudioProcessor) {
        let (
            cmd_producer,
            cmd_consumer,
            err_producer,
            _err_consumer,
            garbage_producer,
            _garbage_consumer,
        ) = create_audio_channels();

        let shared = AudioSharedState {
            stopped: Arc::new(AtomicBool::new(true)),
            scopes: Arc::new(Mutex::new(ScopeState::default())),
            vu_collection: Arc::new(Mutex::new(Vec::new())),
            module_states: Arc::new(Mutex::new(HashMap::new())),
            midi_manager: Arc::new(MidiInputManager::new()),
            transport_meter: Arc::new(TransportMeter::default()),
            module_profile_collection: modular_core::profiling::new_collection(),
        };

        let processor = AudioProcessor::new(
            cmd_consumer,
            err_producer,
            garbage_producer,
            shared,
            44100.0,
            block_size,
        );

        (cmd_producer, processor)
    }

    /// Build a `PatchUpdate` whose `new_patch` holds the given `(id, module)`
    /// pairs (plus the implicit HIDDEN_AUDIO_IN), message listeners registered —
    /// mirroring the fully-built, unconnected patch the main thread hands the
    /// audio thread.
    fn update_with(modules: Vec<(&str, Box<dyn modular_core::types::Sampleable>)>) -> PatchUpdate {
        let mut update = PatchUpdate::default();
        for (id, module) in modules {
            update.new_patch.sampleables.insert(id.to_string(), module);
        }
        update.new_patch.rebuild_message_listeners();
        update
    }

    #[test]
    fn remap_chain_transfers_state_to_renamed_ids() {
        // A whole-patch swap with a remap chain (cycle-2→cycle-3, cycle-3→cycle-4)
        // transfers each outgoing module's runtime state to the module at its
        // renamed id. The reverse lookup reads the old patch and never mutates it,
        // so chained renames resolve correctly regardless of iteration order.
        let (_cmd_producer, mut processor) = create_test_processor();

        // Old patch: tagged modules at the source ids.
        processor
            .patch
            .sampleables
            .insert("cycle-2".into(), MockModule::tagged("shift", 22.0));
        processor
            .patch
            .sampleables
            .insert("cycle-3".into(), MockModule::tagged("thirds", 33.0));

        // New patch: freshly-built modules at the destination ids (state 0).
        let mut update = update_with(vec![
            ("cycle-3", MockModule::tagged("new-cycle-3", 0.0)),
            ("cycle-4", MockModule::tagged("new-cycle-4", 0.0)),
        ]);
        update.set_remaps(&[
            ModuleIdRemap {
                from: "cycle-2".into(),
                to: "cycle-3".into(),
            },
            ModuleIdRemap {
                from: "cycle-3".into(),
                to: "cycle-4".into(),
            },
        ]);

        processor.apply_patch_update(Box::new(update), 0);

        // Identity comes from the new patch; only state followed the rename.
        let c3 = processor.patch.sampleables.get("cycle-3").unwrap();
        assert_eq!(c3.get_module_type(), "new-cycle-3");
        assert_eq!(
            c3.get_value_at("", 0, 0),
            22.0,
            "cycle-3 inherits cycle-2's state"
        );
        let c4 = processor.patch.sampleables.get("cycle-4").unwrap();
        assert_eq!(c4.get_module_type(), "new-cycle-4");
        assert_eq!(
            c4.get_value_at("", 0, 0),
            33.0,
            "cycle-4 inherits cycle-3's state"
        );
        // The old source id is gone — the whole patch was replaced wholesale.
        assert!(!processor.patch.sampleables.contains_key("cycle-2"));
    }

    #[test]
    fn remap_swap_crosses_state_between_both_ids() {
        // A simultaneous swap (osc-1→osc-2, osc-2→osc-1): each new module pulls
        // state from the other id's outgoing module.
        let (_cmd_producer, mut processor) = create_test_processor();

        processor
            .patch
            .sampleables
            .insert("osc-1".into(), MockModule::tagged("alpha", 1.0));
        processor
            .patch
            .sampleables
            .insert("osc-2".into(), MockModule::tagged("beta", 2.0));

        let mut update = update_with(vec![
            ("osc-1", MockModule::tagged("new-osc-1", 0.0)),
            ("osc-2", MockModule::tagged("new-osc-2", 0.0)),
        ]);
        update.set_remaps(&[
            ModuleIdRemap {
                from: "osc-1".into(),
                to: "osc-2".into(),
            },
            ModuleIdRemap {
                from: "osc-2".into(),
                to: "osc-1".into(),
            },
        ]);

        processor.apply_patch_update(Box::new(update), 0);

        assert_eq!(
            processor
                .patch
                .sampleables
                .get("osc-1")
                .unwrap()
                .get_value_at("", 0, 0),
            2.0,
            "osc-1 inherits the old osc-2's state"
        );
        assert_eq!(
            processor
                .patch
                .sampleables
                .get("osc-2")
                .unwrap()
                .get_value_at("", 0, 0),
            1.0,
            "osc-2 inherits the old osc-1's state"
        );
    }

    #[test]
    fn transfer_source_ids_follow_renames() {
        // Params compare their cables through this view, so a renamed
        // upstream reads as the module it was before the swap.
        let mut update = PatchUpdate::default();
        update.set_remaps(&[ModuleIdRemap {
            from: "lfo-1".into(),
            to: "lfo-2".into(),
        }]);
        update.transfer_sources.insert("gate-1".into(), None);
        let ids = TransferSourceIds(&update.transfer_sources);
        assert_eq!(ids.previous("lfo-2"), Some("lfo-1"));
        assert_eq!(ids.previous("lfo-1"), None, "a vacated id starts fresh");
        assert_eq!(ids.previous("gate-1"), None);
        assert_eq!(ids.previous("vca-1"), Some("vca-1"));
    }

    #[test]
    fn remap_simple_rename_carries_state() {
        // Single rename vca-1→vca-2: the new module at vca-2 inherits vca-1's
        // runtime state, and the old id disappears.
        let (_cmd_producer, mut processor) = create_test_processor();

        processor
            .patch
            .sampleables
            .insert("vca-1".into(), MockModule::tagged("my-vca", 7.0));

        let mut update = update_with(vec![("vca-2", MockModule::tagged("renamed-vca", 0.0))]);
        update.set_remaps(&[ModuleIdRemap {
            from: "vca-1".into(),
            to: "vca-2".into(),
        }]);

        processor.apply_patch_update(Box::new(update), 0);

        assert!(
            !processor.patch.sampleables.contains_key("vca-1"),
            "old ID should be gone"
        );
        assert_eq!(
            processor
                .patch
                .sampleables
                .get("vca-2")
                .unwrap()
                .get_value_at("", 0, 0),
            7.0,
            "vca-2 inherits vca-1's state across the rename"
        );
    }

    #[test]
    fn suppressed_transfer_source_starts_module_fresh() {
        // A transfer source of `None` (set for skip_state_transfer modules,
        // e.g. the per-out mute gate slew) must beat both the same-id default
        // and a remap: the new module keeps its freshly-constructed state.
        let (_cmd_producer, mut processor) = create_test_processor();

        processor
            .patch
            .sampleables
            .insert("gate-1".into(), MockModule::tagged("old-gate", 5.0));

        let mut update = update_with(vec![("gate-1", MockModule::tagged("new-gate", 0.0))]);
        update.set_remaps(&[ModuleIdRemap {
            from: "gate-1".into(),
            to: "gate-1".into(),
        }]);
        update.transfer_sources.insert("gate-1".into(), None);

        processor.apply_patch_update(Box::new(update), 0);

        let gate = processor.patch.sampleables.get("gate-1").unwrap();
        assert_eq!(gate.get_module_type(), "new-gate");
        assert_eq!(
            gate.get_value_at("", 0, 0),
            0.0,
            "suppressed module must not inherit the old state"
        );
    }

    #[test]
    fn declick_releases_step_and_terminates() {
        let sr = 48_000.0;
        let mut fsp = FinalStateProcessor::new(sr);

        // Establish a loud steady output on channel 0.
        for _ in 0..8 {
            assert_eq!(fsp.declick(0, 2.0), 2.0);
        }

        // Swap to hard silence: the first post-swap sample must equal the
        // last emitted one (continuity), then release monotonically.
        fsp.arm_declick();
        let first = fsp.declick(0, 0.0);
        assert_eq!(first, 2.0, "first post-swap sample is continuous");
        let mut prev = first;
        for _ in 0..(sr as usize / 50) {
            let v = fsp.declick(0, 0.0);
            assert!(v >= 0.0 && v <= prev, "release must decay monotonically");
            prev = v;
        }
        // Within 20 ms the tail has snapped to exactly zero.
        assert_eq!(prev, 0.0);
        assert_eq!(fsp.declick_level[0], 0.0);
    }

    #[test]
    fn declick_is_noop_across_continuous_swap() {
        let mut fsp = FinalStateProcessor::new(48_000.0);
        for _ in 0..4 {
            fsp.declick(0, 1.0);
        }
        // The new patch continues the old output exactly: no tail.
        fsp.arm_declick();
        assert_eq!(fsp.declick(0, 1.0), 1.0);
        assert_eq!(fsp.declick_level[0], 0.0);
        assert_eq!(fsp.declick(0, 1.0), 1.0);
    }

    #[test]
    fn declick_rearm_mid_tail_stays_continuous() {
        let mut fsp = FinalStateProcessor::new(48_000.0);
        for _ in 0..4 {
            fsp.declick(0, 3.0);
        }
        fsp.arm_declick();
        let mut last = 0.0;
        for _ in 0..10 {
            last = fsp.declick(0, 0.0);
        }
        assert!(last > 0.0, "tail still live mid-release");
        // A second swap lands mid-tail: the next sample continues from the
        // emitted (tail-inclusive) value, not from the raw input.
        fsp.arm_declick();
        let v = fsp.declick(0, 1.5);
        assert_eq!(v, last, "re-arm composes against the emitted value");
    }

    #[test]
    fn remap_shift_chain_does_not_double_read_a_reused_id() {
        // Adding a same-type module ahead of existing ones recycles auto-generated
        // ids: the similarity matcher emits a shift chain (a→b, b→c) while a fresh
        // module lands on the vacated head id `a`. Each outgoing module's state
        // must transfer to exactly one new module — the fresh `a` must NOT steal
        // the state the rename moved to `b`.
        let (_cmd_producer, mut processor) = create_test_processor();

        processor
            .patch
            .sampleables
            .insert("a".into(), MockModule::tagged("old-a", 1.0));
        processor
            .patch
            .sampleables
            .insert("b".into(), MockModule::tagged("old-b", 2.0));

        let mut update = update_with(vec![
            ("a", MockModule::tagged("fresh-a", 0.0)),
            ("b", MockModule::tagged("new-b", 0.0)),
            ("c", MockModule::tagged("new-c", 0.0)),
        ]);
        update.set_remaps(&[
            ModuleIdRemap {
                from: "a".into(),
                to: "b".into(),
            },
            ModuleIdRemap {
                from: "b".into(),
                to: "c".into(),
            },
        ]);

        processor.apply_patch_update(Box::new(update), 0);

        let value = |id: &str| {
            processor
                .patch
                .sampleables
                .get(id)
                .unwrap()
                .get_value_at("", 0, 0)
        };
        assert_eq!(value("b"), 1.0, "b inherits the renamed old-a's state");
        assert_eq!(value("c"), 2.0, "c inherits the renamed old-b's state");
        assert_eq!(
            value("a"),
            0.0,
            "the fresh module reusing id `a` must NOT steal old-a's state"
        );
    }

    #[test]
    fn swap_keeps_hidden_audio_in_present() {
        use modular_core::types::WellKnownModule;
        let (_cmd_producer, mut processor) = create_test_processor();

        // A whole-patch swap replaces the patch wholesale; the reserved
        // HIDDEN_AUDIO_IN must still be present afterward (Patch::new injects it)
        // so per-block input injection keeps targeting it by id.
        let update = update_with(vec![("osc", MockModule::tagged("osc", 0.0))]);
        processor.apply_patch_update(Box::new(update), 0);

        assert!(
            processor
                .patch
                .sampleables
                .contains_key(WellKnownModule::HiddenAudioIn.id()),
            "HIDDEN_AUDIO_IN must survive the swap"
        );
    }

    #[test]
    fn swap_preserves_injected_audio_input() {
        use modular_core::types::WellKnownModule;
        let (_cmd_producer, mut processor) = create_test_processor();

        // Inject a host-input frame into the live HIDDEN_AUDIO_IN.
        let mut block = [[0.0f32; PORT_MAX_LANES]; 1];
        block[0][0] = 0.42;
        processor
            .patch
            .sampleables
            .get(WellKnownModule::HiddenAudioIn.id())
            .unwrap()
            .inject_audio_in(0, &block);

        // The swap installs a fresh HIDDEN_AUDIO_IN; `transfer_state_from` must
        // carry the injected frame across so consumers don't read silence for
        // the remainder of the block.
        let update = update_with(vec![("osc", MockModule::tagged("osc", 0.0))]);
        processor.apply_patch_update(Box::new(update), 0);

        assert_eq!(
            processor
                .patch
                .sampleables
                .get(WellKnownModule::HiddenAudioIn.id())
                .unwrap()
                .get_value_at("", 0, 0),
            0.42,
            "injected host input survives the whole-patch swap"
        );
    }

    #[test]
    fn mid_block_swap_sets_every_module_cursor() {
        let (_cmd_producer, mut processor) = create_test_processor();

        // A swap at a non-zero in-block position moves every new module's
        // per-block cursor to `swap_pos` so slots [0, swap_pos) — already emitted
        // by the pre-swap patch — are not re-filled.
        let update = update_with(vec![
            ("a", MockModule::tagged("a", 0.0)),
            ("b", MockModule::tagged("b", 0.0)),
        ]);
        processor.apply_patch_update(Box::new(update), 3);

        for id in ["a", "b"] {
            let recorded = processor
                .patch
                .sampleables
                .get(id)
                .unwrap()
                .as_any()
                .downcast_ref::<MockModule>()
                .unwrap()
                .last_initial_index
                .get();
            assert_eq!(
                recorded,
                Some(3),
                "module {id} cursor should advance to swap_pos"
            );
        }
    }

    /// Construct a fresh, unstarted ROOT_CLOCK at 120 BPM 4/4 (phase 0). The
    /// caller inserts it into a patch; a whole-patch swap then carries any
    /// running clock's phase into it via `transfer_state_from`.
    fn build_root_clock(block_size: usize) -> Box<dyn modular_core::types::Sampleable> {
        let id = modular_core::types::ROOT_CLOCK_ID.to_string();
        let constructors = modular_core::dsp::get_constructors();
        let constructor = constructors.get("_clock").expect("_clock constructor");
        let params = crate::deserialize_params(
            "_clock",
            serde_json::json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
            true,
        )
        .expect("deserialize clock params");
        constructor(
            &id,
            44_100.0,
            params,
            block_size,
            modular_core::types::ProcessingMode::Sample,
        )
        .expect("construct clock")
    }

    /// Build a real running ROOT_CLOCK, insert it into the live patch, register it
    /// as a message listener, and start it from phase 0. Returns its module id.
    fn insert_running_root_clock(processor: &mut AudioProcessor) -> String {
        let id = modular_core::types::ROOT_CLOCK_ID.to_string();
        let clock = build_root_clock(processor.block_size);
        processor.patch.sampleables.insert(id.clone(), clock);
        processor.patch.add_message_listeners_for_module(&id);
        processor
            .patch
            .dispatch_message(&Message::Clock(ClockMessages::Start))
            .expect("start clock");
        id
    }

    /// Advance the clock by `samples` and return its resulting bar phase. The test
    /// processor uses `block_size == 1`, so each block is one `update`.
    fn advance_clock(processor: &AudioProcessor, id: &str, samples: usize) -> f32 {
        let clock = processor.patch.sampleables.get(id).unwrap();
        let mut phase = 0.0;
        for _ in 0..samples {
            clock.start_block();
            phase = clock.get_value_at_f64("playhead", 0, 0).fract() as f32;
        }
        phase
    }

    #[test]
    fn apply_patch_update_with_reset_clock_restarts_transport() {
        let (_cmd_producer, mut processor) = create_test_processor();
        let id = insert_running_root_clock(&mut processor);

        // Run well into the bar so the phase is unambiguously non-zero.
        let phase_before = advance_clock(&processor, &id, 20_000);
        assert!(
            phase_before > 0.1,
            "clock should have advanced before reset, got {phase_before}"
        );

        // The new patch carries a fresh clock at the same id; the swap transfers
        // the running phase into it, then reset_clock restarts the transport.
        let mut update = update_with(vec![(id.as_str(), build_root_clock(processor.block_size))]);
        update.reset_clock = true;
        processor.apply_patch_update(Box::new(update), 0);

        // Re-fill the block from the top (mirrors the swap-site eager-fill) and
        // confirm the transport restarted near zero.
        let phase_after = advance_clock(&processor, &id, 1);
        assert!(
            phase_after < 0.001,
            "transport should restart at ~0 after reset, got {phase_after}"
        );
    }

    #[test]
    fn apply_patch_update_without_reset_clock_keeps_transport_running() {
        let (_cmd_producer, mut processor) = create_test_processor();
        let id = insert_running_root_clock(&mut processor);

        let phase_before = advance_clock(&processor, &id, 20_000);
        assert!(
            phase_before > 0.1,
            "clock should have advanced, got {phase_before}"
        );

        // The new patch's fresh clock inherits the running phase via
        // transfer_state_from (ROOT_CLOCK matched by its constant id); with no
        // reset, the transport keeps advancing from where it was.
        let update = update_with(vec![(id.as_str(), build_root_clock(processor.block_size))]);
        processor.apply_patch_update(Box::new(update), 0);

        let phase_after = advance_clock(&processor, &id, 1);
        assert!(
            phase_after > phase_before,
            "transport should keep running (no reset): before={phase_before} after={phase_after}"
        );
    }

    #[test]
    fn superseding_update_decides_its_own_clock_reset() {
        // A buffer-switch update (reset_clock=true) queued for the next bar, then
        // superseded by an update for the playing buffer (reset_clock=false) before
        // it fires: the immediate apply replaces the playing patch with the same
        // buffer's, so the discarded update's reset must not carry over.
        let (mut cmd_producer, mut processor) = create_test_processor();

        let switch_update = PatchUpdate {
            reset_clock: true,
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(switch_update),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();

        let reeval_update = PatchUpdate {
            reset_clock: false,
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(reeval_update),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();

        processor.process_commands();

        let (queued, trigger) = processor
            .queued_update
            .as_ref()
            .expect("an update should remain queued");
        assert!(
            !queued.reset_clock,
            "a discarded update's clock reset must not carry over"
        );
        assert!(
            matches!(trigger, QueuedTrigger::Immediate),
            "superseding update applies immediately"
        );
    }

    #[test]
    fn cancel_discards_queued_update_and_reports_its_id() {
        let (mut cmd_producer, mut processor) = create_test_processor();

        let update = PatchUpdate {
            update_id: 7,
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();
        cmd_producer.push(GraphCommand::CancelQueuedUpdate).unwrap();

        processor.process_commands();

        assert!(processor.queued_update.is_none());
        let snap = processor.transport_meter.snapshot();
        assert_eq!(snap.last_cancelled_update_id, 7.0);
        assert_eq!(snap.last_applied_update_id, 0.0);
    }

    #[test]
    fn cancel_without_queued_update_is_a_no_op() {
        let (mut cmd_producer, mut processor) = create_test_processor();

        cmd_producer.push(GraphCommand::CancelQueuedUpdate).unwrap();
        processor.process_commands();

        assert!(processor.queued_update.is_none());
        assert_eq!(
            processor
                .transport_meter
                .snapshot()
                .last_cancelled_update_id,
            0.0
        );
    }

    #[test]
    fn update_after_cancel_keeps_its_trigger() {
        // With nothing left queued, a later update keeps its own trigger; only
        // an update that supersedes a queued one is promoted to Immediate.
        let (mut cmd_producer, mut processor) = create_test_processor();

        for cmd in [
            GraphCommand::QueuedPatchUpdate {
                update: Box::new(PatchUpdate::default()),
                trigger: QueuedTrigger::NextBar,
            },
            GraphCommand::CancelQueuedUpdate,
            GraphCommand::QueuedPatchUpdate {
                update: Box::new(PatchUpdate::default()),
                trigger: QueuedTrigger::NextBar,
            },
        ] {
            cmd_producer.push(cmd).unwrap();
        }
        processor.process_commands();

        let (_, trigger) = processor
            .queued_update
            .as_ref()
            .expect("the later update should be queued");
        assert!(matches!(trigger, QueuedTrigger::NextBar));
    }

    #[test]
    fn queued_update_defers_meter_and_tempo_to_apply() {
        // A queued (NextBar) update must not touch the transport meter or Link
        // tempo at queue time — both are carried on the update and applied later.
        let (mut cmd_producer, mut processor) = create_test_processor();

        let update = PatchUpdate {
            transport_meta: Some(TransportMeta {
                tempo: 90.0,
                numerator: 3,
                denominator: 4,
                tempo_set: true,
            }),
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(update),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();

        processor.process_commands();

        // Meter still shows the defaults — nothing written at queue time.
        let snap = processor.transport_meter.snapshot();
        assert_eq!(snap.bpm, 120.0, "meter tempo must not change until apply");
        assert_eq!(snap.time_sig_numerator, 4);
        assert_eq!(snap.time_sig_denominator, 4);

        // The tempo is held on the queued update for deferred apply (the only
        // observable proof the Link push is deferred — set_tempo_now no-ops here).
        let (queued, trigger) = processor
            .queued_update
            .as_ref()
            .expect("an update should remain queued");
        assert!(matches!(trigger, QueuedTrigger::NextBar));
        let meta = queued
            .transport_meta
            .as_ref()
            .expect("transport_meta carried on queued update");
        assert_eq!(meta.tempo, 90.0);
        assert!(meta.tempo_set);
    }

    #[test]
    fn apply_patch_update_writes_meter() {
        let (_cmd_producer, mut processor) = create_test_processor();
        let update = PatchUpdate {
            transport_meta: Some(TransportMeta {
                tempo: 90.0,
                numerator: 3,
                denominator: 4,
                tempo_set: false,
            }),
            ..Default::default()
        };
        processor.apply_patch_update(Box::new(update), 0);

        let snap = processor.transport_meter.snapshot();
        assert_eq!(snap.bpm, 90.0);
        assert_eq!(snap.time_sig_numerator, 3);
        assert_eq!(snap.time_sig_denominator, 4);
    }

    #[test]
    fn apply_patch_update_without_transport_meta_leaves_meter() {
        let (_cmd_producer, mut processor) = create_test_processor();
        // transport_meta defaults to None (patch with no ROOT_CLOCK).
        let update = PatchUpdate::default();
        processor.apply_patch_update(Box::new(update), 0);

        let snap = processor.transport_meter.snapshot();
        assert_eq!(snap.bpm, 120.0);
        assert_eq!(snap.time_sig_numerator, 4);
        assert_eq!(snap.time_sig_denominator, 4);
    }

    #[test]
    fn superseded_update_meter_not_written_and_latest_wins() {
        // Queue B(90, $setTempo) then C(80, $setTempo) before B fires. C supersedes
        // B and applies immediately; only C's tempo should win, and neither writes
        // the meter at queue time.
        let (mut cmd_producer, mut processor) = create_test_processor();

        let b = PatchUpdate {
            transport_meta: Some(TransportMeta {
                tempo: 90.0,
                numerator: 4,
                denominator: 4,
                tempo_set: true,
            }),
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(b),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();

        let c = PatchUpdate {
            transport_meta: Some(TransportMeta {
                tempo: 80.0,
                numerator: 4,
                denominator: 4,
                tempo_set: true,
            }),
            ..Default::default()
        };
        cmd_producer
            .push(GraphCommand::QueuedPatchUpdate {
                update: Box::new(c),
                trigger: QueuedTrigger::NextBar,
            })
            .unwrap();

        processor.process_commands();

        assert_eq!(
            processor.transport_meter.snapshot().bpm,
            120.0,
            "neither queued update writes the meter at queue time"
        );
        let (queued, trigger) = processor
            .queued_update
            .as_ref()
            .expect("an update should remain queued");
        assert!(matches!(trigger, QueuedTrigger::Immediate));
        assert_eq!(
            queued.transport_meta.as_ref().expect("meta carried").tempo,
            80.0,
            "the superseding update's tempo wins; the discarded one is not merged"
        );
    }

    #[test]
    fn test_single_module_update_re_registers_message_listeners() {
        let (mut cmd_producer, mut processor) = create_test_processor();

        let old_hits = Arc::new(AtomicUsize::new(0));
        let new_hits = Arc::new(AtomicUsize::new(0));
        processor.patch.sampleables.insert(
            "m1".into(),
            CountingMessageModule::boxed("old", Arc::clone(&old_hits)),
        );
        processor.patch.rebuild_message_listeners();

        cmd_producer
            .push(GraphCommand::SingleModuleUpdate {
                module_id: "m1".into(),
                module: CountingMessageModule::boxed("new", Arc::clone(&new_hits)),
                update_id: 0,
            })
            .unwrap();
        processor.process_commands();
        processor
            .patch
            .dispatch_message(&Message::MidiNoteOn(MidiNoteOn {
                device: None,
                channel: 0,
                note: 60,
                velocity: 100,
            }))
            .unwrap();

        assert_eq!(old_hits.load(Ordering::SeqCst), 0);
        assert_eq!(new_hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn test_single_module_update_refreshes_patch_update_caches() {
        let (mut cmd_producer, mut processor) = create_test_processor();

        processor
            .patch
            .sampleables
            .insert("src".into(), ConstantOutputModule::boxed("src", 3.5));
        processor.patch.sampleables.insert(
            "dep".into(),
            PatchUpdateSensitiveModule::boxed("dep", Signal::cable("src", "out", 0)),
        );

        processor.patch.connect_all();

        let initial = processor
            .patch
            .sampleables
            .get("dep")
            .unwrap()
            .get_value_at("out", 0, 0);
        assert_eq!(initial, 3.5);

        cmd_producer
            .push(GraphCommand::SingleModuleUpdate {
                module_id: "src".into(),
                module: ConstantOutputModule::boxed("src", 7.25),
                update_id: 0,
            })
            .unwrap();

        processor.process_commands();

        let updated = processor
            .patch
            .sampleables
            .get("dep")
            .unwrap()
            .get_value_at("out", 0, 0);
        assert_eq!(updated, 7.25);
    }

    #[test]
    fn a_module_settled_for_another_patch_is_dropped() {
        let (mut cmd_producer, mut processor) = create_test_processor();
        processor
            .patch
            .sampleables
            .insert("src".into(), ConstantOutputModule::boxed("src", 3.5));
        processor.patch.connect_all();

        // Settled for update 7, which never played.
        cmd_producer
            .push(GraphCommand::SingleModuleUpdate {
                module_id: "src".into(),
                module: ConstantOutputModule::boxed("src", 7.25),
                update_id: 7,
            })
            .unwrap();
        processor.process_commands();

        let src = processor.patch.sampleables.get("src").unwrap();
        assert_eq!(src.get_value_at("out", 0, 0), 3.5);
    }

    #[test]
    fn a_module_settled_for_the_queued_patch_replaces_its_predecessor_there() {
        let (mut cmd_producer, mut processor) = create_test_processor();
        processor
            .patch
            .sampleables
            .insert("src".into(), ConstantOutputModule::boxed("src", 3.5));
        processor.patch.connect_all();
        let mut queued = update_with(vec![("src", ConstantOutputModule::boxed("src", 1.0))]);
        queued.update_id = 9;
        processor.queued_update = Some((Box::new(queued), QueuedTrigger::NextBar));

        cmd_producer
            .push(GraphCommand::SingleModuleUpdate {
                module_id: "src".into(),
                module: ConstantOutputModule::boxed("src", 7.25),
                update_id: 9,
            })
            .unwrap();
        processor.process_commands();

        let (queued, _) = processor.queued_update.as_ref().unwrap();
        let src = queued.new_patch.sampleables.get("src").unwrap();
        assert_eq!(src.get_value_at("out", 0, 0), 7.25);
        let live = processor.patch.sampleables.get("src").unwrap();
        assert_eq!(live.get_value_at("out", 0, 0), 3.5);
    }

    #[test]
    fn process_order_drives_disconnected_module() {
        // A module with no cables, feeding neither the output nor any scope, must
        // still be force-processed each block.
        let (_cmd_producer, mut processor) = create_test_processor();
        let processed = Arc::new(AtomicUsize::new(0));

        let mut update = update_with(vec![(
            "iso",
            CountingProcessModule::boxed("iso", Arc::clone(&processed)),
        )]);
        update.process_order_ids = vec!["iso".into()];

        processor.apply_patch_update(Box::new(update), 0);

        // apply_patch_update resolved the id order into a live pointer list.
        assert_eq!(processor.process_order.len(), 1);

        processor.process_all_modules_to(1);
        assert_eq!(processed.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn process_order_skips_ids_absent_from_patch() {
        // A dangling id in the order (e.g. a cable target that isn't a module) is
        // skipped rather than resolved to a bogus pointer.
        let (_cmd_producer, mut processor) = create_test_processor();
        let processed = Arc::new(AtomicUsize::new(0));

        let mut update = update_with(vec![(
            "real",
            CountingProcessModule::boxed("real", Arc::clone(&processed)),
        )]);
        update.process_order_ids = vec!["real".into(), "ghost".into()];

        processor.apply_patch_update(Box::new(update), 0);

        // Only the real module yields a pointer; "ghost" is silently dropped.
        assert_eq!(processor.process_order.len(), 1);
        processor.process_all_modules_to(1);
        assert_eq!(processed.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn process_order_repointed_after_single_module_update() {
        // SingleModuleUpdate moves the box, so the cached pointer must be rebuilt
        // to target the replacement, never the freed original.
        let (mut cmd_producer, mut processor) = create_test_processor();
        let old_processed = Arc::new(AtomicUsize::new(0));
        let new_processed = Arc::new(AtomicUsize::new(0));

        let mut update = update_with(vec![(
            "m",
            CountingProcessModule::boxed("m", Arc::clone(&old_processed)),
        )]);
        update.process_order_ids = vec!["m".into()];
        processor.apply_patch_update(Box::new(update), 0);

        cmd_producer
            .push(GraphCommand::SingleModuleUpdate {
                module_id: "m".into(),
                module: CountingProcessModule::boxed("m", Arc::clone(&new_processed)),
                update_id: 0,
            })
            .unwrap();
        processor.process_commands();

        processor.process_all_modules_to(1);
        assert_eq!(old_processed.load(Ordering::SeqCst), 0);
        assert_eq!(new_processed.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn process_order_cleared_on_clear_patch() {
        let (mut cmd_producer, mut processor) = create_test_processor();

        let mut update = update_with(vec![(
            "m",
            CountingProcessModule::boxed("m", Arc::new(AtomicUsize::new(0))),
        )]);
        update.process_order_ids = vec!["m".into()];
        processor.apply_patch_update(Box::new(update), 0);
        assert_eq!(processor.process_order.len(), 1);

        cmd_producer
            .push(GraphCommand::ClearPatch {
                fresh_patch: Patch::new(),
            })
            .unwrap();
        processor.process_commands();

        assert!(processor.process_order.is_empty());
        assert!(processor.process_order_ids.is_empty());
    }

    #[test]
    fn remap_routes_messages_to_the_new_id() {
        // After a whole-patch swap with a rename old-id→new-id, the module that
        // now occupies new-id (built into the new patch with its listeners
        // registered) receives dispatched messages; old-id is gone.
        let (_cmd_producer, mut processor) = create_test_processor();

        let old_hits = Arc::new(AtomicUsize::new(0));
        processor.patch.sampleables.insert(
            "old-id".into(),
            CountingMessageModule::boxed("old-id", Arc::clone(&old_hits)),
        );
        processor.patch.rebuild_message_listeners();

        let new_hits = Arc::new(AtomicUsize::new(0));
        let mut update = update_with(vec![(
            "new-id",
            CountingMessageModule::boxed("new-id", Arc::clone(&new_hits)),
        )]);
        update.set_remaps(&[ModuleIdRemap {
            from: "old-id".into(),
            to: "new-id".into(),
        }]);

        processor.apply_patch_update(Box::new(update), 0);

        let message = Message::MidiNoteOn(MidiNoteOn {
            device: None,
            channel: 0,
            note: 60,
            velocity: 100,
        });
        processor.patch.dispatch_message(&message).unwrap();

        assert_eq!(
            new_hits.load(Ordering::SeqCst),
            1,
            "the module at the new id receives the message"
        );
        assert_eq!(old_hits.load(Ordering::SeqCst), 0, "old id is gone");
        assert!(!processor.patch.sampleables.contains_key("old-id"));
        assert!(processor.patch.sampleables.contains_key("new-id"));
    }

    // ============================================================================
    // Scope buffer tests
    // ============================================================================

    pub(super) fn test_scope(
        ms_per_frame: u32,
        trigger: Option<(i32, ScopeMode)>,
        sample_rate: f32,
    ) -> ScopeBuffer {
        ScopeBuffer::new_with_options(ms_per_frame, trigger, None, OutputType::Cv, sample_rate)
    }

    #[test]
    fn triggered_scope_capture_never_spans_a_sample_gap() {
        // 523 Hz at 48 kHz moves at most ~0.35 V per sample at 5 V amplitude.
        let sample_rate = 48_000.0;
        let freq = 523.25;
        let max_step = 0.5;
        let mut scope = test_scope(21, Some((0, ScopeMode::Trig)), sample_rate);
        let mut checked = 0;
        let mut last_capture = None;
        let mut n: u64 = 0;
        for round in 0..200 {
            for _ in 0..256 {
                let t = n as f32 / sample_rate;
                scope.push(5.0 * (std::f32::consts::TAU * freq * t).sin());
                n += 1;
            }
            // Every seventh block is dropped, as when the reader holds the lock.
            if round % 7 == 3 {
                n += 256;
                scope.resync();
            }
            if scope.completed_capture != last_capture {
                last_capture = scope.completed_capture;
                if last_capture.is_some() {
                    let buf: Vec<f32> = scope.get_buffer().to_vec();
                    assert!(
                        buf[0] >= 0.0 && buf[1] > buf[0],
                        "capture starts on a rising crossing"
                    );
                    for w in buf.windows(2) {
                        assert!((w[1] - w[0]).abs() < max_step, "capture is continuous");
                    }
                    checked += 1;
                }
            }
        }
        assert!(checked > 10, "captures completed between gaps: {checked}");
    }

    fn sine_at(n: u64, freq: f32) -> f32 {
        5.0 * (std::f32::consts::TAU * freq * n as f32 / 48_000.0).sin()
    }

    #[test]
    fn a_stashed_block_leaves_the_capture_as_if_never_missed() {
        let key = scope_key("osc");
        let mut reference = test_scope(500, Some((0, ScopeMode::Trig)), 48_000.0);
        let mut scopes = HashMap::new();
        scopes.insert(
            key.clone(),
            test_scope(500, Some((0, ScopeMode::Trig)), 48_000.0),
        );
        let mut stash = ScopeStash::new(vec![key.clone()], 128);
        let mut n: u64 = 0;
        for block in 0..2_000 {
            let start = n;
            for i in 0..128 {
                reference.push(sine_at(start + i, 261.6));
            }
            // Every fifth block loses the lock; the next one settles it.
            if block % 5 == 2 {
                stash.stash(128, |_, dst| {
                    for (i, d) in dst.iter_mut().enumerate() {
                        *d = sine_at(start + i as u64, 261.6);
                    }
                    true
                });
            } else {
                stash.settle(&mut scopes, &[]);
                let buffer = scopes.get_mut(&key).unwrap();
                for i in 0..128 {
                    buffer.push(sine_at(start + i, 261.6));
                }
            }
            n += 128;
        }
        stash.settle(&mut scopes, &[]);
        let buffer = &scopes[&key];
        assert_eq!(buffer.total_written, reference.total_written);
        assert_eq!(buffer.completed_capture, reference.completed_capture);
        assert_eq!(buffer.pending_trigger, reference.pending_trigger);
        assert_eq!(
            buffer.get_buffer().to_vec(),
            reference.get_buffer().to_vec()
        );
    }

    #[test]
    fn two_missed_blocks_in_a_row_resync_the_capture() {
        let key = scope_key("osc");
        let mut scopes = HashMap::new();
        scopes.insert(
            key.clone(),
            test_scope(500, Some((0, ScopeMode::Trig)), 48_000.0),
        );
        for n in 0..1_000 {
            scopes.get_mut(&key).unwrap().push(sine_at(n, 261.6));
        }
        assert!(scopes[&key].is_recording());
        let mut stash = ScopeStash::new(vec![key.clone()], 128);
        stash.stash(128, |_, dst| {
            dst.fill(0.0);
            true
        });
        stash.stash(128, |_, dst| {
            dst.fill(0.0);
            true
        });
        stash.settle(&mut scopes, &[]);
        assert!(
            !scopes[&key].is_recording(),
            "the capture spanning the gap is abandoned"
        );
    }

    #[test]
    fn resync_rearms_on_the_first_real_crossing() {
        let mut scope = test_scope(500, Some((0, ScopeMode::Trig)), 48_000.0);
        scope.resync();
        // The first sample after the gap is below the threshold: it only seeds.
        scope.push(-1.0);
        assert!(!scope.is_recording());
        scope.push(1.0);
        assert!(
            scope.is_recording(),
            "the first rising crossing after a gap triggers"
        );
    }

    #[test]
    fn a_new_buffer_waits_for_a_crossing() {
        let mut scope = test_scope(500, Some((0, ScopeMode::Trig)), 48_000.0);
        scope.push(3.0);
        assert!(
            !scope.is_recording(),
            "a signal already high is not a crossing"
        );
        scope.push(-1.0);
        scope.push(1.0);
        assert!(scope.is_recording());
    }

    #[test]
    fn trigger_offset_locates_the_crossing_between_samples() {
        // 4186 Hz is not a whole number of samples per cycle at 48 kHz, so each
        // capture's first sample lands at a different phase after the crossing.
        let sample_rate = 48_000.0;
        let freq = 4186.0;
        let mut scope = test_scope(21, Some((0, ScopeMode::Trig)), sample_rate);
        let mut last_capture = scope.completed_capture;
        let mut offsets = Vec::new();
        for n in 0..200_000u32 {
            let t = n as f64 / sample_rate as f64;
            scope.push((5.0 * (std::f64::consts::TAU * freq * t).sin()) as f32);
            if scope.completed_capture != last_capture {
                last_capture = scope.completed_capture;
                if let Some(cap) = last_capture {
                    let offset = cap.offset;
                    let first = scope.get_buffer()[0];
                    // Sample 0 sits `offset` samples after a rising zero crossing.
                    let phase = std::f32::consts::TAU * freq as f32 * offset / sample_rate;
                    let expected = 5.0 * phase.sin();
                    assert!(
                        (first - expected).abs() < 0.1,
                        "first sample {first} vs {expected} at offset {offset}",
                    );
                    offsets.push(offset);
                }
            }
        }
        assert!(offsets.len() > 20);
        let spread = offsets.iter().cloned().fold(0.0f32, f32::max)
            - offsets.iter().cloned().fold(1.0f32, f32::min);
        assert!(spread > 0.5, "captures start at varied sub-sample phases");
    }

    // ============================================================================
    // Scope collection swap tests
    // ============================================================================

    pub(super) fn scope_key(module_id: &str) -> ScopeBufferKey {
        ScopeBufferKey {
            module_id: module_id.into(),
            port_name: "output".into(),
            lane: 0,
            side: None,
            ms_per_frame: 100,
            trigger_threshold: None,
            timebase_division: None,
            trigger_source: None,
            headless: None,
        }
    }

    #[test]
    fn scope_group_chords_match_pianoroll_naming() {
        let make_entry = |lane: u32, detected_hz: Option<f64>| {
            let mut key = scope_key("osc");
            key.lane = lane;
            let stats = ScopeStats {
                min: -5.0,
                max: 5.0,
                peak_to_peak: 10.0,
                written_samples: 960.0,
                trigger_offset: 0.0,
                ms_per_frame: 20.0,
                display_samples: 960,
                valid_start: 0,
                valid_end: 960,
                active_mode: modular_core::types::ScopeActiveMode::Trig,
                trigger_level: Some(0.0),
                detected_hz,
                chord_name: None,
                bounds: None,
                output_type: OutputType::Cv,
                timebase_label: None,
                envelope_min: None,
                envelope_max: None,
            };
            (key, Float32Array::new(Vec::new()), stats)
        };

        // c3:M7 (C3, E3, G3, B3)
        let mut entries = vec![
            make_entry(0, Some(130.81)),
            make_entry(1, Some(164.81)),
            make_entry(2, Some(196.00)),
            make_entry(3, Some(246.94)),
        ];
        let groups = vec![entries.iter().map(|(k, _, _)| k.clone()).collect()];
        populate_scope_group_chords(&mut entries, &groups);
        for (_, _, stats) in &entries {
            assert_eq!(stats.chord_name.as_deref(), Some("c3:M7"));
        }

        // Unison (all same note) leaves chord_name as None
        let mut unison = vec![make_entry(0, Some(261.63)), make_entry(1, Some(261.63))];
        let unison_groups = vec![unison.iter().map(|(k, _, _)| k.clone()).collect()];
        populate_scope_group_chords(&mut unison, &unison_groups);
        for (_, _, stats) in &unison {
            assert_eq!(stats.chord_name, None);
        }

        // Non-chord stack lists notes in mini-notation
        let mut stack = vec![
            make_entry(0, Some(130.81)),
            make_entry(1, Some(146.83)),
            make_entry(2, Some(185.00)),
        ];
        let stack_groups = vec![stack.iter().map(|(k, _, _)| k.clone()).collect()];
        populate_scope_group_chords(&mut stack, &stack_groups);
        assert_eq!(stack[0].2.chord_name.as_deref(), Some("c3,d3,f#3"));
    }

    #[test]
    fn scope_swap_membership_is_exactly_the_last_applied_updates_set() {
        // Two updates built back-to-back before either applies: each carries
        // its complete desired membership, so after both apply the collection
        // holds exactly the later update's set — no orphan from the first, no
        // dependence on the collection state at build time.
        let (_cmd_producer, mut processor) = create_test_processor();
        let key1 = scope_key("m1");
        let key2 = scope_key("m2");

        let mut u1 = PatchUpdate::default();
        u1.scope_next
            .buffers
            .insert(key1.clone(), test_scope(100, None, 44_100.0));
        let mut u2 = PatchUpdate::default();
        u2.scope_next
            .buffers
            .insert(key2.clone(), test_scope(100, None, 44_100.0));

        processor.apply_patch_update(Box::new(u1), 0);
        processor.apply_patch_update(Box::new(u2), 0);

        let collection = &processor.scopes.lock().buffers;
        assert!(collection.contains_key(&key2));
        assert!(
            !collection.contains_key(&key1),
            "a key absent from the applied update's membership must not linger"
        );
        assert_eq!(collection.len(), 1);
    }

    #[test]
    fn scope_swap_carries_live_buffer_state_for_kept_keys() {
        // A key present in both the live collection and the incoming
        // membership keeps its buffer contents across the swap, so an
        // unchanged scope's display never blanks on a patch edit.
        let (_cmd_producer, mut processor) = create_test_processor();
        let kept = scope_key("kept");
        let added = scope_key("added");

        let mut u1 = PatchUpdate::default();
        u1.scope_next
            .buffers
            .insert(kept.clone(), test_scope(100, None, 44_100.0));
        processor.apply_patch_update(Box::new(u1), 0);
        processor
            .scopes
            .lock()
            .buffers
            .get_mut(&kept)
            .unwrap()
            .push(0.75);

        let mut u2 = PatchUpdate::default();
        u2.scope_next
            .buffers
            .insert(kept.clone(), test_scope(100, None, 44_100.0));
        u2.scope_next
            .buffers
            .insert(added.clone(), test_scope(100, None, 44_100.0));
        processor.apply_patch_update(Box::new(u2), 0);

        let scopes = processor.scopes.lock();
        let (buf, stats) = scopes.buffers.get(&kept).unwrap().snapshot();
        assert_eq!(stats.written_samples, 1.0);
        assert_eq!(
            buf[buf.len() - 1],
            0.75,
            "a kept scope's buffer state survives the swap"
        );
        assert!(scopes.buffers.contains_key(&added));
    }

    #[test]
    fn scope_swap_transfers_full_rate_history_and_held_single_on_timebase_change() {
        let (_cmd_producer, mut processor) = create_test_processor();
        let mut wide = scope_key("osc");
        wide.ms_per_frame = 500;
        wide.trigger_threshold = Some((0, ScopeMode::Single));

        let mut u1 = PatchUpdate::default();
        u1.scope_next.buffers.insert(
            wide.clone(),
            ScopeBuffer::new_with_options(
                500,
                Some((0, ScopeMode::Single)),
                None,
                modular_core::types::OutputType::Cv,
                48_000.0,
            ),
        );
        processor.apply_patch_update(Box::new(u1), 0);
        {
            let mut scopes = processor.scopes.lock();
            let buf = scopes.buffers.get_mut(&wide).unwrap();
            for n in 0..30_000usize {
                let t = n as f32 / 48_000.0;
                buf.push(4.0 * (std::f32::consts::TAU * 261.63 * t).sin());
            }
            assert_eq!(
                buf.compute_stats().active_mode,
                modular_core::types::ScopeActiveMode::Single
            );
        }

        // Now swap to a zoomed 10 ms key on the same tap & trigger mode.
        let mut zoomed = wide.clone();
        zoomed.ms_per_frame = 10;
        let mut u2 = PatchUpdate::default();
        u2.scope_next.buffers.insert(
            zoomed.clone(),
            ScopeBuffer::new_with_options(
                10,
                Some((0, ScopeMode::Single)),
                None,
                modular_core::types::OutputType::Cv,
                48_000.0,
            ),
        );
        processor.apply_patch_update(Box::new(u2), 0);

        let scopes = processor.scopes.lock();
        let stats = scopes.buffers.get(&zoomed).unwrap().compute_stats();
        assert_eq!(
            stats.active_mode,
            modular_core::types::ScopeActiveMode::Single
        );
        assert!((stats.ms_per_frame - 10.0).abs() < 0.1);
        assert!(stats.envelope_max.is_none());
        assert!((stats.max - 4.0).abs() < 0.1);
    }

    #[test]
    fn drain_taps_matches_per_sample_reads() {
        // Scopes and a meter fed per drained range, through a Block-mode port
        // view and a Sample-mode module read, equal the same taps fed one
        // `get_value_at` at a time, including a range drained while the
        // renderer holds the scope lock.
        const BLOCK: usize = 64;
        const SR: f32 = 44_100.0;
        let (_cmd_producer, mut processor) = create_test_processor_with_block_size(BLOCK);
        let mut update = PatchUpdate::default();
        modular_core::insert_modules(
            &mut update.new_patch,
            [
                test_module(
                    "blk",
                    "$sine",
                    serde_json::json!({ "freq": [0.0, 1.0] }),
                    modular_core::types::ProcessingMode::Block,
                ),
                test_module(
                    "smp",
                    "$saw",
                    serde_json::json!({ "freq": -2.0 }),
                    modular_core::types::ProcessingMode::Sample,
                ),
            ],
            SR,
            BLOCK,
        )
        .unwrap();
        update.process_order_ids = vec!["blk".into(), "smp".into()];
        processor.apply_patch_update(Box::new(update), 0);

        let key = |id: &str, lane: u32, trigger| ScopeBufferKey {
            module_id: id.into(),
            port_name: "output".into(),
            lane,
            side: None,
            ms_per_frame: 10,
            trigger_threshold: trigger,
            timebase_division: None,
            trigger_source: None,
            headless: None,
        };
        let keys = [
            key("blk", 1, None),
            key("smp", 0, None),
            key("blk", 0, Some((0, ScopeMode::Trig))),
        ];
        let new_scopes = || -> HashMap<ScopeBufferKey, ScopeBuffer> {
            keys.iter()
                .map(|k| {
                    (
                        k.clone(),
                        test_scope(k.ms_per_frame, k.trigger_threshold, SR),
                    )
                })
                .collect()
        };
        processor.scopes.lock().buffers = new_scopes();
        processor.scope_stash = ScopeStash::new(keys.to_vec(), BLOCK);
        let spec = modular_core::types::VuMeterSpec {
            key: "meter".into(),
            module_id: "blk".into(),
            port_name: "output".into(),
            channels: 2,
            mute_module_id: None,
            control_sources: Some(vec![modular_core::types::ScopeLane {
                module_id: "smp".into(),
                port_name: "output".into(),
                lane: 0,
                side: None,
            }]),
        };
        *processor.vu_collection.lock() = vec![VuMeterState::new(&spec, SR)];

        let mut ref_scopes = new_scopes();
        let mut ref_meter = VuMeterState::new(&spec, SR);
        for block in 0..40 {
            for module in processor.patch.sampleables.values() {
                module.start_block();
            }
            processor.process_all_modules_to(BLOCK);
            for range in [0..10, 10..BLOCK] {
                let sampleables = &processor.patch.sampleables;
                let read =
                    |id: &str, ch: usize, i: usize| sampleables[id].get_value_at("output", ch, i);
                for i in range.clone() {
                    for (k, buffer) in ref_scopes.iter_mut() {
                        buffer.push(read(&k.module_id, k.lane as usize, i));
                    }
                    for ch in 0..2 {
                        ref_meter
                            .levels
                            .accumulate_block(ch, i..i + 1, |i| read("blk", ch, i));
                    }
                }
                ref_meter.control_values[0] = read("smp", 0, range.end - 1);
                if block == 7 && range.start == 10 {
                    let held = Arc::clone(&processor.scopes);
                    let _guard = held.lock();
                    processor.drain_taps(range);
                } else {
                    processor.drain_taps(range);
                }
            }
        }

        let scopes = processor.scopes.lock();
        for (k, expected) in &ref_scopes {
            let got = &scopes.buffers[k];
            assert_eq!(
                got.get_buffer().to_vec(),
                expected.get_buffer().to_vec(),
                "{k:?} buffer"
            );
            assert_eq!(got.total_written, expected.total_written, "{k:?} cursor");
        }
        let got = processor.vu_collection.lock()[0].take_frame();
        let expected = ref_meter.take_frame();
        assert_eq!(got.rms, expected.rms);
        assert_eq!(got.peak, expected.peak);
        assert_eq!(got.controls, expected.controls);
    }

    // ============================================================================
    // Module-state metadata cache tests
    // ============================================================================

    #[derive(Clone)]
    struct TestLiveState;

    impl ModuleLiveState for TestLiveState {
        fn reset(&mut self) {}
        fn clone_box(&self) -> Box<dyn ModuleLiveState> {
            Box::new(self.clone())
        }
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
        fn as_any_mut(&mut self) -> &mut dyn std::any::Any {
            self
        }
    }

    struct TestStateMeta(&'static str);

    impl ModuleStateMeta for TestStateMeta {
        fn build_json(&self, _live: &dyn ModuleLiveState) -> serde_json::Value {
            serde_json::Value::String(self.0.into())
        }
    }

    fn pending_entry(id: u64, module: &str, tag: &'static str) -> (u64, ModuleStateMetas) {
        let mut metas: ModuleStateMetas = HashMap::new();
        metas.insert(module.into(), Box::new(TestStateMeta(tag)));
        (id, metas)
    }

    #[test]
    fn pending_meta_survives_supersession_until_its_update_applies() {
        // Update 1 is registered, then update 2 before 1 applies. Update 1's
        // quantized trigger can still fire before update 2's command is
        // popped, so its metadata must promote at watermark 1 — with update
        // 2's entry (and its pre-added slot) intact for the later swap.
        let mut cache = ModuleStateMetaCache::default();
        let mut states: ModuleStateMap = HashMap::new();
        states.insert("a".into(), Box::new(TestLiveState));
        cache.pending.push(pending_entry(1, "a", "one"));
        states.insert("b".into(), Box::new(TestLiveState));
        cache.pending.push(pending_entry(2, "b", "two"));

        cache.promote_if_applied(&mut states, 1);
        assert!(cache.live.contains_key("a"));
        assert!(!cache.live.contains_key("b"));
        assert_eq!(cache.pending.len(), 1);
        assert!(
            states.contains_key("b"),
            "a still-pending update's pre-added slot survives the prune"
        );

        cache.promote_if_applied(&mut states, 2);
        assert!(cache.live.contains_key("b"));
        assert!(!cache.live.contains_key("a"));
        assert!(!states.contains_key("a"));
        assert!(cache.pending.is_empty());
    }

    #[test]
    fn promotion_picks_newest_applied_pending_entry() {
        // A watermark covering several pendings promotes only the newest one;
        // the older entries were superseded before ever pairing with state.
        let mut cache = ModuleStateMetaCache::default();
        let mut states: ModuleStateMap = HashMap::new();
        states.insert("a".into(), Box::new(TestLiveState));
        states.insert("b".into(), Box::new(TestLiveState));
        cache.pending.push(pending_entry(1, "a", "one"));
        cache.pending.push(pending_entry(2, "b", "two"));

        cache.promote_if_applied(&mut states, 2);
        assert!(cache.live.contains_key("b"));
        assert!(!cache.live.contains_key("a"));
        assert!(!states.contains_key("a"));
        assert!(cache.pending.is_empty());
    }

    pub(super) fn create_test_audio_state() -> AudioState {
        let (
            cmd_producer,
            _cmd_consumer,
            _err_producer,
            err_consumer,
            _garbage_producer,
            garbage_consumer,
        ) = create_audio_channels();
        AudioState::new_with_channels(
            cmd_producer,
            err_consumer,
            garbage_consumer,
            44_100.0,
            2,
            Arc::new(MidiInputManager::new()),
            1,
        )
    }

    /// A two-lane triggered scope group (`osc` and `osc2`) with no master.
    fn two_lane_scope_group(state: &AudioState) -> [ScopeBufferKey; 2] {
        let keys = [scope_key("osc"), scope_key("osc2")];
        let mut scopes = state.scopes.lock();
        for key in &keys {
            let mut buffer = ScopeBuffer::new_with_options(
                100,
                Some((0, ScopeMode::Trig)),
                None,
                OutputType::Cv,
                44_100.0,
            );
            for n in 0..20_000 {
                buffer.push(3.0 * (n as f32 * 0.03).sin());
            }
            scopes.buffers.insert(key.clone(), buffer);
        }
        scopes.groups.push(ScopeGroup {
            keys: keys.to_vec(),
            master_idx: None,
        });
        keys
    }

    #[test]
    fn a_control_naming_one_lane_acts_on_its_whole_scope() {
        let state = create_test_audio_state();
        let [a, b] = two_lane_scope_group(&state);

        state.update_scope(
            std::slice::from_ref(&b),
            &ScopeControlUpdate {
                trigger_source: Some(a.clone()),
                ..Default::default()
            },
        );
        {
            let scopes = state.scopes.lock();
            assert_eq!(scopes.groups[0].master_key(), Some(&a));
            let master = scopes.buffers[&a]
                .completed_capture
                .expect("the master holds a capture");
            let follower = scopes.buffers[&b]
                .completed_capture
                .expect("the follower is aligned");
            assert_eq!(follower.start_seq, master.start_seq);
        }

        state.update_scope(
            std::slice::from_ref(&a),
            &ScopeControlUpdate {
                trigger_mode: Some("roll".into()),
                ..Default::default()
            },
        );
        let scopes = state.scopes.lock();
        assert!(
            scopes
                .buffers
                .values()
                .all(|s| s.completed_capture.is_none())
        );
    }

    #[test]
    fn a_follower_chosen_as_trigger_source_locks_on_its_own_crossing() {
        let state = create_test_audio_state();
        let [a, b] = [scope_key("osc"), scope_key("osc2")];
        {
            let mut scopes = state.scopes.lock();
            for (key, phase) in [(&a, 0.0), (&b, std::f32::consts::FRAC_PI_2)] {
                let mut buffer = ScopeBuffer::new_with_options(
                    100,
                    Some((0, ScopeMode::Trig)),
                    None,
                    OutputType::Cv,
                    44_100.0,
                );
                for n in 0..20_000 {
                    buffer.push(3.0 * (n as f32 * 0.03 + phase).sin());
                }
                scopes.buffers.insert(key.clone(), buffer);
            }
            scopes.groups.push(ScopeGroup {
                keys: vec![a.clone(), b.clone()],
                master_idx: None,
            });
        }
        let lead = |source: &ScopeBufferKey| {
            state.update_scope(
                std::slice::from_ref(source),
                &ScopeControlUpdate {
                    trigger_source: Some(source.clone()),
                    ..Default::default()
                },
            );
        };

        lead(&a);
        lead(&b);
        let scopes = state.scopes.lock();
        let master = &scopes.buffers[&b];
        let start = master
            .completed_capture
            .expect("the new master holds a capture")
            .start_seq;
        let at = |s: u64| master.ring[s as usize & (crate::scope_buffer::SCOPE_RING_CAPACITY - 1)];
        assert!(
            at(start - 1) <= 0.0 && at(start) > 0.0,
            "the capture starts on the new master's own rising crossing"
        );
        assert_eq!(
            scopes.buffers[&a].completed_capture.map(|c| c.start_seq),
            Some(start),
            "the former master follows the new one"
        );
    }

    #[test]
    fn module_updates_wait_for_room_and_keep_the_latest_per_module() {
        use crate::commands::COMMAND_QUEUE_RESERVE;

        let (cmd_producer, mut cmd_consumer, _err_producer, err_consumer, _garbage, garbage) =
            create_audio_channels();
        let state = AudioState::new_with_channels(
            cmd_producer,
            err_consumer,
            garbage,
            44_100.0,
            2,
            Arc::new(MidiInputManager::new()),
            1,
        );
        let signal = |value: f64| serde_json::json!({ "min": 0, "max": 5, "value": value });
        let module = |id: &str| modular_core::types::ModuleSpec {
            id: id.into(),
            module_type: "$signal".into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params: signal(0.0),
        };
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: vec![module("a"), module("b")],
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
        while cmd_consumer.pop().is_ok() {}

        // Nothing drains the queue, as while the output device is gone.
        for i in 0..COMMAND_QUEUE_CAPACITY {
            for id in ["a", "b"] {
                for edited in state
                    .rebuild_module(
                        id,
                        "$signal",
                        &crate::param_edits::tests::sets(signal(i as f64)),
                        44_100.0,
                    )
                    .unwrap()
                {
                    state.send_module_update(edited.id, edited.module, edited.update_id);
                }
            }
        }
        state.send_command(GraphCommand::Stop).unwrap();
        let mut queued = Vec::new();
        while let Ok(command) = cmd_consumer.pop() {
            queued.push(command);
        }
        assert_eq!(
            queued.len(),
            COMMAND_QUEUE_CAPACITY - COMMAND_QUEUE_RESERVE + 1
        );
        assert!(matches!(queued.last(), Some(GraphCommand::Stop)));

        state.flush_commands();
        let mut waited = Vec::new();
        while let Ok(GraphCommand::SingleModuleUpdate { module_id, .. }) = cmd_consumer.pop() {
            waited.push(module_id);
        }
        waited.sort();
        assert_eq!(waited, ["a", "b"]);
    }

    #[test]
    fn params_that_fail_to_deserialize_name_their_module() {
        let state = create_test_audio_state();
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: vec![modular_core::types::ModuleSpec {
                    id: "$noise-2".into(),
                    module_type: "$noise".into(),
                    id_is_explicit: None,
                    skip_state_transfer: None,
                    params: serde_json::json!({ "unknown_param": 1.0 }),
                }],
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        let [error] = errors.as_slice() else {
            panic!("expected one error");
        };
        let details = error.errors.as_deref().unwrap_or_default();
        assert_eq!(details.len(), 1);
        assert_eq!(details[0].module_id.as_deref(), Some("$noise-2"));
        assert_eq!(details[0].location.as_deref(), Some("$noise(...)"));
        assert!(details[0].message.contains("unknown parameter"));
    }

    pub(super) fn cable_to(module: &str, port: &str) -> serde_json::Value {
        serde_json::json!({ "type": "cable", "module": module, "port": port, "lane": 0 })
    }

    pub(super) fn module_spec(
        id: &str,
        module_type: &str,
        params: serde_json::Value,
    ) -> modular_core::types::ModuleSpec {
        modular_core::types::ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        }
    }

    fn tap(module: &str, port: &str) -> modular_core::types::ScopeLane {
        modular_core::types::ScopeLane {
            module_id: module.into(),
            port_name: port.into(),
            lane: 0,
            side: None,
        }
    }

    /// A `$signal` at `id` holding `value`.
    pub(super) fn signal_spec(id: &str, value: f64) -> modular_core::types::ModuleSpec {
        module_spec(
            id,
            "$signal",
            serde_json::json!({ "min": 0, "max": 5, "value": value }),
        )
    }

    /// Submit `modules` with id renames `remaps` as update `update_id` with
    /// `trigger`, asserting it applies without errors.
    pub(super) fn submit_graph(
        state: &AudioState,
        modules: Vec<modular_core::types::ModuleSpec>,
        remaps: Vec<ModuleIdRemap>,
        update_id: u64,
        trigger: QueuedTrigger,
    ) {
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules,
                module_id_remaps: Some(remaps),
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger,
            update_id,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        let messages: Vec<_> = errors.iter().map(|error| &error.message).collect();
        assert!(messages.is_empty(), "{messages:?}");
    }

    /// `src` into a `$multimode` `filter`, plus `extra`, submitted as update
    /// `update_id` with `trigger`, its taps a scope on `filter.hp` and a VU
    /// meter on `filter.bp` whose control follows `filter.morph`.
    pub(super) fn submit_filter_patch(
        state: &AudioState,
        extra: Vec<modular_core::types::ModuleSpec>,
        update_id: u64,
        trigger: QueuedTrigger,
    ) {
        let filter = serde_json::json!({ "input": cable_to("src", "output"), "cutoff": 1.0 });
        let mut modules = vec![
            module_spec("src", "$saw", serde_json::json!({ "freq": 0.0 })),
            module_spec("filter", "$multimode", filter),
        ];
        modules.extend(extra);
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules,
                module_id_remaps: None,
                scopes: vec![modular_core::types::Scope {
                    lanes: vec![tap("filter", "hp")],
                    ms_per_frame: 10,
                    trigger_threshold: None,
                    range: (-5.0, 5.0),
                    split: None,
                    timebase_division: None,
                    trigger_source: None,
                    headless: None,
                }],
                vu_meters: vec![modular_core::types::VuMeterSpec {
                    key: "track".into(),
                    module_id: "filter".into(),
                    port_name: "bp".into(),
                    channels: 1,
                    mute_module_id: None,
                    control_sources: Some(vec![tap("filter", "morph")]),
                }],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger,
            update_id,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
    }

    #[test]
    fn scopes_and_meters_connect_the_outputs_they_read() {
        let state = create_test_audio_state();
        submit_filter_patch(&state, vec![], 1, QueuedTrigger::Immediate);
        let params = serde_json::json!({ "input": cable_to("src", "output"), "cutoff": 2.0 });
        let filter = state
            .rebuild_module(
                "filter",
                "$multimode",
                &crate::param_edits::tests::sets(params),
                44_100.0,
            )
            .unwrap()
            .remove(0)
            .module;
        let bits = |ports: &[&str]| {
            ports
                .iter()
                .fold(0, |mask, port| mask | 1 << filter.port_index(port).unwrap())
        };
        assert_eq!(filter.connected_outputs(), bits(&["hp", "bp", "morph"]));
    }

    #[test]
    fn a_module_rebuilt_on_its_own_keeps_its_channels() {
        // An EQ panel edit rebuilds a lifted module fed stereo; it stays
        // stereo, one physical lane per side.
        let state = create_test_audio_state();
        let cable = |module: &str| serde_json::json!({ "type": "cable", "module": module, "port": "output", "lane": 0 });
        let module = |id: &str, module_type: &str, params| modular_core::types::ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        };
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: vec![
                    module("l", "$signal", serde_json::json!({ "value": 1.0 })),
                    module("r", "$signal", serde_json::json!({ "value": 2.0 })),
                    module(
                        "st",
                        "$stereo",
                        serde_json::json!({ "left": cable("l"), "right": cable("r") }),
                    ),
                    module(
                        "sum",
                        "$add",
                        serde_json::json!({ "input": cable("st"), "offset": 1.0 }),
                    ),
                ],
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
        let rebuilt = state
            .rebuild_module(
                "sum",
                "$add",
                &crate::param_edits::tests::sets(
                    serde_json::json!({ "input": cable("st"), "offset": 2.0 }),
                ),
                44_100.0,
            )
            .unwrap()
            .remove(0)
            .module;
        assert_eq!(rebuilt.port_channels("output"), 2);
        assert_eq!(rebuilt.port_lanes("output"), 2);
    }

    #[test]
    fn a_module_rebuilt_in_a_feedback_loop_keeps_sample_mode() {
        let state = create_test_audio_state();
        let cable = |module: &str| serde_json::json!({ "type": "cable", "module": module, "port": "output", "lane": 0 });
        let module = |id: &str, params| modular_core::types::ModuleSpec {
            id: id.into(),
            module_type: "$add".into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        };
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: vec![
                    module(
                        "a",
                        serde_json::json!({ "input": cable("b"), "offset": 1.0 }),
                    ),
                    module(
                        "b",
                        serde_json::json!({ "input": cable("a"), "offset": 1.0 }),
                    ),
                    module(
                        "tail",
                        serde_json::json!({ "input": cable("a"), "offset": 1.0 }),
                    ),
                ],
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
        let mode = |id: &str| {
            let mut deserialized = crate::params_cache::deserialize_params(
                "$add",
                serde_json::json!({ "input": cable("b"), "offset": 2.0 }),
                false,
            )
            .unwrap();
            let mut edit_state = state.patch_edits.lock();
            assert!(state.prune_patches(&mut edit_state));
            modular_core::prepare_rebuilt(&edit_state.patches[0].settlement, id, &mut deserialized)
                .unwrap()
        };
        assert_eq!(mode("a"), modular_core::types::ProcessingMode::Sample);
        assert_eq!(mode("tail"), modular_core::types::ProcessingMode::Block);
    }

    #[test]
    fn a_module_rebuilt_on_its_own_keeps_its_bounds() {
        // A module rebuilt on its own (`set_module_param`) takes its storage
        // from here, so its bounds keep reaching the modules that read them.
        let state = create_test_audio_state();
        let cable = |module: &str| serde_json::json!({ "type": "cable", "module": module, "port": "output", "lane": 0 });
        let module = |id: &str, module_type: &str, params| modular_core::types::ModuleSpec {
            id: id.into(),
            module_type: module_type.into(),
            id_is_explicit: None,
            skip_state_transfer: None,
            params,
        };
        let graph_modules = vec![
            module("saw", "$saw", serde_json::json!({ "freq": 0.0 })),
            module(
                "read",
                "$add",
                serde_json::json!({ "input": cable("saw"), "offset": 1.0 }),
            ),
            module(
                "unread",
                "$add",
                serde_json::json!({ "input": cable("saw"), "offset": 1.0 }),
            ),
            module(
                "reader",
                "$remap",
                serde_json::json!({ "input": cable("read"), "outMin": 0.0, "outMax": 1.0 }),
            ),
            module(
                "wander",
                "$erratic",
                serde_json::json!({ "input": cable("saw"), "amount": 1.0 }),
            ),
            module(
                "wander_reader",
                "$remap",
                serde_json::json!({ "input": cable("wander"), "outMin": 0.0, "outMax": 1.0 }),
            ),
        ];
        let graph = PatchGraph {
            modules: graph_modules.clone(),
            module_id_remaps: None,
            scopes: vec![],
            vu_meters: vec![],
            ..Default::default()
        };
        let errors = state.handle_set_patch(PatchSubmission {
            graph,
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 1,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(
            errors.is_empty(),
            "{:?}",
            errors.iter().map(|e| &e.message).collect::<Vec<_>>()
        );
        // Rebuilt for a slider move, `read` still stores its bounds; `unread`
        // never did.
        state.transport_meter.write_applied_update_id(1);
        let rebuilt = |id: &str| {
            let module = state
                .rebuild_module(
                    id,
                    "$add",
                    &crate::param_edits::tests::sets(
                        serde_json::json!({ "input": cable("saw"), "offset": 2.0 }),
                    ),
                    44_100.0,
                )
                .unwrap()
                .remove(0)
                .module;
            module.ensure_processed_to(1);
            module.get_bounds_at("output", 0, 0)
        };
        assert_eq!(rebuilt("read"), modular_core::bounds::Bounds::point(2.0));
        assert_eq!(rebuilt("unread"), modular_core::bounds::Bounds::UNBOUNDED);

        // A rebuilt `$erratic` settles its unset mode as the patch did: its
        // input is ranged, so it blends within the saw's range.
        let wander = state
            .rebuild_module(
                "wander",
                "$erratic",
                &crate::param_edits::tests::sets(
                    serde_json::json!({ "input": cable("saw"), "amount": 2.0 }),
                ),
                44_100.0,
            )
            .unwrap()
            .remove(0)
            .module;
        wander.ensure_processed_to(1);
        assert_eq!(
            wander.get_bounds_at("output", 0, 0),
            modular_core::bounds::Bounds::new(-5.0, 5.0)
        );

        // A newer patch waiting for the next bar changes nothing: the rebuilt
        // module lands in the patch that is playing.
        let mut unread = graph_modules.clone();
        unread.retain(|module| module.id != "reader");
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: unread,
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::NextBar,
            update_id: 2,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
        assert_eq!(rebuilt("read"), modular_core::bounds::Bounds::point(2.0));
        // The edit is built for the waiting patch too, so it outlives the swap.
        let targets: Vec<u64> = state
            .rebuild_module(
                "read",
                "$add",
                &crate::param_edits::tests::sets(
                    serde_json::json!({ "input": cable("saw"), "offset": 2.0 }),
                ),
                44_100.0,
            )
            .unwrap()
            .into_iter()
            .map(|edited| edited.update_id)
            .collect();
        assert_eq!(targets, [1, 2]);
        state.transport_meter.write_applied_update_id(2);
        assert_eq!(rebuilt("read"), modular_core::bounds::Bounds::UNBOUNDED);

        // One that applies at once is where the rebuilt module lands, even
        // before the audio thread reports it applied.
        let errors = state.handle_set_patch(PatchSubmission {
            graph: PatchGraph {
                modules: graph_modules,
                module_id_remaps: None,
                scopes: vec![],
                vu_meters: vec![],
                ..Default::default()
            },
            sample_rate: 44_100.0,
            trigger: QueuedTrigger::Immediate,
            update_id: 3,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            transport_meta: None,
            reset_clock: false,
            at_bar: None,
        });
        assert!(errors.is_empty());
        assert_eq!(rebuilt("read"), modular_core::bounds::Bounds::point(2.0));
    }

    #[test]
    fn module_states_poll_under_contention_serves_last_snapshot() {
        let state = create_test_audio_state();
        state
            .module_states
            .lock()
            .insert("m1".into(), Box::new(TestLiveState));
        state
            .module_state_meta
            .lock()
            .live
            .insert("m1".into(), Box::new(TestStateMeta("one")));

        let first = state.get_module_states();
        assert_eq!(
            first.get("m1"),
            Some(&serde_json::Value::String("one".into()))
        );

        // Hold the live-state lock as the audio thread does mid-callback: the
        // poll must serve the previous snapshot, never an empty map the
        // renderer would read as "all modules removed".
        let states_arc = Arc::clone(&state.module_states);
        let _audio_thread_guard = states_arc.lock();
        let contended = state.get_module_states();
        assert_eq!(contended, first);
    }

    // ============================================================================
    // Safety clip tests
    // ============================================================================

    #[test]
    fn test_safety_clip_linear_within_full_scale() {
        for &val in &[0.0, 0.1, -0.1, 0.5, -0.5, 0.99, -0.99, 1.0, -1.0] {
            assert_eq!(safety_clip(val), val, "expected passthrough for {val}");
        }
    }

    #[test]
    fn test_safety_clip_clamps_to_full_scale() {
        for &val in &[1.0001, 2.0, 10.0, 100.0] {
            assert_eq!(safety_clip(val), 1.0);
            assert_eq!(safety_clip(-val), -1.0);
        }
    }

    #[test]
    fn test_safety_clip_nan_inf() {
        assert_eq!(safety_clip(f32::NAN), 0.0);
        assert_eq!(safety_clip(f32::INFINITY), 0.0);
        assert_eq!(safety_clip(f32::NEG_INFINITY), 0.0);
    }

    // ============================================================================
    // Session clock & ExternalClock audio-thread tests
    // ============================================================================

    fn now_wall_ms() -> f64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
            * 1000.0
    }

    #[test]
    fn session_clock_set_and_clear_updates_meter_and_suppresses_link() {
        let (mut cmd_tx, mut processor) = create_test_processor();
        let now_ms = now_wall_ms();

        let _ = cmd_tx.push(GraphCommand::SetSessionClock(Some(
            crate::session_clock::SessionClockConfig {
                origin_ms: now_ms,
                origin_bar: 1.0,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
                next_origin_bar: None,
                next_tempo: None,
                next_numerator: None,
                next_denominator: None,
                next_reset_bar: None,
            },
        )));
        processor.process_commands();
        processor
            .external_clock
            .capture_buffer_state(44_100.0, 128, false);
        processor
            .external_clock
            .write_meter(&processor.transport_meter);

        let snap = processor.transport_meter.snapshot();
        assert!(snap.session_clock_active);
        assert!(!snap.link_enabled);

        let _ = cmd_tx.push(GraphCommand::SetSessionClock(None));
        processor.process_commands();
        processor
            .external_clock
            .capture_buffer_state(44_100.0, 128, false);
        processor
            .external_clock
            .write_meter(&processor.transport_meter);

        let snap_after = processor.transport_meter.snapshot();
        assert!(!snap_after.session_clock_active);
    }

    #[test]
    fn session_clock_stop_clears_queued_at_bar_update() {
        let (mut cmd_tx, mut processor) = create_test_processor();
        let now_ms = now_wall_ms();

        let _ = cmd_tx.push(GraphCommand::SetSessionClock(Some(
            crate::session_clock::SessionClockConfig {
                origin_ms: now_ms,
                origin_bar: 0.0,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
                next_origin_bar: None,
                next_tempo: None,
                next_numerator: None,
                next_denominator: None,
                next_reset_bar: None,
            },
        )));
        let _ = cmd_tx.push(GraphCommand::Start { at_bar: None });
        processor.process_commands();

        let update = PatchUpdate {
            update_id: 42,
            at_bar: Some(100.0),
            ..Default::default()
        };
        let _ = cmd_tx.push(GraphCommand::QueuedPatchUpdate {
            update: Box::new(update),
            trigger: QueuedTrigger::NextBar,
        });
        processor.process_commands();
        assert!(processor.queued_update.is_some());

        // Stop must cancel and drop the pending queued update immediately.
        let _ = cmd_tx.push(GraphCommand::Stop);
        processor.process_commands();
        let snap = processor.transport_meter.snapshot();
        assert!(!snap.has_queued_update);
        assert_eq!(snap.last_cancelled_update_id as u64, 42);
        assert!(processor.queued_update.is_none());
    }

    #[test]
    fn session_clock_start_at_bar_arms_before_target_and_releases_on_crossing() {
        let (mut cmd_tx, mut processor) = create_test_processor();
        let now_ms = now_wall_ms();

        // Origin is 5 seconds in the future -> currently at bar -2.5 (120 BPM 4/4).
        let _ = cmd_tx.push(GraphCommand::SetSessionClock(Some(
            crate::session_clock::SessionClockConfig {
                origin_ms: now_ms + 5_000.0,
                origin_bar: 0.0,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
                next_origin_bar: None,
                next_tempo: None,
                next_numerator: None,
                next_denominator: None,
                next_reset_bar: None,
            },
        )));
        let _ = cmd_tx.push(GraphCommand::Start { at_bar: Some(0.0) });
        processor.process_commands();

        processor
            .external_clock
            .capture_buffer_state(44_100.0, 128, !processor.is_stopped());
        assert!(!processor.external_clock.check_pending_start_release());
        processor
            .external_clock
            .write_meter(&processor.transport_meter);
        let armed = processor.transport_meter.snapshot();
        assert!(armed.session_pending_start);

        // Move origin into the past -> session clock has crossed bar 0 and releases.
        let _ = cmd_tx.push(GraphCommand::SetSessionClock(Some(
            crate::session_clock::SessionClockConfig {
                origin_ms: now_ms - 500.0,
                origin_bar: 0.0,
                tempo: 120.0,
                numerator: 4,
                denominator: 4,
                next_origin_bar: None,
                next_tempo: None,
                next_numerator: None,
                next_denominator: None,
                next_reset_bar: None,
            },
        )));
        processor.process_commands();

        processor
            .external_clock
            .capture_buffer_state(44_100.0, 128, !processor.is_stopped());
        assert!(processor.external_clock.check_pending_start_release());
        processor
            .external_clock
            .write_meter(&processor.transport_meter);
        let released = processor.transport_meter.snapshot();
        assert!(!released.session_pending_start);
    }

    #[test]
    fn prepare_patch_is_side_effect_free_until_commit() {
        let state = create_test_audio_state();
        assert!(state.get_patch_structure().is_none());

        let graph = PatchGraph {
            modules: vec![
                module_spec("bass/saw", "$saw", serde_json::json!({ "freq": 0.0 })),
                module_spec(
                    "ROOT_OUTPUT",
                    "$signal",
                    serde_json::json!({ "value": 0.0 }),
                ),
            ],
            slots: Some(vec![modular_core::types::PatchSlotSpec {
                id: "track:bass".into(),
                kind: "track".into(),
                name: Some("bass".into()),
                module_ids: vec!["bass/saw".into()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            }]),
            module_id_remaps: None,
            scopes: vec![],
            vu_meters: vec![],
            mixer: None,
            control_groups: None,
        };

        let prepared = state
            .build_prepared_patch(PatchSubmission {
                graph,
                sample_rate: 48_000.0,
                trigger: QueuedTrigger::Immediate,
                update_id: 7,
                wav_data: HashMap::new(),
                drawing_data: HashMap::new(),
                transport_meta: None,
                reset_clock: false,
                at_bar: None,
            })
            .map_err(|e| e.message)
            .expect("build_prepared_patch should succeed");

        // Before commit: live patch structure and patch_edits must be untouched.
        assert!(state.get_patch_structure().is_none());
        assert!(state.patch_edits.lock().patches.is_empty());

        // Commit installs the prepared patch into patch_edits and enqueues the
        // audio-thread commands.
        state
            .commit_prepared_patch(prepared, QueuedTrigger::Immediate, true, None)
            .map_err(|e| e.message)
            .expect("commit_prepared_patch should succeed");
        assert!(state.get_patch_structure().is_some());
        assert_eq!(state.patch_edits.lock().patches.len(), 1);
    }

    #[test]
    fn patch_structure_round_trip_and_mixer_mute_solo() {
        let state = create_test_audio_state();
        assert!(state.get_patch_structure().is_none());

        let graph = PatchGraph {
            modules: vec![
                module_spec("bass/saw", "$saw", serde_json::json!({ "freq": 0.0 })),
                module_spec(
                    "__vuTap_bass",
                    "$gain",
                    serde_json::json!({ "input": 0.0, "level": 5.0 }),
                ),
                module_spec(
                    "__vuMute_bass",
                    "$signal",
                    serde_json::json!({ "value": 5.0, "min": 0.0, "max": 5.0 }),
                ),
                module_spec(
                    "__vuGate_bass",
                    "_trackGate",
                    serde_json::json!({
                        "input": 0.0,
                        "gate": [{ "type": "cable", "module": "__vuMute_bass", "port": "output", "lane": 0 }]
                    }),
                ),
                module_spec(
                    "ROOT_OUTPUT",
                    "$signal",
                    serde_json::json!({ "value": 0.0 }),
                ),
            ],
            slots: Some(vec![modular_core::types::PatchSlotSpec {
                id: "track:bass".into(),
                kind: "track".into(),
                name: Some("bass".into()),
                module_ids: vec!["bass/saw".into()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            }]),
            mixer: Some(modular_core::types::PatchMixerSpec {
                strips: vec![modular_core::types::MixerStripSpec {
                    key: "bass".into(),
                    kind: "track".into(),
                    base_channel: 0,
                    channels: 2,
                    group: None,
                    mute: false,
                    solo: false,
                    tap_module_id: "__vuTap_bass".into(),
                    gate_module_id: Some("__vuGate_bass".into()),
                    mute_module_id: Some("__vuMute_bass".into()),
                    gain_module_id: None,
                    pan_module_id: None,
                    sends: vec![],
                }],
                main_gain_module_id: None,
                output_module_id: "ROOT_OUTPUT".into(),
            }),
            control_groups: Some(vec![]),
            ..Default::default()
        };

        let apply_res = state.apply_patch(
            PatchSubmission {
                graph,
                sample_rate: 44_100.0,
                trigger: QueuedTrigger::Immediate,
                update_id: 1,
                wav_data: HashMap::new(),
                drawing_data: HashMap::new(),
                transport_meta: None,
                reset_clock: false,
                at_bar: None,
            },
            None,
        );
        assert!(apply_res.is_ok(), "apply_patch should succeed");

        let snap = state
            .get_patch_structure()
            .expect("structure snapshot present");
        assert_eq!(snap.slots.len(), 1);
        assert_eq!(snap.slots[0].id, "track:bass");
        assert_eq!(snap.mixer.as_ref().unwrap().strips[0].key, "bass");

        // A quantized queued patch must NOT clobber the live playing structure
        // before it swaps, and cancelling it must keep the live structure intact.
        let queued_graph = PatchGraph {
            modules: vec![
                module_spec("lead/sine", "$sine", serde_json::json!({ "freq": 0.0 })),
                module_spec(
                    "ROOT_OUTPUT",
                    "$signal",
                    serde_json::json!({ "value": 0.0 }),
                ),
            ],
            slots: Some(vec![modular_core::types::PatchSlotSpec {
                id: "track:lead".into(),
                kind: "track".into(),
                name: Some("lead".into()),
                module_ids: vec!["lead/sine".into()],
                hard_deps: vec![],
                symbolic_deps: vec![],
            }]),
            ..Default::default()
        };
        assert!(
            state
                .apply_patch(
                    PatchSubmission {
                        graph: queued_graph,
                        sample_rate: 44_100.0,
                        trigger: QueuedTrigger::NextBar,
                        update_id: 2,
                        wav_data: HashMap::new(),
                        drawing_data: HashMap::new(),
                        transport_meta: None,
                        reset_clock: false,
                        at_bar: None,
                    },
                    None,
                )
                .is_ok()
        );
        assert_eq!(
            state.get_patch_structure().unwrap().slots[0].id,
            "track:bass",
            "queued patch must not overwrite live structure before swap"
        );
        state.mark_queued_cancel();
        assert_eq!(
            state.get_patch_structure().unwrap().slots[0].id,
            "track:bass",
            "cancelling queued patch keeps live structure"
        );

        let (gates, rebuilt) = state
            .edit_mixer_mute_solo("bass", Some(true), None, 44_100.0)
            .expect("mute toggle succeeds");
        assert!(!gates["bass"]);
        assert_eq!(rebuilt.len(), 1);
        assert_eq!(rebuilt[0].id, "__vuMute_bass");
        assert_eq!(rebuilt[0].params["value"], serde_json::json!(0.0));

        state.request_stop();
        assert!(state.get_patch_structure().is_none());
    }

    #[test]
    fn isolated_slot_updates_quantize_independently_and_fallback_on_topology_change() {
        let (state, mut cmd_rx, mut processor) = {
            let (cmd_tx, cmd_rx) = rtrb::RingBuffer::new(COMMAND_QUEUE_CAPACITY);
            let (err_tx, err_rx) = rtrb::RingBuffer::new(ERROR_QUEUE_CAPACITY);
            let (garb_tx, garb_rx) = rtrb::RingBuffer::new(GARBAGE_QUEUE_CAPACITY);
            let midi = Arc::new(MidiInputManager::new());
            let state = AudioState::new_with_channels(
                cmd_tx,
                err_rx,
                garb_rx,
                44_100.0,
                2,
                Arc::clone(&midi),
                1,
            );
            let shared = AudioSharedState {
                stopped: Arc::clone(&state.stopped),
                scopes: Arc::clone(&state.scopes),
                vu_collection: Arc::clone(&state.vu_collection),
                module_states: Arc::clone(&state.module_states),
                midi_manager: midi,
                transport_meter: Arc::clone(&state.transport_meter),
                module_profile_collection: Arc::clone(&state.module_profile_collection),
            };
            let processor = AudioProcessor::new(cmd_rx, err_tx, garb_tx, shared, 44_100.0, 1);
            // We also need cmd_rx on processor; it's already moved into processor.
            (state, (), processor)
        };
        let _ = &mut cmd_rx;

        let graph = PatchGraph {
            modules: vec![
                module_spec(
                    "ROOT_CLOCK",
                    "_clock",
                    serde_json::json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
                ),
                module_spec(
                    "bass/sig",
                    "$signal",
                    serde_json::json!({ "value": 1.0, "min": 0.0, "max": 5.0 }),
                ),
                module_spec(
                    "lead/sig",
                    "$signal",
                    serde_json::json!({ "value": 2.0, "min": 0.0, "max": 5.0 }),
                ),
                module_spec(
                    "ROOT_OUTPUT",
                    "$signal",
                    serde_json::json!({ "value": 0.0 }),
                ),
            ],
            slots: Some(vec![
                modular_core::types::PatchSlotSpec {
                    id: "track:bass".into(),
                    kind: "track".into(),
                    name: Some("bass".into()),
                    module_ids: vec!["bass/sig".into()],
                    hard_deps: vec![],
                    symbolic_deps: vec![],
                },
                modular_core::types::PatchSlotSpec {
                    id: "track:lead".into(),
                    kind: "track".into(),
                    name: Some("lead".into()),
                    module_ids: vec!["lead/sig".into()],
                    hard_deps: vec![],
                    symbolic_deps: vec![],
                },
            ]),
            ..Default::default()
        };

        assert!(
            state
                .apply_patch(
                    PatchSubmission {
                        graph,
                        sample_rate: 44_100.0,
                        trigger: QueuedTrigger::Immediate,
                        update_id: 1,
                        wav_data: HashMap::new(),
                        drawing_data: HashMap::new(),
                        transport_meta: None,
                        reset_clock: false,
                        at_bar: None,
                    },
                    None,
                )
                .is_ok()
        );
        processor.process_commands();
        let (update, _) = processor.queued_update.take().unwrap();
        let applied_id = update.update_id;
        processor.apply_patch_update(update, 0);
        processor
            .transport_meter
            .write_applied_update_id(applied_id);

        // Start transport and step past bar 0's trigger pulse so ROOT_CLOCK's
        // `barTrigger` is low (mid-bar).
        let _ = processor
            .patch
            .dispatch_message(&Message::Clock(ClockMessages::Start));
        for _ in 0..256 {
            for m in processor.patch.sampleables.values() {
                m.start_block();
            }
            processor.eager_fill_clock(0, 1, 0);
            processor.process_all_modules_to(1);
        }

        let empty_wavs = HashMap::new();
        // Queue `track:bass` on NextBar and `track:lead` on Immediate concurrently!
        let bass_ok = state
            .try_apply_slot_update(
                "track:bass",
                &[module_spec(
                    "bass/sig",
                    "$signal",
                    serde_json::json!({ "value": 3.5, "min": 0.0, "max": 5.0 }),
                )],
                44_100.0,
                &empty_wavs,
                QueuedTrigger::NextBar,
                None,
            )
            .unwrap();
        let lead_ok = state
            .try_apply_slot_update(
                "track:lead",
                &[module_spec(
                    "lead/sig",
                    "$signal",
                    serde_json::json!({ "value": 4.5, "min": 0.0, "max": 5.0 }),
                )],
                44_100.0,
                &empty_wavs,
                QueuedTrigger::Immediate,
                None,
            )
            .unwrap();
        assert!(bass_ok && lead_ok);

        // Cable rewiring / structural change gracefully returns Ok(false) for full-swap fallback.
        let cable_fallback = state
            .try_apply_slot_update(
                "track:lead",
                &[module_spec(
                    "lead/sig",
                    "$signal",
                    serde_json::json!({
                        "value": { "module": "bass/sig", "output": "output" },
                        "min": 0.0,
                        "max": 5.0
                    }),
                )],
                44_100.0,
                &empty_wavs,
                QueuedTrigger::Immediate,
                None,
            )
            .unwrap();
        assert!(!cable_fallback);

        // Topology change (extra module in slot) gracefully returns Ok(false) for full-swap fallback.
        let topo_fallback = state
            .try_apply_slot_update(
                "track:lead",
                &[
                    module_spec(
                        "lead/sig",
                        "$signal",
                        serde_json::json!({ "value": 4.5, "min": 0.0, "max": 5.0 }),
                    ),
                    module_spec("lead/extra", "$saw", serde_json::json!({ "freq": 0.0 })),
                ],
                44_100.0,
                &empty_wavs,
                QueuedTrigger::Immediate,
                None,
            )
            .unwrap();
        assert!(!topo_fallback);

        processor.process_commands();
        assert!(processor.has_queued_slot_updates());

        // Advance one frame: `track:lead` swaps immediately, `track:bass` stays queued for NextBar!
        for m in processor.patch.sampleables.values() {
            m.start_block();
        }
        processor.eager_fill_clock(0, 1, 0);
        assert!(processor.apply_ready_slot_updates(0, 0));
        // `track:bass` must still be queued (waiting for NextBar)
        assert!(processor.has_queued_slot_updates());

        // Step 500 samples (~11ms) so SwapGlide glides `lead/sig` smoothly from
        // 2.0 toward 4.5 while `bass/sig` remains untouched at 1.0 (waiting for NextBar).
        for _ in 0..500 {
            for m in processor.patch.sampleables.values() {
                m.start_block();
            }
            processor.eager_fill_clock(0, 1, 0);
            processor.process_all_modules_to(1);
        }
        let bass_val = processor.patch.sampleables["bass/sig"].get_value_at("output", 0, 0);
        let lead_val = processor.patch.sampleables["lead/sig"].get_value_at("output", 0, 0);
        assert!(
            (bass_val - 1.0).abs() < 1e-4,
            "bass stayed at 1.0, got {bass_val}"
        );
        assert!(
            lead_val > 3.5,
            "lead glided toward 4.5 after isolated swap, got {lead_val}"
        );

        // CancelQueuedUpdate must clear any remaining queued slot updates cleanly.
        assert!(state.send_command(GraphCommand::CancelQueuedUpdate).is_ok());
        processor.process_commands();
        assert!(!processor.has_queued_slot_updates());

        state.drain_garbage();
    }
}
