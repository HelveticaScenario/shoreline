use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::{
    Buffer, BufferData, LaneSum,
    poly::{PolyOutput, PolySignal},
};

// ─── $buffer (BufferWrite) ────────────────────────────────────────────────────

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct BufferWriteParams {
    #[input("signal recorded into the buffer", type = audio)]
    input: PolySignal,
    #[serde(default = "default_buffer_length")]
    #[deserr(default = default_buffer_length())]
    #[schemars(skip)]
    length: f64,
}

fn default_buffer_length() -> f64 {
    1.0
}

/// Outputs for the $buffer module.
/// Manually implements OutputStruct because the buffer field is `BufferData`,
/// not the usual `PolyOutput` / `f32` that `#[derive(Outputs)]` handles.
#[derive(JsonSchema)]
#[serde(rename_all = "camelCase")]
struct BufferWriteOutputs {
    /// Passthrough of the input signal
    sample: PolyOutput,
    /// The circular audio buffer — not a sample output, accessed via get_buffer_output
    #[serde(skip)]
    #[schemars(skip)]
    buffer: BufferData,
    /// A sample has been written, so each block start advances the cursor
    /// past the previous block.
    #[serde(skip)]
    #[schemars(skip)]
    started: bool,
    /// Channels per lane of the recording: lane `l` side `c` is buffer lane
    /// `l * channels + c`.
    #[serde(skip)]
    #[schemars(skip)]
    channels: usize,
}

impl Default for BufferWriteOutputs {
    fn default() -> Self {
        Self {
            sample: PolyOutput::default(),
            buffer: BufferData::new_zeroed(1, 1),
            started: false,
            channels: 1,
        }
    }
}

impl modular_runtime::types::OutputStruct for BufferWriteOutputs {
    fn set_all_lanes(&mut self, lanes: usize) {
        self.sample.set_lanes(lanes);
    }

    type Connected = ();

    fn connected(_mask: u64) {}

    fn schemas() -> Vec<modular_runtime::types::OutputSchema> {
        vec![modular_runtime::types::OutputSchema {
            name: "output".to_string(),
            description: "the input, passed through".to_string(),
            output_type: modular_runtime::types::OutputType::Cv,
            polyphonic: true,
            default: true,
            min_value: None,
            max_value: None,
            mono: false,
            precision: modular_runtime::types::OutputPrecision::F32,
            bounds: modular_runtime::types::BoundsKind::Unbounded,
        }]
    }

    /// Carries the recording over lane by lane and side by side; a side the
    /// old recording lacks takes its lane's left side.
    fn transfer_buffers_from(&mut self, old: &mut Self) {
        let (new_channels, old_channels) = (self.channels.max(1), old.channels.max(1));
        self.buffer.copy_overlap_from(&old.buffer, |lane| {
            (lane / new_channels) * old_channels + (lane % new_channels).min(old_channels - 1)
        });
        self.started = old.started;
    }

    fn get_buffer_output(&self, port: &str) -> Option<&BufferData> {
        match port {
            "buffer" => Some(&self.buffer),
            _ => None,
        }
    }

    fn buffer_port_names() -> Vec<String> {
        vec!["buffer".to_string()]
    }

    /// Advance the circular buffer write position past the previous block
    /// at each block start, before any per-sample `update()` runs, so
    /// `read_write_index()` is the absolute sample position of the new
    /// block's first slot (0 for the first block written) whatever the block
    /// size. `BufferWrite::update` adds `current_block_index()` for the
    /// per-slot write position.
    fn tick_buffers(&mut self, block_size: usize) {
        let frame_count = self.buffer.frame_count();
        if frame_count == 0 || !self.started {
            return;
        }
        let new_index = self.buffer.read_write_index().wrapping_add(block_size);
        self.buffer.set_write_index(new_index);
    }
}

/// Manual `{Name}BlockOutputs` companion for `BufferWriteOutputs`. Mirrors
/// what `#[derive(Outputs)]` auto-generates, but only covers the `sample`
/// port — the `buffer` field on `BufferWriteOutputs` is a `BufferData`
/// circular buffer surfaced via `get_buffer_output`, not a sample-indexed
/// output port.
struct BufferWriteBlockOutputs {
    sample: modular_runtime::block_port::BlockPort,
}

impl BufferWriteBlockOutputs {
    /// Whether any port has `precision = inherit`.
    pub(crate) const INHERITS: bool = false;

