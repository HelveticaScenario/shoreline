import { pathToFileURL } from 'node:url';
import { changeSummary } from '../../shared/historyFormat';
import type { HistoryView } from '../../shared/historyTypes';
import { songPathFor } from '../../shared/song/songPaths';
import type { SongState } from '../../shared/song/songTypes';
import type { SongContext } from '../../lsp/protocol';
import type { HistoryReader } from '../history/historyAccess';

export interface SongContextDeps {
    /** The histories this window shows: the host's while a session guest. */
    history: () => HistoryReader;
    /** The named slots of the patch at `patchPath`, as it plays, else as saved. */
    slots: (patchPath: string) => Promise<string[]>;
    /** The song's state as this window shows it. */
    state: () => SongState;
    push: (context: SongContext) => void;
    forget: (songUri: string) => void;
}

/** What the history and the slots give a song script's cues; problems come from the state. */
type Named = Omit<SongContext, 'problems'>;

/** The scenes and nodes of `view`, by the script at `songUri`. */
function namedIn(
    songUri: string,
    view: HistoryView | null,
    slots: string[],
): Named {
    const rows = view?.rows ?? [];
    return {
        nodes: rows.map((row) => ({
            id: row.id,
            labels: row.labels,
            summary: changeSummary(row),
            ts: row.ts,
        })),
        scenes: rows.flatMap((row) =>
            row.scenes.map((name) => ({
                name,
                nodeId: row.id,
                summary: changeSummary(row),
                ts: row.ts,
            })),
        ),
        slots,
        songUri,
    };
}

const songUriOf = (patchPath: string): string | null => {
    const songPath = songPathFor(patchPath);
    return songPath === null ? null : pathToFileURL(songPath).href;
};

/**
 * What the language server knows of each song script the window shows: its
 * patch's scenes, nodes and slots, rebuilt when the history changes or a
 * run lands, and the song's problems while it plays that patch. A rebuild
 * that a newer one overtakes pushes nothing.
 */
export class SongContexts {
    /** Each patch whose song script is shown, with what was pushed for it. */
    private readonly shown = new Map<
        string,
        { generation: number; named: Named | null }
    >();

    constructor(private readonly deps: SongContextDeps) {}

    /** The window shows the song script of `patchPath`, or stops showing it. */
    show(patchPath: string, isShown: boolean): void {
        const songUri = songUriOf(patchPath);
        if (songUri === null || this.shown.has(patchPath) === isShown) {
            return;
        }
        if (isShown) {
            this.shown.set(patchPath, { generation: 0, named: null });
            void this.rebuild(patchPath);
        } else {
            this.shown.delete(patchPath);
            this.deps.forget(songUri);
        }
    }

    /** The history or the slots of `patchPath` changed. */
    changed(patchPath: string): void {
        if (this.shown.has(patchPath)) {
            void this.rebuild(patchPath);
        }
    }

    /** The song's state changed: its problems go to the scripts shown. */
    stateChanged(): void {
        for (const [patchPath, { named }] of this.shown) {
            if (named !== null) {
                this.push(patchPath, named);
            }
        }
    }

    private async rebuild(patchPath: string): Promise<void> {
        const entry = this.shown.get(patchPath);
        const songUri = songUriOf(patchPath);
        if (!entry || songUri === null) {
            return;
        }
        const generation = ++entry.generation;
        const [view, slots] = await Promise.all([
            this.deps
                .history()
                .view(patchPath)
                .catch(() => null),
            this.deps.slots(patchPath).catch(() => []),
        ]);
        if (
            this.shown.get(patchPath) !== entry ||
            entry.generation !== generation
        ) {
            return;
        }
        entry.named = namedIn(songUri, view, slots);
        this.push(patchPath, entry.named);
    }

    private push(patchPath: string, named: Named): void {
        const state = this.deps.state();
        this.deps.push({
            ...named,
            problems: state.patchPath === patchPath ? state.problems : [],
        });
    }
}
