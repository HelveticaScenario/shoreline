import { holds, specOf } from './kinds';
import {
    type EditLog,
    type Field,
    isSameEdit,
    type Op,
    type Place,
    ROOT,
} from './ops';
import { isLive } from './print';
import { type Names, resolveNames, trackName } from './scope';
import { buildTree, fieldKey, type Node, selected, type Tree } from './tree';

/** A field that differs from what plays, and who made it so. */
export interface PendingEdit {
    readonly node: string;
    readonly field: Field;
    readonly author: string;
}

/** What in a performer's own code stops their update. */
export interface Problem {
    readonly node: string;
    /** A name that only someone else's waiting code declares, if not a hole. */
    readonly name?: string;
}

export interface Run {
    /** Why the update is refused. It lands only if there is no problem. */
    readonly problems: readonly Problem[];
    /** What plays once the update lands, or what plays now if it is refused. */
    readonly tree: Tree;
    /**
     * The performer's edits the update leaves out, because they only have a
     * place inside code someone else has yet to play.
     */
    readonly heldBack: readonly PendingEdit[];
}

const FIELDS: readonly Field[] = ['kind', 'place', 'value', 'off', 'gap'];

/** Every edit in `live` that is not playing yet. */
export function pendingEdits(live: Tree, playing: Tree): PendingEdit[] {
    const pending: PendingEdit[] = [];
    for (const node of new Set([
        ...live.nodes.keys(),
        ...playing.nodes.keys(),
    ])) {
        for (const field of FIELDS) {
            const op = selected(live.selection, node, field);
            const played = selected(playing.selection, node, field);
            if (op && !isSameEdit(op, played) && !isDefault(op, played)) {
                pending.push({ author: op.author, field, node });
            }
        }
    }
    return pending;
}

const isDefault = (op: Op, played: Op | undefined) =>
    !played && op.data === false;

/**
 * What plays when `authors` update, together if there are several: what is
 * playing with their edits made to it, and nobody else's. Code of theirs that
 * is unfinished refuses the whole update, and nobody else's code ever does. An
 * update also settles their edits to code that is not playing yet, which then
 * needs only its own author's update.
 */
export function composeRun(
    log: EditLog,
    live: Tree,
    playing: Tree,
    authors: readonly string[],
): Run {
    const draft = new Draft(live, playing, choose(log, live, playing, authors));
    const tree = draft.settle();
    if (draft.problems.size > 0) {
        const problems = [...draft.problems.values()];
        return { heldBack: [], problems, tree: playing };
    }
    const heldBack = pendingEdits(live, playing).filter(
        ({ author: owner, field, node }) =>
            authors.includes(owner) &&
            !isSameEdit(
                selected(live.selection, node, field),
                selected(tree.selection, node, field),
            ),
    );
    return { heldBack, problems: [], tree };
}

/** The edit of each field that the performer's update starts from. */
function choose(
    log: EditLog,
    live: Tree,
    playing: Tree,
    authors: readonly string[],
): Map<string, Op> {
    const chosen = new Map<string, Op>();
    for (const [node, field, edits] of log.entries()) {
        const now = selected(live.selection, node, field);
        const played = selected(playing.selection, node, field);
        // Stays undefined for a field nobody has set of a node that plays.
        let op: Op | undefined;
        if (now && authors.includes(now.author)) {
            op = now;
        } else if (played) {
            op = played;
        } else if (!selected(playing.selection, node, 'kind')) {
            const own = edits.findLast(({ author }) =>
                authors.includes(author),
            );
            // Code someone else deleted stays deleted, unless that broke this.
            const isKept =
                field !== 'place' || now?.data || leavesHole(live, own);
            op = isKept ? own : undefined;
        }
        if (op) {
            chosen.set(fieldKey(node, field), op);
        }
    }
    return chosen;
}

/** Whether the place an edit fills is a hole in `live`. */
function leavesHole(live: Tree, op: Op | undefined): boolean {
    if (op?.field !== 'place' || !op.data) {
        return false;
    }
    const { parent, slot } = op.data;
    const node = live.nodes.get(parent);
    return node !== undefined && isHole(node, slot);
}

