import { diffEdit, slotKeyOf } from '@shoreline/lang';
import { type Change, type State, textOf } from './changes';
import { type Followed, type Gone, type Item, itemsIn } from './items';
import { readPatch } from './patches';
import { liveSpan, type Place, placesOf, wholeAt } from './places';
import { isSameUnnamed } from './renaming';

/** Some code whatever its layout. */
export const compactOf = (code: string): string => code.replaceAll(/\s+/g, '');

/** Whether there is more in some text than separators and brackets. */
export const hasCode = (text: string): boolean => /[\w$]/.test(text);

/** A value alone, which can be written in two places and be none that moved. */
export const isValue = ({ code, kind }: Item): boolean =>
    kind === 'entry' && !/[([{:]/.test(code);

/** Whether an entry is one of an object, by its name. */
export const isOption = ({ code, kind }: Item): boolean =>
    kind === 'entry' && /^(?:[\w$]+|'[^']*'|"[^"]*")\s*:/.test(code);

/** Whether some code is an option by another name than an item has. */
export function isOtherOption({ code, head, kind, start }: Item, is: string) {
    const name = /^[\w$]+(?=\s*:)/.exec(is)?.[0];
    return (
        kind === 'entry' &&
        name !== undefined &&
        name !== headOf({ code, head, start })
    );
}

const headOf = ({ code, head, start }: Pick<Item, 'code' | 'head' | 'start'>) =>
    code.slice(head.start - start, head.end - start);

/** Whether two entries are options with one name, whatever their values are. */
const isSameOption = (one: Item, other: Item): boolean =>
    isOption(one) && isOption(other) && headOf(one) === headOf(other);

/** Whether two statements have the same name, or differ in nothing else. */
export const isSame = ({ slot: one }: Item, { slot: other }: Item): boolean =>
    (one.name !== null && slotKeyOf(one.id) === slotKeyOf(other.id)) ||
    isSameUnnamed(one, other);

/** What a stretch of what plays is to read as, less the ends that it has. */
export function leastOf(
    playing: string,
    { from, text, to }: Omit<Change, 'owner'>,
): Omit<Change, 'owner'>[] {
    const edit = diffEdit(playing.slice(from, to), text);
    return edit
        ? [{ from: from + edit.start, text: edit.text, to: from + edit.end }]
        : [];
}

/** A text with the code in comments that someone added. */
function uncommented(text: string, places: readonly Place[]): string {
    return readPatch(text)
        .tree.parsed.comments.filter(
            ({ start }) =>
                text.startsWith('//', start) &&
                places.some((each) => each.start <= start && start < each.end),
        )
        .reduce(
            (all, { start }) =>
                `${all.slice(0, start)}  ${all.slice(start + 2)}`,
            text,
        );
}

const statementOf = (item: Item): Item =>
    item.within ? statementOf(item.within) : item;

/** An item with the change that it is new in, in the text or in a comment. */
interface Written {
    readonly code: string;
    readonly item: Item;
    readonly made: Place;
    readonly source: string;
}

/**
 * Finds where who took an item away wrote it again. Of `all` that are gone, each
 * is as `followed` has it at the same index.
 */
export function finderIn(
    state: State,
    all: readonly Gone[],
    followed: readonly Followed[],
): (i: number) => Partial<Followed> | null {
    const { changes, playing } = state;
    const places = placesOf(changes);
    const written = (source: string): Written[] =>
        itemsIn(source).flatMap((item) => {
            const { end, start } = item.head;
            const made = places.find(
                (each) => each.start <= start && end <= each.end,
            );
            const code = made ? compactOf(item.code) : '';
            return made ? [{ code, item, made, source }] : [];
        });
    const text = textOf(state);
    let live: Written[] | undefined;
    let inComments: Written[] | undefined;
    /** Whether both are in one place, or in none that is known. */
    const isIn = (was: Item | null, now: Item | null): boolean => {
        if (!was || !now) {
            return was === now;
        }
        const i = all.findIndex(({ item }) => item === was);
        const at = i < 0 ? liveSpan(places, was) : followed[i].at;
        return at !== null && now.start < at.end && at.start < now.end;
    };
    const isFree = ({ kind, start }: Item) =>
        !followed.some(
            ({ at, kind: other }) =>
                at !== null &&
                other === kind &&
                wholeAt(text, kind, at).start === start,
        );
    const isRemoval = (change: Change) =>
        leastOf(playing, change).every((each) => !hasCode(each.text));
    const isAddition = (change: Change) =>
        leastOf(playing, change).every(
            ({ from, to }) => !hasCode(playing.slice(from, to)),
        );
    return (i) => {
        const { change, item: was } = all[i];
        const { by, code } = followed[i];
        const codes = [was.code, code].map(compactOf);
        const isRemoved = isRemoval(change);
        const isIt = ({ code: is, item, made: { change: made } }: Written) => {
            if (
                item.kind !== was.kind ||
                ![by, change.owner].includes(made.owner)
            ) {
                return false;
            }
            if (was.kind === 'statement') {
                return (
                    (codes.includes(is) || isSame(was, item)) && isFree(item)
                );
            }
            // What is in place of something else can be a change to that.
            const isAdded = isAddition(made);
            const isMoved = isValue(was)
                ? isRemoved && isAdded && isIn(was.within, item.within)
                : isRemoved || isAdded || made === change;
            return (
                (codes.includes(is) ||
                    (isSameOption(was, item) &&
                        isIn(was.within, item.within))) &&
                isMoved &&
                (isIn(statementOf(was), statementOf(item)) ||
                    (isOption(was) &&
                        codes.includes(is) &&
                        isRemoved &&
                        isAddition(made))) &&
                isFree(item)
            );
        };
        live ??= written(text);
        let found = live.find(isIt);
        if (!found) {
            inComments ??= written(uncommented(text, places));
            found = inComments.find(isIt);
        }
        if (!found) {
            return null;
        }
        const { item, made, source } = found;
        const own = places.findLast(
            (each) =>
                each.change.owner === made.change.owner &&
                each.start < item.end,
        )!;
        // Lines below it that who wrote it did not write are of another one.
        const isOwn = !/^\s*\n/.test(source.slice(own.end, item.end));
        const end = isOwn ? item.end : own.end;
        const { start } = item.head;
        return {
            at: { end, start },
            by: null,
            code: source.slice(item.start, end),
        };
    };
}
