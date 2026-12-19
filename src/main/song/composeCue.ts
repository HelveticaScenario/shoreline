import { applyEdit, pullEdit, removeSlotEdit } from '../../shared/slotSplice';
import { songSlotsOf } from '../../shared/song/songSlots';
import type { CueRef } from '../../song/protocol';

/** The text of each named slot of `text`, by its song name. */
export function slotTextsOf(text: string): Map<string, string> {
    return new Map(
        [...songSlotsOf(text)].map(([name, slot]) => [name, slot.sourceText]),
    );
}

const slotNamed = (text: string, name: string) => songSlotsOf(text).get(name);

/**
 * `text` with slot `name` holding its text in `from`, inserted as a Pull
 * inserts it, or taken out when `from` lacks it. Throws when `text` has a
 * slot that doesn't parse, which leaves nowhere to insert.
 */
export function withSlotFrom(text: string, from: string, name: string): string {
    const source = slotNamed(from, name);
    if (!source) {
        const current = slotNamed(text, name);
        const edit = current && removeSlotEdit(text, current.id);
        return edit ? applyEdit(text, edit) : text;
    }
    const edit = pullEdit(text, from, source.id);
    if (edit === null) {
        return text;
    }
    if ('refused' in edit) {
        throw new Error(
            `Line ${edit.refused} of the patch doesn't parse, so ${name} has nowhere to go`,
        );
    }
    return applyEdit(text, edit);
}

/** A part of a cue that can't play, holding what played before it. */
export interface CueFailure {
    /** The scene name or node id it names. */
    ref: string;
    error: string;
}

/** The text a cue plays, and the parts of it that hold. */
export interface Composed {
    source: string;
    failures: CueFailure[];
}

/** Each scene name or node id `ref` names. */
export function refNames(ref: CueRef): string[] {
    return typeof ref === 'string' ? [ref] : [...new Set(Object.values(ref))];
}

const missing = (name: string): CueFailure => ({
    error: `No scene or history node is named ${name}`,
    ref: name,
});

/**
 * What cue `ref` plays over `base`, the buffer as it plays: each attached
 * slot the cue sets takes its node's text, inserted or taken out as the node
 * has it; every other byte is the base's. A whole ref sets every attached
 * slot, a map only its keys. A slot whose node the history lacks
 * (`nodeText` gives null) or whose text has nowhere to go keeps the base's
 * text, and the rest of the cue plays.
 */
export function composeCue(
    base: string,
    ref: CueRef,
    nodeText: (name: string) => string | null,
    attached: ReadonlySet<string>,
): Composed {
    if (typeof ref === 'string' && nodeText(ref) === null) {
        return { failures: [missing(ref)], source: base };
    }
    const sets: [slot: string, name: string][] =
        typeof ref === 'string'
            ? [...attached].map((slot) => [slot, ref])
            : Object.entries(ref).filter(([slot]) => attached.has(slot));
    const failures = new Map<string, CueFailure>();
    const fail = (failure: CueFailure) =>
        failures.set(`${failure.ref}\n${failure.error}`, failure);
    let source = base;
    for (const [slot, name] of sets) {
        const text = nodeText(name);
        if (text === null) {
            fail(missing(name));
            continue;
        }
        try {
            source = withSlotFrom(source, text, slot);
        } catch (error) {
            fail({ error: (error as Error).message, ref: name });
        }
    }
    return { failures: [...failures.values()], source };
}