const isHole = ({ kind, slots }: Node, slot: string) =>
    specOf(kind).slots[slot]?.arity === 'one' && slots[slot].length === 0;

/** Takes back the performer's edits that cannot play, one at a time. */
class Draft {
    /** What is wrong in the performer's code as everyone sees it, by place. */
    readonly problems = new Map<string, Problem>();

    private readonly liveNames: Names<Node>;
    private readonly playingNames: Names<Node>;
    private readonly liveDeclared: ReadonlySet<string>;

    constructor(
        private readonly live: Tree,
        private readonly playing: Tree,
        private readonly chosen: Map<string, Op>,
    ) {
        this.liveNames = resolveNames(live.root);
        this.playingNames = resolveNames(playing.root);
        this.liveDeclared = new Set(
            [...live.nodes.values()].filter(isLive).flatMap((node) => {
                const { kind, value } = node;
                return kind === 'track'
                    ? [trackName(value)]
                    : kind === 'decl'
                      ? [value]
                      : [];
            }),
        );
    }

    /** Each step puts one more field back to what plays, so this ends. */
    settle(): Tree {
        while (true) {
            const tree = this.build();
            if (!this.takeBackOne(tree)) {
                return tree;
            }
        }
    }

    /** A node whose new place is impossible stays where it plays. */
    private build(): Tree {
        const played = this.playing.selection.values();
        const places = played.filter(({ field }) => field === 'place');
        return buildTree([...places, ...this.chosen.values()]);
    }

    private takeBackOne(tree: Tree): boolean {
        const names = resolveNames(tree.root);
        const visit = (node: Node): boolean => {
            for (const [slot, children] of Object.entries(node.slots)) {
                if (isHole(node, slot)) {
                    const now = this.live.nodes.get(node.id);
                    if (now && now.kind === node.kind && isHole(now, slot)) {
                        this.problems.set(`${node.id}/${slot}`, {
                            node: node.id,
                        });
                    }
                    if (this.fillHole(tree, node, slot)) {
                        return true;
                    }
                }
                if (children.filter(isLive).some(visit)) {
                    return true;
                }
            }
            return (
                (this.isBlank(node) || this.isWaiting(node, names)
                    ? this.takeBackValue(tree, node)
                    : false) ||
                (this.isShifted(tree, node) && this.takeBackShifted(tree, node))
            );
        };
        return visit(tree.root);
    }

    private isBlank({ id, kind, value }: Node): boolean {
        const isBlank = !holds(kind, value);
        if (isBlank && this.live.nodes.get(id)?.value === value) {
            this.problems.set(id, { node: id });
        }
        return isBlank;
    }

    /** Whether a name means something only once someone else updates. */
    private isWaiting(node: Node, names: Names<Node>): boolean {
        const { id, kind, value } = node;
        if (kind !== 'name' || names.get(node) !== null) {
            return false;
        }
        const played = this.playing.nodes.get(id);
        const wasMissing = played && this.playingNames.get(played) === null;
        if (wasMissing && played.value === value) {
            return false;
        }
        const now = this.live.nodes.get(id);
        if (now?.value === value) {
            const isDeclared = (this.liveNames.get(now) ?? null) !== null;
            if (isDeclared) {
                this.problems.set(id, { name: value, node: id });
            }
            return isDeclared;
        }
        return this.isChanged(id, 'value') && this.liveDeclared.has(value);
    }

    /**
     * Whether an argument the performer added or moved would play at another
     * position than the one it was written at.
     */
    private isShifted(tree: Tree, node: Node): boolean {
        if (!isPositional(node) || !this.isChanged(node.id, 'place')) {
            return false;
        }
        const written = positionOf(this.live, node.id);
        return written >= 0 && written !== positionOf(tree, node.id);
    }

