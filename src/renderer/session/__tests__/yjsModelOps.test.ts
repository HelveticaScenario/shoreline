import { expect, it } from 'vitest';
import * as Y from 'yjs';
import { replaceInText } from '../../../shared/yText';
import { yDeltaToEditOps } from '../yjsModelOps';

it('reads code put in and taken out at one place as one edit', () => {
    const text = new Y.Doc().getText('content');
    text.insert(0, 'fm: 1, pw: 2');
    const seen: unknown[] = [];
    text.observe(({ delta }) => seen.push(yDeltaToEditOps(delta)));
    text.doc!.transact(() => replaceInText(text, 4, 1, '15'));
    text.doc!.transact(() => {
        replaceInText(text, 0, 2, 'fmMode');
        replaceInText(text, text.length - 1, 1, '');
    });
    expect(text.toJSON()).toBe('fmMode: 15, pw: ');
    expect(seen).toEqual([
        [{ end: 5, start: 4, text: '15' }],
        [
            { end: 2, start: 0, text: 'fmMode' },
            { end: 13, start: 12, text: '' },
        ],
    ]);
});
