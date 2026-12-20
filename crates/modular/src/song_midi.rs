//! The song script's MIDI bindings: which events it listens to, and the
//! callback those events reach JavaScript through.

use std::sync::Arc;

use napi::Result;
use napi::bindgen_prelude::Function;
use napi::threadsafe_function::ThreadsafeFunctionCallMode;
use napi_derive::napi;

use crate::Synthesizer;
use crate::midi::{SongMidiEvent, SongMidiKind, TapBinding};

/// The most bindings a song listens to at once.
pub(crate) const MAX_BINDINGS: u32 = 128;

/// A note or controller a song script listens to.
#[napi(object)]
#[derive(Clone, Debug)]
pub struct SongMidiBinding {
    pub kind: SongMidiKind,
    /// The note or controller number, 0–127.
    pub number: u32,
    /// 1–16; left out, every channel.
    pub channel: Option<u32>,
    /// Matches any input whose name contains it, ignoring case; left out,
    /// every input and the computer keyboard.
    pub device: Option<String>,
}

fn tap_binding(binding: SongMidiBinding) -> std::result::Result<TapBinding, String> {
    let number = u8::try_from(binding.number)
        .ok()
        .filter(|n| *n <= 127)
        .ok_or_else(|| format!("MIDI number {} is outside 0–127", binding.number))?;
    let channel = binding
        .channel
        .map(|c| {
            u8::try_from(c)
                .ok()
                .filter(|c| (1..=16).contains(c))
                .ok_or_else(|| format!("MIDI channel {c} is outside 1–16"))
        })
        .transpose()?;
    let device = match binding.device {
        Some(device) if device.is_empty() => {
            return Err("A MIDI device name to match is empty".to_string());
        }
        device => device.map(|d| d.to_lowercase()),
    };
    Ok(TapBinding {
        kind: binding.kind,
        number,
        channel,
        device,
    })
}

/// The tap bindings for `bindings`, or why they are not valid.
pub(crate) fn tap_bindings(
    bindings: Vec<SongMidiBinding>,
) -> std::result::Result<Vec<TapBinding>, String> {
    if bindings.len() > MAX_BINDINGS as usize {
        return Err(format!(
            "A song listens to at most {MAX_BINDINGS} MIDI bindings"
        ));
    }
    bindings.into_iter().map(tap_binding).collect()
}

#[napi]
impl Synthesizer {
    /// Call `callback` with every MIDI event the song's bindings listen to,
    /// replacing any earlier callback. It does not keep the process alive.
    #[napi]
    pub fn listen_song_midi(&self, callback: Function<'_, SongMidiEvent, ()>) -> Result<()> {
        let tsfn = callback
            .build_threadsafe_function::<SongMidiEvent>()
            .weak::<true>()
            .build()?;
        self.midi_manager
            .song_tap()
            .set_sink(Arc::new(move |event: SongMidiEvent| {
                tsfn.call(event, ThreadsafeFunctionCallMode::NonBlocking);
            }));
        Ok(())
    }

    /// Listen for exactly `bindings`, opening the inputs they name and
    /// closing those only an earlier set of bindings kept open.
    #[napi]
    pub fn set_song_midi_bindings(&self, bindings: Vec<SongMidiBinding>) -> Result<()> {
        let bindings = tap_bindings(bindings).map_err(napi::Error::from_reason)?;
        self.midi_manager.set_song_bindings(bindings);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn binding(number: u32, channel: Option<u32>, device: Option<&str>) -> SongMidiBinding {
        SongMidiBinding {
            kind: SongMidiKind::Note,
            number,
            channel,
            device: device.map(str::to_string),
        }
    }

    #[test]
    fn bindings_lowercase_their_device() {
        let tap = tap_bindings(vec![binding(36, Some(10), Some("Launchpad X"))]).unwrap();
        assert_eq!(
            tap,
            vec![TapBinding {
                kind: SongMidiKind::Note,
                number: 36,
                channel: Some(10),
                device: Some("launchpad x".to_string()),
            }]
        );
    }

    #[test]
    fn out_of_range_bindings_are_refused() {
        assert!(tap_bindings(vec![binding(128, None, None)]).is_err());
        assert!(tap_bindings(vec![binding(256, None, None)]).is_err());
        assert!(tap_bindings(vec![binding(0, Some(0), None)]).is_err());
        assert!(tap_bindings(vec![binding(0, Some(17), None)]).is_err());
        assert!(tap_bindings(vec![binding(0, None, Some(""))]).is_err());
        assert!(tap_bindings(vec![binding(127, Some(16), Some("x"))]).is_ok());
    }

    #[test]
    fn too_many_bindings_are_refused() {
        let max = MAX_BINDINGS as usize;
        assert!(tap_bindings(vec![binding(1, None, None); max]).is_ok());
        assert!(tap_bindings(vec![binding(1, None, None); max + 1]).is_err());
    }
}
