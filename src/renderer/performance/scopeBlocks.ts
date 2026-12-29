import type { editor } from 'monaco-editor';
import { endLineOf, type ModelRanges } from '../app/modelAnchors';
import type { ScopeCanvases } from '../app/scopeCanvases';
import type { ScopeView } from '../types/editor';
import type { InlineBlock, InlineBlockSource } from './inlineBlocks';
import { pianorollPicture } from './pianorollPicture';
import { ScopeReadouts, scopePicture } from './scopePicture';

/** The running patch's scopes and piano rolls, for the performance view. */
export class ScopeBlocks implements InlineBlockSource {
    private views: readonly ScopeView[] = [];
    private decorations: ModelRanges | null = null;
    /** Each oscilloscope view's readouts, by view key. */
    private readouts = new Map<string, ScopeReadouts>();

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
        this.canvases.setViews([...views]);
    }

    blocksIn(model: editor.ITextModel): InlineBlock[] {
        const { canvases, decorations } = this;
        if (decorations?.model !== model) return [];
        return this.views.flatMap((view) => {
            const line = endLineOf(decorations, view.decorationIndex);
            if (line === null) return [];
            const picture = view.pianoroll
                ? pianorollPicture(view.pianoroll, canvases.lastRoll(view.key))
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
