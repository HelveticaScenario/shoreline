import { parseShoreline } from '@shoreline/lang';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type AnyEdit, anyEdit, editOf, openTogether } from './undoTogether';

const PATCH = "a: $saw('c', { fm: 0 })\nb: $mix([1, 2])\nc: $tri('d')\n";

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 400);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261226';
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** Two who share the patch, and what makes an edit where there is a place for it. */
function openPatch() {
    const both = openTogether(PATCH);
    return {
        ...both,
        write: (edit: AnyEdit, count: number) => {
            const made = editOf(both.text.toJSON(), edit, count);
            if (made) {
                both.put(made, edit);
            }
        },
    };
}

function play(
    edits: readonly AnyEdit[],
    between: readonly AnyEdit[],
    trace: string[],
): void {
    const { take, text, undoManager, write } = openPatch();
    edits.forEach((edit, i) => {
        write(edit, i + 1);
        trace.push(`${edit.isUser ? 'user' : 'peer'}: ${text.toJSON()}`);
    });
    for (let i = 0; undoManager.undoStack.length > 0; i++) {
        const { length } = undoManager.undoStack;
        const before = text.toJSON();
        const after = take('undo');
        trace.push(`undone: ${after}`);
        expectWritten(after, edits.length + i);
        // What waits can go once the peer has changed what is around it.
        if (i >= between.length) {
            expect(undoManager.undoStack.length, 'left').toBeLessThan(length);
        }
        if (after !== before) {
            expect(take('redo'), 'redone').toBe(before);
            expect(take('undo'), 'undone again').toBe(after);
        }
        if (between[i]) {
            write({ ...between[i], isUser: false }, edits.length + i + 1);
            trace.push(`peer: ${text.toJSON()}`);
        }
    }
}

const OPTIONS = {
    numRuns: NUM_RUNS,
    path: PATH,
    seed: SEED_ENV === 'random' ? undefined : Number(SEED_ENV),
};

const anyText = fc.string({
    maxLength: 6,
    unit: fc.constantFrom(...'ab1 ,:(){}[]\'"`\n;.*/\t'.split(''), '😀'),
});
const anyTyping = fc.record({
    added: anyText,
    from: fc.nat(),
    /** Whether the user stopped before it, so that it starts a new step. */
    isApart: fc.boolean(),
    isUser: fc.boolean(),
    length: fc.nat({ max: 5 }),
    /** Whether it writes what it deletes again, as a control moved there and back. */
    isSame: fc.boolean(),
});
type AnyTyping = typeof anyTyping extends fc.Arbitrary<infer E> ? E : never;

/** What the user has, and what the peer has on the lines below that. */
const MIDDLE = '\nm: $noise()\n';
const halvesOf = (text: string) => {
    const from = text.indexOf(MIDDLE);
    return [text.slice(0, from), text.slice(from + MIDDLE.length)] as const;
};

/** Has the user undo and redo each step twice, and expects each text back. */
function goBackAndForth(
    start: string,
    typings: readonly AnyTyping[],
    isAlone: boolean,
): void {
    const { put, take, text } = openTogether(`${start}${MIDDLE}b: $sine(1)`);
    const texts = [start];
    const own = () => halvesOf(text.toJSON())[0];
    let isOpen = false;
    for (const { added, from, isApart, isSame, isUser, length } of typings) {
        const isPeer = !isUser && !isAlone;
        const [mine, theirs] = halvesOf(text.toJSON());
        // Not between the two halves of a character.
        const chars = Array.from(isPeer ? theirs : mine);
        const first = from % (chars.length + 1);
        const [before, gone] = [
            chars.slice(0, first).join(''),
            chars.slice(first, first + length).join(''),
        ];
        const place =
            before.length + (isPeer ? mine.length + MIDDLE.length : 0);
        const span = { end: place + gone.length, start: place };
        if (isPeer) {
            const word = added.replaceAll(/[^\w]/g, '');
            put({ ...span, added: word }, { isUser });
            continue;
        }
        isOpen &&= !isApart;
        put({ ...span, added: isSame ? '' : added }, { isApart, isUser: true });
        if (isSame) {
            put({ added: gone, end: place, start: place }, { isUser: true });
        }
        if (gone !== '' || (added !== '' && !isSame)) {
            texts.splice(isOpen ? -1 : texts.length, isOpen ? 1 : 0, own());
            isOpen = true;
        }
    }
    // One step that leaves the text as it was goes with the one before it.
    const each = texts.filter((one, i) => one !== texts[i - 1]);
    const theirs = halvesOf(text.toJSON())[1];
    const back = each.toReversed().slice(1);
    for (const [way, all] of [
        ['undo', back],
        ['redo', each.slice(1)],
        ['undo', back],
    ] as const) {
        for (const one of all) {
            take(way);
            expect(own(), way).toBe(one);
        }
    }
    expect(halvesOf(text.toJSON())[1]).toBe(theirs);
}

