import { align, isSameThing } from './align';
import { specOf } from './kinds';
import { keyBetween } from './order';
import { type Field, type Fields, type Place, ROOT } from './ops';
import { keyOf, type Syntax, walk } from './syntax';
import { fieldKey, type Node, selected, type Tree } from './tree';

type Emit = <F extends Field>(node: string, field: F, data: Fields[F]) => void;

/** The order of what is in a slot for one node. */
const ONLY = 'V';

/** Code to put in a slot, after a sibling and before another. */
interface Birth {
    readonly syntax: Syntax;
    readonly parent: string;
    readonly slot: string;
    readonly before: Birth | string | undefined;
    readonly after: string | undefined;
}

/** Where code can go in a slot: between two orders, if there are any. */
interface Gap {
    readonly parent: string;
    readonly slot: string;
    readonly before: string | undefined;
    readonly after: string | undefined;
}

/** Code taken out of a patch, the top-level line it was in or is, and
 * where it stood. */
export interface Cut {
    readonly node: Node;
    readonly line: string;
    readonly place: Place | null;
}

/** Code taken out that can live on, elsewhere in its line if it `canMove`. */
interface Spare extends Cut {
    readonly canMove: boolean;
}

/**
 * Turns the difference between code in a tree and code as it should read into
 * edits. What reads the same keeps its nodes wherever it went in its line, and
 * a line wherever it went, so that edits others make to it still land. Code
 * taken out by an earlier edit is itself again where it stood.
 */
export class Differ {
    private readonly removed: Node[] = [];
    /** The nodes in `removed`. */
    private readonly loose = new Set<string>();
    private readonly born: Birth[] = [];
    /** Nodes given a new place by this difference. */
    private readonly moved = new Set<string>();
    private readonly pool = new Map<string, Spare[]>();
    /** The nodes last put in each slot, by `parent/slot`. */
    private placed: ReadonlyMap<string, readonly string[]> | null = null;
    /** What the nodes made here are. */
    private readonly kinds = new Map<string, Syntax['kind']>();
    private made = 0;

    /**
     * `unique` marks the nodes and orders this difference makes, and is given
     * to no other. `cut` is code taken out lately that may come back.
     */
    constructor(
        private readonly tree: Tree,
        private readonly emit: Emit,
        private readonly unique: string,
        private readonly cut: readonly Cut[],
        /** Whether a node reads as it plays. */
        private readonly plays: (node: Node) => boolean = () => false,
    ) {}

    /** The code this difference took out of the tree. */
    finish(): readonly Cut[] {
        const takenOut = this.takenOut();
        for (const cut of takenOut) {
            this.addToPool(cut, true);
        }
        this.cut.forEach((cut, i) => {
            const later = [...takenOut, ...this.cut.slice(0, i)];
            if (this.plays(cut.node) || !this.isReplaced(cut, later)) {
                this.addToPool(cut, false);
            }
        });
        // Bringing back a line under its name can bear more code to make.
        const orders = new Map<Birth, string>();
        for (const birth of this.born) {
            const { after, before, parent, slot, syntax } = birth;
            const line = parent === ROOT ? null : this.lineOf(parent);
            const least =
                typeof before === 'object' ? orders.get(before) : before;
            const order = this.create(
                syntax,
                { after, before: least, parent, slot },
                line,
            );
            orders.set(birth, order);
        }
        const gone = this.takenOut();
        for (const { node } of gone) {
            this.emit(node.id, 'place', null);
        }
        return gone;
    }

    /** Whether other code has since come and gone where `cut` stood. */
    private isReplaced({ node, place }: Cut, later: readonly Cut[]): boolean {
        const parent = place && this.tree.nodes.get(place.parent);
        const isAlone =
            parent && specOf(parent.kind).slots[place.slot].arity !== 'many';
        return (
            (isAlone || node.kind === 'arg') &&
            later.some(
                (each) =>
                    !this.isKept(each.node) &&
                    each.place?.parent === place?.parent &&
                    each.place?.slot === place?.slot,
            )
        );
    }

    /** Whether a node is in the patch and stays there. */
    private isKept({ id }: Node): boolean {
        return this.tree.nodes.has(id) && !this.loose.has(id);
    }

