import type { Kind } from './kinds';

/** Where a node stands: a slot of its parent, and its order there. */
export interface Place {
    readonly parent: string;
    readonly slot: string;
    readonly order: string;
}

/** What each field of a node holds. A node with a `null` place is deleted. */
export interface Fields {
    readonly kind: Kind;
    readonly value: string;
    readonly off: boolean;
    readonly gap: boolean;
    readonly place: Place | null;
}

export type Field = keyof Fields;

/**
 * One edit: a new content for one field of one node. `clock` and `site` order
 * all edits the same way on every computer.
 */
export type Op = {
    readonly [F in Field]: {
        readonly clock: number;
        readonly site: string;
        readonly author: string;
        readonly node: string;
        readonly field: F;
        readonly data: Fields[F];
    };
}[Field];

export type OpOf<F extends Field> = Extract<Op, { field: F }>;

/** The node every patch hangs from. It is in every document. */
export const ROOT = 'root';

export function isBefore(a: Op, b: Op): boolean {
    return a.clock === b.clock ? a.site < b.site : a.clock < b.clock;
}

/** Whether two edits of one field leave it the same. */
export function isSameEdit(a: Op | undefined, b: Op | undefined): boolean {
    if (a === b || !a || !b) {
        return a === b;
    }
    if (a.field === 'place' && b.field === 'place' && a.data && b.data) {
        return (
            a.data.parent === b.data.parent &&
            a.data.slot === b.data.slot &&
            a.data.order === b.data.order
        );
    }
    return a.data === b.data;
}

type Register = readonly Op[];

/**
 * Every author's last edit of every field. Edits can arrive in any order and
 * more than once: computers that hold the same edits hold the same log.
 */
export class EditLog {
    private readonly nodes = new Map<string, Map<Field, Register>>();
    /** The highest clock seen. */
    clock = 0;

    add(op: Op): void {
        this.clock = Math.max(this.clock, op.clock);
        let fields = this.nodes.get(op.node);
        if (!fields) {
            fields = new Map();
            this.nodes.set(op.node, fields);
        }
        const edits = fields.get(op.field) ?? [];
        const own = edits.find(({ author }) => author === op.author);
        if (!own || isBefore(own, op)) {
            const rest = edits.filter((edit) => edit !== own);
            const at = rest.findLastIndex((edit) => isBefore(edit, op)) + 1;
            fields.set(op.field, rest.toSpliced(at, 0, op));
        }
    }

    /** The edits of a field, oldest first. */
    of<F extends Field>(node: string, field: F): readonly OpOf<F>[] {
        const edits = this.nodes.get(node)?.get(field) ?? [];
        return edits as readonly OpOf<F>[];
    }

    *entries(): Generator<[node: string, field: Field, edits: Register]> {
        for (const [node, fields] of this.nodes) {
            for (const [field, edits] of fields) {
                yield [node, field, edits];
            }
        }
    }

    *all(): Generator<Op> {
        for (const [, , edits] of this.entries()) {
            yield* edits;
        }
    }
}
