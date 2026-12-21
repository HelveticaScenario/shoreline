import * as fc from 'fast-check';
import * as Y from 'yjs';
import { describe, expect, it } from 'vitest';
import { PeerEditHistory } from '../peerEditHistory';

const origin = (peerId: string) => ({ kind: 'remote-peer', peerId });

/** Text parses whole here while it holds no `(` without its `)`. */
const balanced = (text: string) =>
    text.split('(').length === text.split(')').length;

function setup(initial: string) {
    const doc = new Y.Doc();
    const text = doc.getText('content');
    doc.transact(() => text.insert(0, initial), 'init');
    const history = new PeerEditHistory(
        text,
        [],
        (o) =>
            typeof o === 'object' && o !== null && 'peerId' in o
                ? String((o as { peerId: string }).peerId)
                : null,
        balanced,
    );
    const edit = (peerId: string, fn: () => void) =>
        doc.transact(fn, origin(peerId));
    return { doc, edit, history, text };
}

describe('PeerEditHistory', () => {
    it('undoes only the other performers’ edits, keeping the author’s interleaved ones', () => {
        const { edit, history, text } = setup(
            'kick: $saw(100)\nbass: $sine(50)\n',
        );
        edit('b', () => text.insert(text.toJSON().indexOf('$saw'), '('));
        edit('a', () => {
            const at = text.toJSON().indexOf('50');
            text.delete(at, 2);
            text.insert(at, '60');
        });
        edit('b', () => text.delete(0, 4));

        const view = history.viewOf('a')!;
        expect(view.text).toBe('kick: $saw(100)\nbass: $sine(60)\n');
        expect(text.toJSON()).toBe(': ($saw(100)\nbass: $sine(60)\n');
        const live = text.toJSON();
        const bass = live.indexOf('bass');
        expect(
            view.text.slice(
                view.fromLive(bass, 'start'),
                view.fromLive(live.length - 1, 'end'),
            ),
        ).toBe('bass: $sine(60)');
        expect(
            view.text.slice(
                view.fromLive(0, 'start'),
                view.fromLive(live.indexOf('\n'), 'end'),
            ),
        ).toBe(': $saw(100)');
    });

    it('has no view when only the author edited since the buffer last parsed', () => {
        const { edit, history, text } = setup('a: 1\n');
        edit('a', () => text.insert(0, '('));
        expect(history.viewOf('a')).toBeNull();
        edit('b', () => text.insert(text.length, '('));
        expect(history.viewOf('a')?.text).toBe('(a: 1\n');
    });

    it('never undoes past a state that parsed', () => {
        const { edit, history, text } = setup('a: 1\n');
        edit('b', () => text.insert(0, '('));
        edit('b', () => text.insert(text.length, ')'));
        expect(history.viewOf('a')).toBeNull();
        edit('c', () => text.insert(0, '('));
        expect(history.viewOf('a')?.text).toBe('(a: 1\n)');
    });

    it('leaves edits by nobody in every view', () => {
        const { doc, edit, history, text } = setup('a: 1\n');
        doc.transact(() => text.insert(0, 'disk('), 'disk');
        edit('b', () => text.insert(text.length, 'x'));
        expect(history.viewOf('a')?.text).toBe('disk(a: 1\n');
    });

    it(
        'never holds a value the buffer never showed',
        { retry: 0 },
        async () => {
            const op = fc.record({
                at: fc.nat(5),
                del: fc.nat(3),
                peer: fc.constantFrom('a', 'b', 'c'),
                slot: fc.nat(2),
                typed: fc.stringMatching(/^[0-9]{0,3}$/),
            });
            const values = (text: string) =>
                /^p\((.*?)\) q\((.*?)\) r\((.*?)\) \($/.exec(text)!.slice(1);
            await fc.assert(
                fc.property(fc.array(op, { maxLength: 25 }), (ops) => {
                    const { edit, history, text } = setup('p(800) q(20) r(5) ');
                    edit('b', () => text.insert(text.length, '('));
                    const shown = values(text.toJSON()).map(
                        (v) => new Set([v]),
                    );
                    for (const { at, del, peer, slot, typed } of ops) {
                        const live = text.toJSON();
                        const start = live.indexOf(`${'pqr'[slot]}(`) + 2;
                        const value = values(live)[slot];
                        const from = Math.min(at, value.length);
                        edit(peer, () => {
                            text.delete(
                                start + from,
                                Math.min(del, value.length - from),
                            );
                            text.insert(start + from, typed);
                        });
                        values(text.toJSON()).forEach((v, i) =>
                            shown[i].add(v),
                        );
                        for (const author of ['a', 'c']) {
                            const view = `${history.viewOf(author)!.text}(`;
                            values(view).forEach((v, i) => {
                                expect([...shown[i]]).toContain(v);
                            });
                        }
                    }
                }),
                { numRuns: 500 },
            );
        },
    );
});
