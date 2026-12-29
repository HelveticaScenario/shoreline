import type { SourceSpan } from '../ast';

/** A character that a text has or had, where someone undoes a step in it. */
export interface UndoneChar {
    readonly text: string;
    /** Whether it was there before the step. */
    readonly was: boolean;
    /** Whether it is there now. */
    readonly is: boolean;
    /** Whether it is there once all that the step did is taken back. */
    readonly stays: boolean;
    /** Whether the step wrote it and others took it out. */
    readonly isTaken: boolean;
    /** For what others wrote since, how often the step had gone on by then. */
    readonly writtenAt?: number;
    /** The same for what the step took out. */
    readonly takenAt?: number;
    /** Whether the step before took it out, so that it is in no text here. */
    readonly isOlder?: boolean;
    /** Whether that step wrote it, so that it was never there with the former. */
    readonly isByOlder?: boolean;
}

/** A text of some of the characters, and which they are. */
export interface Version {
    readonly text: string;
    readonly at: readonly number[];
}

export function versionOf(
    chars: readonly UndoneChar[],
    has: (char: UndoneChar, i: number) => boolean,
): Version {
    const at = chars.flatMap((char, i) => (has(char, i) ? [i] : []));
    return { at, text: at.map((i) => chars[i].text).join('') };
}

/** Each word, name and number of a text. */
export const wordsIn = (text: string): SourceSpan[] =>
    Array.from(
        text.matchAll(/\d+(?:\.\d+)?(?![\w$])|[\w$]+/g),
        ({ 0: word, index }) => ({ end: index + word.length, start: index }),
    );

/** Whether others wrote a character since, which can come back too. */
export const isNew = ({ stays, was }: UndoneChar) => stays && !was;
/** Whether a character that the step took out comes back. */
export const isBack = ({ is, stays, was }: UndoneChar) => stays && was && !is;
/** Whether others wrote a character since and took it out again. */
export const isPassing = ({ is, isTaken, stays, was }: UndoneChar) =>
    !is && !isTaken && !stays && !was;
