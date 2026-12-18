import { describe, expect, it } from 'vitest';
import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import type {
    BufferSlotClaims,
    SessionPeer,
} from '../../../../shared/sessionTypes';
import {
    computeScopedFoldLines,
    computeSlotOwnerBadges,
    detectAutoClaimSlot,
    findTrackSlotAtOffset,
    listTrackSlots,
} from '../slotFoldingController';

const SAMPLE_PATCH = [
    'const root = "c2"',
    'bass: $saw(root)',
    '    .lpf(800)',
    '    .gain(3)',
    'lead: $sine("e4")',
    '    .gain(2)',
    'hat: $noise()',
].join('\n');

const PEERS: SessionPeer[] = [
    { color: '#7dd3fc', id: 'peer-a', name: 'Alex', role: 'host' },
    { color: '#f9a8d4', id: 'peer-b', name: 'Sam', role: 'guest' },
];

const parseTree = (src: string) =>
    buildPatchDocumentTree(
        parseShoreline(src, { cache: false, recover: true }),
    );

describe('slotFoldingController', () => {
    it('folds only unowned multiline tracks when focusOwnedOnly is enabled', () => {
        const tree = parseTree(SAMPLE_PATCH);
        const claims: BufferSlotClaims = {
            'track:bass': {
                mode: 'explicit',
                peerId: 'peer-a',
                since: 1,
                slotId: 'track:bass',
            },
            'track:lead': {
                mode: 'auto',
                peerId: 'peer-b',
                since: 2,
                slotId: 'track:lead',
            },
        };

        // Disabled -> folds nothing
        expect(computeScopedFoldLines(tree, claims, 'peer-a', false)).toEqual(
            [],
        );

        // Peer A focused -> folds `lead:` (0-based line 4, multiline, owned by peer-b), keeps `bass:` (owned) and `hat:` (single line)
        expect(computeScopedFoldLines(tree, claims, 'peer-a', true)).toEqual([
            4,
        ]);

        // Peer B focused -> folds `bass:` (0-based line 1, multiline, owned by peer-a)
        expect(computeScopedFoldLines(tree, claims, 'peer-b', true)).toEqual([
            1,
        ]);
    });

    it('auto-claims unclaimed tracks on edit and ignores already-claimed tracks and consts', () => {
        const tree = parseTree(SAMPLE_PATCH);
        const claims: BufferSlotClaims = {
            'track:bass': {
                mode: 'explicit',
                peerId: 'peer-a',
                since: 1,
                slotId: 'track:bass',
            },
        };

        // Editing inside `const root` -> does not claim
        expect(detectAutoClaimSlot(tree, 6, claims, 'peer-b')).toBeNull();
        // Editing inside claimed `bass:` -> does not steal
        expect(
            detectAutoClaimSlot(
                tree,
                SAMPLE_PATCH.indexOf('.lpf'),
                claims,
                'peer-b',
            ),
        ).toBeNull();
        // Editing inside unclaimed `lead:` -> auto-claims `track:lead`
        expect(
            detectAutoClaimSlot(
                tree,
                SAMPLE_PATCH.indexOf('$sine'),
                claims,
                'peer-b',
            ),
        ).toBe('track:lead');
    });

    it('computes header-line owner badges for claimed slots', () => {
        const tree = parseTree(SAMPLE_PATCH);
        const claims: BufferSlotClaims = {
            'track:bass': {
                mode: 'explicit',
                peerId: 'peer-a',
                since: 1,
                slotId: 'track:bass',
            },
            'track:lead': {
                mode: 'auto',
                peerId: 'peer-b',
                since: 2,
                slotId: 'track:lead',
            },
        };

        const badges = computeSlotOwnerBadges(tree, claims, PEERS, 'peer-a');
        expect(badges).toEqual([
            {
                endColumn: 'bass: $saw(root)'.length + 1,
                isSelf: true,
                lineNumber: 2,
                ownerName: 'Alex',
                slotId: 'track:bass',
            },
            {
                endColumn: 'lead: $sine("e4")'.length + 1,
                isSelf: false,
                lineNumber: 5,
                ownerName: 'Sam',
                slotId: 'track:lead',
            },
        ]);
    });

    it('lists track slots in source order and resolves the track at an offset', () => {
        const tree = parseTree(SAMPLE_PATCH);

        expect(listTrackSlots(tree)).toEqual([
            { id: 'track:bass', kind: 'track', name: 'bass' },
            { id: 'track:lead', kind: 'track', name: 'lead' },
            { id: 'track:hat', kind: 'track', name: 'hat' },
        ]);

        // Inside `const root` -> null
        expect(findTrackSlotAtOffset(tree, 6)).toBeNull();
        // Inside `bass:` -> bass
        expect(
            findTrackSlotAtOffset(tree, SAMPLE_PATCH.indexOf('.lpf')),
        ).toEqual({
            id: 'track:bass',
            kind: 'track',
            name: 'bass',
        });
        // Inside `hat:` -> hat
        expect(
            findTrackSlotAtOffset(tree, SAMPLE_PATCH.indexOf('$noise')),
        ).toEqual({
            id: 'track:hat',
            kind: 'track',
            name: 'hat',
        });
    });
});
