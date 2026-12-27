import { describe, expect, it } from 'vitest';
import { foldHistory } from '../historyFold';
import type { UpdateRecord } from '../historyRecords';
import { historyViewOf, tagRecordsOf } from '../historyView';

const u = (
    id: string,
    ts: number,
    prev: string | null,
    src = id,
): UpdateRecord => ({
    facets: [],
    id,
    prev,
    src,
    t: 'u',
    ts,
});
describe('historyViewOf', () => {
    it('lists every update with its tags, who made it and which one plays', () => {
        const view = historyViewOf(
            foldHistory([
                u('first', 5, null),
                { ...u('a', 10, 'first'), by: 'Gus', control: true },
                {
                    id: 't',
                    kind: 'star',
                    name: '',
                    node: 'a',
                    op: 'set',
                    t: 'tag',
                    ts: 11,
                },
            ]),
            'a',
        );
        expect(view).toEqual({
            rows: [
                {
                    facets: [],
                    id: 'first',
                    labels: [],
                    prev: null,
                    starred: false,
                    ts: 5,
                },
                {
                    by: 'Gus',
                    control: true,
                    facets: [],
                    id: 'a',
                    labels: [],
                    prev: 'first',
                    starred: true,
                    ts: 10,
                },
            ],
            sounding: 'a',
        });
    });
});

describe('tagRecordsOf', () => {
    const fold = foldHistory([u('n', 5, null)]);

    it('writes one record per edit, two for a label rename', () => {
        expect(
            tagRecordsOf(
                fold,
                { kind: 'star', node: 'n', op: 'set' },
                7,
                'Hana',
            ),
        ).toEqual([
            {
                by: 'Hana',
                id: expect.any(String),
                kind: 'star',
                name: '',
                node: 'n',
                op: 'set',
                t: 'tag',
                ts: 7,
            },
        ]);
        expect(
            tagRecordsOf(
                fold,
                { kind: 'label', name: 'a', node: 'n', op: 'rename', to: 'b' },
                7,
            ).map((r) => [r.op, r.name]),
        ).toEqual([
            ['del', 'a'],
            ['set', 'b'],
        ]);
    });

    it('replaces a tag stamped by a clock that is ahead', () => {
        const star = { kind: 'star', node: 'n' } as const;
        const records = tagRecordsOf(fold, { ...star, op: 'set' }, 9_000);
        const starred = foldHistory([u('n', 5, null), ...records]);
        expect(starred.stars.has('n')).toBe(true);
        records.push(...tagRecordsOf(starred, { ...star, op: 'del' }, 1));
        expect(foldHistory([u('n', 5, null), ...records]).stars.size).toBe(0);
    });
});
