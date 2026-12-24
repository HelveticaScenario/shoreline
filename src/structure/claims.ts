import { specOf } from './kinds';
import { isBefore, isSameEdit, type Op } from './ops';
import { type Node, selected, type Tree } from './tree';

/**
 * Edits that are not playing yet and that only play together. Whoever made the
 * last of them holds the claim, and it plays when they update.
 */
export interface Claim {
    readonly id: string;
    readonly author: string;
    /** The piece of code the claim is on. */
    readonly node: string;
    readonly edits: readonly Op[];
}

/**
 * Every claim on the patch. Code that has never played is one claim, with all
 * that is inside it. In code that plays, each value is a claim of its own, and
 * so is what stands in a slot, and the arguments of a call, since adding one
 * moves the others.
 */
export function claimsOn(live: Tree, playing: Tree): Claim[] {
    const claims = new Groups();
    for (const edit of live.selection.values()) {
        const op = asSeen(live, edit);
        const played = selected(playing.selection, op.node, op.field);
        const isPending =
            !isSameEdit(op, played) && (played || op.data !== false);
        const keys = keysOf(live, playing, op);
        // Bringing back code that played before leaves its insides as they were.
        if (keys.length > 0 && (isPending || isNew(live, playing, op.node))) {
            claims.add(op, keys);
        }
    }
    return claims
        .all((op) => isTouch(live, op))
        .filter(({ edits }) =>
            edits.some(
                (op) =>
                    !isSameEdit(
                        op,
                        selected(playing.selection, op.node, op.field),
                    ),
            ),
        );
}

/** Code that went into something since taken out is taken out itself. */
function asSeen(live: Tree, op: Op): Op {
    return op.field === 'place' && op.data && !live.nodes.has(op.node)
        ? { ...op, data: null, isImplied: true }
        : op;
}

const isNew = (live: Tree, playing: Tree, node: string) =>
    live.nodes.has(node) && !playing.nodes.has(node);

/** Whether an edit makes its author the last to touch what it is in. */
function isTouch(live: Tree, op: Op): boolean {
    return (
        op.field !== 'gap' && (op.field === 'place' || live.nodes.has(op.node))
    );
}

/** What an edit belongs to. Edits that share a key are one claim. */
function keysOf(live: Tree, playing: Tree, op: Op): string[] {
    const { field, node } = op;
    const line = writtenLine(live, playing, node);
    if (line !== null) {
        return [`value:${line}`];
    }
    if (!live.nodes.has(node)) {
        return playing.nodes.has(node) ? removalKeys(live, playing, node) : [];
    }
    if (isNew(live, playing, node)) {
        return [newKey(live, playing, node)];
    }
    if (field === 'place') {
        return [seat(live, playing, node), seatIn(playing, node)];
    }
    return field === 'off' && isPositional(live, node)
        ? [seat(live, playing, node)]
        : field === 'touch'
          ? []
          : [`${field}:${node}`];
}

/** The line kept as written that `node` is one of the names of, if it plays. */
function writtenLine(live: Tree, playing: Tree, node: string): string | null {
    const parent = live.parents.get(node) ?? playing.parents.get(node);
    const isKept =
        parent?.kind === 'code' &&
        live.nodes.has(parent.id) &&
        playing.nodes.has(parent.id);
    return isKept ? parent.id : null;
}

/** The claim on taking out the code that `node` was in. */
function removalKeys(live: Tree, playing: Tree, node: string): string[] {
    let top = node;
    let parent = playing.parents.get(top);
    while (parent && !live.nodes.has(parent.id)) {
        top = parent.id;
        parent = playing.parents.get(top);
    }
    return [seatIn(playing, top)];
}

/** The claim on the new code around `node`, which is as much as there is. */
function newKey(live: Tree, playing: Tree, node: string): string {
    let top = node;
    let parent = live.parents.get(top);
    while (parent && !playing.nodes.has(parent.id)) {
        top = parent.id;
        parent = live.parents.get(top);
    }
    return seatIn(live, top);
}

/** The claim on where a node stands. */
function seat(live: Tree, playing: Tree, node: string): string {
    const parent = live.parents.get(node);
    return parent && !playing.nodes.has(parent.id)
        ? newKey(live, playing, parent.id)
        : seatIn(live, node);
}

function seatIn(tree: Tree, node: string): string {
    const parent = tree.parents.get(node);
    if (!parent) {
        return `place:${node}`;
    }
    const slot = slotOf(parent, node);
    const isAlone = specOf(parent.kind).slots[slot].arity === 'many';
    return isAlone && !isPositional(tree, node)
        ? `place:${node}`
        : `slot:${parent.id}/${slot}`;
}

const slotOf = (parent: Node, node: string) =>
    Object.keys(parent.slots).find((slot) =>
        parent.slots[slot].some(({ id }) => id === node),
    )!;

/** Whether a member's meaning is its position, as an argument's is. */
function isPositional({ nodes, parents }: Tree, node: string): boolean {
    const { kind } = nodes.get(node)!;
    return (
        (kind === 'arg' && parents.get(node)?.kind !== 'list') ||
        kind === 'param' ||
        kind === 'unpack'
    );
}

/** What played where `node` stands and was taken out to make room for it. */
export function madeRoomFor(live: Tree, playing: Tree, node: string): Node[] {
    const parent = live.parents.get(node);
    const slot = parent && slotOf(parent, node);
    if (!isNew(live, playing, node) || !parent || !slot) {
        return [];
    }
    const played = playing.nodes.get(parent.id)?.slots[slot] ?? [];
    const place = seatIn(live, node);
    return played.filter(
        ({ id }) => !live.nodes.has(id) && seatIn(playing, id) === place,
    );
}

/** Edits grouped by the keys they share. */
class Groups {
    private readonly joined = new Map<string, string>();
    private readonly edits: { key: string; op: Op }[] = [];

    add(op: Op, keys: readonly string[]): void {
        const [first, ...others] = keys;
        for (const key of others) {
            const [from, to] = [this.find(key), this.find(first)];
            if (from !== to) {
                this.joined.set(from, to);
            }
        }
        this.edits.push({ key: first, op });
    }

    all(isTouched: (op: Op) => boolean): Claim[] {
        const groups = new Map<string, Op[]>();
        for (const { key, op } of this.edits) {
            const id = this.find(key);
            groups.set(id, [...(groups.get(id) ?? []), op]);
        }
        return [...groups].map(([id, edits]) => {
            const touches = edits.filter(isTouched);
            const last = (touches.length > 0 ? touches : edits).reduce(
                (a, b) => (isBefore(a, b) ? b : a),
            );
            const node = id.slice(id.indexOf(':') + 1).split('/')[0];
            return { author: last.author, edits, id, node };
        });
    }

    private find(key: string): string {
        let at = key;
        for (
            let next = this.joined.get(at);
            next !== undefined;
            next = this.joined.get(at)
        ) {
            at = next;
        }
        return at;
    }
}
