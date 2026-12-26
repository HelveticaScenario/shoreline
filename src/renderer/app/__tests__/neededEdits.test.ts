import { expect, test } from 'vitest';
import { neededEditsMessage } from '../neededEdits';

const peers = [
    { id: 'f', name: 'Fred' },
    { id: 'a', name: 'Ana' },
];

test('names each edit and performer once', () => {
    const edits = [
        { peerId: 'f', statement: 'cutoff' },
        { peerId: 'f', statement: 'seq' },
        { peerId: 'a', statement: 'cutoff' },
    ];
    expect(neededEditsMessage(edits, false, peers)).toBe(
        'Your update needs edits to `cutoff` and `seq` by Fred and Ana that are not playing yet.',
    );
});

test('says when a performer has left, or is still writing', () => {
    const edits = [{ peerId: 'x', statement: 'cutoff' }];
    expect(neededEditsMessage(edits, true, peers)).toBe(
        'Your update needs edits to `cutoff` by someone who left that are not finished yet.',
    );
});
