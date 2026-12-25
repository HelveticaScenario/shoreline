//! Playback position of a `$v.video` source in seconds, carried as f64.

use std::ops::Range;

use deserr::Deserr;
use schemars::JsonSchema;

use modular_runtime::module_docs::ModuleDocs;
use modular_runtime::param_errors::ModuleParamErrors;
use modular_runtime::poly::PolyOutput;
use modular_runtime::reference_category::ReferenceCategory;

#[params]
#[derive(Clone, Deserr, JsonSchema, Connect, LaneCount)]
#[serde(rename_all = "camelCase")]
#[deserr(rename_all = camelCase, deny_unknown_fields, validate = video_playhead_validate_params -> ModuleParamErrors)]
struct VideoPlayheadParams {
    #[input("current playback position of the video, in seconds")]
    #[serde(default)]
    #[deserr(default)]
    value: f64,
}

fn video_playhead_validate_params(
    params: VideoPlayheadParams,
    _location: deserr::ValuePointerRef,
) -> Result<VideoPlayheadParams, ModuleParamErrors> {
    if (params.value as f32).is_finite() {
        return Ok(params);
    }
    let mut errors = ModuleParamErrors::default();
    errors.add(
        "value".to_string(),
        "value must be finite and within the f32 range".to_string(),
    );
    Err(errors)
}

#[derive(Outputs, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct VideoPlayheadOutputs {
    #[output(
        "output",
        "the video's current playback position, in seconds",
        type = cv,
        precision = f64,
        default
    )]
    sample: PolyOutput,
}

const VIDEO_PLAYHEAD_DOCS: ModuleDocs = ModuleDocs {
    summary: "Video playback position",
    description: "Publishes a video's playback position in seconds. Reach it through \
                  `$v.video(...)._playhead` rather than creating one directly.",
    categories: &[ReferenceCategory::Utility],
    sections: &[],
    examples: &[],
};

#[module(name = "_videoPlayhead", stereo = mono, docs = VIDEO_PLAYHEAD_DOCS, args(value), block)]
pub struct VideoPlayhead {
    outputs: VideoPlayheadOutputs,
    params: VideoPlayheadParams,
}

impl VideoPlayhead {
    fn update(&mut self, _sample_rate: f32) {
        self.outputs.sample.set_f64(0, self.params.value);
    }

    fn process_block(
        &mut self,
        outputs: &mut VideoPlayheadBlockOutputs,
        range: Range<usize>,
        _sample_rate: f32,
    ) -> Option<()> {
        let value = self.params.value;
        for i in range {
            outputs.sample.set_f64(i, 0, value);
        }
        Some(())
    }
}

message_handlers!(impl VideoPlayhead {});

#[cfg(test)]
mod tests {
    use super::*;
    use modular_runtime::types::OutputStruct;

    const SR: f32 = 48_000.0;

    fn make(value: f64) -> VideoPlayhead {
        let mut outputs = VideoPlayheadOutputs::default();
        outputs.set_all_lanes(1);
        outputs.make_f64_outputs(false);
        VideoPlayhead {
            params: VideoPlayheadParams { value },
            outputs,
            _lane_count: 1,
            _channels: 1,
            _block_index: Default::default(),
            _connected: Default::default(),
        }
    }

    #[test]
    fn preserves_f64_precision_beyond_f32() {
        let exact = 100_000.0 + 1.0 / 3.0;
        assert_ne!(exact as f32 as f64, exact);

        let mut module = make(exact);
        module.update(SR);
        assert_eq!(module.outputs.sample.get_f64(0), exact);

        let mut block = VideoPlayheadBlockOutputs::new(16, 1, false);
        assert!(module.process_block(&mut block, 0..16, SR).is_some());
        for i in 0..16 {
            assert!((block.sample.get_f64(i, 0) - exact).abs() < 1e-9);
        }
    }

    #[test]
    fn rejects_non_finite_and_out_of_range_values() {
        let loc = deserr::ValuePointerRef::Origin;
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1e40, -1e40] {
            assert!(
                video_playhead_validate_params(VideoPlayheadParams { value: bad }, loc).is_err(),
                "expected {bad} to be rejected"
            );
        }
        assert!(video_playhead_validate_params(VideoPlayheadParams { value: 12.5 }, loc).is_ok());
    }
}
