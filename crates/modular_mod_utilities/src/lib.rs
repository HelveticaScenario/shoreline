#[macro_use]
extern crate modular_derive;

use std::collections::HashMap;

use modular_runtime::module_state::ModuleStateBuilder;
use modular_runtime::params::ParamsDeserializer;
use modular_runtime::types::{Module, ModuleSchema, SampleableConstructor};

pub mod add_hz;
pub mod adsr;
pub mod amp;
pub mod arithmetic;
pub mod bars;
pub mod buffer;
pub use modular_dsp_common::chord_naming;
pub mod clamp;
pub mod clock_divider;
pub mod coin_flip;
pub mod crossfade;
pub mod curve;
pub mod delay;
pub mod env_follower;
pub mod erratic;
pub mod gain;
pub mod hold;
pub mod hz;
pub mod inversion;
pub mod lag;
pub mod logic;
pub mod math;
pub mod motion_follower;
pub mod mul_hz;
mod operator;
pub mod percussion_envelope;
pub mod pianoroll;
pub mod quantizer;
pub mod remap;
pub mod round;
pub mod sample_and_hold;
pub use modular_dsp_common::scale;
pub use modular_dsp_common::scale_names;
pub mod scan;
pub mod smooth_control;
pub mod spread;
pub mod track_gate;
pub mod unison;
pub mod v_to_hz;
pub mod video_playhead;
pub mod video_tap;
pub mod wrap;

// Re-export useful types
pub use modular_dsp_common::utils::SchmittTrigger;
pub use scale::{FixedRoot, ScaleSpec};

pub fn install_constructors(map: &mut HashMap<String, SampleableConstructor>) {
    add_hz::AddHz::install_constructor(map);
    adsr::Adsr::install_constructor(map);
    arithmetic::Add::install_constructor(map);
    arithmetic::Sub::install_constructor(map);
    arithmetic::Mul::install_constructor(map);
    arithmetic::Div::install_constructor(map);
    arithmetic::Exp::install_constructor(map);
    bars::Bars::install_constructor(map);
    round::Round::install_constructor(map);
    round::Floor::install_constructor(map);
    round::Ceil::install_constructor(map);
    buffer::BufRead::install_constructor(map);
    buffer::BufferWrite::install_constructor(map);
    clamp::Clamp::install_constructor(map);
    clock_divider::ClockDivider::install_constructor(map);
    coin_flip::CoinFlip::install_constructor(map);
    scan::Scan::install_constructor(map);
    curve::Curve::install_constructor(map);
    delay::DelayRead::install_constructor(map);
    env_follower::EnvFollower::install_constructor(map);
    erratic::Erratic::install_constructor(map);
    hold::Hold::install_constructor(map);
    lag::LagProcessor::install_constructor(map);
    logic::RisingEdgeDetector::install_constructor(map);
    logic::FallingEdgeDetector::install_constructor(map);
    math::Math::install_constructor(map);
    motion_follower::MotionFollower::install_constructor(map);
    mul_hz::MulHz::install_constructor(map);
    hz::Hz::install_constructor(map);
    inversion::Inversion::install_constructor(map);
    remap::Remap::install_constructor(map);
    sample_and_hold::SampleAndHold::install_constructor(map);
    sample_and_hold::TrackAndHold::install_constructor(map);
    percussion_envelope::PercussionEnvelope::install_constructor(map);
    quantizer::Quantizer::install_constructor(map);
    amp::Amp::install_constructor(map);
    crossfade::Crossfade::install_constructor(map);
    gain::Gain::install_constructor(map);
    smooth_control::SmoothControl::install_constructor(map);
    track_gate::TrackGate::install_constructor(map);
    spread::Spread::install_constructor(map);
    unison::Unison::install_constructor(map);
    v_to_hz::VToHz::install_constructor(map);
    video_playhead::VideoPlayhead::install_constructor(map);
    video_tap::VideoTap::install_constructor(map);
    pianoroll::Pianoroll::install_constructor(map);
    wrap::Wrap::install_constructor(map);
}

