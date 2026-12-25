//! Every registered module constructs from its minimal params and renders.

use modular_core::dsp::get_constructors;
use serde_json::json;

mod common;
use common::*;
#[path = "../../modular_mod_mi/tests/dx7_common/mod.rs"]
mod dx7_common;
use dx7_common::plaits_voice;

// ─── Constructors ────────────────────────────────────────────────────────────

/// Provide minimal required params for each module type so that deserialization
/// succeeds. Modules with all-optional params can use `{}`.
fn minimal_params(module_type: &str) -> serde_json::Value {
    match module_type {
        "$sine"
        | "$saw"
        | "$pulse"
        | "$supersaw"
        | "$ramp"
        | "$swell"
        | "$mi.additive"
        | "$mi.chiptune"
        | "$mi.chords"
        | "$mi.divideDown"
        | "$mi.formant"
        | "$mi.hiHat"
        | "$mi.kick"
        | "$mi.modal"
        | "$mi.noise"
        | "$mi.particles"
        | "$mi.phaseDistortion"
        | "$mi.snare"
        | "$mi.speak"
        | "$mi.string"
        | "$mi.stringMachine"
        | "$mi.swarm"
        | "$mi.synthKick"
        | "$mi.synthSnare"
        | "$mi.twoOp"
        | "$mi.va"
        | "$mi.vcf"
        | "$mi.formantVowel"
        | "$mi.lpcVowel"
        | "$mi.samVowel"
        | "$mi.waveTerrain"
        | "$mi.waveshaper"
        | "$mi.zOsc" => json!({ "freq": 0.0 }),
        "$mi.sixOp" => json!({ "freq": 0.0, "voice": plaits_voice(0, 0) }),
        "$pSine" | "$pSaw" | "$pPulse" => json!({ "phase": 0.0 }),
        "$lpf" | "$hpf" | "$jup6f" | "$multimode" | "$apf" | "$lpfSk" | "$hpfSk" | "$lpfLadder"
        | "$hpfLadder" | "$apfLadder" | "$lpfDiode" | "$hpfDiode" | "$lpfOta" | "$hpfOta"
        | "$apfOta" | "$lpfWasp" | "$hpfWasp" | "$apfWasp" | "$lpfLeapfrog" => {
            json!({ "input": 0.0, "cutoff": 0.0 })
        }
        "$bpf" | "$bpfSk" | "$bpfLadder" | "$bpfDiode" | "$bpfOta" | "$notch" | "$notchSk"
        | "$notchLadder" | "$notchDiode" | "$notchOta" | "$bpfWasp" | "$notchWasp" => {
            json!({ "input": 0.0, "center": 0.0 })
        }
        "$comb" => json!({ "input": 0.0, "freq": 0.0 }),
        "$xover" => json!({ "input": 0.0, "lowMidFreq": 0.0, "midHighFreq": 0.0 }),
        "$comp" => json!({ "input": 0.0, "threshold": 0.0 }),
        "$erratic" => json!({ "input": 0.0, "amount": 1.0 }),
        "$add" | "$sub" => json!({ "input": 0.0, "offset": 0.0 }),
        "$mul" => json!({ "input": 0.0, "factor": 1.0 }),
        "$div" => json!({ "input": 0.0, "divisor": 1.0 }),
        "$exp" => json!({ "input": 0.0, "exponent": 1.0 }),
        "$round" | "$floor" | "$ceil" | "_hz" | "$vToHz" => json!({ "input": 0.0 }),
        "$wrap" | "$clamp" => json!({ "input": 0.0, "min": -5.0, "max": 5.0 }),
        "$addHz" => json!({ "input": 0.0, "offset": 0.0 }),
        "$mulHz" => json!({ "input": 0.0, "factor": 1.0 }),
        "$curve" => json!({ "input": 0.0, "exp": 1.0 }),
        "$cycle" => json!({ "pattern": mini_payload("0") }),
        "$lpg" | "$slew" | "$hold" | "$motionFollower" | "$quantizer" | "$unison" | "$rising"
        | "$falling" | "$setLanes" | "$mono" | "$left" | "$right" | "$mid" | "$side" | "$pan"
        | "$stereoFold" | "$hilbert" => {
            json!({ "input": 0.0 })
        }
        "$polar" => json!({ "x": 0.0, "y": 0.0 }),
        "$vbf" => json!({ "input": 0.0, "freq": 0.0 }),
        "$stereo" => json!({ "left": 0.0, "right": 0.0 }),
        "$rotate" => json!({ "input": 0.0, "angle": 0.0 }),
        "$fromMidSide" => json!({ "mid": 0.0, "side": 0.0 }),
        "$pWarp" => json!({ "input": 0.0, "phase": { "type": "identity" } }),
        "$enosc" | "_pianoroll" => json!({ "pitch": 0.0 }),
        "$keyframes" => json!({ "keyframes": [] }),
        "$math" => json!({ "expression": "1+1" }),
        "$spread" => json!({ "min": -1.0, "max": 1.0, "count": 3 }),
        "$signal" => json!({ "value": 0.0 }),
        "$amp" => json!({ "input": 0.0, "factor": 5.0 }),
        "$gain" => json!({ "input": 0.0, "level": 5.0 }),
        "$crossfade" => json!({ "a": 0.0, "b": 0.0, "mix": 2.5 }),
        "$cheby" | "$fold" | "$segment" | "$inversion" => json!({ "input": 0.0, "amount": 0.0 }),
        "$overdrive" => json!({ "input": 0.0, "drive": 0.0 }),
        "$buffer" => {
            json!({ "input": 0.0 })
        }
        "$bufRead" => {
            json!({ "buffer": { "type": "buffer_ref", "module": "test-module", "port": "buffer", "lanes": 1 }, "frame": 0.0 })
        }
        "$delayRead" => {
            json!({ "buffer": { "type": "buffer_ref", "module": "test-module", "port": "buffer", "lanes": 1 }, "time": 0.1 })
        }
        "$grains" => {
            json!({ "pitch": 0.0, "wav": { "type": "wav_ref", "path": "test", "channels": 1 }, "gate": 0.0 })
        }
        "_mediaAudio" => {
            json!({ "wav": { "type": "wav_ref", "path": "test", "channels": 1 } })
        }
        "$sampler" => {
            json!({ "wav": { "type": "wav_ref", "path": "test", "channels": 1 }, "gate": 0.0 })
        }
        "$svg" => json!({
            "file": { "type": "drawing_ref", "path": "test.svg" },
            "phase": 0.0
        }),
        "$wavetable" => {
            json!({ "wav": { "type": "wav_ref", "path": "test", "channels": 1 }, "pitch": 0.0 })
        }
        "$convolve" => {
            json!({ "input": 0.0, "ir": { "type": "wav_ref", "path": "test", "channels": 1 } })
        }
        "$remap" => {
            json!({ "input": 0.0, "inMin": 0.0, "inMax": 5.0, "outMin": 0.0, "outMax": 5.0 })
        }
        "$mix" => json!({ "inputs": [] }),
        "$adsr" => json!({ "gate": 0.0 }),
        "$perc" => json!({ "trigger": 0.0 }),
        "$tr808.hiHat" => json!({ "closed": 0.0 }),
        drum if drum.starts_with("$tr808.") || drum.starts_with("$tr909.") => {
            json!({ "trigger": 0.0 })
        }
        "$clockDivider" => json!({ "division": 2, "input": 0.0 }),
        "$coinFlip" => json!({ "input": 0.0 }),
        "$scan" => json!({ "length": 1.0, "distance": 1.0, "trigger": 0.0 }),
        "$sah" => json!({ "input": 0.0, "trigger": 0.0 }),
        "$tah" => json!({ "input": 0.0, "gate": 0.0 }),
        "$dattorro" => json!({ "input": 0.0 }),
        "$mi.chorus" => json!({ "input": 0.0 }),
        "$plate" => json!({ "input": 0.0 }),
        "$hall" => json!({ "input": 0.0 }),
        "$spectralWash" => json!({ "input": 0.0 }),
        "$spectralEcho" => json!({ "input": 0.0 }),
        "$reverb" => json!({ "input": 0.0 }),
        "$granular" => json!({ "input": 0.0 }),
        "$granularSampler" => {
            json!({ "wav": { "type": "wav_ref", "path": "test", "channels": 1 } })
        }
        "$wowFlutter" => json!({ "input": 0.0 }),
        "$clockedDelay" => json!({ "input": 0.0 }),
        "$eq" => json!({ "input": 0.0 }),
        "$filterDC" | "$limiter" | "$softClip" => json!({ "input": 0.0 }),
        "$quantNoise" => json!({ "input": 0.0, "amount": 1.0 }),
        "$groove" => json!({ "template": { "timing": [0.0, 0.2] } }),
        "$step" => json!({ "steps": [0.0], "next": 0.0 }),
        "$arp" => json!({ "input": 0.0, "index": 0.0 }),
        "$midiCC" => json!({ "cc": 1 }),
        "_clock" => json!({ "tempo": 120.0, "numerator": 4, "denominator": 4 }),
        "_videoPlayhead" => json!({ "value": 0.0 }),
        "_videoTap" => json!({ "input": 0.0, "slot": 0 }),
        "_smoothControl" => json!({ "value": 0.0 }),
        "_trackGate" => json!({ "input": 0.0, "gate": 5.0 }),
        _ => json!({}),
    }
}

#[test]
fn all_constructors_can_tick() {
    for name in get_constructors().keys() {
        let module = make_module(name, &format!("test-{name}"), minimal_params(name));
        assert_eq!(module.get_module_type(), name);
        module.start_block();
        module.ensure_processed();
        let _ = module.get_value_at(DEFAULT_PORT, 0, 0);
    }
}

// ─── Schema ──────────────────────────────────────────────────────────────────

#[test]
fn schema_names_match_constructors() {
    use modular_core::dsp::schema;
    let schemas = schema();
    let constructors = get_constructors();

    for s in &schemas {
        assert!(
            constructors.contains_key(&s.name),
            "schema '{}' has no matching constructor",
            s.name
        );
    }
}
