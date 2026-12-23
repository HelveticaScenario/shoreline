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
    let next = 0;
    const id = () => `t${++next}`;

    it('writes one record per edit, two for a label rename', () => {
        expect(
            tagRecordsOf({ kind: 'star', node: 'n', op: 'set' }, 7, id, 'Hana'),
        ).toEqual([
            {
                by: 'Hana',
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
