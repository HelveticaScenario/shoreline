#!/usr/bin/env python3
"""Writes the built-in impulse responses to assets/builtin/irs.

Each response is taken from its OpenAIR zip or Freesound download, decoded to
stereo when it is B-format, decimated to 48 kHz when recorded faster,
low-passed below the ultrasonic tones some recordings carry, trimmed
to start just before the direct sound and to end where the tail sinks into
the recording's noise floor, faded out over its last stretch, and written as a
24-bit WAV peaking at -1 dBFS. Mono recordings stay mono.

Usage: python3 -I scripts/builtin-assets/irs.py <openair zips> <freesound files>

<openair zips> holds each space's zip as webfiles.york.ac.uk serves it
(https://webfiles.york.ac.uk/OPENAIR/IRs/<slug>/<slug>.zip). <freesound files>
holds each sound's original download, named as Freesound names it:
"<sound id>__<user>__<name>".
"""

import io
import pathlib
import struct
import sys
import zipfile

import numpy

RATE = 48000
PEAK = 10 ** (-1 / 20)
# Lead kept before the direct sound, in seconds.
LEAD = 0.001
# Window over which the tail's level is measured, in seconds.
WINDOW = 0.02
# Span over which the tail's level is smoothed, in seconds.
SMOOTH = 0.5
# The tail may end once it is this far below the loudest window, in dB...
QUIET_DB = 40.0
# ...and falls by less than this per second over the next second.
FLAT_DB_PER_S = 1.0
# The quietest tail kept, in dB below the loudest window.
MIN_LEVEL_DB = -100.0
# Longest fade at the end of the kept tail, in seconds.
MAX_FADE = 0.3
# Band of the low-pass that removes ultrasonic tones some recordings carry, in Hz.
LOWPASS = (18000.0, 19500.0)
# Half-angle between the virtual cardioids decoded from B-format, in degrees.
BFORMAT_HALF_ANGLE = 55.0

OUT_DIR = (
    pathlib.Path(__file__).resolve().parents[2] / 'assets' / 'builtin' / 'irs'
)

# name → (source, file within it, how its channels are read)
#   source: an OpenAIR zip slug, or 'freesound:<sound id>'
#   channels: 'stereo', 'mono' or 'bformat' (FuMa W, X, Y, Z)
IRS = {
    'york-minster': (
        'york-minster', 'stereo/minster1_000_ortf_48k.wav', 'stereo'),
    'hamilton-mausoleum': (
        'hamilton-mausoleum', 'stereo/hm2_000_ortf_48k.wav', 'stereo'),
    'st-albans-lady-chapel': (
        'lady-chapel-st-albans-cathedral', 'stereo/stalbans_a_ortf.wav',
        'stereo'),
    'st-andrews-church': (
        'st-andrews-church', 'stereo/lyd3_000_ortf_48k.wav', 'stereo'),
    'reactor-hall': (
        'r1-nuclear-reactor-hall', 'stereo/r1_ortf-48k.wav', 'stereo'),
    'factory-warehouse': (
        'terrys-factory-warehouse', 'stereo/terrys_warehouse_stereo.wav',
        'stereo'),
    'stairwell': (
        'stairway-university-york', 'stereo/stairwell_ortf.wav', 'stereo'),
    'maes-howe': ('maes-howe', 'stereo/mh3_000_ortf_48k.wav', 'stereo'),
    'railway-tunnel': (
        'innocent-railway-tunnel', 'b-format/middle_tunnel_4way_bformat.wav',
        'bformat'),
    'snowy-forest': (
        'koli-national-park-winter',
        'b-format/koli_snow_site1_4way_bformat.wav', 'bformat'),
    'studio': ('freesound:175324', None, 'stereo'),
    'bathroom': ('freesound:192296', None, 'stereo'),
    'concrete-tunnel': ('freesound:175363', None, 'stereo'),
    'plate': ('freesound:175317', None, 'stereo'),
    'plate-quadraverb': ('freesound:645296', None, 'stereo'),
    'spring-fisher': ('freesound:528139', None, 'stereo'),
    'spring-re301': ('freesound:131034', None, 'mono'),
}


def read_wav(data):
    """Samples as float64 (frames, channels) and the sample rate."""
    if data[:4] != b'RIFF' or data[8:12] != b'WAVE':
        raise ValueError('not a WAV file')
    pos = 12
    fmt = None
    samples = None
    while pos + 8 <= len(data):
        tag, size = struct.unpack('<4sI', data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + size]
        if tag == b'fmt ':
            fmt = struct.unpack('<HHIIHH', body[:16])
            if fmt[0] == 0xFFFE:
                fmt = (struct.unpack('<H', body[24:26])[0],) + fmt[1:]
        elif tag == b'data':
            samples = body
        pos += 8 + size + (size & 1)
    code, channels, rate, _, _, bits = fmt
    if code == 3 and bits == 32:
        x = numpy.frombuffer(samples, '<f4').astype(numpy.float64)
    elif code == 1 and bits == 16:
        x = numpy.frombuffer(samples, '<i2') / 2.0 ** 15
    elif code == 1 and bits == 24:
        raw = numpy.frombuffer(samples, numpy.uint8).reshape(-1, 3)
        ints = (raw[:, 0].astype(numpy.int32)
                | raw[:, 1].astype(numpy.int32) << 8
                | raw[:, 2].astype(numpy.int32) << 16)
        x = numpy.where(ints >= 1 << 23, ints - (1 << 24), ints) / 2.0 ** 23
    elif code == 1 and bits == 32:
        x = numpy.frombuffer(samples, '<i4') / 2.0 ** 31
    else:
        raise ValueError(f'unsupported WAV format {code}/{bits}')
    frames = len(x) // channels
    return x[:frames * channels].reshape(frames, channels), rate


