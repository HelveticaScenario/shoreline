//! Core patch structure for DSP processing
//!
//! This module contains the core `Patch` struct which represents a graph of
//! connected audio modules. The patch contains sampleable modules and tracks
//! that can be processed to generate audio.

use crate::audio_in::AudioIn;
use crate::bounds::Settled;
use crate::drawing::DrawingTable;
use crate::types::{
    CableSource, Message, MessageTag, ProcessingMode, ROOT_ID, ROOT_OUTPUT_PORT, Sampleable,
    SampleableMap, WavData,
};

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// The core patch structure containing the DSP graph
pub struct Patch {
    pub sampleables: SampleableMap,
    pub wav_data: HashMap<String, Arc<WavData>>,
    /// Traced drawings by path, which `Drawing` params connect to.
    pub drawing_data: HashMap<String, Arc<DrawingTable>>,
    message_listeners: HashMap<MessageTag, Vec<String>>,
}

/// Which outputs of a patch are bounded and ranged so far, as bits by port
/// index per module, while the patch is settled.
#[derive(Default)]
struct SettledMasks<'a> {
    bounded: HashMap<&'a str, u64>,
    ranged: HashMap<&'a str, u64>,
}

/// [`SettledMasks`] read by port name, through `index`.
struct MaskView<'a> {
    masks: &'a SettledMasks<'a>,
    index: &'a dyn Fn(&str, &str) -> Option<usize>,
}

impl MaskView<'_> {
    fn has(&self, masks: &HashMap<&str, u64>, module: &str, port: &str) -> bool {
        (self.index)(module, port)
            .is_some_and(|i| masks.get(module).is_some_and(|mask| mask & (1 << i) != 0))
    }
}

impl Settled for MaskView<'_> {
    fn bounded(&self, module: &str, port: &str) -> bool {
        self.has(&self.masks.bounded, module, port)
    }

    fn ranged(&self, module: &str, port: &str) -> bool {
        self.has(&self.masks.ranged, module, port)
    }
}

/// Which outputs of a patch are bounded and ranged, and which have their
/// bounds read.
#[derive(Clone, Debug, Default)]
pub struct PatchBounds {
    /// The bounded outputs, as `(module, port)`, each with whether it is
    /// ranged: its bounds swing.
    pub outputs: HashMap<(String, String), bool>,
    /// The outputs whose bounds are read, as bits by port index per module;
    /// those whose module computes them store them.
    pub read: HashMap<String, u64>,
}

impl Settled for PatchBounds {
    fn bounded(&self, module: &str, port: &str) -> bool {
        self.outputs
            .contains_key(&(module.to_string(), port.to_string()))
    }

    fn ranged(&self, module: &str, port: &str) -> bool {
        self.outputs
            .get(&(module.to_string(), port.to_string()))
            .is_some_and(|&ranged| ranged)
    }
}

/// How building a patch settled one module.
#[derive(Clone, Debug)]
pub struct SettledModule {
    pub module_type: String,
    pub mode: ProcessingMode,
    pub f64_inputs: bool,
    /// Channels per lane: 1 for mono, 2 for stereo.
    pub channels: usize,
}

/// A module type's stereo mode and the output ports whose channels follow
/// the module's, buffer ports among them. Single-value and `mono` outputs
/// stay mono.
pub struct StereoLayout {
    pub mode: crate::types::StereoMode,
    pub following_ports: HashSet<String>,
}

/// Build a [`StereoLayout`] map from module schemas.
pub fn stereo_layouts_from_schemas(
    schemas: impl IntoIterator<Item = crate::types::ModuleSchema>,
) -> HashMap<String, StereoLayout> {
    schemas
        .into_iter()
        .map(|module| {
            // A buffer carries the channels of the lanes it records.
            let following_ports = module
                .outputs
                .into_iter()
                .filter(|output| output.polyphonic && !output.mono)
                .map(|output| output.name)
                .chain(module.buffer_outputs)
                .collect();
            (
                module.name,
                StereoLayout {
                    mode: module.stereo,
                    following_ports,
                },
            )
        })
        .collect()
}

