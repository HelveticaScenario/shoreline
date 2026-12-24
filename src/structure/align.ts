import { lcsPairs } from '@shoreline/lang';
import { keyOf, type Syntax, walk } from './syntax';

/**
 * Whether `old` became `next` by edits inside it, rather than by `next` being
 * put around it, taken out of it or typed over it.
 */
export function isSameThing(old: Syntax, next: Syntax): boolean {
    if (old.kind !== next.kind) {
        return false;
    }
    if (old.kind === 'chain') {
        const [head, nextHead] = [old.slots.head[0], next.slots.head[0]];
        if (head && nextHead && keyOf(head) === keyOf(nextHead)) {
            return true;
        }
    }
    return !contains(next, keyOf(old)) && !contains(old, keyOf(next));
}

function contains(outer: Syntax, key: string): boolean {
    return walk(outer).some((inner) => keyOf(inner) === key);
}

/** What stays recognisable in a member while its insides are edited. */
function nameOf({ kind, slots, value }: Syntax): string {
    if (kind === 'run' || kind === 'arg') {
        const body: Syntax | undefined = slots.body[0];
        const head: Syntax | undefined = body?.slots.head?.[0];
        return `${kind} ${head?.kind} ${head?.value}`;
    }
    return kind === 'note' ? kind : `${kind} ${value}`;
}

const contentOf = (syntax: Syntax) => keyOf(syntax).replace(/^~/, '');

/**
 * Pairs the members of a list before and after an edit, in order: first those
 * that read the same, then between them those with the same name, then those
 * of the same kind. A member that has only moved is left for `reuse` to find.
 */
export function align(
    old: readonly Syntax[],
    next: readonly Syntax[],
): [number, number][] {
    const [oldKeys, nextKeys] = [old.map(contentOf), next.map(contentOf)];
    const isMoved = (key: string) =>
        oldKeys.includes(key) && nextKeys.includes(key);
    const levels = [
        (syntax: Syntax) => contentOf(syntax),
        ...[nameOf, (syntax: Syntax) => syntax.kind].map(
            (level) => (syntax: Syntax) => {
                const key = contentOf(syntax);
                return isMoved(key) ? key : level(syntax);
            },
        ),
    ];
    let pairs: [number, number][] = [];
    for (const level of levels) {
        const [a, b] = [old.map(level), next.map(level)];
        const found: [number, number][] = [];
        let [o, n] = [0, 0];
        for (const [oEnd, nEnd] of [...pairs, [old.length, next.length]]) {
            const [oFrom, nFrom] = [o, n];
            const inside = lcsPairs(
                oEnd - oFrom,
                nEnd - nFrom,
                (i, j) => a[oFrom + i] === b[nFrom + j],
            );
            found.push(
                ...inside.map(({ ci, li }): [number, number] => [
                    oFrom + ci,
                    nFrom + li,
                ]),
            );
            if (oEnd < old.length && nEnd < next.length) {
                found.push([oEnd, nEnd]);
            }
            [o, n] = [oEnd + 1, nEnd + 1];
        }
        pairs = found;
    }
    return pairs;
}