    pub(crate) fn new(block_size: usize, lane_count: usize, _inherit: bool) -> Self {
        Self {
            sample: modular_runtime::block_port::BlockPort::new(block_size, lane_count),
        }
    }

    /// No `mono` ports.
    pub(crate) fn narrow_mono_ports(&mut self, _channels: usize) {}

    #[inline]
    pub(crate) fn port_index(name: &str) -> Option<usize> {
        match name {
            "output" => Some(0),
            _ => None,
        }
    }

    #[inline]
    pub(crate) fn get_at(&self, port_idx: usize, lane: usize, index: usize) -> f32 {
        match port_idx {
            0 => self.sample.get(index, lane),
            _ => 0.0,
        }
    }

    #[inline]
    pub(crate) fn get_at_f64(&self, port_idx: usize, lane: usize, index: usize) -> f64 {
        self.get_at(port_idx, lane, index) as f64
    }

    pub(crate) fn same_layout(&self, _other: &Self) -> bool {
        true
    }

    #[inline]
    pub(crate) fn lanes_at(&self, port_idx: usize) -> usize {
        match port_idx {
            0 => self.sample.lanes(),
            _ => 0,
        }
    }

    #[inline]
    pub(crate) fn follows_lanes(port_idx: usize) -> bool {
        port_idx == 0
    }

    #[inline]
    pub(crate) fn data_at(&self, port_idx: usize) -> Option<(*const f32, usize, usize)> {
        match port_idx {
            0 => Some((self.sample.as_ptr(), self.sample.lanes(), 1)),
            _ => None,
        }
    }

    pub(crate) fn copy_from_inner(&mut self, inner: &BufferWriteOutputs, slot: usize) {
        for lane in 0..self.sample.lanes() {
            self.sample.set(slot, lane, inner.sample.get_cycling(lane));
        }
    }

    pub(crate) fn make_bounded(&mut self, _mask: u64) {}

    pub(crate) fn start_bounds_block(&mut self) {}

    pub(crate) fn bounds_written(&self, _end: usize) -> bool {
        true
    }

    pub(crate) fn get_bounds_at(
        &self,
        _port_idx: usize,
        _ch: usize,
        _index: usize,
    ) -> modular_runtime::bounds::Bounds {
        modular_runtime::bounds::Bounds::UNBOUNDED
    }

    pub(crate) fn port_bounds(
        &self,
        _port_idx: usize,
        _processed: *const std::cell::Cell<usize>,
        _live: bool,
    ) -> modular_runtime::bounds::PortBounds {
        modular_runtime::bounds::PortBounds::Unbounded
    }

    pub(crate) const INPUT_BOUNDED_PORTS: u64 = 0;

    pub(crate) const PORT_NAMES: &'static [&'static str] = &["output"];

    pub(crate) fn settled_mask(_inputs_settled: bool) -> u64 {
        0
    }
}

#[derive(Default)]
struct BufferWriteState {}

const BUFFER_DOCS: ModuleDocs = ModuleDocs {
    summary: "Recording loop for delays",
    description: "Continuously records a signal into a loop the given number of \
                  seconds long, for `$delayRead` and `$bufRead` to play back. On its \
                  own it makes no sound.",
    categories: &[ReferenceCategory::Effect, ReferenceCategory::Utility],
    sections: &[],
    examples: &[DocExample {
        title: "Echo tap",
        code: r#"
            const voice = $saw($`c3 eb3 g3 ~`).amp(
              $perc($clock._beatTrigger, { decay: 0.15 }),
            )
            melody: voice
            melody2: $delayRead($buffer(voice, 1), 0.375).amp(2.5)
        "#,
    }],
};

#[module(
    name = "$buffer",
    docs = BUFFER_DOCS,
    has_init,
    args(input, length)
)]
pub struct BufferWrite {
    params: BufferWriteParams,
    outputs: BufferWriteOutputs,
    state: BufferWriteState,
}

impl BufferWrite {
    fn init(&mut self, sample_rate: f32) {
        let frame_count = (self.params.length * sample_rate as f64).ceil() as usize;
        let lane_count = self._lane_count.max(1);
        self.outputs.buffer = BufferData::new_zeroed(lane_count, frame_count);
        self.outputs.channels = self.channels();
    }

