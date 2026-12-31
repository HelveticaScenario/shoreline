import type { VideoBlend, VideoStripEdit } from '@modular/core';
import {
    computeSetMainOpacityEdit,
    computeTrackBlendEdit,
    computeTrackOptionEdit,
    formatControlValue,
} from '@shoreline/lang';
import type { MixerControlAction } from '../../shared/sessionTypes';
import {
    playedLevel,
    VIDEO_LEVEL_RANGES,
    type VideoLevel,
    type VideoStripDef,
} from '../../shared/video/videoMix';
import type { MixerParts } from './mixerParts';
import type { ControlEdit, MakeTrackEdit } from './mixerSourceEdits';
import type { MixerGhost } from './mixerStore';

type VideoAction = Extract<MixerControlAction, { type: 'video' | 'blend' }>;

/** The blend of a track that sets none. */
const DEFAULT_BLEND = 'normal' satisfies VideoBlend;

/** What `level` of `strip` plays at, in its range; null when a signal or a
 *  slider sets it. */
export function playingLevel(
    { levels }: VideoStripDef,
    level: VideoLevel,
): number | null {
    const value = levels[level];
    return value === undefined ? null : playedLevel(level, value);
}

/** Whether code for `strip` can be found: Main's call finds its own place. */
const isInCode = ({ main, sourceLocation }: VideoStripDef): boolean =>
    main === true || sourceLocation !== undefined;

/** Writes `value` into the source. A track released (`final`) at the default
 *  loses the option; Main always holds a number. */
function levelEdit(
    { fromTrack = false, main }: VideoStripDef,
    level: VideoLevel,
    value: number,
    final: boolean,
): ControlEdit {
    if (main) {
        return {
            makeEdit: (source) => computeSetMainOpacityEdit(source, value),
            semanticAction: { level, type: 'video', value },
            text: formatControlValue(value),
        };
    }
    const option =
        final && value === VIDEO_LEVEL_RANGES[level].default ? null : value;
    return {
        makeEdit: (source, anchor, name, style) =>
            computeTrackOptionEdit(
                source,
                anchor,
                name,
                level,
                option,
                fromTrack,
                style,
            ),
        semanticAction: { fromTrack, level, type: 'video', value: option },
        text: option === null ? null : formatControlValue(option),
    };
}

/** The faders, knobs and blends of the video tracks, and the fader of their
 *  Main. A level that a signal or a slider sets takes no gesture. */
export class MixerVideo {
    constructor(private readonly parts: MixerParts) {}

    /**
     * A drag on a fader or knob: move the picture live and write the value into
     * the track's `.track()`, or into `$v.setMainOpacity()`, once per frame. A
     * code-only (Ctrl/Cmd) gesture writes the source alone and leaves a ghost of
     * the code-side value until a patch update applies it.
     */
    change(
        key: string,
        level: VideoLevel,
        value: number,
        codeOnly: boolean,
    ): void {
        const edit = this.set(key, level, value, codeOnly, false);
        if (edit) {
            this.parts.edits.drag(key, level, edit, !codeOnly);
        }
    }

    /** The release of a drag, or a value typed or stepped to: write the final
     *  value. */
    commit(
        key: string,
        level: VideoLevel,
        value: number,
        codeOnly: boolean,
    ): void {
        const edit = this.set(key, level, value, codeOnly, true);
        if (edit) {
            this.parts.edits.release(key, level, edit, !codeOnly);
        }
    }

    /** Put a level back at the value a track has without the option. */
    reset(key: string, level: VideoLevel): void {
        this.commit(key, level, VIDEO_LEVEL_RANGES[level].default, false);
    }

    /** Put the code back at the value that plays, which drops the ghost. */
    revert(key: string, level: VideoLevel): void {
        const { store } = this.parts;
        const strip = store.videoStrip(key);
        const playing = strip && playingLevel(strip, level);
        if (playing != null && store.ghost(key)?.[level] !== undefined) {
            this.commit(key, level, playing, true);
        }
    }

