import * as fc from 'fast-check';
import { pathToFileURL } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import type { HistoryRow, HistoryView } from '../../../shared/historyTypes';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import type { SongContext } from '../../../lsp/protocol';
import { SongContexts } from '../songContext';
import { fuzzOptions } from './fuzzRuns';

const PATCH = '/ws/my live.sl';
const SONG_URI = pathToFileURL('/ws/my live.song.ts').href;

const row = (id: string, over: Partial<HistoryRow> = {}): HistoryRow => ({
    facets: ['bass'],
    id,
    kind: 'update',
    labels: [],
    parents: ['root'],
    scenes: [],
    starred: false,
    ts: 1_000,
    ...over,
});

const view = (...rows: HistoryRow[]): HistoryView => ({
    head: null,
    rows,
    saveHead: null,
    sounding: null,
});

/** A deferred answer, resolved by the test. */
function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function contextsOf(options: {
    views: () => Promise<HistoryView | null>;
    slots?: () => Promise<string[]>;
    state?: () => SongState;
}) {
    const pushed: SongContext[] = [];
    const forget = vi.fn();
    const contexts = new SongContexts({
        forget,
        history: () => ({ source: async () => null, view: options.views }),
        push: (context) => pushed.push(context),
        slots: options.slots ?? (async () => ['bass', 'drums']),
        state: options.state ?? (() => STOPPED_SONG),
    });
    return { contexts, forget, pushed };
}

describe('SongContexts', () => {
    test('a shown script learns its scenes, nodes and slots', async () => {
        const { contexts, pushed } = contextsOf({
            views: async () =>
                view(
                    row('a', { scenes: ['intro', 'verse'] }),
                    row('b', { labels: ['groove'] }),
                    row('s', { kind: 'save' }),
                    row('c', { scenes: ['drop'], ts: 2_000 }),
                ),
        });
        contexts.show(PATCH, true);
        await settle();
        expect(pushed).toEqual([
            {
                nodes: [
                    { id: 'a', labels: [], summary: ['bass'], ts: 1_000 },
                    {
                        id: 'b',
                        labels: ['groove'],
                        summary: ['bass'],
                        ts: 1_000,
                    },
                    { id: 's', labels: [], summary: 'Saved', ts: 1_000 },
                    { id: 'c', labels: [], summary: ['bass'], ts: 2_000 },
                ],
                problems: [],
                scenes: [
                    {
                        name: 'intro',
                        nodeId: 'a',
                        summary: ['bass'],
                        ts: 1_000,
                    },
                    {
                        name: 'verse',
                        nodeId: 'a',
                        summary: ['bass'],
                        ts: 1_000,
                    },
                    { name: 'drop', nodeId: 'c', summary: ['bass'], ts: 2_000 },
                ],
                slots: ['bass', 'drums'],
                songUri: SONG_URI,
            },
        ]);
    });

    test('a patch without history has nothing to name', async () => {
        const { contexts, pushed } = contextsOf({ views: async () => null });
        contexts.show(PATCH, true);
        await settle();
        expect(pushed[0]).toMatchObject({ nodes: [], scenes: [] });
    });

    test('a change rebuilds only a shown script, and hiding it forgets it', async () => {
        const views = vi.fn(async () => view(row('a')));
        const { contexts, forget, pushed } = contextsOf({ views });
        contexts.changed(PATCH);
        await settle();
        expect(pushed).toHaveLength(0);
        contexts.show(PATCH, true);
        contexts.show(PATCH, true);
        await settle();
        contexts.changed(PATCH);
        await settle();
        expect(views).toHaveBeenCalledTimes(2);
        contexts.show(PATCH, false);
        expect(forget).toHaveBeenCalledWith(SONG_URI);
        contexts.changed(PATCH);
        await settle();
        expect(pushed).toHaveLength(2);
    });

    test('the song’s problems reach the script of the patch it plays', async () => {
        let state: SongState = STOPPED_SONG;
        const problem = { line: 3, message: 'No scene', ref: 'drop' };
        const { contexts, pushed } = contextsOf({
            state: () => state,
            views: async () => view(row('a')),
        });
        contexts.show(PATCH, true);
        contexts.show('/ws/other.sl', true);
        await settle();
        pushed.length = 0;
        state = {
            ...STOPPED_SONG,
            patchPath: PATCH,
            problems: [problem],
            status: 'playing',
        };
        contexts.stateChanged();
        expect(
            pushed.map(({ problems, songUri }) => [songUri, problems]),
        ).toEqual([
            [SONG_URI, [problem]],
            [pathToFileURL('/ws/other.song.ts').href, []],
        ]);
    });

    test('a path that names no patch has no song', async () => {
        const { contexts, pushed } = contextsOf({
            views: async () => view(),
        });
        contexts.show('/ws/notes.txt', true);
        await settle();
        expect(pushed).toHaveLength(0);
    });

    test('whatever order reads answer in, the last push is of the last change', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.integer({ min: 1, max: 6 }),
                fc.func(fc.integer()),
                async (changes, order) => {
                    const reads: {
                        answer: ReturnType<typeof deferred<HistoryView>>;
                        n: number;
                    }[] = [];
                    const { contexts, pushed } = contextsOf({
                        views: () => {
                            const answer = deferred<HistoryView>();
                            reads.push({ answer, n: reads.length });
                            return answer.promise;
                        },
                    });
                    contexts.show(PATCH, true);
                    for (let i = 1; i < changes; i++) {
                        contexts.changed(PATCH);
                    }
                    const shuffled = [...reads].sort(
                        (a, b) => order(a.n) - order(b.n) || a.n - b.n,
                    );
                    for (const { answer, n } of shuffled) {
                        answer.resolve(view(row(`n${n}`)));
                        await settle();
                    }
                    expect(pushed.at(-1)?.nodes.map(({ id }) => id)).toEqual([
                        `n${changes - 1}`,
                    ]);
                    expect(
                        pushed.every(
                            ({ nodes }) => nodes[0]?.id === `n${changes - 1}`,
                        ),
                    ).toBe(true);
                },
            ),
            fuzzOptions(50),
        );
    });
});