    private takeOut(node: Node): void {
        this.removed.push(node);
        for (const each of walk(node)) {
            this.loose.add((each as Node).id);
        }
    }

    private takenOut(): Cut[] {
        return this.removed
            .filter((node) => this.isFree(node))
            .map((node) => ({
                line: this.lineOf(node.id),
                node,
                place: this.placeOf(node),
            }));
    }

    /** The top-level line that a node is, or is in. */
    private lineOf(node: string): string {
        let at = node;
        let parent = this.tree.parents.get(at);
        while (parent && parent.id !== ROOT) {
            at = parent.id;
            parent = this.tree.parents.get(at);
        }
        return at;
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
        const kept = new Map(
            pairs
                .filter(([o, n]) => !this.isBack(old[o], next[n], parent, slot))
                .map(([o, n]) => [n, old[o]]),
        );
        const matched = new Set(kept.values());
        old.filter((node) => !matched.has(node)).forEach((node) =>
            this.takeOut(node),
        );
        const orderOf = (node: Node | undefined) => {
            const op =
                node && this.tree.selection.get(fieldKey(node.id, 'place'));
            return op?.field === 'place' ? op.data?.order : undefined;
        };
        let before: Birth['before'] = orderOf(bounds.before);
        next.forEach((syntax, i) => {
            const node = kept.get(i);
            if (node) {
                this.sync(node, syntax);
                before = orderOf(node);
                return;
            }
            const following = next.findIndex((_, n) => n > i && kept.has(n));
            const after = following < 0 ? bounds.after : kept.get(following);
            before = { after: orderOf(after), before, parent, slot, syntax };
            this.born.push(before);
        });
    }

    /** Whether `next` is what plays in a slot where `old` took its place. */
    private isBack(
        old: Node,
        next: Syntax,
        parent: string,
        slot: string,
    ): boolean {
        const key = keyOf(next);
        return (
            keyOf(old) !== key &&
            this.cut.some(
                ({ node, place }) =>
                    place?.parent === parent &&
                    place.slot === slot &&
                    !this.tree.nodes.has(node.id) &&
                    keyOf(node) === key &&
                    this.plays(node),
            )
        );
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
        const isEdited =
            old &&
            next &&
            isSameThing(old, next) &&
            !this.isBack(old, next, parent, slot);
        if (isEdited) {
            this.sync(old, next);
            return;
        }
        if (old) {
            this.takeOut(old);
        }
        if (next) {
            this.born.push({
                after: undefined,
                before: undefined,
                parent,
                slot,
                syntax: next,
            });
        }
    }

    private nextUnique(): string {
        this.made += 1;
        return `${this.unique}${this.made.toString(36)}z`;
    }

    private addToPool({ line, node, place }: Cut, canMove: boolean): void {
        for (const each of walk(node)) {
            const key = keyOf(each);
            const inner = each as Node;
            const cut = {
                canMove,
                line,
                node: inner,
                place: inner === node ? place : this.placeOf(inner),
            };
            this.pool.set(key, [...(this.pool.get(key) ?? []), cut]);
        }
    }

    /**
     * A node taken out that reads as `syntax`, for it to live on in at `gap`:
     * one of `line`, or for null a whole line.
     */
    private reuse(
        syntax: Syntax,
        gap: Gap,
        line: string | null,
    ): Cut | undefined {
        const found = this.pool
            .get(keyOf(syntax))
            ?.find(
                (cut) =>
                    cut.line === (line ?? cut.node.id) &&
                    (cut.canMove ||
                        (cut.place?.parent === gap.parent &&
                            cut.place.slot === gap.slot)) &&
                    [...walk(cut.node)].every((n) => this.isFree(n as Node)),
            );
        if (found) {
            for (const each of walk(found.node)) {
                this.moved.add((each as Node).id);
            }
        }
        return found;
    }

