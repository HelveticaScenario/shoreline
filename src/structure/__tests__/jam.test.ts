import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { holds, specOf } from '../kinds';
import { isSameEdit } from '../ops';
import { parsePatch } from '../parser';
import { isLive, printPatch } from '../print';
import { keyOf } from '../syntax';
import { type Node, selected, type Tree } from '../tree';
import { PATCHES } from './patches';
import { Jam } from './performers';
import { Random, seeds } from './random';

const NAMES = ['ana', 'ben', 'cy'];
const FIELDS = ['kind', 'place', 'value', 'off', 'gap'] as const;

/** The holes in the code of a tree that is on. */
function holesIn(node: Node): string[] {
    const { kind, slots, value } = node;
    return [
        ...(holds(kind, value) ? [] : [`${kind} without a value`]),
        ...Object.entries(slots).flatMap(([slot, children]) =>
            children.length === 0 && specOf(kind).slots[slot].arity === 'one'
                ? [`${kind}.${slot}`]
                : children.filter(isLive).flatMap(holesIn),
        ),
    ];
}

function checkReadsBack(tree: Tree): void {
    const { dropped, gaps } = parsePatch(printPatch(tree.root));
    expect(dropped).toEqual([]);
    expect(gaps).toBe(0);
}

/** An update holds no hole, no broken code and nobody else's edit. */
function checkUpdate(tree: Tree, playing: Tree, author: string): void {
    expect(holesIn(tree.root)).toEqual([]);
    const run = printPatch(tree.root, 'run');
    expect(parseShoreline(run, { cache: false }).broken).toEqual([]);
    for (const node of tree.nodes.keys()) {
        for (const field of FIELDS) {
            const op = selected(tree.selection, node, field);
            if (op && op.author !== author) {
                const played = selected(playing.selection, node, field);
                expect(isSameEdit(op, played), JSON.stringify(op)).toBe(true);
            }
        }
    }
}

/** Jams that ended with edits only a shared update could play. */
let knots = 0;

describe('a jam', () => {
    it('never breaks a patch, and never plays an edit for someone else', () => {
        const all = seeds(60);
        for (const seed of all) {
            const random = new Random(seed);
            const jam = new Jam(random.pick(PATCHES), NAMES, random);
            const story: string[] = [];
            try {
                for (let turn = 0; turn < 40; turn += 1) {
                    story.push(jam.act());
                    jam.deliver(random.pick([0, 0.3, 0.9]));
                    for (const copy of jam.copies) {
                        checkReadsBack(copy.live);
                    }
                    const copy = random.pick(jam.copies);
                    const author = random.pick(NAMES);
                    const { problems, tree } = copy.compose(author);
                    if (problems.length > 0) {
                        expect(tree).toBe(copy.played);
                        expect(
                            copy.pending.some((edit) => edit.author === author),
                        ).toBe(true);
                    }
                    checkUpdate(tree, copy.played, author);
                    if (random.chance(0.1)) {
                        story.push(`${author} updates`);
                        jam.update(author);
                    }
                }
                jam.deliver(1);
                const [host, ...guests] = jam.copies;
                for (const guest of guests) {
                    expect(guest.text).toBe(host.text);
                    expect(keyOf(guest.played.root)).toBe(
                        keyOf(host.played.root),
                    );
                }
                if (holesIn(host.live.root).length === 0) {
                    checkAllPlays(jam);
                }
            } catch (error) {
                throw new Error(`seed ${seed}\n${story.join('\n')}`, {
                    cause: error,
                });
            }
        }
        expect(knots).toBeLessThanOrEqual(1 + all.length / 100);
    });
});

/**
 * Once everyone has updated, what plays is what everyone sees. Edits that only
 * make sense together may need them to update together.
 */
function checkAllPlays(jam: Jam): void {
    const [host] = jam.copies;
    let before = '';
    while (before !== printPatch(host.played.root)) {
        before = printPatch(host.played.root);
        for (const name of ['start', ...NAMES]) {
            jam.update(name);
        }
    }
    if (before !== host.text) {
        knots += 1;
        jam.update('start', ...NAMES);
    }
    expect(printPatch(host.played.root)).toBe(host.text);
}
