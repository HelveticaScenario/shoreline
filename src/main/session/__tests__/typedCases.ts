import { describe, expect, it } from 'vitest';
import { textOf } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { keysOf, linesMoved, paramResolver } from './writtenEdits';

/**
 * Who edits what: where it is, with what goes between two bars, and the new text.
 * Nowhere, it is that their update plays. With a number, they move lines past the
 * one below or above.
 */
type Edit =
    | readonly [who: string, place: string, text: string]
    | readonly [who: string, by: 1 | -1, lines: string];

/** What each edits in turn, and the update that some of them get. */
export type Case = readonly [
    what: string,
    playing: string,
    edits: readonly Edit[],
    updates: Readonly<Record<string, string>>,
];

/**
 * A patch without its space, but for where code goes on after comments, and
 * without the commas and braces around nothing.
 */
function bare(source: string): string {
    return source
        .replaceAll(/\/\/.*(?:\n(?!\s*\/\/)|$)/g, '$&;')
        .replaceAll(/\s+/g, '')
        .replaceAll(/,(?=[}\])])/g, '')
        .replaceAll('{}', '')
        .replaceAll(/(?<=\(),|,(?=\))/g, '');
}

function updatesOf(
    [, playing, edits, updates]: Case,
    isTyped: boolean,
): Record<string, string> {
    const timeline = new Timeline(
        { changes: [], playing: `${playing}\n`, taken: [] },
        paramResolver,
    );
    for (const [author, place, text] of edits) {
        if (place === '') {
            const moment = timeline.mark();
            const { source } = compose(moment.state, author);
            timeline.land(moment, author, false, source!);
            continue;
        }
        if (typeof place === 'number') {
            const moved = linesMoved(textOf(timeline.state), text, place);
            timeline.writeAll(
                moved.map((edit) => ({ ...edit, author, kind: 'typing' })),
            );
            continue;
        }
        const [before, gone, after] = place.split('|');
        const at = textOf(timeline.state).indexOf(before + gone + after);
        expect(at, place).not.toBe(-1);
        const start = at + before.length;
        const edit = { end: start + gone.length, start, text };
        for (const key of keysOf(edit, isTyped)) {
            timeline.write({ ...key, author, kind: 'typing' });
        }
    }
    return Object.fromEntries(
        Object.keys(updates).map((who) => {
            const { needs, source } = compose(timeline.state, who);
            const needed = needs.map(({ author }) => author).join();
            return [
                who,
                needed ? `needs ${needed}` : bare(source ?? 'refused'),
            ];
        }),
    );
}

const bareAll = (updates: Readonly<Record<string, string>>) =>
    Object.fromEntries(
        Object.entries(updates).map(([who, source]) => [
            who,
            source.startsWith('needs ') ? source : bare(source),
        ]),
    );

/** Checks the updates of each case, with its edits typed and with them pasted. */
export const checkUpdates = (what: string, cases: readonly Case[]) =>
    describe.each([
        ['typed', true],
        ['pasted', false],
    ])(`${what}, %s`, (_, isTyped) => {
        it.each(cases)('%s', (...each) => {
            expect(updatesOf(each, isTyped)).toEqual(bareAll(each[3]));
        });
    });