    /** Gives code that comes back just the insides `node` has. */
    private restore(node: Node): void {
        for (const [slot, children] of Object.entries(node.slots)) {
            const inside = new Set(children.map(({ id }) => id));
            for (const id of this.placedIn(node.id, slot)) {
                if (!inside.has(id) && !this.moved.has(id)) {
                    this.emit(id, 'place', null);
                }
            }
            let before: string | undefined;
            children.forEach((child, i) => {
                const placed = this.placeOf(child);
                const isThere =
                    placed?.parent === node.id &&
                    placed.slot === slot &&
                    (before === undefined || placed.order > before);
                if (isThere) {
                    before = placed.order;
                } else {
                    const next = children
                        .slice(i + 1)
                        .map((each) => this.placeOf(each))
                        .find((place) => place?.parent === node.id);
                    before = this.orderIn({
                        after: next?.order,
                        before,
                        parent: node.id,
                        slot,
                    });
                    const place = { order: before, parent: node.id, slot };
                    this.emit(child.id, 'place', place);
                }
                for (const field of ['value', 'off'] as const) {
                    const op = selected(this.tree.selection, child.id, field);
                    if (op && op.data !== child[field]) {
                        this.emit(child.id, field, child[field]);
                    }
                }
                this.restore(child);
            });
        }
    }

    private placedIn(parent: string, slot: string): readonly string[] {
        if (!this.placed) {
            const placed = new Map<string, string[]>();
            for (const op of this.tree.selection.values()) {
                if (op.field === 'place' && op.data) {
                    const key = `${op.data.parent}/${op.data.slot}`;
                    placed.set(key, [...(placed.get(key) ?? []), op.node]);
                }
            }
            this.placed = placed;
        }
        return this.placed.get(`${parent}/${slot}`) ?? [];
    }

    private placeOf({ id }: Node): Place | null {
        return selected(this.tree.selection, id, 'place')?.data ?? null;
    }

    /** A track or declaration taken out that `syntax` is, edited. */
    private known(syntax: Syntax): Cut | undefined {
        const { kind, off, value } = syntax;
        if (kind !== 'track' && kind !== 'decl') {
            return undefined;
        }
        const found = [...this.pool.values()]
            .flat()
            .find(
                ({ line, node }) =>
                    node.id === line &&
                    node.kind === kind &&
                    node.value === value &&
                    node.off === off &&
                    [...walk(node)].every((n) => this.isFree(n as Node)),
            );
        if (found) {
            this.moved.add(found.node.id);
        }
        return found;
    }

    /** Whether a node is not in the patch, and nothing has reused it. */
    private isFree(node: Node): boolean {
        return !this.isKept(node) && !this.moved.has(node.id);
    }

    /** Makes code in a slot, and returns the order it has there. */
    private create(syntax: Syntax, gap: Gap, line: string | null): string {
        const reused = this.reuse(syntax, gap, line);
        if (reused) {
            const { node } = reused;
            const place = this.placeIn(gap, reused.place);
            this.emit(node.id, 'place', place);
            if (node.gap !== syntax.gap) {
                this.emit(node.id, 'gap', syntax.gap);
            }
            this.restore(node);
            return place.order;
        }
        const known = line === null && this.known(syntax);
        if (known) {
            const place = this.placeIn(gap, known.place);
            this.emit(known.node.id, 'place', place);
            this.restore(known.node);
            this.sync(known.node, syntax);
            return place.order;
        }
        const id = this.nextUnique();
        this.kinds.set(id, syntax.kind);
        const place = this.placeIn(gap, null);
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
            let before: string | undefined;
            for (const child of children) {
                const next = { after: undefined, before, parent: id, slot };
                before = this.create(child, next, line ?? id);
            }
        }
        return place.order;
    }

    /**
     * An order in a gap. A slot for one node has no use for it, so that all in
     * it have the same, and code that comes back to it has not moved.
     */
    private orderIn({ after, before, parent, slot }: Gap): string {
        const kind =
            this.tree.nodes.get(parent)?.kind ?? this.kinds.get(parent);
        return kind && specOf(kind).slots[slot].arity !== 'many'
            ? ONLY
            : keyBetween(before, after, this.nextUnique());
    }

    /** A place in a gap: `old`, where the code was, if that is in it. */
    private placeIn(
        { after, before, parent, slot }: Gap,
        old: Place | null,
    ): Place {
        const isThere =
            old?.parent === parent &&
            old.slot === slot &&
            (before === undefined || before < old.order) &&
            (after === undefined || old.order < after);
        return isThere
            ? old
            : {
                  order: this.orderIn({ after, before, parent, slot }),
                  parent,
                  slot,
              };
    }
}
