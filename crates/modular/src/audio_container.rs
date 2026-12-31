//! What an audio file's own headers say about it, for the facts the demuxer
//! gets wrong or does not report.

use std::io::{Read, Result, Seek, SeekFrom};

/// The container of an audio file, told by its first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Container {
    /// WAV.
    Riff,
    Aiff,
    Ogg,
    Other,
}

impl Container {
    /// Leaves `stream` at its start.
    pub(crate) fn of<T: Read + Seek>(stream: &mut T) -> Result<Self> {
        let mut magic = Vec::with_capacity(4);
        stream.by_ref().take(4).read_to_end(&mut magic)?;
        stream.rewind()?;
        Ok(match magic.as_slice() {
            b"RIFF" => Self::Riff,
            b"FORM" => Self::Aiff,
            b"OggS" => Self::Ogg,
            _ => Self::Other,
        })
    }
}

/// The length in frames an AIFF states in its `COMM` chunk. The demuxer reads
/// 8 bytes past the sound data, into whichever chunk follows it. Leaves
/// `stream` at its start.
pub(crate) fn aiff_frames<T: Read + Seek>(stream: &mut T) -> Result<Option<u64>> {
    // "FORM", the file's size, and "AIFF" or "AIFC".
    stream.seek(SeekFrom::Start(12))?;
    let mut frames = None;
    let mut header = [0u8; 8];
    while frames.is_none() && read_whole(stream, &mut header)? {
        let size = u32::from_be_bytes([header[4], header[5], header[6], header[7]]);
        if &header[..4] == b"COMM" {
            // The channel count, then the frame count.
            let mut common = [0u8; 6];
            if !read_whole(stream, &mut common)? {
                break;
            }
            let count = u32::from_be_bytes([common[2], common[3], common[4], common[5]]);
            frames = Some(u64::from(count));
        } else {
            // A chunk of odd length is followed by a pad byte.
            stream.seek(SeekFrom::Current(i64::from(size) + i64::from(size % 2)))?;
        }
    }
    stream.rewind()?;
    Ok(frames)
}

/// Whether the first page that ends an audio packet is also its stream's last.
/// The demuxer cannot tell the start delay of such a stream from its end
/// padding, so it trims neither. Leaves `stream` at its start.
pub(crate) fn ogg_audio_fits_one_page<T: Read + Seek>(stream: &mut T) -> Result<bool> {
    const LAST_PAGE: u8 = 4;
    let mut fits = false;
    let mut header = [0u8; 27];
    while read_whole(stream, &mut header)? && &header[..4] == b"OggS" {
        let mut granule = [0u8; 8];
        granule.copy_from_slice(&header[6..14]);
        // Header pages are at position 0, and a page no packet ends on is at -1.
        if !matches!(i64::from_le_bytes(granule), 0 | -1) {
            fits = header[5] & LAST_PAGE != 0;
            break;
        }
        let mut segments = vec![0u8; usize::from(header[26])];
        if !read_whole(stream, &mut segments)? {
            break;
        }
        let body: i64 = segments.iter().map(|&length| i64::from(length)).sum();
        stream.seek(SeekFrom::Current(body))?;
    }
    stream.rewind()?;
    Ok(fits)
}

/// Fills `buffer`, or returns false when the stream ends first.
fn read_whole<T: Read>(stream: &mut T, buffer: &mut [u8]) -> Result<bool> {
    match stream.read_exact(buffer) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(e) => Err(e),
    }
}