/// What building a patch settled, which a module rebuilt on its own under the
/// same id is settled by again, since a lone module cannot settle what
/// depends on the rest of the graph.
#[derive(Clone, Debug, Default)]
pub struct Settlement {
    pub bounds: PatchBounds,
    /// The outputs something reads, as `(module, port)`; all of them when
    /// `None`, before the patch settles its connections.
    pub connected: Option<HashSet<(String, String)>>,
    pub modules: HashMap<String, SettledModule>,
}

impl Settlement {
    /// Prepare `params`, deserialized for a module rebuilt on its own as
    /// `id`, as the patch prepared its predecessor, returning the processing
    /// mode to construct it in. Main thread, before construction.
    pub fn prepare_rebuilt_with(
        &self,
        id: &str,
        params: &mut crate::params::DeserializedParams,
        layouts: &HashMap<String, StereoLayout>,
    ) -> Result<ProcessingMode, String> {
        let Some(settled) = self.modules.get(id) else {
            return Ok(ProcessingMode::default());
        };
        params.f64_inputs = settled.f64_inputs;
        settle_module_channels(id, settled.channels, params, &|module, port| {
            self.modules.get(module).map_or(1, |producer| {
                producer_channels(layouts, &producer.module_type, port, producer.channels)
            })
        })?;
        Ok(settled.mode)
    }

    /// Settle the bounds of a module rebuilt on its own, under the same id, as
    /// its predecessor was settled. Main thread, before it is shipped.
    pub fn settle_rebuilt(&self, id: &str, module: &dyn Sampleable) {
        module.settle_params(&self.bounds);
        module.make_bounded(self.bounds.read.get(id).copied().unwrap_or(0));
        if let Some(connected) = &self.connected {
            module.set_connected_outputs(connected_mask(id, module, connected));
        }
    }

    /// The first cable of `module` that reads an output this settlement left
    /// disconnected: a module rebuilt on its own cannot connect an output of
    /// a module it does not rebuild.
    pub fn disconnected_read(&self, module: &dyn Sampleable) -> Option<CableSource> {
        let connected = self.connected.as_ref()?;
        let mut cables = Vec::new();
        module.collect_cables(&mut cables);
        cables.into_iter().find(|cable| {
            self.modules.contains_key(&cable.module)
                && !engine_read(&cable.module)
                && !connected.contains(&(cable.module.clone(), cable.port.clone()))
        })
    }
}

impl Default for Patch {
    fn default() -> Self {
        Self::new()
    }
}

impl Patch {
    /// Create a new empty patch
    pub fn new() -> Self {
        let mut sampleables: SampleableMap = Default::default();
        let audio_in_sampleable = AudioIn::default();

        sampleables.insert(
            audio_in_sampleable.get_id().to_string(),
            Box::new(audio_in_sampleable),
        );
        let mut patch = Patch {
            sampleables,
            wav_data: HashMap::new(),
            drawing_data: HashMap::new(),
            message_listeners: HashMap::new(),
        };
        patch.rebuild_message_listeners();
        patch
    }

    pub fn rebuild_message_listeners(&mut self) {
        self.message_listeners.clear();
        let ids: Vec<String> = self.sampleables.keys().cloned().collect();
        for id in ids {
            self.add_message_listeners_for_module(&id);
        }
    }

    /// Add message listener entries for a single module (incremental update).
    pub fn add_message_listeners_for_module(&mut self, id: &str) {
        let Some(sampleable) = self.sampleables.get(id) else {
            return;
        };

        for tag in sampleable.handled_message_tags() {
            self.message_listeners
                .entry(*tag)
                .or_default()
                .push(id.to_string());
        }
    }

    /// Remove all message listener entries for a given module id.
    pub fn remove_message_listeners_for_module(&mut self, module_id: &str) {
        for listeners in self.message_listeners.values_mut() {
            listeners.retain(|id| id != module_id);
        }
    }