    /** A pick of a track's blend, which follows the same contract. */
    setBlend(key: string, blend: VideoBlend, codeOnly: boolean): void {
        const { edits, store } = this.parts;
        const strip = store.videoStrip(key);
        if (!strip || strip.main) {
            return;
        }
        const { fromTrack = false } = strip;
        const option = blend === DEFAULT_BLEND ? null : blend;
        const writing =
            (value: VideoBlend | null): MakeTrackEdit =>
            (source, anchor, name, style) =>
                computeTrackBlendEdit(
                    source,
                    anchor,
                    name,
                    value,
                    fromTrack,
                    style,
                );
        if (!codeOnly) {
            this.playBlend(strip, blend);
        } else if (
            !this.showGhost(strip, 'blend', blend, {
                makeEdit: writing(blend),
            })
        ) {
            return;
        }
        edits.apply(
            key,
            writing(option),
            { fromTrack, type: 'blend', value: option },
            !codeOnly,
        );
    }

    /** Put the code back at the blend that plays, which drops the ghost. */
    revertBlend(key: string): void {
        const { store } = this.parts;
        const strip = store.videoStrip(key);
        if (strip && store.ghost(key)?.blend !== undefined) {
            this.setBlend(key, strip.blend, true);
        }
    }

    /** Play a peer's `action`, whose text the session writes. A level glides
     *  over `rampSeconds`. */
    playRemote(key: string, action: VideoAction, rampSeconds: number): void {
        const strip = this.parts.store.videoStrip(key);
        if (!strip) {
            return;
        }
        if (action.type === 'blend') {
            if (!strip.main) {
                this.playBlend(strip, action.value ?? DEFAULT_BLEND);
            }
            return;
        }
        const { level } = action;
        this.playLevel(
            strip,
            level,
            action.value ?? VIDEO_LEVEL_RANGES[level].default,
            rampSeconds,
        );
    }

    /**
     * Apply a gesture's value to the picture or, code-only, to the ghost alone.
     * Returns the edit that writes it, or null for a level the gesture does not
     * set.
     */
    private set(
        key: string,
        level: VideoLevel,
        value: number,
        codeOnly: boolean,
        final: boolean,
    ): ControlEdit | null {
        const strip = this.parts.store.videoStrip(key);
        if (!strip || playingLevel(strip, level) === null) {
            return null;
        }
        if (!codeOnly) {
            this.playLevel(strip, level, value);
        } else {
            const edit = levelEdit(strip, level, value, false);
            if (!this.showGhost(strip, level, value, edit)) {
                return null;
            }
        }
        return levelEdit(strip, level, value, final);
    }

    /**
     * Show `value` as what the code has for `control` of `strip`, which is no
     * ghost where that plays. Returns false, showing nothing, where the code has
     * no place for the literal `edit` puts there.
     */
    private showGhost<C extends VideoLevel | 'blend'>(
        strip: VideoStripDef,
        control: C,
        value: MixerGhost[C],
        edit: Pick<ControlEdit, 'makeEdit' | 'semanticAction'>,
    ): boolean {
        const { edits, store } = this.parts;
        const playing =
            control === 'blend' ? strip.blend : playingLevel(strip, control);
        const isPlaying = value === playing;
        if (
            !isInCode(strip) ||
            (!isPlaying && !edits.canWrite(strip.key, control, edit))
        ) {
            return false;
        }
        store.setGhostProp(strip.key, control, isPlaying ? undefined : value);
        return true;
    }

    /** Set in the engine and the store a level that a number sets. The engine
     *  hears of the value that plays too, which an update on its way may not
     *  have. */
    private playLevel(
        strip: VideoStripDef,
        level: VideoLevel,
        value: number,
        rampSeconds?: number,
    ): void {
        if (strip.levels[level] === undefined) {
            return;
        }
        this.send(strip, { levels: { [level]: value } }, rampSeconds);
        this.show(strip.key, (current) => ({
            ...current,
            levels: { ...current.levels, [level]: value },
        }));
        this.parts.store.setGhostProp(strip.key, level, undefined);
    }

    /** `playLevel` for the blend. */
    private playBlend(strip: VideoStripDef, blend: VideoBlend): void {
        this.send(strip, { blend });
        this.show(strip.key, (current) => ({ ...current, blend }));
        this.parts.store.setGhostProp(strip.key, 'blend', undefined);
    }

    private show(
        key: string,
        update: (strip: VideoStripDef) => VideoStripDef,
    ): void {
        this.parts.store.updateVideoStrip(key, update);
    }

    private send(
        { key, main }: VideoStripDef,
        edit: VideoStripEdit,
        rampSeconds?: number,
    ): void {
        this.parts.engine
            .setVideoStrip(main ? null : key, edit, rampSeconds)
            .catch(() => {});
    }
}
