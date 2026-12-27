import * as fc from 'fast-check';
import { expect } from 'vitest';
import * as Y from 'yjs';
import { listParts, type Part } from '../../../lang/edits/listParts';
import { replaceInText } from '../../../shared/yText';
import { rememberOthers } from '../yjsUndoMemory';
import { takeStep } from '../yjsUndoSteps';

export interface Span {
    readonly start: number;
    readonly end: number;
}

export interface Written extends Span {
    readonly added: string;
}

/** Whose edit one is, and whether they had stopped before it. */
export interface Turn {
    readonly isApart?: boolean;
    readonly isUser: boolean;
}

/** The lists of a text, with where they end and where their entries are. */
export function listsIn(source: string) {
    const { parts, pieces } = listParts(source);
    const spanOf = ({ first, last }: Pick<Part, 'first' | 'last'>): Span => ({
        end: pieces[last].end,
        start: pieces[first].start,
    });
    const within = (all: readonly Part[]): Part['lists'] =>
        all.flatMap(({ lists }) =>
            lists.flatMap((list) => [list, ...within(list.parts)]),
        );
    return within(parts).map((list) => ({
        end: spanOf(list).end,
        entries: list.parts.map(spanOf),
        kind: list.kind,
    }));
}

/** One of some, whatever the number. */
export const at = <T>(all: readonly T[], nth: number): T | undefined =>
    all[nth % Math.max(1, all.length)];

/** Two who share a text, of whom each can undo. */
export function openTogether(patch: string) {
    const [own, others] = [new Y.Doc(), new Y.Doc()];
    const [text, theirs] = [own, others].map((doc) => doc.getText('content'));
    const share = (from: Y.Doc, to: Y.Doc) =>
        from.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin !== 'other') {
                Y.applyUpdate(to, update, 'other');
            }
        });
    share(own, others);
    share(others, own);
    text.insert(0, patch);
    const [undoManager, peers] = [text, theirs].map((each) => {
        const manager = new Y.UndoManager(each, {
            captureTimeout: Infinity,
            trackedOrigins: new Set(['own']),
        });
        rememberOthers(manager, each);
        return manager;
    });
    const put = (target: Y.Text, { added, end, start }: Written) =>
        target.doc!.transact(
            () => replaceInText(target, start, end - start, added),
            'own',
        );
    return {
        /** Makes an edit, which starts a new step if whoever does had stopped. */
        put: (edit: Written, { isApart, isUser }: Turn) => {
            if (isApart) {
                (isUser ? undoManager : peers).stopCapturing();
            }
            put(isUser ? text : theirs, edit);
        },
        /** Undoes or redoes, and gives the text that both have then. */
        take: (way: 'undo' | 'redo', isUser = true): string => {
            takeStep(isUser ? undoManager : peers, isUser ? text : theirs, way);
            expect(theirs.toJSON()).toBe(text.toJSON());
            return text.toJSON();
        },
        text,
        undoManager,
    };
}

const pick = fc.nat({ max: 30 });
export const anyEdit = fc.record({
    kind: fc.constantFrom(
        'add options',
        'add options',
        'add before',
        'add after',
        'delete',
        'change',
        'add method' as const,
    ),
    pick,
    /** Whether the user stopped before it, so that it starts a new step. */
    isApart: fc.boolean(),
    isUser: fc.boolean(),
    value: fc.constantFrom('number', 'number', 'number', 'list', 'module'),
});
export type AnyEdit = typeof anyEdit extends fc.Arbitrary<infer E> ? E : never;

/** An edit to `source`, or nothing where there is no place for one. */
export function editOf(
    source: string,
    { kind, pick: nth, value: form }: AnyEdit,
    count: number,
): Written | null {
    const lists = listsIn(source);
    const value = {
        list: `[${count}]`,
        module: `$sine(${count})`,
        number: count,
    };
    const entry = `k${count}: ${value[form]}`;
    const put = (offset: number, added: string) => ({
        added,
        end: offset,
        start: offset,
    });
    if (kind === 'add method') {
        const call = at(
            lists.filter((list) => list.kind === '('),
            nth,
        );
        return call ? put(call.end, `.lpf(${count})`) : null;
    }
    if (kind === 'add options') {
        const call = at(
            lists.filter(
                (list) => list.kind === '(' && list.entries.length === 1,
            ),
            nth,
        );
        return call ? put(call.entries[0].end, `, { ${entry} }`) : null;
    }
    if (kind === 'change') {
        const found = at([...source.matchAll(/(?<=: |\[|\()\d+/g)], nth);
        return found
            ? {
                  added: `${count}`,
                  end: found.index + found[0].length,
                  start: found.index,
              }
            : null;
    }
    const list = at(
        lists.filter((each) => each.kind !== '(' && each.entries.length > 0),
        nth,
    );
    if (!list) {
        return null;
    }
    const { entries } = list;
    const i = (nth * 7) % entries.length;
    const { end, start } = entries[i];
    const added =
        list.kind === '{' ? entry : entry.slice(entry.indexOf(' ') + 1);
    if (kind === 'delete') {
        // The only one goes with the comma after it.
        const comma = /^,?/.exec(source.slice(end))![0].length;
        const next = entries.at(1)?.start ?? end + comma;
        return {
            added: '',
            end: i === 0 ? next : end,
            start: i === 0 ? start : entries[i - 1].end,
        };
    }
    return kind === 'add before'
        ? put(start, `${added}, `)
        : put(end, `, ${added}`);
}