    pub fn dispatch_message(&mut self, message: &Message) -> napi::Result<()> {
        let Some(listener_ids) = self.message_listeners.get(&message.tag()) else {
            return Ok(());
        };

        for id in listener_ids {
            if let Some(sampleable) = self.sampleables.get(id) {
                sampleable.handle_message(message)?;
            }
        }

        Ok(())
    }

    /// Get the output sample from the root module (lane 0, slot 0).
    pub fn get_output(&self) -> f32 {
        self.sampleables
            .get(&*ROOT_ID)
            .map(|root| root.get_value_at(&ROOT_OUTPUT_PORT, 0, 0))
            .unwrap_or_default()
    }

    /// Construct each module from already-deserialized params at its resolved
    /// processing mode and insert it unconnected, returning what the patch
    /// settled, with every output connected until
    /// [`settle_connections`](Self::settle_connections). Main thread only.
    pub fn insert_modules_with(
        &mut self,
        modules: impl IntoIterator<
            Item = (
                String,
                String,
                crate::params::DeserializedParams,
                crate::types::ProcessingMode,
            ),
        >,
        sample_rate: f32,
        block_size: usize,
        constructors: &HashMap<String, crate::types::SampleableConstructor>,
        layouts: &HashMap<String, StereoLayout>,
    ) -> Result<Settlement, String> {
        let mut modules: Vec<_> = modules.into_iter().collect();
        settle_channels(&mut modules, layouts)?;
        let settled_modules = modules
            .iter()
            .map(|(id, module_type, params, mode)| {
                let settled = SettledModule {
                    module_type: module_type.clone(),
                    mode: *mode,
                    f64_inputs: params.f64_inputs,
                    channels: params.channels,
                };
                (id.clone(), settled)
            })
            .collect();
        for (id, module_type, params, mode) in modules {
            let constructor = constructors
                .get(&module_type)
                .ok_or_else(|| format!("Unknown module type: {}", module_type))?;
            let module = constructor(&id, sample_rate, params, block_size, mode)
                .map_err(|e| format!("Failed to create module {}: {}", id, e))?;
            self.sampleables.insert(id, module);
        }
        Ok(Settlement {
            bounds: self.settle_bounds(),
            connected: None,
            modules: settled_modules,
        })
    }

