/**
 * `$group()` is the sum of the tracks whose labels name its track. A track
 * with a group suffix plays into the group and not to the output channels.
 */

import { describe, expect, test } from 'vitest';
import type { PatchGraph } from '@modular/core';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import { runPatch } from './runPatch';

function run(source: string): PatchGraph {
    return runPatch(source).patch;
}

const meters = (patch: PatchGraph) =>
    (patch.vuMeters as unknown as VuMeterDef[]).filter((m) => !m.main);

/** Each mixer strip's key with what the engine gates it from. */
const strips = (patch: PatchGraph) =>
    Object.fromEntries(
        (patch.mixer?.strips ?? []).map((s) => [
            s.key,
            {
                group: s.group ?? null,
                kind: s.kind,
                mute: s.mute,
                solo: s.solo,
            },
        ]),
    );

/** The ids of the modules `id` reads, through cables in its params. */
function reads(patch: PatchGraph, id: string): Set<string> {
    const byId = new Map(patch.modules.map((m) => [m.id, m]));
    const seen = new Set<string>();
    const visit = (value: unknown): void => {
        if (Array.isArray(value)) {
            value.forEach(visit);
        } else if (typeof value === 'object' && value !== null) {
            const cable = value as { type?: string; module?: string };
            if (cable.type === 'cable' && cable.module) {
                if (!seen.has(cable.module)) {
                    seen.add(cable.module);
                    visit(byId.get(cable.module)?.params);
                }
                return;
            }
            Object.values(value).forEach(visit);
        }
    };
    visit(byId.get(id)?.params);
    return seen;
}

const DRUMS = `
kick$drums: $sine('c1')
snare$drums: $noise()
drums$2: $group((mix) => mix.lpf('c8')).track({ gain: 3 })
bass: $saw('c2')
`;

describe('track groups', () => {
    test('members play into the group, which plays to its channels', () => {
        const patch = run(DRUMS);
        expect(meters(patch)).toMatchObject([
            { group: 'drums', isGroup: false, key: 'kick' },
            { group: 'drums', isGroup: false, key: 'snare' },
            { baseChannel: 2, group: null, isGroup: true, key: 'drums' },
            { group: null, isGroup: false, key: 'bass' },
        ]);
        const drums = reads(patch, '__vuTap_drums');
        expect(drums.has('__vuTap_kick')).toBe(true);
        expect(drums.has('__vuMute_kick')).toBe(true);
        expect(drums.has('__vuTap_snare')).toBe(true);
        expect(drums.has('__vuTap_bass')).toBe(false);
        // The members reach the output only through the group.
        const root = patch.modules.find((m) => m.id === 'ROOT_OUTPUT')!;
        const lanes = root.params.value as unknown[];
        expect(lanes).toHaveLength(4);
    });

    test('groups nest', () => {
        const patch = run(`
kick$drums: $sine('c1')
drums$rhythm: $group()
bass$rhythm: $saw('c2')
rhythm: $group().track({ gain: 4 })
`);
        const rhythm = reads(patch, '__vuTap_rhythm');
        expect(rhythm.has('__vuTap_drums')).toBe(true);
        expect(rhythm.has('__vuTap_kick')).toBe(true);
        expect(rhythm.has('__vuTap_bass')).toBe(true);
    });

    test('a group can be labelled before or after its members', () => {
        for (const source of [
            `drums: $group()\nkick$drums: $sine('c1')`,
            `kick$drums: $sine('c1')\ndrums: $group()`,
        ]) {
            const patch = run(source);
            expect(
                meters(patch)
                    .sort((a, b) => a.key.localeCompare(b.key))
                    .map((m) => [m.key, m.group, m.isGroup]),
            ).toEqual([
                ['drums', null, true],
                ['kick', 'drums', false],
            ]);
            expect(reads(patch, '__vuTap_drums').has('__vuTap_kick')).toBe(
                true,
            );
        }
    });

    test("a group's name reads as its final signal", () => {
        const patch = run(
            `${DRUMS}\npad: $sine('c4').amp($motionFollower(drums))`,
        );
        const follower = patch.modules.find(
            (m) => m.moduleType === '$motionFollower',
        )!;
        const heard = reads(patch, follower.id);
        // The group's mix after its own gain and mute.
        expect(heard.has('__vuTap_drums')).toBe(true);
        expect(heard.has('__vuMute_drums')).toBe(true);
        expect(heard.has('__vuTap_bass')).toBe(false);
    });

    test.each([
        [
            `kick$bass: $sine('c1')\nbass: $saw('c2')`,
            /bass, which is not a group.*\(line 1\)/,
        ],
        [`kick$drums: $sine('c1')`, /no track named drums/],
        [`a$a: $group()`, /plays back into a/],
        [`a$b: $group()\nb$a: $group()`, /plays back into/],
        [
            `verb$fx: $bus((mix) => mix.plate())\nfx: $group()`,
            /a bus cannot play into a group/,
        ],
        [
            `const box = { g: $group() }\ndrums: box.g`,
            "This track's value can be a group, but the patch can't tell from how it is written. Give the track $group(…) itself, or a const or function that always gives one.",
        ],
        [`drums: $group(1)`, /\$group takes a function that processes its mix/],
        [`fx: $sine('c3')\nkick$fx: $sine('c1')`, /not a group/],
    ])('%s', (source, message) => {
        expect(() => run(source)).toThrow(message);
    });
});

describe('solo across groups', () => {
    test("a soloed member's strip names its group, which the engine opens", () => {
        const patch = run(
            `S_kick$drums: $sine('c1')\nsnare$drums: $noise()\ndrums: $group()\nbass: $saw('c2')`,
        );
        expect(strips(patch)).toEqual({
            bass: { group: null, kind: 'track', mute: false, solo: false },
            drums: { group: null, kind: 'group', mute: false, solo: false },
            kick: { group: 'drums', kind: 'track', mute: false, solo: true },
            snare: { group: 'drums', kind: 'track', mute: false, solo: false },
        });
    });
});
