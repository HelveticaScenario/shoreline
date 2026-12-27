import { applyEdits } from '../../textEdit';
import { undone, type UndoneChar } from '../undone';

const SAME = { is: true, isTaken: false, stays: true, was: true };
const MARKS: Readonly<Record<string, Omit<UndoneChar, 'text'>>> = {
    // What the step wrote.
    '⟪': { ...SAME, stays: false, was: false },
    // What others wrote since.
    '«': { ...SAME, was: false, writtenAt: 0 },
    // What the step took out.
    '‹': { ...SAME, is: false, takenAt: 0 },
    // What others took out since, of what was there and of what the step wrote.
    '⟦': { ...SAME, is: false, stays: false },
    '⟨': { is: false, isTaken: true, stays: false, was: false },
    // What the step wrote and took out, and what it took out of what others wrote.
    '⦅': { is: false, isTaken: false, stays: false, was: false },
    '⦇': { ...SAME, is: false, takenAt: 1, was: false, writtenAt: 0 },
    // What the step before took out, and what it wrote and the step took out.
    '⌈': { ...SAME, is: false, isByOlder: true, takenAt: 0 },
    '⌊': {
        is: false,
        isOlder: true,
        isTaken: false,
        stays: false,
        was: false,
    },
};

/** The characters of a text that is marked as above. */
export function charsOf(marked: string): UndoneChar[] {
    const chars: UndoneChar[] = [];
    const marks: string[] = [];
    for (const text of marked) {
        if (text in MARKS) {
            marks.push(text);
        } else if (/[⟫»›⟧⟩⦆⦈⌋⌉]/.test(text)) {
            marks.pop();
        } else {
            chars.push({ ...(MARKS[marks.at(-1) ?? ''] ?? SAME), text });
        }
    }
    return chars;
}

/** What is left of a text, marked as above, once the step is undone. */
export function leftOf(marked: string): string {
    const { edits, text } = undone(charsOf(marked));
    return edits.reduce((all, each) => applyEdits(all, each).text, text);
}