/** Undoes all that is left, redoes all of it and undoes it again. */
function playBack(edits: readonly AnyEdit[], trace: string[]): void {
    const { take, text, undoManager, write } = openPatch();
    edits.forEach((edit, i) => {
        write(edit, i + 1);
        trace.push(`${edit.isUser ? 'user' : 'peer'}: ${text.toJSON()}`);
    });
    const undone = [text.toJSON()];
    while (undoManager.undoStack.length > 0) {
        const { length } = undoManager.undoStack;
        const after = take('undo');
        trace.push(`undone: ${after}`);
        expect(undoManager.undoStack.length, 'left').toBeLessThan(length);
        if (after !== undone.at(-1)) {
            undone.push(after);
        }
    }
    for (const [way, all] of [
        ['redo', undone.toReversed().slice(1)],
        ['undo', undone.slice(1)],
    ] as const) {
        for (const one of all) {
            const after = take(way);
            trace.push(`${way}: ${after}`);
            expect(after).toBe(one);
        }
    }
}

const anyStep = fc.record({
    isUser: fc.boolean(),
    way: fc.constantFrom('undo', 'undo', 'redo' as const),
});

/** Expects a text to parse and to have no number but those up to `last`. */
function expectWritten(text: string, last: number): void {
    expect(parseShoreline(text).diagnostics).toEqual([]);
    const numbers = Array.from(text.matchAll(/(?<!\w)\d+/g), Number);
    expect(numbers.filter((each) => each > Math.max(2, last))).toEqual([]);
}

/** Has both undo and redo what they did, in any order. */
function playBoth(
    edits: readonly AnyEdit[],
    steps: readonly { isUser: boolean; way: 'undo' | 'redo' }[],
    trace: string[],
): void {
    const { take, text, write } = openPatch();
    edits.forEach((edit, i) => {
        write(edit, i + 1);
        trace.push(`${edit.isUser ? 'user' : 'peer'}: ${text.toJSON()}`);
    });
    for (const { isUser, way } of steps) {
        const after = take(way, isUser);
        trace.push(`${isUser ? 'user' : 'peer'} ${way}: ${after}`);
        expectWritten(after, edits.length);
    }
}

describe('undoing amid the edits of a peer', () => {
    const tracing =
        <T extends unknown[]>(run: (trace: string[], ...args: T) => void) =>
        (...args: T) => {
            const trace: string[] = [];
            try {
                run(trace, ...args);
            } catch (cause) {
                throw new Error(trace.join('\n'), { cause });
            }
        };
    const anyEdits = fc.array(anyEdit, { maxLength: 8, minLength: 2 });

    it('gives back all of it in turn', async () => {
        await fc.assert(
            fc.property(
                anyEdits,
                tracing((trace, edits) => playBack(edits, trace)),
            ),
            OPTIONS,
        );
    }, 300_000);

    it('leaves code that parses, and is undone by redoing it', async () => {
        await fc.assert(
            fc.property(
                anyEdits,
                anyEdits,
                tracing((trace, edits, between) => play(edits, between, trace)),
            ),
            OPTIONS,
        );
    }, 300_000);

    it('leaves code that parses when the peer undoes too', async () => {
        await fc.assert(
            fc.property(
                anyEdits,
                fc.array(anyStep, { maxLength: 10, minLength: 2 }),
                tracing((trace, edits, steps) => playBoth(edits, steps, trace)),
            ),
            OPTIONS,
        );
    }, 300_000);

    it.each([
        ['alone', true],
        ['while a peer types on other lines', false],
    ])(
        'gives back each text in turn, and so does redoing, %s',
        async (_, isAlone) => {
            await fc.assert(
                fc.property(
                    isAlone ? anyText : fc.constant("a: $saw('c')"),
                    fc.array(anyTyping, { maxLength: 8, minLength: 1 }),
                    (start, typings) => goBackAndForth(start, typings, isAlone),
                ),
                OPTIONS,
            );
        },
        300_000,
    );
});
