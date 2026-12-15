import { tokens } from '../design';

export interface VuMeterColors {
    bg: string;
    track: string;
    border: string;
    muted: string;
    low: string;
    mid: string;
    hot: string;
    /** Externally-controlled (signal-driven, locked) control accents. */
    external: string;
    /** A clipping bar's lower zones and peak dash, shades of `hot`, which
     *  fills the zone above 0 dB in both modes. */
    clipLow: string;
    clipMid: string;
    clipPeak: string;
    /** Font family for the dB scale labels. */
    fontMono: string;
}

export const VU_METER_COLORS: VuMeterColors = {
    bg: tokens.color.bg.primary,
    border: tokens.color.border.subtle,
    clipLow: tokens.color.viz.meter.clipLow,
    clipMid: tokens.color.viz.meter.clipMid,
    clipPeak: tokens.color.viz.meter.clipPeak,
    external: tokens.color.accent.primary,
    fontMono: tokens.font.mono,
    hot: tokens.color.viz.meter.hot,
    low: tokens.color.viz.meter.low,
    mid: tokens.color.viz.meter.mid,
    muted: tokens.color.text.muted,
    track: tokens.color.viz.meter.track,
};
