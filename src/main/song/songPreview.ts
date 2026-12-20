import { readSongScript } from '@shoreline/lang';
import { z } from 'zod';
import type { SongCuePreview } from '../../shared/song/songIpc';
import type { SongState } from '../../shared/song/songTypes';
import type { CueRef } from '../../song/protocol';
import { composeCue, refNames } from './composeCue';
import { literalNames, scopeOf } from './songScript';

/** A cue's ref as the renderer reads it off a cue line. */
export const cueRefSchema = z.union([
    z.string(),
    z.record(z.string(), z.string()),
]);

export interface SongPreviewDeps {
    /** The song's state, whose attached slots a cue sets while it plays the patch. */
    state: () => SongState;
    /** What of the patch plays, or its file while none of it does. */
    playing: (patchPath: string) => Promise<string>;
    /** The text of scene or node `name` of the patch's history, as the window shows it. */
    nodeText: (patchPath: string, name: string) => Promise<string | null>;
}

/**
 * What cue `ref` of the song script `text` would play over the patch at
 * `patchPath`, against what plays, as the song composes it: in the song's
 * attached slots while it plays the patch, otherwise in the slots the
 * script owns. Nothing runs.
 */
export async function previewCue(
    deps: SongPreviewDeps,
    patchPath: string,
    ref: CueRef,
    text: string,
): Promise<SongCuePreview> {
    const state = deps.state();
    const song = state.patchPath === patchPath ? state : null;
    const script = readSongScript(text);
    const names = new Set([
        ...refNames(ref),
        ...(song ? [] : literalNames(script)),
    ]);
    const texts = new Map<string, string | null>();
    for (const name of names) {
        texts.set(name, await deps.nodeText(patchPath, name).catch(() => null));
    }
    const nodeText = (name: string) => texts.get(name) ?? null;
    const against = await deps.playing(patchPath);
    const attached = new Set(
        song
            ? song.owned.filter((name) => !song.detached.includes(name))
            : scopeOf(script, against, nodeText),
    );
    const { failures, source } = composeCue(against, ref, nodeText, attached);
    return { against, failures, text: source };
}