    /**
     * An argument that was only added waits alone for those before it. Where
     * others were also moved or replaced, the list stays as it plays.
     */
    private takeBackShifted(tree: Tree, node: Node): boolean {
        const parent = tree.parents.get(node.id)!.id;
        const slot = slotOf(tree, node.id);
        const played = this.playing.nodes.get(parent)?.slots[slot] ?? [];
        const isOnlyAdded = !played.some(({ id }) =>
            this.isChanged(id, 'place'),
        );
        return (
            (isOnlyAdded && this.takeBack(node.id, 'place')) ||
            this.takeOut(tree, node)
        );
    }

    private isChanged(node: string, field: Field): boolean {
        const played = selected(this.playing.selection, node, field);
        const op = this.chosen.get(fieldKey(node, field));
        return !isSameEdit(op, played) && !(op && isDefault(op, played));
    }

    /** Puts a field back to what plays. False when it is there already. */
    private takeBack(node: string, field: Field): boolean {
        if (!this.isChanged(node, field)) {
            return false;
        }
        const played = selected(this.playing.selection, node, field);
        if (played) {
            this.chosen.set(fieldKey(node, field), played);
        } else {
            this.chosen.delete(fieldKey(node, field));
        }
        return true;
    }

    private fillHole(tree: Tree, node: Node, slot: string): boolean {
        const [played] = this.playing.nodes.get(node.id)?.slots[slot] ?? [];
        if (played && this.takeBack(played.id, 'place')) {
            return true;
        }
        return this.takeOut(tree, node);
    }

    private takeBackValue(tree: Tree, node: Node): boolean {
        return this.takeBack(node.id, 'value') || this.takeOut(tree, node);
    }

    /**
     * Takes back the edit that brought `node` into the patch: one to it, or to
     * the nearest node around it. Looks first for a node the rest makes sense
     * without.
     */
    private takeOut(tree: Tree, node: Node): boolean {
        const around: Node[] = [];
        let at: Node | undefined = node;
        while (at && at.id !== ROOT) {
            around.push(at);
            at = tree.parents.get(at.id);
        }
        return (
            around.some((each) => {
                const parent = tree.parents.get(each.id)!;
                return (
                    this.takeBack(each.id, 'off') ||
                    (this.canLeaveOut(each, parent) &&
                        this.takeBackNode(tree, each, parent))
                );
            }) ||
            around.some((each) =>
                this.takeBackNode(tree, each, tree.parents.get(each.id)!),
            )
        );
    }

    private takeBackNode(tree: Tree, node: Node, parent: Node): boolean {
        return isPositional(node)
            ? this.takeBackList(tree, parent.id, node.id)
            : this.takeBack(node.id, 'place') || this.takeBack(node.id, 'kind');
    }

    /** Whether `parent` still makes sense without `node`. */
    private canLeaveOut({ kind }: Node, parent: Node): boolean {
        return (
            this.playing.nodes.has(parent.id) ||
            ['decl', 'method', 'option', 'run', 'track'].includes(kind)
        );
    }

    /** Puts every argument of a list back, since one moves the others. */
    private takeBackList(tree: Tree, parent: string, node: string): boolean {
        const slot = slotOf(tree, node);
        const members = [
            ...(tree.nodes.get(parent)?.slots[slot] ?? []),
            ...(this.playing.nodes.get(parent)?.slots[slot] ?? []),
        ];
        const taken = members.flatMap(({ id }) => [
            this.takeBack(id, 'place'),
            this.takeBack(id, 'kind'),
            this.takeBack(id, 'off'),
        ]);
        return taken.includes(true);
    }
}

/** Members whose meaning is their position. */
function isPositional({ kind }: Node): boolean {
    return kind === 'arg' || kind === 'param' || kind === 'unpack';
}

function placeOf(tree: Tree, node: string): Place | undefined {
    return selected(tree.selection, node, 'place')?.data ?? undefined;
}

const slotOf = (tree: Tree, node: string) => placeOf(tree, node)?.slot ?? '';

function positionOf(tree: Tree, node: string): number {
    const siblings = tree.parents.get(node)?.slots[slotOf(tree, node)] ?? [];
    return siblings.filter(isLive).findIndex(({ id }) => id === node);
}
