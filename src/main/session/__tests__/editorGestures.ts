import type { SessionSim } from './sessionSim';

/**
 * The ways a performer moves a module in the editor, each sending the edits
 * Monaco sends for it. `e2e/sessionModuleMoves.test.ts` makes the same moves
 * with a real mouse and keyboard.
 */

interface Change {
    at: number;
    length: number;
    text: string;
}

/** Makes `changes`, whose offsets are those before any of them, as one edit. */
function oneEdit(s: SessionSim, peerId: string, changes: Change[]): void {
    const { doc, text: live } = s.peer(peerId);
    doc.transact(() => {
        for (const { at, length, text } of changes.toSorted(
            (a, b) => b.at - a.at,
        )) {
            live.delete(at, length);
            live.insert(at, text);
        }
    }, 'local');
}

function offsetOf(s: SessionSim, text: string): number {
    const at = s.docText().indexOf(text);
    if (at === -1) {
        throw new Error(`Could not find "${text}" in ${s.docText()}`);
    }
    return at;
}

const endOf = (s: SessionSim, text: string) => offsetOf(s, text) + text.length;

export function cut(s: SessionSim, peerId: string, text: string): void {
    s.editAt(peerId, offsetOf(s, text), text.length, '');
}

export function pasteAfter(
    s: SessionSim,
    peerId: string,
    text: string,
    after: string,
): void {
    s.editAt(peerId, endOf(s, after), 0, text);
}

/** Types `text` a key at a time. Monaco closes each `(`, and types over the `)`. */
export function typeAfter(
    s: SessionSim,
    peerId: string,
    text: string,
    after: string,
): void {
    let at = endOf(s, after);
    for (const key of text) {
        if (key === '(') {
            s.editAt(peerId, at, 0, '()');
        } else {
            s.editAt(peerId, at, key === ')' ? 1 : 0, key);
        }
        at += 1;
    }
}

export function backspaceOver(
    s: SessionSim,
    peerId: string,
    text: string,
): void {
    const start = offsetOf(s, text);
    for (let at = start + text.length - 1; at >= start; at--) {
        s.editAt(peerId, at, 1, '');
    }
}

type Move = (
    s: SessionSim,
    peerId: string,
    text: string,
    after: string,
) => void;

/** Every way to move `text` to just after the text `after`, which follows it. */
export const MOVES: Record<string, Move> = {
    'backspacing and retyping it': (s, peerId, text, after) => {
        backspaceOver(s, peerId, text);
        typeAfter(s, peerId, text, after);
    },
    'copying it, then deleting the original': (s, peerId, text, after) => {
        pasteAfter(s, peerId, text, after);
        cut(s, peerId, text);
    },
    'cutting and pasting': (s, peerId, text, after) => {
        cut(s, peerId, text);
        pasteAfter(s, peerId, text, after);
    },
    'dragging the selected text': (s, peerId, text, after) => {
        oneEdit(s, peerId, [
            { at: offsetOf(s, text), length: text.length, text: '' },
            { at: endOf(s, after), length: 0, text },
        ]);
    },
    'moving its line with Alt+Down': (s, peerId, text, after) => {
        // Monaco carries the line below over the one that moves.
        oneEdit(s, peerId, [
            { at: offsetOf(s, text), length: 0, text: after },
            { at: offsetOf(s, after), length: after.length, text: '' },
        ]);
    },
};
