import { parseShoreline } from '@shoreline/lang';
import { holds, specOf } from './kinds';
import { parsePatch } from './parser';
import { separateNames } from './naming';
import { isLive, linesOf } from './print';
import { Replica } from './replica';
import { keyOf, type Syntax } from './syntax';

/**
 * The patch an update of `source` plays: `source` itself, unless something in
 * it is still to be written. Then what was playing there, in `played`, plays
 * on, new code that cannot do without it stays out, and every other edit goes
 * through.
 */
export function playablePatch(source: string, played: string | null): string {
    const { dropped, patch } = parsePatch(source);
    if (dropped.length > 0 || !hasHole(patch)) {
        return source;
    }
    const replica = new Replica('a', 'played');
    replica.write(played ?? '');
    replica.commit(replica.live);
    const editor = new Replica('b', 'editor');
    editor.receive(replica.history());
    editor.commit(replica.played);
    editor.write(source);
    const texts = statementTexts(source, editor.live.root.slots.items);
    const { root } = editor.compose().tree;
    const lines = linesOf(root, 'run').map((line) => line.trim());
    const isRenamed = separateNames(root) !== root;
    return root.slots.items
        .filter(isLive)
        .map((item, i) => {
            const live = editor.live.nodes.get(item.id);
            const isSame = live && keyOf(live) === keyOf(item) && !isRenamed;
            const text = isSame ? texts?.get(live) : undefined;
            return text && startsAlike(text, lines[i]) ? text : lines[i];
        })
        .join('\n;\n');
}

/** Whether a line can start as `text` does where it has to start as `line`. */
function startsAlike(text: string, line: string): boolean {
    const word = (from: string) => /^(?:const|let|var)\b/.exec(from)?.[0];
    const needed = word(line);
    const given = word(text);
    return needed === 'const' ? given !== undefined : needed === given;
}

/** The text of each statement as it was written, if the two readings agree. */
function statementTexts(
    source: string,
    items: readonly Syntax[],
): ReadonlyMap<Syntax, string> | null {
    const { body } = parseShoreline(source).program;
    const live = items.filter(isLive);
    return body.length === live.length
        ? new Map(
              live.map((item, i) => [
                  item,
                  source.slice(body[i].start, body[i].end),
              ]),
          )
        : null;
}

/** Whether any code that is on is still to be written. */
function hasHole({ kind, slots, value }: Syntax): boolean {
    return (
        !holds(kind, value) ||
        Object.entries(slots).some(([slot, children]) =>
            children.length === 0
                ? specOf(kind).slots[slot].arity === 'one'
                : children.filter(isLive).some(hasHole),
        )
    );
}
