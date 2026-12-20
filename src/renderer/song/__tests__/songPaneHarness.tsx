import { act } from 'react';
import type { editor } from 'monaco-editor';
import { vi } from 'vitest';
import { STOPPED_SONG } from '../../../shared/song/songTypes';
import { realTextModel } from '../../app/__tests__/textModel';
import { mount } from '../../__tests__/mount';
import { SongPane } from '../SongPane';
import { setSongRefusal } from '../songRefusal';
import type { songLineMarksFake, songPaneFakes } from './songPaneFakes';

export const PATCH = '/ws/live.sl';
export const SONG = '/ws/live.song.ts';

type Fakes = ReturnType<typeof songPaneFakes>;

export const settle = () => act(async () => {});

/** Has the fake Monaco of `fakes` make real text models. */
export function makeRealModels(fakes: Fakes): void {
    fakes.makeModel = (text, uri) => realTextModel(text, uri).model;
}

/** Clears what a test left in `fakes` and `marks`. */
export function resetPane(
    fakes: Fakes,
    marks: ReturnType<typeof songLineMarksFake>,
): void {
    fakes.models.forEach((model) => model.dispose());
    fakes.models.clear();
    fakes.editors.length = 0;
    marks.made.length = 0;
    setSongRefusal(PATCH, null);
    vi.clearAllMocks();
    localStorage.clear();
}

/** Mounts the pane of `PATCH` over a song script `read` reads. */
export async function showPane(fakes: Fakes, read: () => Promise<string>) {
    fakes.api.filesystem.readFile.mockImplementation(read);
    fakes.api.filesystem.writeFile.mockResolvedValue({ success: true });
    fakes.api.song.state.mockResolvedValue(STOPPED_SONG);
    const root = mount(
        <SongPane patchEditor={null} patchPath={PATCH} songPath={SONG} />,
    );
    await settle();
    const model = fakes.editors.at(-1)!.model as editor.ITextModel;
    return { model, root };
}
