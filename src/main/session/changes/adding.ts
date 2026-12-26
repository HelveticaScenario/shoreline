import { diffEdit, diffEdits, type SourceEdit, walkAst } from '@shoreline/lang';
import { type Change, NOBODY, type State } from './changes';
import { readPatch } from './patches';

/** What code that a control adds sets: `gain:`, `.track(` or `$setMainGain(`. */
const SET = /^[\s,]*(\.?[\w$]+\s*[:(])/;

/** The edits that a control made to what plays: one where it added code. */
export function movesIn(before: string, after: string): SourceEdit[] {
    const all = diffEdit(before, after);
    return all && all.start === all.end && SET.test(all.text)
        ? [all]
        : diffEdits(before, after);
}

/**
 * Who holds an edit that sets what a control sets in what plays, by adding
 * `added` at `at`. Their update sets it already, so it leaves `added` out.
 */
export function holderOf(
    { changes, playing }: State,
    at: number,
    added: string,
): string {
    const set = SET.exec(added)?.[1].replace(/\s/g, '');
    if (!set) {
        return NOBODY;
    }
    const isSetIn = ({ text }: Change) =>
        (text.match(/\.?[\w$]+\s*[:(]/g) ?? []).some(
            (each) => each.replace(/\s/g, '') === set,
        );
    const { end, start } = scopeOf(playing, at, set);
    return (
        changes.findLast(
            (change) =>
                change.owner !== NOBODY &&
                start <= change.from &&
                change.to <= end &&
                isSetIn(change),
        )?.owner ?? NOBODY
    );
}

/** Where `set` counts once: in its object, its statement or the whole patch. */
function scopeOf(playing: string, at: number, set: string) {
    const { parsed, slots } = readPatch(playing).tree;
    let scope = { end: playing.length, start: 0 };
    if (set.endsWith(':')) {
        walkAst(parsed.program, ({ end, start, type }) => {
            if (type === 'ObjectExpression' && start < at && at < end) {
                scope = { end, start };
            }
        });
    } else if (set.startsWith('.')) {
        scope =
            slots.find(({ span }) => span.start <= at && at <= span.end)
                ?.span ?? scope;
    }
    return scope;
}
