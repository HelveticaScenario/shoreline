import { fits, holds, specOf } from './kinds';
import { type Field, isBefore, type Op, type OpOf, ROOT } from './ops';
import type { Syntax } from './syntax';

/** A piece of a patch that keeps its identity while the patch is edited. */
export interface Node extends Syntax {
    readonly id: string;
    readonly slots: Readonly<Record<string, readonly Node[]>>;
}

/** One edit for each field of each node: a state the patch can be in. */
export type Selection = ReadonlyMap<string, Op>;

export const fieldKey = (node: string, field: Field) => `${node}/${field}`;

export function selected<F extends Field>(
    selection: Selection,
    node: string,
    field: F,
): OpOf<F> | undefined {
    return selection.get(fieldKey(node, field)) as OpOf<F> | undefined;
}

export interface Tree {
    readonly root: Node;
    /** The nodes in the patch, by their IDs. */
    readonly nodes: ReadonlyMap<string, Node>;
    readonly parents: ReadonlyMap<string, Node>;
    /** The edits that made this tree. */
    readonly selection: Selection;
    /** Nodes that lost a place for one to a later edit, by `parent/slot`. */
    readonly hidden: ReadonlyMap<string, readonly string[]>;
}

/**
 * Builds the tree that any set of edits stands for. Nothing in it can fail:
 * a node goes where it was last put, unless that is inside itself; a slot for
 * one holds the node put there last; and a node that does not fit is left out.
 */
export function buildTree(edits: Iterable<Op>): Tree {
    const selection = new Map<string, Op>();
    const places: OpOf<'place'>[] = [];
    for (const op of edits) {
        if (op.field === 'place') {
            places.push(op);
            continue;
        }
        const key = fieldKey(op.node, op.field);
        const known = selection.get(key);
        // A node's kind is settled by the edit that made it.
        const isFirst = op.field === 'kind';
        if (!known || isBefore(isFirst ? op : known, isFirst ? known : op)) {
            selection.set(key, op);
        }
    }
    places.sort((a, b) => (isBefore(a, b) ? -1 : 1));
    for (const op of places) {
        if (!op.data || !isInside(selection, op.data.parent, op.node)) {
            selection.set(fieldKey(op.node, 'place'), op);
        }
    }
    return grow(selection);
}

function isInside(selection: Selection, node: string, outer: string): boolean {
    let at: string | undefined = node;
    while (at !== undefined && at !== outer) {
        at = selected(selection, at, 'place')?.data?.parent;
    }
    return at === outer;
}

function grow(selection: Selection): Tree {
    const children = new Map<string, OpOf<'place'>[]>();
    for (const op of selection.values()) {
        if (op.field === 'place' && op.data) {
            const key = `${op.data.parent}/${op.data.slot}`;
            const siblings = children.get(key);
            if (siblings) {
                siblings.push(op);
            } else {
                children.set(key, [op]);
            }
        }
    }
    const nodes = new Map<string, Node>();
    const parents = new Map<string, Node>();
    const hidden = new Map<string, string[]>();
    const make = (id: string, kind: Syntax['kind']): Node => {
        const slots: Record<string, readonly Node[]> = {};
        for (const [slot, { arity, sort }] of Object.entries(
            specOf(kind).slots,
        )) {
            const key = `${id}/${slot}`;
            let placed = (children.get(key) ?? []).filter(({ node }) => {
                const childKind = selected(selection, node, 'kind')?.data;
                return childKind !== undefined && fits(childKind, sort);
            });
            if (arity === 'many') {
                placed.sort((a, b) => compareOrder(a, b));
            } else if (placed.length > 1) {
                placed.sort((a, b) => (isBefore(a, b) ? 1 : -1));
                hidden.set(
                    key,
                    placed.slice(1).map((op) => op.node),
                );
                placed = placed.slice(0, 1);
            }
            slots[slot] = placed.map(({ node }) =>
                make(node, selected(selection, node, 'kind')!.data),
            );
        }
        const value = selected(selection, id, 'value')?.data ?? '';
        const made: Node = {
            gap: selected(selection, id, 'gap')?.data ?? false,
            id,
            kind,
            off: selected(selection, id, 'off')?.data ?? false,
            slots,
            value: holds(kind, value) ? value : '',
        };
        nodes.set(id, made);
        for (const child of Object.values(slots).flat()) {
            parents.set(child.id, made);
        }
        return made;
    };
    const root = make(ROOT, 'patch');
    return { hidden, nodes, parents, root, selection };
}

function compareOrder(a: OpOf<'place'>, b: OpOf<'place'>): number {
    const [x, y] = [a.data!.order, b.data!.order];
    return x === y ? (a.node < b.node ? -1 : 1) : x < y ? -1 : 1;
}
