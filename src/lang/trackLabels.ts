export interface TrackState {
    mute: boolean;
    solo: boolean;
}

export interface TrackLabel {
    state: TrackState;
    /** The label without its prefix and channel/group suffix; the bound name. */
    name: string;
    /** Length of the mute/solo prefix, where the name starts in the label. */
    prefixLength: number;
    /** The name as the mixer shows it: underscores read as spaces. */
    displayName: string;
    /** Stereo base channel, or the mono channel. */
    channel: number;
    mono: boolean;
    /** The group track this track plays into instead of output channels. */
    group: string | null;
    /** Offset in the label where the suffix's group name starts, or -1 if none. */
    groupStart: number;
    /** Offset of `$` in the label, or -1 if no suffix. */
    dollarStart: number;
}

const MAX_STEREO_CHANNEL = 62;
const MAX_MONO_CHANNEL = 63;

const FORMAT_HINT =
    "Track labels are name, _name (muted), S_name (soloed) or S__name (both), optionally followed by $channel, $channelm for a mono track, or $group for a group track's name, e.g. bass$2 or kick$drums";

/** Prefix length and state of `text`'s mute/solo prefix (`_`, `s_`/`S_`, `S__`/`_S_`). */
export function splitTrackPrefix(
    text: string,
): [length: number, state: TrackState] {
    const both = /^(?:[sS]__|_[sS]_)/.exec(text);
    if (both) {
        return [3, { mute: true, solo: true }];
    }
    if (/^[sS]_/.test(text)) {
        return [2, { mute: false, solo: true }];
    }
    if (text.startsWith('_')) {
        return [1, { mute: true, solo: false }];
    }
    return [0, { mute: false, solo: false }];
}

const IDENTIFIER = /^\p{ID_Start}[\p{ID_Continue}\u200C\u200D]*$/u;

const UNBINDABLE = new Set([
    'arguments',
    'await',
    'eval',
    'implements',
    'interface',
    'let',
    'package',
    'private',
    'protected',
    'public',
    'static',
    'yield',
]);

function reservedNameError(name: string): string | null {
    if (name.startsWith('_')) {
        return 'a track name cannot start with _, which marks a muted track';
    }
    if (/^[sS]_/.test(name)) {
        return 'a track name cannot start with s_ or S_, which marks a soloed track';
    }
    if (UNBINDABLE.has(name)) {
        return `${name} cannot name a track, since a patch cannot read it as one`;
    }
    return null;
}

/** Why `name` cannot name a track, or null when it can. */
export function trackNameError(name: string): string | null {
    const reserved = reservedNameError(name);
    if (reserved !== null) {
        return reserved;
    }
    const track = parseTrackLabel(name);
    return !('error' in track) && track.name === name
        ? null
        : `\`${name}\` is not a track name. A track name is one word that does not start with a digit or _, e.g. bass_line`;
}

/** The track a label declares, or why the label declares none. */
export function parseTrackLabel(text: string): TrackLabel | { error: string } {
    const [prefixLength, state] = splitTrackPrefix(text);
    const rest = text.slice(prefixLength);
    const dollar = rest.indexOf('$');
    const name = dollar === -1 ? rest : rest.slice(0, dollar);
    const suffixText = dollar === -1 ? null : rest.slice(dollar + 1);
    const suffix = suffixText === null ? null : /^(\d+)(m?)$/.exec(suffixText);
    const group = suffixText !== null && !suffix ? suffixText : null;
    if (
        name.length === 0 ||
        name.startsWith('_') ||
        !IDENTIFIER.test(name) ||
        (group !== null &&
            (!IDENTIFIER.test(group) ||
                group.startsWith('_') ||
                /^[sS]_/.test(group)))
    ) {
        return { error: `\`${text}\` is not a track label. ${FORMAT_HINT}` };
    }
    const reserved = reservedNameError(name);
    if (reserved !== null) {
        return { error: `\`${text}\`: ${reserved}` };
    }
    const mono = suffix?.[2] === 'm';
    const channel = suffix ? Number(suffix[1]) : 0;
    const max = mono ? MAX_MONO_CHANNEL : MAX_STEREO_CHANNEL;
    if (channel > max) {
        return {
            error: `\`${text}\`: a ${mono ? 'mono' : 'stereo'} track's channel must be 0-${max}, got ${channel}`,
        };
    }
    return {
        channel,
        displayName: name.replace(/_/g, ' '),
        dollarStart: dollar === -1 ? -1 : prefixLength + dollar,
        group,
        groupStart: group === null ? -1 : prefixLength + dollar + 1,
        mono,
        name,
        prefixLength,
        state,
    };
}

/** `text` with its mute/solo prefix replaced by the canonical form for `state`. */
export function withTrackState(text: string, state: TrackState): string {
    const [prefixLength] = splitTrackPrefix(text);
    const prefix = (state.solo ? 'S_' : '') + (state.mute ? '_' : '');
    return prefix + text.slice(prefixLength);
}

/** Canonicalizes mute/solo prefix order (`_S_x`, `s__x`, `s_x` -> `S__x`, `S_x`). */
export function canonicalizeTrackLabel(text: string): string {
    const [, state] = splitTrackPrefix(text);
    return withTrackState(text, state);
}

/** A name as `$trackTap` matches it: spaces and underscores alike. */
export function trackNameKey(name: string): string {
    return name.replace(/ /g, '_');
}