    /// Settle which outputs something reads, and tell each module: an output
    /// is connected when a cable reads it, when it is one of `taps` (the
    /// outputs scopes and meters read, as `(module, port)`), or when it
    /// belongs to a module the engine reads itself. Main thread, after
    /// [`insert_modules`](Self::insert_modules) and before the patch ships.
    pub fn settle_connections<'a>(
        &self,
        settlement: &mut Settlement,
        taps: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) {
        let mut cables = Vec::new();
        for module in self.sampleables.values() {
            module.collect_cables(&mut cables);
        }
        let connected: HashSet<(String, String)> = cables
            .into_iter()
            .map(|cable| (cable.module, cable.port))
            .chain(
                taps.into_iter()
                    .map(|(module, port)| (module.to_string(), port.to_string())),
            )
            .collect();
        for (id, module) in &self.sampleables {
            module.set_connected_outputs(connected_mask(id, module.as_ref(), &connected));
        }
        settlement.connected = Some(connected);
    }

    /// Propagate stored-bounds bits backwards from `queue` across bounded
    /// producers into `stored`, returning the set of modules whose stored mask
    /// gained at least one bit.
    fn propagate_stored_bounds(
        &self,
        is_bounded: impl Fn(&str, &str, u64) -> bool,
        stored: &mut HashMap<String, u64>,
        queue: &mut Vec<CableSource>,
    ) -> HashSet<String> {
        let mut changed: HashSet<String> = HashSet::new();
        while let Some(source) = queue.pop() {
            let Some(producer) = self.sampleables.get(&source.module) else {
                continue;
            };
            let Some(i) = producer.port_index(&source.port) else {
                continue;
            };
            let bit = 1u64 << i;
            if !is_bounded(&source.module, &source.port, bit) {
                continue;
            }
            let entry = stored.entry(source.module.clone()).or_default();
            if *entry & bit != 0 {
                continue;
            }
            *entry |= bit;
            changed.insert(source.module.clone());
            queue.extend(producer.bounds_sources(bit));
        }
        changed
    }

    /// Ensure bounded outputs read by external taps (such as scopes) allocate
    /// and populate bounds storage even when no downstream module reads their
    /// bounds. Main thread, before [`connect_all`](Self::connect_all).
    pub fn store_bounds_for_taps<'a>(
        &self,
        settlement: &mut Settlement,
        taps: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) {
        let outputs = &settlement.bounds.outputs;
        let stored = &mut settlement.bounds.read;
        let mut queue: Vec<CableSource> = taps
            .into_iter()
            .map(|(module, port)| CableSource {
                module: module.to_string(),
                port: port.to_string(),
            })
            .collect();
        let changed = self.propagate_stored_bounds(
            |module, port, _| outputs.contains_key(&(module.to_string(), port.to_string())),
            stored,
            &mut queue,
        );
        for id in changed {
            if let Some(module) = self.sampleables.get(&id) {
                module.make_bounded(stored.get(&id).copied().unwrap_or(0));
            }
        }
    }

    /// Settle which outputs carry bounds and give them their storage.
    ///
    /// An output is bounded when its range or params bound it, or when every
    /// input its bounds come from is bounded; it is ranged as well when one
    /// of those inputs is ranged rather than constant. Growing both sets
    /// together until nothing joins takes the least such sets, so a feedback
    /// cycle that only feeds itself never becomes bounded. A bounded output
    /// stores its bounds only when something reads them: a module that reads
    /// an input's bounds for itself, or a read output whose bounds come from
    /// it. Each module then settles the choices it makes from which of its
    /// inputs are bounded or ranged.
    ///
    /// Main thread, once the modules are constructed and before
    /// [`connect_all`](Self::connect_all): it replaces the storage cables
    /// point into.
    fn settle_bounds(&mut self) -> PatchBounds {
        let index = |module: &str, port: &str| {
            self.sampleables
                .get(module)
                .and_then(|producer| producer.port_index(port))
        };
        let mut masks = SettledMasks::default();
        loop {
            let mut grew = false;
            for (id, module) in &self.sampleables {
                let settled = MaskView {
                    masks: &masks,
                    index: &index,
                };
                let bounded = module.bounded_outputs(&settled);
                let ranged = module.ranged_outputs(&settled) & bounded;
                for (set, mask) in [(&mut masks.bounded, bounded), (&mut masks.ranged, ranged)] {
                    let entry = set.entry(id.as_str()).or_default();
                    if mask & !*entry != 0 {
                        *entry |= mask;
                        grew = true;
                    }
                }
            }
            if !grew {
                break;
            }
        }
        let outputs = masks
            .bounded
            .iter()
            .flat_map(|(id, &mask)| {
                let ranged = masks.ranged.get(id).copied().unwrap_or(0);
                let names = self.sampleables[*id].port_names();
                names
                    .iter()
                    .enumerate()
                    .filter(move |(i, _)| mask & (1 << i) != 0)
                    .map(move |(i, port)| {
                        ((id.to_string(), port.to_string()), ranged & (1 << i) != 0)
                    })
            })
            .collect();
        let mut settled = PatchBounds {
            outputs,
            read: HashMap::new(),
        };
        for module in self.sampleables.values() {
            module.settle_params(&settled);
        }
        let mut stored: HashMap<String, u64> = HashMap::new();
        let mut queue: Vec<CableSource> = self
            .sampleables
            .values()
            .flat_map(|module| module.bounds_sources(0))
            .collect();
        self.propagate_stored_bounds(
            |module, _, bit| {
                masks
                    .bounded
                    .get(module)
                    .is_some_and(|mask| mask & bit != 0)
            },
            &mut stored,
            &mut queue,
        );
        for (id, module) in &self.sampleables {
            module.make_bounded(stored.get(id).copied().unwrap_or(0));
        }
        settled.read = stored;
        settled
    }

    /// Resolve every module's cable pointers, then notify each that the patch is
    /// ready. `connect` reads raw pointers into upstream modules' output buffers,
    /// so on a hot-swap this MUST run only after `transfer_state_from` has
    /// swapped those buffers in. Allocation-free and safe on the audio thread.
    pub fn connect_all(&self) {
        for module in self.sampleables.values() {
            module.connect(self);
        }
        for module in self.sampleables.values() {
            module.on_patch_update();
        }
    }
}