def write_wav(path, x, rate):
    ints = numpy.round(numpy.clip(x, -1, 1) * (2 ** 23 - 1)).astype('<i4')
    pcm = ints.view(numpy.uint8).reshape(-1, 4)[:, :3].tobytes()
    channels = x.shape[1]
    fmt = struct.pack('<HHIIHH', 1, channels, rate, rate * channels * 3,
                      channels * 3, 24)
    # A chunk of odd length is followed by a pad byte its size leaves out.
    pad = b'\0' * (len(pcm) & 1)
    with open(path, 'wb') as f:
        f.write(b'RIFF'
                + struct.pack('<I', 4 + 8 + len(fmt) + 8 + len(pcm) + len(pad))
                + b'WAVE' + b'fmt ' + struct.pack('<I', len(fmt)) + fmt
                + b'data' + struct.pack('<I', len(pcm)) + pcm + pad)


def read_source(source, member, openair_dir, freesound_dir):
    if source.startswith('freesound:'):
        sound_id = source.split(':', 1)[1]
        matches = sorted(freesound_dir.glob(f'{sound_id}__*'))
        if len(matches) != 1:
            raise FileNotFoundError(
                f'expected one download of Freesound sound {sound_id} in '
                f'{freesound_dir}, found {len(matches)}')
        return read_wav(matches[0].read_bytes())
    with zipfile.ZipFile(openair_dir / f'{source}.zip') as z:
        return read_wav(z.read(f'{source}/{member}'))


def to_channels(x, layout):
    if layout == 'mono':
        return x[:, :1]
    if layout == 'stereo':
        return x[:, :2]
    w, xx, y = x[:, 0], x[:, 1], x[:, 2]
    theta = numpy.radians(BFORMAT_HALF_ANGLE)

    def cardioid(azimuth):
        return 0.5 * (numpy.sqrt(2) * w + numpy.cos(azimuth) * xx
                      + numpy.sin(azimuth) * y)

    return numpy.stack([cardioid(theta), cardioid(-theta)], axis=1)


def decimate(x, factor):
    """Low-passes below the new Nyquist frequency and keeps every
    `factor`th sample."""
    half = 32 * factor
    n = numpy.arange(-half, half + 1)
    cutoff = 0.45 / factor
    kernel = 2 * cutoff * numpy.sinc(2 * cutoff * n) * numpy.blackman(len(n))
    filtered = numpy.stack(
        [numpy.convolve(x[:, c], kernel, mode='same')
         for c in range(x.shape[1])], axis=1)
    return filtered[::factor]


def lowpass(x, rate):
    """Removes everything above LOWPASS, tapering across its band. The
    padding keeps the filter's ringing from wrapping around the ends."""
    n = len(x) + rate
    spectrum = numpy.fft.rfft(x, n=n, axis=0)
    f = numpy.fft.rfftfreq(n, 1 / rate)
    lo, hi = LOWPASS
    t = numpy.clip((f - lo) / (hi - lo), 0, 1)
    gain = 0.5 * (1 + numpy.cos(numpy.pi * t))
    return numpy.fft.irfft(spectrum * gain[:, None], n=n, axis=0)[:len(x)]


def trim(x, rate):
    level = numpy.abs(x).max(axis=1)
    onset = int(numpy.argmax(level > 0.05 * level.max()))
    x = x[max(0, onset - int(LEAD * rate)):]

    window = int(WINDOW * rate)
    frames = len(x) // window
    power = (x[:frames * window] ** 2).reshape(frames, window, -1).mean(
        axis=(1, 2))
    db = 10 * numpy.log10(numpy.maximum(power, 1e-30))
    # The tail ends where its smoothed level stops falling: a decay keeps
    # dropping, a noise floor holds still.
    smooth = int(SMOOTH / WINDOW)
    padded = numpy.pad(db, (smooth // 2, smooth - 1 - smooth // 2), 'edge')
    level_db = numpy.convolve(padded, numpy.ones(smooth) / smooth, 'valid')
    ahead = int(1 / WINDOW)
    end = frames
    for i in range(frames - ahead // 2):
        j = min(i + ahead, frames - 1)
        per_second = (level_db[i] - level_db[j]) * ahead / (j - i)
        if level_db[i] < db.max() - QUIET_DB and per_second < FLAT_DB_PER_S:
            end = i
            break
    above = numpy.nonzero(db[:end] > db.max() + MIN_LEVEL_DB)[0]
    end = min(len(x), (int(above[-1]) + 1) * window)
    x = x[:end].copy()

    fade = min(int(MAX_FADE * rate), end // 5)
    ramp = 0.5 * (1 + numpy.cos(numpy.pi * numpy.arange(1, fade + 1)
                                / (fade + 1)))
    x[end - fade:] *= ramp[:, None]
    return x


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    openair_dir = pathlib.Path(sys.argv[1])
    freesound_dir = pathlib.Path(sys.argv[2])
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, (source, member, layout) in IRS.items():
        x, rate = read_source(source, member, openair_dir, freesound_dir)
        x = to_channels(x, layout)
        if rate > RATE:
            if rate % RATE:
                raise ValueError(f'{name}: cannot decimate {rate} Hz')
            x = decimate(x, rate // RATE)
            rate = RATE
        x = trim(lowpass(x, rate), rate)
        x *= PEAK / numpy.abs(x).max()
        path = OUT_DIR / f'{name}.wav'
        write_wav(path, x, rate)
        print(f'{name}: {len(x) / rate:.2f} s, {x.shape[1]} ch, {rate} Hz, '
              f'{path.stat().st_size / 1e6:.2f} MB')


if __name__ == '__main__':
    main()