    fn update(&mut self, _sample_rate: f32) {
        let lanes = self.lane_count();
        let frame_count = self.outputs.buffer.frame_count();

        if frame_count == 0 {
            for lane in 0..lanes {
                self.outputs
                    .sample
                    .set(lane, self.params.input.get_value(lane));
            }
            return;
        }

        // `tick_buffers` set the write cursor to this block's first slot at
        // the block boundary, so slot `i` writes at `read_write_index() + i`.
        self.outputs.started = true;
        let base = self.outputs.buffer.read_write_index();
        let offset = self.current_block_index();
        let frame = base.wrapping_add(offset) % frame_count;
        let buffer_lanes = self.outputs.buffer.lane_count();

        for lane in 0..lanes {
            let input_val = self.params.input.get_value(lane);
            if lane < buffer_lanes {
                self.outputs.buffer.write(lane, frame, input_val);
            }
            self.outputs.sample.set(lane, input_val);
        }
    }
}

message_handlers!(impl BufferWrite {});

fn buf_read_derive_lane_count(params: &BufReadParams) -> usize {
    params.buffer.lane_count()
}

fn read_interpolated(buffer: &Buffer, lane: usize, frame: f32) -> f32 {
    if !frame.is_finite() {
        return 0.0;
    }

    let frame_count = buffer.frame_count();
    if frame_count == 0 {
        return 0.0;
    }

    let max_frame = (frame_count - 1) as f32;
    if frame < 0.0 || frame > max_frame {
        return 0.0;
    }

    let left = frame.floor() as usize;
    let frac = frame - left as f32;
    if frac <= f32::EPSILON {
        return buffer.read(lane, left);
    }

    let i0 = left.saturating_sub(1);
    let i1 = left;
    let i2 = (left + 1).min(frame_count - 1);
    let i3 = (left + 2).min(frame_count - 1);

    let y0 = buffer.read(lane, i0);
    let y1 = buffer.read(lane, i1);
    let y2 = buffer.read(lane, i2);
    let y3 = buffer.read(lane, i3);

    let c0 = y1;
    let c1 = 0.5 * (y2 - y0);
    let c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
    let c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);

    ((c3 * frac + c2) * frac + c1) * frac + c0
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct BufReadParams {
    #[input("buffer to read, from a `$buffer`")]
    buffer: Buffer,
    #[input(
        "read position: 0 the start of the buffer, 5 the end; wraps past either end",
        type = control,
        default = 0.0,
        range = (0.0, 5.0),
    )]
    frame: LaneSum,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct BufReadOutputs {
    #[output(
        "output",
        "one lane per buffer lane, read at the position",
        type = cv,
        default
    )]
    sample: PolyOutput,
}

const BUF_READ_DOCS: ModuleDocs = ModuleDocs {
    summary: "Read a buffer by position",
    description: "Plays a `$buffer` from a position you choose rather than a fixed \
                  time behind the recording. Sweep the position to scrub through what \
                  was recorded, like moving a tape by hand.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[DocExample {
        title: "Scrubbing a recorded phrase",
        code: r#"
            const phrase = $buffer($saw($`c3 e3 g3 b3`), 2)
            melody: $bufRead(phrase, $sine('0.1hz').range(0, 5))
        "#,
    }],
};

#[module(name = "$bufRead", docs = BUF_READ_DOCS, lanes_derive = buf_read_derive_lane_count, args(buffer, frame))]
pub struct BufRead {
    outputs: BufReadOutputs,
    params: BufReadParams,
}

impl BufRead {
    fn update(&mut self, _sample_rate: f32) {
        let frame_count = self.params.buffer.frame_count() as f32;
        let channels = self.channels();
        let frames = [0, 1]
            .map(|side| (self.params.frame.get_side(side).rem_euclid(5.0) / 5.0) * frame_count);
        let lanes = self.lane_count();

        for lane in 0..lanes {
            let buf_lane = self.params.buffer.lane_for(lane, channels);
            let value = read_interpolated(&self.params.buffer, buf_lane, frames[lane % channels]);
            self.outputs.sample.set(lane, value);
        }
    }
}

message_handlers!(impl BufRead {});

#[cfg(test)]
mod tests {
    use super::*;

    use modular_runtime::{
        BufferData, Patch,
        types::{Connect, OutputStruct, Signal},
    };

    fn mono(value: f32) -> LaneSum {
        LaneSum::from_poly(PolySignal::mono(Signal::Volts(value)))
    }

    struct MockBufferOwner {
        id: String,
        buffer: BufferData,
    }

    impl modular_runtime::types::MessageHandler for MockBufferOwner {}

