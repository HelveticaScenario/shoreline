import type { editor } from 'monaco-editor';
import { endLineOf, type ModelRanges } from '../app/modelAnchors';
import type { LastPianoroll } from '../app/pianoroll/pianorollCanvases';
import type { ScopeCanvases } from '../app/scopeCanvases';
import type { ScopeView } from '../types/editor';
import type { InlineBlock, InlineBlockSource } from './inlineBlocks';
import { pianorollPicture } from './pianorollPicture';
import { scopePicture } from './scopePicture';
import { ScopeReadouts } from './scopeReadouts';

/** The running patch's scopes and piano rolls, for the performance view. */
export class ScopeBlocks implements InlineBlockSource {
    private views: readonly ScopeView[] = [];
    private decorations: ModelRanges | null = null;
    /** Each oscilloscope view's readouts, by view key. */
    private readouts = new Map<string, ScopeReadouts>();

    /** What each piano roll showed when the views last changed, by view key.
     *  It stays up until the running patch's roll is first drawn. */
    private rolls = new Map<string, LastPianoroll>();

    constructor(private readonly canvases: ScopeCanvases) {}

    /** Takes the running patch's views, and the ranges of their calls. */
    setViews(
        views: readonly ScopeView[],
        decorations: ModelRanges | null,
    ): void {
        this.views = views;
        this.decorations = decorations;
        this.readouts = new Map(
            views.map(({ key }) => [
                key,
                this.readouts.get(key) ?? new ScopeReadouts(),
            ]),
        );
        this.rolls = new Map(
            views.flatMap(({ key }) => {
                const last = this.lastRoll(key);
                return last ? [[key, last]] : [];
            }),
        );
        this.canvases.setViews(views);
    }

    private lastRoll(key: string): LastPianoroll | undefined {
        return this.canvases.lastRoll(key) ?? this.rolls.get(key);
    }

    blocksIn(model: editor.ITextModel): InlineBlock[] {
        const { canvases, decorations } = this;
        if (decorations?.model !== model) return [];
        return this.views.flatMap((view) => {
            const line = endLineOf(decorations, view.decorationIndex);
            if (line === null) return [];
            const picture = view.pianoroll
                ? pianorollPicture(view.pianoroll, this.lastRoll(view.key))
                : scopePicture(view, canvases, this.readouts.get(view.key)!);
            return [{ ...picture, line: line - 1 }];
        });
    }

    onBlocksChange(listener: () => void): () => void {
        return this.canvases.onChange(listener);
    }

    setWatched(watched: boolean): void {
        this.canvases.setWatched(watched);
    }
}