/// Whether the engine reads every output of module `id` itself.
fn engine_read(id: &str) -> bool {
    use crate::types::WellKnownModule;
    [
        WellKnownModule::RootOutput,
        WellKnownModule::RootClock,
        WellKnownModule::RootInput,
        WellKnownModule::HiddenAudioIn,
    ]
    .iter()
    .any(|known| known.id() == id)
}

/// The outputs of module `id` in `connected`, as bits by port index.
fn connected_mask(id: &str, module: &dyn Sampleable, connected: &HashSet<(String, String)>) -> u64 {
    if engine_read(id) {
        return u64::MAX;
    }
    module
        .port_names()
        .iter()
        .enumerate()
        .filter(|(_, port)| connected.contains(&(id.to_string(), port.to_string())))
        .fold(0, |mask, (i, _)| mask | 1 << i)
}

/// Settle every module's channels per lane and map its inputs onto their
/// producers' physical lanes, before construction.
///
/// A `stereo` module is stereo and a `mono` one mono. A lifted module is
/// stereo when any input it reads lane by lane comes from a stereo output, so
/// the analysis grows from the stereo modules until nothing changes; a
/// feedback cycle with no stereo source stays mono. An output follows its
/// module's channels unless it has a fixed width or a single value. Each
/// module's lane count then counts sides, and its inputs are rewritten by
/// [`Connect::expand_lanes`](crate::types::Connect::expand_lanes).
fn settle_channels(
    modules: &mut [(
        String,
        String,
        crate::params::DeserializedParams,
        crate::types::ProcessingMode,
    )],
    layouts: &HashMap<String, StereoLayout>,
) -> Result<(), String> {
    use crate::types::StereoMode;
    let types: HashMap<String, String> = modules
        .iter()
        .map(|(id, module_type, ..)| (id.clone(), module_type.clone()))
        .collect();
    let mode = |id: &str| {
        types
            .get(id)
            .and_then(|module_type| layouts.get(module_type))
            .map_or(StereoMode::Mono, |layout| layout.mode)
    };
    let mut channels: HashMap<String, usize> = modules
        .iter()
        .map(|(id, _, params, _)| {
            let stereo = match mode(id) {
                StereoMode::Stereo => true,
                StereoMode::Derived => params.params.has_stereo_file(),
                StereoMode::Lift | StereoMode::Mono => false,
            };
            (id.clone(), if stereo { 2 } else { 1 })
        })
        .collect();
    let lane_cables: Vec<(String, Vec<crate::types::CableSource>)> = modules
        .iter()
        .filter(|(id, ..)| mode(id) == StereoMode::Lift)
        .map(|(id, _, params, _)| {
            let mut sink = Vec::new();
            params.params.collect_lane_cables(&mut sink);
            (id.clone(), sink)
        })
        .collect();
    let producer = |channels: &HashMap<String, usize>, module: &str, port: &str| {
        types.get(module).map_or(1, |module_type| {
            producer_channels(layouts, module_type, port, channels[module])
        })
    };
    loop {
        let mut grew = false;
        for (id, cables) in &lane_cables {
            let stereo = cables
                .iter()
                .any(|cable| producer(&channels, &cable.module, &cable.port) == 2);
            if stereo && channels[id] == 1 {
                channels.insert(id.clone(), 2);
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    let channels_of = |module: &str, port: &str| producer(&channels, module, port);
    for (id, _, params, _) in modules.iter_mut() {
        settle_module_channels(id, channels[id.as_str()], params, &channels_of)?;
    }
    Ok(())
}

/// Channels of `port` on a `module_type` module settled with `channels`: an
/// output that follows its module has its channels, any other is mono.
fn producer_channels(
    layouts: &HashMap<String, StereoLayout>,
    module_type: &str,
    port: &str,
    channels: usize,
) -> usize {
    let follows = layouts
        .get(module_type)
        .is_some_and(|layout| layout.following_ports.contains(port));
    if follows { channels } else { 1 }
}

/// Give module `id` its settled `channels`: its lane count then counts sides,
/// and its inputs read their producers' physical lanes, whose channels
/// `producer` gives by module and port.
fn settle_module_channels(
    id: &str,
    channels: usize,
    params: &mut crate::params::DeserializedParams,
    producer: &dyn Fn(&str, &str) -> usize,
) -> Result<(), String> {
    let lanes = params.lane_count.max(1);
    if lanes * channels > crate::poly::PORT_MAX_LANES {
        return Err(format!(
            "{id} is stereo with {lanes} lanes, more than the {} a stereo signal can carry",
            crate::poly::PORT_MAX_LANES / channels
        ));
    }
    params
        .params
        .expand_lanes(&crate::types::LaneExpansion { channels, producer });
    params.lane_count *= channels;
    params.channels = channels;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::types::{MessageHandler, WellKnownModule};
    use napi::Result;
    use std::alloc::{GlobalAlloc, Layout, System};
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Mutex as StdMutex, OnceLock};

    struct CountingAllocator;

    static ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);
    static TRACKING_ENABLED: AtomicUsize = AtomicUsize::new(0);
    static TRACKING_LOCK: OnceLock<StdMutex<()>> = OnceLock::new();

    #[global_allocator]
    static GLOBAL_ALLOCATOR: CountingAllocator = CountingAllocator;

    unsafe impl GlobalAlloc for CountingAllocator {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            if TRACKING_ENABLED.load(Ordering::Relaxed) != 0 {
                ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
            }
            unsafe { System.alloc(layout) }
        }

        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            unsafe { System.dealloc(ptr, layout) }
        }
    }

    fn allocation_tracking_lock() -> &'static StdMutex<()> {
        TRACKING_LOCK.get_or_init(|| StdMutex::new(()))
    }

    fn assert_message_listener_dispatch_does_not_allocate() {
        let hits = Arc::new(AtomicUsize::new(0));
        let s: Box<dyn Sampleable> = Box::new(CountingMessageSampleable {
            id: "m1".to_string(),
            hits: Arc::clone(&hits),
        });

        let mut patch = Patch::new();
        patch.sampleables.insert("m1".to_string(), s);
        patch.rebuild_message_listeners();

        let message = Message::MidiNoteOn(crate::types::MidiNoteOn {
            device: None,
            note: 60,
            velocity: 100,
            channel: 0,
        });

        let _guard = allocation_tracking_lock().lock().unwrap();
        ALLOCATIONS.store(0, Ordering::SeqCst);
        TRACKING_ENABLED.store(1, Ordering::SeqCst);
        patch.dispatch_message(&message).unwrap();
        TRACKING_ENABLED.store(0, Ordering::SeqCst);

        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(ALLOCATIONS.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn test_patch_new_has_hidden_audio_in() {
        let patch = Patch::new();
        // Patch::new() inserts HIDDEN_AUDIO_IN which is managed internally
        assert!(
            patch
                .sampleables
                .contains_key(WellKnownModule::HiddenAudioIn.id())
        );
        assert_eq!(patch.sampleables.len(), 1);
    }

    #[test]
    fn test_patch_get_output_no_root() {
        let patch = Patch::new();
        let output = patch.get_output();
        assert!(
            (output - 0.0).abs() < 0.0001,
            "No root module should return 0.0"
        );
    }

    struct DummyMessageSampleable {
        id: String,
    }

    impl Sampleable for DummyMessageSampleable {
        fn get_id(&self) -> &str {
            &self.id
        }

        fn get_module_type(&self) -> &str {
            "dummy"
        }

        fn connect(&self, _patch: &Patch) {}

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

    impl MessageHandler for DummyMessageSampleable {
        fn handled_message_tags(&self) -> &'static [MessageTag] {
            &[MessageTag::MidiNoteOn]
        }

        fn handle_message(&self, _message: &Message) -> Result<()> {
            Ok(())
        }
    }

    #[test]
    fn message_listener_index_stores_ids_only() {
        let s: Box<dyn Sampleable> = Box::new(DummyMessageSampleable {
            id: "m1".to_string(),
        });

        let mut patch = Patch::new();
        patch.sampleables.insert("m1".to_string(), s);
        patch.rebuild_message_listeners();

        assert_eq!(
            patch
                .message_listeners
                .get(&MessageTag::MidiNoteOn)
                .cloned(),
            Some(vec!["m1".to_string()])
        );
    }

    struct CountingMessageSampleable {
        id: String,
        hits: Arc<AtomicUsize>,
    }

    impl Sampleable for CountingMessageSampleable {
        fn get_id(&self) -> &str {
            &self.id
        }

        fn get_module_type(&self) -> &str {
            "counting"
        }

        fn connect(&self, _patch: &Patch) {}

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

    impl MessageHandler for CountingMessageSampleable {
        fn handled_message_tags(&self) -> &'static [MessageTag] {
            &[MessageTag::MidiNoteOn]
        }

        fn handle_message(&self, _message: &Message) -> Result<()> {
            self.hits.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
    }

    #[test]
    fn message_listener_removed_module_is_not_dispatched() {
        let hits = Arc::new(AtomicUsize::new(0));
        let s: Box<dyn Sampleable> = Box::new(CountingMessageSampleable {
            id: "m1".to_string(),
            hits: Arc::clone(&hits),
        });

        let mut patch = Patch::new();
        patch.sampleables.insert("m1".to_string(), s);
        patch.rebuild_message_listeners();

        let message = Message::MidiNoteOn(crate::types::MidiNoteOn {
            device: None,
            note: 60,
            velocity: 100,
            channel: 0,
        });

        patch.dispatch_message(&message).unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        patch.sampleables.remove("m1");
        patch.remove_message_listeners_for_module("m1");

        patch.dispatch_message(&message).unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert_eq!(
            patch
                .message_listeners
                .get(&MessageTag::MidiNoteOn)
                .map(Vec::len),
            Some(0)
        );
    }

    #[test]
    fn message_listener_dispatch_does_not_allocate() {
        const ISOLATED_ALLOC_TEST_ENV: &str = "MODULAR_CORE_ISOLATED_ALLOC_TEST";

        if std::env::var_os(ISOLATED_ALLOC_TEST_ENV).is_some() {
            assert_message_listener_dispatch_does_not_allocate();
            return;
        }

        // The allocator counter is process-global, so run the actual assertion in
        // a child test process to avoid unrelated allocations from concurrently
        // executing tests in the parent harness.
        let output = Command::new(std::env::current_exe().unwrap())
            .env(ISOLATED_ALLOC_TEST_ENV, "1")
            .arg("--exact")
            .arg("patch::tests::message_listener_dispatch_does_not_allocate")
            .arg("--nocapture")
            .arg("--test-threads=1")
            .output()
            .expect("failed to spawn isolated allocation test");

        assert!(
            output.status.success(),
            "isolated allocation test failed\nstdout:\n{}\nstderr:\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
