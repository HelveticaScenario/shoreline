// Random edits to a playing patch, of every kind that moves a tracked range.
import { expect, test } from 'vitest';
import { diffEdit, type SourceEdit } from '@shoreline/lang';
import { seededRandom } from '../../lang/__tests__/randomPatch';
import { highlights } from '../app/__tests__/textModel';
import { replaceModelText } from '../session/yjsModelOps';
import { followRuns, lines, playing, poll } from './playedRun';

followRuns();

const SEEDS = 60;
const NOTES = ['c2', 'e2', 'g2', 'a2'];
const PHRASE_LENGTH = 'c2 e2 g2'.length;

interface Line {
    id: number;
    /** The notes it plays, or null when it does not play. */
    plays: string | null;
    text: string;
}

const notesAt = ({ text }: Line) => text.indexOf('$(') + 3;
const notesOf = (line: Line) =>
    line.text.slice(notesAt(line), notesAt(line) + PHRASE_LENGTH);
const textOf = (patch: readonly Line[]) =>
    lines(...patch.map(({ text }) => text));

/**
 * Whether an unnamed line reads as another does or did, which leaves nothing
 * to tell which of them plays. `readings` has who read as what so far.
 */
function isUnclear(patch: readonly Line[], readings: Map<string, number>) {
    return patch.some((line) => {
        if (!line.text.startsWith('$')) {
            return false;
        }
        const notes = notesOf(line);
        const reader = readings.get(notes) ?? line.id;
        readings.set(notes, reader);
        return reader !== line.id;
    });
}

/** The edit that puts the lines of `after` that differ in place of `before`'s. */
function changedLines(before: string, after: string): SourceEdit {
    const [a, b] = [before, after].map((text) => text.match(/.*\n|.+$/g) ?? []);
    let head = 0;
    while (head < a.length && a[head] === b[head]) {
        head++;
    }
    let tail = 0;
    while (
        tail < Math.min(a.length, b.length) - head &&
        a.at(-1 - tail) === b.at(-1 - tail)
    ) {
        tail++;
    }
    const start = a.slice(0, head).join('').length;
    const middle = (from: string[]) =>
        from.slice(head, from.length - tail).join('');
    return { end: start + middle(a).length, start, text: middle(b) };
}

test('random edits never light a step of another statement', async () => {
    let lit = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
        const random = seededRandom(seed);
        const pick = <T>(from: readonly T[]) => from[random(from.length)];
        let ids = 0;
        const readings = new Map<string, number>();
        const write = (): Line => {
            const notes = [pick(NOTES), pick(NOTES), pick(NOTES)].join(' ');
            const id = ids++;
            const name = pick(['', `t${id}: `, `pad${id}: `]);
            const text = `${name}$sine($cycle($('${notes}'))).amp(.5)`;
            return { id, plays: null, text };
        };
        const played = [write(), write(), write()].map((line) => ({
            ...line,
            plays: notesOf(line),
        }));
        const { song, undo } = await playing(textOf(played));
        let patch: Line[] = played;
        let past: Line[][] = [];
        const changed = (at: number): Line[] => {
            const line = patch[at];
            const from = notesAt(line);
            switch (random(6)) {
                case 0:
                    return patch.toSpliced(at, 0, write());
                case 1:
                    return patch.length > 1 ? patch.toSpliced(at, 1) : patch;
                case 2: {
                    const other = random(patch.length);
                    return patch.with(at, patch[other]).with(other, line);
                }
                case 3:
                    return patch.toSorted((a, b) => (a.text < b.text ? -1 : 1));
                case 4:
                    return patch.map(({ text, ...rest }) => ({
                        ...rest,
                        text: text.replace('(.5', '(0.5').replace(/'/g, '`'),
                    }));
                default: {
                    const start = from + 3 * random(3);
                    const text =
                        line.text.slice(0, start) +
                        pick(NOTES) +
                        line.text.slice(start + 2);
                    return patch.with(at, { ...line, text });
                }
            }
        };
        isUnclear(patch, readings);
        for (let step = 0; step < 15; step++) {
            const how = random(5);
            const text = song.text();
            if (how === 0) {
                if (past.length > 0) {
                    patch = past.pop()!;
                    await undo();
                }
            } else {
                const next = changed(random(patch.length));
                const nextText = textOf(next);
                if (nextText === text) {
                    continue;
                }
                if (how === 1) {
                    replaceModelText(song.model, nextText, (apply) => apply());
                    past = [];
                } else {
                    const edit = [
                        { end: text.length, start: 0, text: nextText },
                        diffEdit(text, nextText)!,
                        changedLines(text, nextText),
                    ][how - 2];
                    song.model.pushStackElement();
                    song.type(edit.start, edit.text, edit.end);
                    song.model.pushStackElement();
                    past.push(patch);
                }
                patch = next;
                await poll();
            }
            const at = `seed ${seed}, step ${step}`;
            expect(song.text(), at).toBe(textOf(patch));
            if (isUnclear(patch, readings)) {
                break;
            }
            const litOn = patch.map(() => 0);
            for (const [offset, note] of highlights(song.model)) {
                const { column, lineNumber } = song.model.getPositionAt(offset);
                const line = patch[lineNumber - 1];
                const from = column - 1 - notesAt(line);
                expect(line.plays?.slice(from, from + 2), at).toBe(note);
                litOn[lineNumber - 1]++;
                lit++;
            }
            for (const [i, line] of patch.entries()) {
                if (
                    line.plays === notesOf(line) &&
                    !line.text.startsWith('$')
                ) {
                    expect(litOn[i], `${at}, line ${i + 1}`).toBe(3);
                }
            }
        }
    }
    expect(lit).toBeGreaterThan(1000);
}, 60_000);
