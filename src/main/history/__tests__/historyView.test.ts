import { describe, expect, it } from 'vitest';
import { foldHistory } from '../historyFold';
import type { HistoryRecord, SaveRecord } from '../historyRecords';
import { historyViewOf, restoredHeads, tagRecordsOf } from '../historyView';

const u = (id: string, ts: number, p: string[], src = id): HistoryRecord => ({
    facets: [],
    id,
    p,
    src,
    t: 'u',
    ts,
});
const s = (
    id: string,
    ts: number,
    prev: string | null,
    src: string,
    link?: string,
): SaveRecord => ({
    id,
    prev,
    src,
    t: 's',
    ts,
    ...(link ? { u: link } : {}),
});

describe('historyViewOf', () => {
    it('lists every update and save with where the history stands', () => {
        const fold = foldHistory([
            u('root', 50, []),
            u('a', 10, ['root']),
            s('s1', 15, null, 'a', 'a'),
        ]);
        const heads = { head: 'a', saveHead: 's1', sounding: 'a' };
        const view = historyViewOf(fold, heads);
        expect(view).toMatchObject(heads);
        expect(
            [...view.rows]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((r) => [r.id, r.kind, r.parents, r.update]),
        ).toEqual([
            ['a', 'update', ['root'], undefined],
            ['root', 'update', [], undefined],
            ['s1', 'save', [], 'a'],
        ]);
    });
});

describe('restoredHeads', () => {
    const fold = foldHistory([
        u('root', 1, [], 'one'),
        u('two', 2, ['root'], 'two'),
        s('s1', 3, null, 'one'),
        s('s2', 4, 's1', 'two', 'two'),
        s('s3', 5, 's2', 'three'),
        { ...s('st', 6, 's3', 'one'), stash: true },
    ]);

    it('heads an update and the newest disk save of its text', () => {
        expect(restoredHeads(fold, 'root')).toMatchObject({
            save: { id: 's1' },
            update: { id: 'root' },
        });
        expect(restoredHeads(fold, 'two')?.save?.id).toBe('s2');
    });

    it('heads a save and the update it links or that plays its text', () => {
        expect(restoredHeads(fold, 's2')?.update?.id).toBe('two');
        expect(restoredHeads(fold, 's1')?.update?.id).toBe('root');
        expect(restoredHeads(fold, 's3')).toEqual({
            save: expect.objectContaining({ id: 's3' }),
            update: undefined,
        });
        expect(restoredHeads(fold, 'missing')).toBeNull();
    });
});

describe('tagRecordsOf', () => {
    let next = 0;
    const id = () => `t${++next}`;

    it('writes one record per edit, two for a label rename', () => {
        expect(
            tagRecordsOf({ kind: 'star', node: 'n', op: 'set' }, 7, id),
        ).toEqual([
            {
                id: 't1',
                kind: 'star',
                name: '',
                node: 'n',
                op: 'set',
                t: 'tag',
                ts: 7,
            },
        ]);
        expect(
            tagRecordsOf({ kind: 'scene', name: 'intro', op: 'del' }, 7, id),
        ).toEqual([
            {
                id: 't2',
                kind: 'scene',
                name: 'intro',
                op: 'del',
                t: 'tag',
                ts: 7,
            },
        ]);
        expect(
            tagRecordsOf(
                { kind: 'label', name: 'a', node: 'n', op: 'rename', to: 'b' },
                7,
                id,
            ).map((r) => [r.op, r.name]),
        ).toEqual([
            ['del', 'a'],
            ['set', 'b'],
        ]);
    });
});