    impl modular_runtime::types::Sampleable for MockBufferOwner {
        fn get_id(&self) -> &str {
            &self.id
        }
        fn get_module_type(&self) -> &str {
            "$buffer"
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
        fn get_buffer_output(&self, port: &str) -> Option<&BufferData> {
            match port {
                "buffer" => Some(&self.buffer),
                _ => None,
            }
        }
    }

    const MOCK_BUFFER_MODULE_ID: &str = "test-buffer-owner";
    const MOCK_BUFFER_PORT: &str = "buffer";

    fn make_connected_buffer(samples: Vec<Vec<f32>>) -> (Patch, Buffer) {
        let lanes = samples.len();
        let mut patch = Patch::new();

        let owner = MockBufferOwner {
            id: MOCK_BUFFER_MODULE_ID.to_string(),
            buffer: BufferData::from_samples(samples),
        };
        patch
            .sampleables
            .insert(MOCK_BUFFER_MODULE_ID.to_string(), Box::new(owner));

        let mut buffer = Buffer::new(
            MOCK_BUFFER_MODULE_ID.to_string(),
            MOCK_BUFFER_PORT.to_string(),
            lanes,
        );
        buffer.connect(&patch);
        (patch, buffer)
    }

    fn make_buf_read(params: BufReadParams) -> BufRead {
        let lanes = buf_read_derive_lane_count(&params);
        let mut outputs = BufReadOutputs::default();
        outputs.set_all_lanes(lanes);
        BufRead {
            params,
            outputs,
            _lane_count: lanes,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    #[test]
    fn buf_read_lane_count_matches_buffer_lanes() {
        let params = BufReadParams {
            buffer: Buffer::new("some-module".to_string(), "buffer".to_string(), 2),
            frame: mono(0.0),
        };

        assert_eq!(buf_read_derive_lane_count(&params), 2);
    }

    #[test]
    fn buf_read_outputs_all_buffer_lanes() {
        // 0-5V maps across the full buffer length. With 2 frames, 2.5V = frame 1.0.
        // Lane 0: [1.0, 3.0], Lane 1: [2.0, 4.0]
        // At frame 1.0: lane0=3.0, lane1=4.0
        let (_patch, buffer) = make_connected_buffer(vec![vec![1.0, 3.0], vec![2.0, 4.0]]);
        let mut module = make_buf_read(BufReadParams {
            buffer,
            frame: mono(2.5), // 2.5V = midpoint of 0-5V range = frame 1.0
        });

        module.update(48_000.0);

        assert_eq!(module.outputs.sample.lanes(), 2);
        assert!((module.outputs.sample.get(0) - 3.0).abs() < 1e-6);
        assert!((module.outputs.sample.get(1) - 4.0).abs() < 1e-6);
    }

    #[test]
    fn buf_read_returns_zero_out_of_range() {
        let (_patch, buffer) = make_connected_buffer(vec![vec![1.0, 3.0], vec![2.0, 4.0]]);
        let mut module = make_buf_read(BufReadParams {
            buffer,
            frame: mono(9.0),
        });

        module.update(48_000.0);

        assert_eq!(module.outputs.sample.get(0), 0.0);
        assert_eq!(module.outputs.sample.get(1), 0.0);
    }

    // ─── BufferWrite integration tests ───────────────────────────────────────

    use modular_runtime::params::DeserializedParams;
    use modular_runtime::types::Sampleable;

    const SAMPLE_RATE: f32 = 48000.0;

    fn make_module(module_type: &str, id: &str, params: serde_json::Value) -> Box<dyn Sampleable> {
        let mut constructors = std::collections::HashMap::new();
        crate::install_constructors(&mut constructors);
        let mut deserializers = std::collections::HashMap::new();
        crate::install_params_deserializers(&mut deserializers);
        let deserializer = deserializers
            .get(module_type)
            .unwrap_or_else(|| panic!("no params deserializer for '{module_type}'"));
        let cached = deserializer(params)
            .unwrap_or_else(|e| panic!("params deserialization for '{module_type}' failed: {e}"));
        let deserialized = DeserializedParams {
            params: cached.params,
            lane_count: cached.lane_count,
            f64_inputs: false,
            channels: 1,
        };
        constructors
            .get(module_type)
            .unwrap_or_else(|| panic!("no constructor for '{module_type}'"))(
            id,
            SAMPLE_RATE,
            deserialized,
            TEST_BLOCK_SIZE,
            modular_runtime::types::ProcessingMode::Block,
        )
        .unwrap_or_else(|e| panic!("constructor for '{module_type}' failed: {e}"))
    }

    /// Block size used at construction by every test in this module. Bumping
    /// this exercises the wrapper's per-block dispatch — `Stepper` walks all
    /// `TEST_BLOCK_SIZE` slots between `start_block` calls.
    const TEST_BLOCK_SIZE: usize = 1;

    struct Stepper {
        slot: usize,
    }

    impl Stepper {
        fn new() -> Self {
            Self {
                slot: TEST_BLOCK_SIZE,
            }
        }

        fn tick(&mut self, module: &dyn Sampleable) -> usize {
            if self.slot >= TEST_BLOCK_SIZE {
                module.start_block();
                module.ensure_processed();
                self.slot = 0;
            }
            let s = self.slot;
            self.slot += 1;
            s
        }
    }

    #[test]
    fn buffer_write_passthrough_matches_input() {
        let module = make_module(
            "$buffer",
            "bw-passthrough",
            serde_json::json!({ "input": 3.0, "length": 0.01 }),
        );

        let mut s = Stepper::new();
        let slot = s.tick(module.as_ref());
        let value = module.get_value_at("output", 0, slot);
        assert!(
            (value - 3.0).abs() < 1e-6,
            "expected passthrough of 3.0, got {value}",
        );
    }

    #[test]
    fn buffer_write_increments_write_index() {
        let module = make_module(
            "$buffer",
            "bw-index",
            serde_json::json!({ "input": 1.0, "length": 0.01 }),
        );

        // Drive complete blocks so the assertion stays exact regardless of
        // TEST_BLOCK_SIZE — every block writes `TEST_BLOCK_SIZE` samples.
        let blocks = 10;
        let n = blocks * TEST_BLOCK_SIZE;
        let mut s = Stepper::new();
        for _ in 0..n {
            s.tick(module.as_ref());
        }

        let buffer = module
            .get_buffer_output("buffer")
            .expect("no buffer output");
        assert_eq!(
            buffer.read_write_index(),
            n - TEST_BLOCK_SIZE,
            "write_index should be the current block's first sample position"
        );
    }

    #[test]
    fn buffer_write_writes_to_buffer() {
        let input_val = 7.5;
        let module = make_module(
            "$buffer",
            "bw-write",
            serde_json::json!({ "input": input_val, "length": 0.01 }),
        );

        let mut s = Stepper::new();
        s.tick(module.as_ref());

        let buffer = module
            .get_buffer_output("buffer")
            .expect("no buffer output");
        let frame = buffer.read_write_index() % buffer.frame_count();
        let written = buffer.read(0, frame);
        assert!(
            (written - input_val as f32).abs() < 1e-6,
            "expected buffer[0][{frame}] = {input_val}, got {written}"
        );
    }

    #[test]
    fn buffer_write_wraps_circularly() {
        // At 48 kHz, length=0.0001s → frame_count = ceil(48000 * 0.0001) = ceil(4.8) = 5
        let module = make_module(
            "$buffer",
            "bw-wrap",
            serde_json::json!({ "input": 1.0, "length": 0.0001 }),
        );

        let buffer = module
            .get_buffer_output("buffer")
            .expect("no buffer output");
        let frame_count = buffer.frame_count();
        assert_eq!(frame_count, 5, "expected 5 frames for 0.0001s at 48kHz");

        // Step more than frame_count times to force wrapping
        let total_steps = frame_count + 3;
        let mut s = Stepper::new();
        for _ in 0..total_steps {
            s.tick(module.as_ref());
        }

        // write_index keeps counting past frame_count (no modular reset): the
        // absolute position of the current block's first sample.
        let write_index = buffer.read_write_index();
        let expected = total_steps - TEST_BLOCK_SIZE;
        assert_eq!(
            write_index, expected,
            "write_index should be {expected}, got {write_index}"
        );

        let last_frame = write_index % frame_count;
        let value = buffer.read(0, last_frame);
        assert!(
            (value - 1.0).abs() < 1e-6,
            "expected latest written frame to contain 1.0, got {value}"
        );

        // All frames should contain 1.0 since we've written more than frame_count times
        // with a constant input of 1.0
        for frame in 0..frame_count {
            let v = buffer.read(0, frame);
            assert!(
                (v - 1.0).abs() < 1e-6,
                "expected buffer[0][{frame}] = 1.0, got {v}"
            );
        }
    }
}
