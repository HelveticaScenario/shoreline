use deserr::Deserr;
use schemars::JsonSchema;

use std::ops::Range;

use modular_dsp_common::utils::{hz_to_voct, sanitize};
use modular_runtime::block_input::{InputScratch, OptionBlockInput};
use modular_runtime::module_docs::{DocExample, ModuleDocs};
use modular_runtime::poly::{PolyOutput, PolySignal, PolySignalExt};
use modular_runtime::reference_category::ReferenceCategory;
use modular_runtime::types::Signal;

/// Tempo and meter when `bpm` and `barLength` are unconnected: the clock's
/// defaults.
const DEFAULT_BPM: f32 = 120.0;
const DEFAULT_BAR_LENGTH: f32 = 4.0;
/// Shortest period converted to V/Oct, keeping `1 / seconds` finite at 0.
const MIN_SECONDS: f32 = 1e-4;
/// Lowest frequency converted to V/Oct, keeping `hz_to_voct` away from log2(≤0).
const MIN_HZ: f32 = 1e-4;

fn default_bars() -> PolySignal {
    PolySignal::mono(Signal::Volts(1.0))
}

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields)]
struct BarsParams {
    #[input(
        "duration in bars: `1 / 4` a quarter note in 4/4, `3 / 16` a dotted eighth",
        type = control,
        default = 1.0,
        range = (0.0, ..),
        control_range = (0.0, 4.0),
    )]
    #[serde(default = "default_bars")]
    #[deserr(default = default_bars())]
    bars: PolySignal,
    /// Transport tempo in BPM.
    #[default_connection(module = RootClock, port = "tempo", lane = 0)]
    #[deserr(skip)]
    #[schemars(skip)]
    bpm: Option<PolySignal>,
    /// Transport bar length in quarter notes.
    #[default_connection(module = RootClock, port = "barLength", lane = 0)]
    #[deserr(skip)]
    #[schemars(skip)]
    bar_length: Option<PolySignal>,
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct BarsOutputs {
    #[output("seconds", "duration in seconds", type = cv, default)]
    seconds: PolyOutput,
    #[output(
        "freq",
        "frequency whose period is that duration",
        type = pitch
    )]
    freq: PolyOutput,
}

/// Seconds per bar from transport BPM and quarter notes per bar.
#[inline(always)]
fn bar_seconds(bpm: f32, bar_length: f32) -> f32 {
    sanitize(bar_length).max(0.01) * 60.0 / sanitize(bpm).max(1.0)
}

/// Duration in seconds for `bars` at `bar_secs` seconds per bar, clamped at 0.
#[inline(always)]
fn to_seconds(bars: f32, bar_secs: f32) -> f32 {
    sanitize(bars).max(0.0) * bar_secs
}

/// V/Oct pitch whose period is `seconds`, floored so zero and very long
/// durations stay finite.
#[inline(always)]
fn to_freq(seconds: f32) -> f32 {
    hz_to_voct((1.0 / seconds.max(MIN_SECONDS)).max(MIN_HZ))
}

const BARS_DOCS: ModuleDocs = ModuleDocs {
    summary: "Bars to seconds and pitch",
    description: "Converts a fraction of bars at the transport's tempo and time \
                  signature into a duration in seconds (`_seconds`) and the V/Oct \
                  frequency whose period is that duration (`_freq`). Plugged directly \
                  into a pitch or frequency input it gives `_freq`; everywhere else \
                  it gives `_seconds`.",
    categories: &[ReferenceCategory::Sequencer, ReferenceCategory::Pitch],
    sections: &[],
    examples: &[
        DocExample {
            title: "Tempo-synced LFO on a filter",
            code: "bass: $saw('c2').lpf($sine($bars(1 / 2)).range('c3', 'c6'))",
        },
        DocExample {
            title: "Synced envelope decay and delay time",
            code: r#"
                lead: $saw($`c4 eb4 g4 bb4`)
                  .amp($perc($`0*4`, { decay: $bars(1 / 8) }))
                  .delay($bars(3 / 16), { feedback: 2.5 })
            "#,
        },
    ],
};

#[module(name = "$bars", docs = BARS_DOCS, args(bars), block)]
pub struct Bars {
    outputs: BarsOutputs,
    params: BarsParams,
}

impl Bars {
    fn update(&mut self, _sample_rate: f32) {
        let connected = self.connected();
        if !connected.seconds && !connected.freq {
            return;
        }
        let bpm = self.params.bpm.value_or(0, DEFAULT_BPM);
        let bar_length = self.params.bar_length.value_or(0, DEFAULT_BAR_LENGTH);
        let bar_secs = bar_seconds(bpm, bar_length);
        for i in 0..self.lane_count() {
            let seconds = to_seconds(self.params.bars.get_value(i), bar_secs);
            if connected.seconds {
                self.outputs.seconds.set(i, seconds);
            }
            if connected.freq {
                self.outputs.freq.set(i, to_freq(seconds));
            }
        }
    }

    fn process_block(
        &mut self,
        outputs: &mut BarsBlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let lanes = self.lane_count();
        let connected = self.connected();
        if lanes == 0 || (!connected.seconds && !connected.freq) {
            return Some(());
        }
        let mut bars_scratch = InputScratch::new();
        let mut bpm_scratch = InputScratch::new();
        let mut bar_length_scratch = InputScratch::new();
        let bars = self
            .params
            .bars
            .block_input(range.clone(), lanes, &mut bars_scratch)?;
        let bpm =
            self.params
                .bpm
                .block_input_or(range.clone(), 1, DEFAULT_BPM, &mut bpm_scratch)?;
        let bar_length = self.params.bar_length.block_input_or(
            range.clone(),
            1,
            DEFAULT_BAR_LENGTH,
            &mut bar_length_scratch,
        )?;

        if connected.seconds && connected.freq {
            let sec_slots = outputs.seconds.slots_mut(range.clone());
            let freq_slots = outputs.freq.slots_mut(range.clone());
            for ((i, sec_row), freq_row) in range
                .zip(sec_slots.chunks_exact_mut(lanes))
                .zip(freq_slots.chunks_exact_mut(lanes))
            {
                let bar_secs = bar_seconds(bpm.row(i)[0], bar_length.row(i)[0]);
                let src = bars.row(i);
                for lane in 0..lanes {
                    let seconds = to_seconds(src[lane], bar_secs);
                    sec_row[lane] = seconds;
                    freq_row[lane] = to_freq(seconds);
                }
            }
        } else if connected.seconds {
            for (i, sec_row) in range
                .clone()
                .zip(outputs.seconds.slots_mut(range).chunks_exact_mut(lanes))
            {
                let bar_secs = bar_seconds(bpm.row(i)[0], bar_length.row(i)[0]);
                let src = bars.row(i);
                for lane in 0..lanes {
                    sec_row[lane] = to_seconds(src[lane], bar_secs);
                }
            }
        } else {
            for (i, freq_row) in range
                .clone()
                .zip(outputs.freq.slots_mut(range).chunks_exact_mut(lanes))
            {
                let bar_secs = bar_seconds(bpm.row(i)[0], bar_length.row(i)[0]);
                let src = bars.row(i);
                for lane in 0..lanes {
                    let seconds = to_seconds(src[lane], bar_secs);
                    freq_row[lane] = to_freq(seconds);
                }
            }
        }
        Some(())
    }
}

message_handlers!(impl Bars {});
