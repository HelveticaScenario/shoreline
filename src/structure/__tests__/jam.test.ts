import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { holds, specOf } from '../kinds';
import { isSameEdit } from '../ops';
import { parsePatch } from '../parser';
import { isLive, printPatch } from '../print';
import { keyOf } from '../syntax';
import type { Replica } from '../replica';
import { resolveNames } from '../scope';
import { fieldKey, type Node, type Tree } from '../tree';
import { PATCHES } from './patches';
import { Jam } from './performers';
import { Random, seeds } from './random';

const NAMES = ['ana', 'ben', 'cy'];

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

/**
 * An update plays its author's claims, all of each as everyone sees it. Only
 * claims it says it needs can join them, and nothing else can refuse it.
 */
function checkUpdate(copy: Replica, author: string): void {
    const { needs, problems, tree } = copy.compose(author);
    const forced = copy.compose(author, true);
    const claims = copy.claims.filter((claim) => claim.author === author);
    const taken = [...claims, ...needs];
    expect(tree === null).toBe(problems.length > 0 || needs.length > 0);
    expect(forced.tree === null).toBe(problems.length > 0);
    if (claims.length === 0) {
        expect(taken).toEqual([]);
        expect(problems).toEqual([]);
    }
    const { nodes: seen, root: patch } = copy.live;
    const names = resolveNames(patch);
    for (const { author: owner, name, node } of problems) {
        expect(taken.map((claim) => claim.author)).toContain(owner);
        const now = seen.get(node)!;
        // Whatever refuses an update is broken for everyone to see.
        expect(name === null ? holesIn(now) : [names.get(now)]).not.toEqual(
            name === null ? [] : [expect.anything()],
        );
    }
    if (!forced.tree) {
        return;
    }
    const { nodes, root, selection } = forced.tree;
    expect(holesIn(root)).toEqual([]);
    const run = printPatch(root, 'run');
    expect(parseShoreline(run, { cache: false }).broken).toEqual([]);
    const expected = new Map(copy.played.selection);
    for (const op of taken.flatMap(({ edits }) => edits)) {
        expected.set(fieldKey(op.node, op.field), op);
        expect(nodes.has(op.node)).toBe(copy.live.nodes.has(op.node));
    }
    for (const [key, op] of expected) {
        expect(isSameEdit(selection.get(key), op), key).toBe(true);
    }
}

describe('a jam', () => {
    it('never breaks a patch, and never plays an edit for someone else', () => {
        for (const seed of seeds(60)) {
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
                    const author = random.pick(NAMES);
                    checkUpdate(random.pick(jam.copies), author);
                    if (random.chance(0.1)) {
                        story.push(`${author} updates`);
                        jam.update(author, random.chance(0.5));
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
    }, 120_000);
});

/**
 * Once everyone has updated, what plays is what everyone sees, unless someone
 * took away a name that is still used.
 */
function checkAllPlays(jam: Jam): void {
    const [host] = jam.copies;
    const isStuck = ['start', ...NAMES].map((name) => {
        jam.update(name, true);
        return host.compose(name, true).tree === null;
    });
    if (!isStuck.includes(true)) {
        expect(host.claims).toEqual([]);
        expect(printPatch(host.played.root)).toBe(host.text);
    }
}
