import { lcsPairs } from '@shoreline/lang';
import { specOf } from './kinds';
import { keyBetween } from './order';
import type { Field, Fields, Place } from './ops';
import { keyOf, type Syntax, walk } from './syntax';
import { fieldKey, type Node, type Tree } from './tree';

type Emit = <F extends Field>(node: string, field: F, data: Fields[F]) => void;

interface Birth {
    readonly syntax: Syntax;
    readonly place: Place;
}

/**
 * Turns the difference between code in a tree and code as it should read into
 * edits. What reads the same keeps its nodes, wherever it went, so that edits
 * others make to it still land.
 */
export class Differ {
    private readonly removed: Node[] = [];
    private readonly born: Birth[] = [];
    /** Nodes given a new place by this difference. */
    private readonly moved = new Set<string>();
    private readonly pool = new Map<string, Node[]>();
    private made = 0;

    /**
     * `unique` marks the nodes and orders this difference makes, and is given
     * to no other. `cut` are nodes taken out lately that code may reuse.
     */
    constructor(
        private readonly tree: Tree,
        private readonly emit: Emit,
        private readonly unique: string,
        private readonly cut: readonly Node[],
    ) {}

    /** The nodes this difference took out of the tree. */
    finish(): readonly Node[] {
        for (const node of [...this.removed, ...this.cut]) {
            this.addToPool(node);
        }
        for (const { place, syntax } of this.born) {
            this.create(syntax, place);
        }
        const gone = this.removed.filter(({ id }) => !this.moved.has(id));
        for (const { id } of gone) {
            this.emit(id, 'place', null);
        }
        return gone;
    }

    /** Makes the run of members `old`, all of one slot, read as `next`. */
    members(
        parent: string,
        slot: string,
        old: readonly Node[],
        next: readonly Syntax[],
        bounds: { after?: Node; before?: Node } = {},
    ): void {
        const pairs = align(old, next);
        const kept = new Map(pairs.map(([o, n]) => [n, old[o]]));
        const matched = new Set(kept.values());
        this.removed.push(...old.filter((node) => !matched.has(node)));
        const orderOf = (node: Node | undefined) => {
            const op =
                node && this.tree.selection.get(fieldKey(node.id, 'place'));
            return op?.field === 'place' ? op.data?.order : undefined;
        };
        let before = orderOf(bounds.before);
        next.forEach((syntax, i) => {
            const node = kept.get(i);
            if (node) {
                this.sync(node, syntax);
                before = orderOf(node);
                return;
            }
            const following = next.findIndex((_, n) => n > i && kept.has(n));
            const after = following < 0 ? bounds.after : kept.get(following);
            before = keyBetween(before, orderOf(after), this.nextUnique());
            const place = { order: before, parent, slot };
            this.born.push({ place, syntax });
        });
    }

    private sync(node: Node, syntax: Syntax): void {
        for (const field of ['value', 'off', 'gap'] as const) {
            if (node[field] !== syntax[field]) {
                this.emit(node.id, field, syntax[field]);
            }
        }
        for (const [slot, { arity }] of Object.entries(
            specOf(node.kind).slots,
        )) {
            const [old, next] = [node.slots[slot], syntax.slots[slot]];
            if (arity === 'many') {
                this.members(node.id, slot, old, next);
            } else {
                this.only(node.id, slot, old[0], next[0]);
            }
        }
    }

    /** Makes the one node of a slot read as `next`. */
    private only(
        parent: string,
        slot: string,
        old: Node | undefined,
        next: Syntax | undefined,
    ): void {
        if (old && next && keyOf(old) === keyOf(next)) {
            return;
        }
        for (const id of this.tree.hidden.get(`${parent}/${slot}`) ?? []) {
            this.emit(id, 'place', null);
        }
        if (old && next && isSameThing(old, next)) {
            this.sync(old, next);
            return;
        }
        if (old) {
            this.removed.push(old);
        }
        if (next) {
            const place = { order: this.nextUnique(), parent, slot };
            this.born.push({ place, syntax: next });
        }
    }

    private nextUnique(): string {
        this.made += 1;
        return `${this.unique}${this.made.toString(36)}z`;
    }

    private addToPool(node: Node): void {
        for (const each of walk(node)) {
            const key = keyOf(each);
            this.pool.set(key, [...(this.pool.get(key) ?? []), each as Node]);
        }
    }

    /** A node taken out that reads as `syntax`, for it to live on in. */
    private reuse(syntax: Syntax): Node | undefined {
        const found = this.pool
            .get(keyOf(syntax))
            ?.find((node) =>
                [...walk(node)].every((n) => this.isFree(n as Node)),
            );
        if (found) {
            for (const each of walk(found)) {
                this.moved.add((each as Node).id);
            }
        }
        return found;
    }

    private isFree({ id }: Node): boolean {
        return !this.moved.has(id);
    }

    private create(syntax: Syntax, place: Place): void {
        const reused = this.reuse(syntax);
        if (reused) {
            this.emit(reused.id, 'place', place);
            if (reused.gap !== syntax.gap) {
                this.emit(reused.id, 'gap', syntax.gap);
            }
            return;
        }
        const id = this.nextUnique();
        this.emit(id, 'kind', syntax.kind);
        this.emit(id, 'place', place);
        if (specOf(syntax.kind).value) {
            this.emit(id, 'value', syntax.value);
        }
        if (syntax.off) {
            this.emit(id, 'off', true);
        }
        if (syntax.gap) {
            this.emit(id, 'gap', true);
        }
        for (const [slot, children] of Object.entries(syntax.slots)) {
            let order: string | undefined;
            for (const child of children) {
                order = keyBetween(order, undefined, this.nextUnique());
                this.create(child, { order, parent: id, slot });
            }
        }
    }
}

/**
 * Whether `old` became `next` by edits inside it, rather than by `next` being
 * put around it, taken out of it or typed over it.
 */
function isSameThing(old: Node, next: Syntax): boolean {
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
function align(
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