pub fn install_params_deserializers(map: &mut HashMap<String, ParamsDeserializer>) {
    add_hz::AddHz::install_params_deserializer(map);
    adsr::Adsr::install_params_deserializer(map);
    arithmetic::Add::install_params_deserializer(map);
    arithmetic::Sub::install_params_deserializer(map);
    arithmetic::Mul::install_params_deserializer(map);
    arithmetic::Div::install_params_deserializer(map);
    arithmetic::Exp::install_params_deserializer(map);
    bars::Bars::install_params_deserializer(map);
    round::Round::install_params_deserializer(map);
    round::Floor::install_params_deserializer(map);
    round::Ceil::install_params_deserializer(map);
    buffer::BufRead::install_params_deserializer(map);
    buffer::BufferWrite::install_params_deserializer(map);
    clamp::Clamp::install_params_deserializer(map);
    clock_divider::ClockDivider::install_params_deserializer(map);
    coin_flip::CoinFlip::install_params_deserializer(map);
    scan::Scan::install_params_deserializer(map);
    curve::Curve::install_params_deserializer(map);
    delay::DelayRead::install_params_deserializer(map);
    env_follower::EnvFollower::install_params_deserializer(map);
    erratic::Erratic::install_params_deserializer(map);
    hold::Hold::install_params_deserializer(map);
    lag::LagProcessor::install_params_deserializer(map);
    logic::RisingEdgeDetector::install_params_deserializer(map);
    logic::FallingEdgeDetector::install_params_deserializer(map);
    math::Math::install_params_deserializer(map);
    motion_follower::MotionFollower::install_params_deserializer(map);
    mul_hz::MulHz::install_params_deserializer(map);
    hz::Hz::install_params_deserializer(map);
    inversion::Inversion::install_params_deserializer(map);
    remap::Remap::install_params_deserializer(map);
    sample_and_hold::SampleAndHold::install_params_deserializer(map);
    sample_and_hold::TrackAndHold::install_params_deserializer(map);
    percussion_envelope::PercussionEnvelope::install_params_deserializer(map);
    quantizer::Quantizer::install_params_deserializer(map);
    amp::Amp::install_params_deserializer(map);
    crossfade::Crossfade::install_params_deserializer(map);
    gain::Gain::install_params_deserializer(map);
    smooth_control::SmoothControl::install_params_deserializer(map);
    track_gate::TrackGate::install_params_deserializer(map);
    spread::Spread::install_params_deserializer(map);
    unison::Unison::install_params_deserializer(map);
    v_to_hz::VToHz::install_params_deserializer(map);
    video_playhead::VideoPlayhead::install_params_deserializer(map);
    video_tap::VideoTap::install_params_deserializer(map);
    pianoroll::Pianoroll::install_params_deserializer(map);
    wrap::Wrap::install_params_deserializer(map);
}

/// Register the per-module editor-state builders for this category.
pub fn install_module_state_builders(map: &mut HashMap<String, ModuleStateBuilder>) {
    map.insert(
        <pianoroll::Pianoroll as Module>::MODULE_TYPE.to_string(),
        pianoroll::pianoroll_state_builder,
    );
}

pub fn schemas() -> Vec<ModuleSchema> {
    vec![
        add_hz::AddHz::get_schema(),
        adsr::Adsr::get_schema(),
        arithmetic::Add::get_schema(),
        arithmetic::Sub::get_schema(),
        arithmetic::Mul::get_schema(),
        arithmetic::Div::get_schema(),
        arithmetic::Exp::get_schema(),
        bars::Bars::get_schema(),
        round::Round::get_schema(),
        round::Floor::get_schema(),
        round::Ceil::get_schema(),
        buffer::BufRead::get_schema(),
        buffer::BufferWrite::get_schema(),
        clamp::Clamp::get_schema(),
        clock_divider::ClockDivider::get_schema(),
        coin_flip::CoinFlip::get_schema(),
        scan::Scan::get_schema(),
        curve::Curve::get_schema(),
        delay::DelayRead::get_schema(),
        env_follower::EnvFollower::get_schema(),
        erratic::Erratic::get_schema(),
        hold::Hold::get_schema(),
        lag::LagProcessor::get_schema(),
        logic::RisingEdgeDetector::get_schema(),
        logic::FallingEdgeDetector::get_schema(),
        math::Math::get_schema(),
        motion_follower::MotionFollower::get_schema(),
        mul_hz::MulHz::get_schema(),
        hz::Hz::get_schema(),
        inversion::Inversion::get_schema(),
        remap::Remap::get_schema(),
        sample_and_hold::SampleAndHold::get_schema(),
        sample_and_hold::TrackAndHold::get_schema(),
        percussion_envelope::PercussionEnvelope::get_schema(),
        quantizer::Quantizer::get_schema(),
        amp::Amp::get_schema(),
        crossfade::Crossfade::get_schema(),
        gain::Gain::get_schema(),
        smooth_control::SmoothControl::get_schema(),
        track_gate::TrackGate::get_schema(),
        spread::Spread::get_schema(),
        unison::Unison::get_schema(),
        v_to_hz::VToHz::get_schema(),
        video_playhead::VideoPlayhead::get_schema(),
        video_tap::VideoTap::get_schema(),
        pianoroll::Pianoroll::get_schema(),
        wrap::Wrap::get_schema(),
    ]
}
