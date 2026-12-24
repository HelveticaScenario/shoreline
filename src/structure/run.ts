import { type Claim, claimsOn } from './claims';
import { holds, specOf } from './kinds';
import { isSameEdit, type Op, ROOT } from './ops';
import { isLive } from './print';
import { type Names, resolveNames } from './scope';
import { buildTree, fieldKey, type Node, selected, type Tree } from './tree';

/** Code that cannot play, whoever updates it. */
export interface Problem {
    readonly node: string;
    /** Who has to fix it. */
    readonly author: string;
    /** The name that nothing declares any more, or null for a hole. */
    readonly name: string | null;
}

export interface Run {
    /** What stops the update, in the claims it plays. */
    readonly problems: readonly Problem[];
    /** Others' claims that the update makes no sense without. */
    readonly needs: readonly Claim[];
    /** What plays if the update lands, or null if it cannot as asked. */
    readonly tree: Tree | null;
}

/**
 * What plays when `author` updates: what is playing with all of their claims
 * made to it, as everyone sees them, and nobody else's. It is refused whole if
 * any of that is unfinished, and if it needs someone else's claims, unless it
 * is told to bring those in. Claims it does not need never matter to it.
 */
export function composeRun(
    live: Tree,
    playing: Tree,
    author: string,
    withNeeds: boolean,
): Run {
    const claims = claimsOn(live, playing);
    const taken = new Set(claims.filter((claim) => claim.author === author));
    const update = new Update(live, playing, claims, taken);
    const tree = update.complete();
    const needs = [...taken].filter((claim) => claim.author !== author);
    const problems = taken.size > 0 ? update.problemsIn(tree) : [];
    const isRefused = problems.length > 0 || (needs.length > 0 && !withNeeds);
    return { needs, problems, tree: isRefused ? null : tree };
}

/** Claims being put together into something that can play. */
class Update {
    private readonly liveNames: Names<Node>;
    private readonly playingNames: Names<Node>;
    private readonly claimOf = new Map<string, Claim>();

    constructor(
        private readonly live: Tree,
        private readonly playing: Tree,
        claims: readonly Claim[],
        private readonly taken: Set<Claim>,
    ) {
        this.liveNames = resolveNames(live.root);
        this.playingNames = resolveNames(playing.root);
        for (const claim of claims) {
            for (const { field, node } of claim.edits) {
                this.claimOf.set(fieldKey(node, field), claim);
            }
        }
    }

    /** Takes in what the taken claims need until they need no more. */
    complete(): Tree {
        while (true) {
            const tree = this.build();
            const needed = this.neededBy(tree).filter(
                (claim) => !this.taken.has(claim),
            );
            if (needed.length === 0) {
                return tree;
            }
            for (const claim of needed) {
                this.taken.add(claim);
            }
        }
    }

    problemsIn(tree: Tree): Problem[] {
        const problems: Problem[] = [];
        const report = (node: string, name: string | null) => {
            const claim =
                this.claimsAround(node).find((each) => this.taken.has(each)) ??
                [...this.taken][0];
            problems.push({ author: claim.author, name, node });
        };
        for (const node of liveNodes(tree)) {
            if (!holds(node.kind, node.value) || holesOf(node).length > 0) {
                report(node.id, null);
            }
        }
        for (const [node, declared] of resolveNames(tree.root)) {
            if (declared === null && this.wasDeclared(node)) {
                report(node.id, node.value);
            }
        }
        return problems;
    }

    /** A node whose new place is impossible stays where it plays. */
    private build(): Tree {
        const chosen = new Map<string, Op>(this.playing.selection);
        for (const { edits } of this.taken) {
            for (const op of edits) {
                chosen.set(fieldKey(op.node, op.field), op);
            }
        }
        const places = [...this.playing.selection.values()].filter(
            ({ field }) => field === 'place',
        );
        return buildTree([...places, ...chosen.values()]);
    }

    private neededBy(tree: Tree): Claim[] {
        const names = resolveNames(tree.root);
        return [
            ...[...this.taken].flatMap(({ edits }) =>
                edits.flatMap((op) => this.neededToHold(tree, op)),
            ),
            ...liveNodes(tree).flatMap((node) => this.neededToFill(node)),
            ...[...names].flatMap(([node, declared]) =>
                this.neededToMean(node, declared),
            ),
        ];
    }

    /** What an edit needs to do in `tree` what it does for everyone. */
    private neededToHold(tree: Tree, op: Op): Claim[] {
        const isThere =
            !this.live.nodes.has(op.node) || tree.nodes.has(op.node);
        const held = selected(tree.selection, op.node, op.field);
        return isThere && isSameEdit(op, held)
            ? []
            : this.claimsAround(op.node);
    }

    /** What fills the holes of a node that everyone sees filled. */
    private neededToFill(node: Node): Claim[] {
        const now = this.live.nodes.get(node.id);
        if (!now) {
            return holesOf(node).length > 0 ? this.claimsAround(node.id) : [];
        }
        return holesOf(node).flatMap((slot) =>
            now.slots[slot].flatMap(({ id }) => this.claimsAround(id)),
        );
    }

    /** What gives a name the meaning that its author sees. */
    private neededToMean(node: Node, declared: Node | null): Claim[] {
        const now = this.live.nodes.get(node.id);
        const seen = now && this.liveNames.get(now);
        if (now?.value === node.value && seen !== undefined) {
            const isLost = declared === null && this.wasDeclared(node);
            if (!seen || seen.id === declared?.id) {
                return [];
            }
            if (!isLost && !this.isOurs(node)) {
                return [];
            }
            // The lines that declare the name come first, then the one it is on.
            return (
                [seen, declared, node]
                    .map((each) => (each ? this.claimsAround(each.id) : []))
                    .find((claims) =>
                        claims.some((claim) => !this.taken.has(claim)),
                    ) ?? []
            );
        }
        // Someone else took out the use of a name this update takes away.
        return declared === null && this.wasDeclared(node)
            ? this.claimsAround(node.id)
            : [];
    }

    /** Whether this update brings in the use of a name. */
    private isOurs({ id }: Node): boolean {
        const played = this.playing.nodes.get(id);
        const value = this.claimOf.get(fieldKey(id, 'value'));
        return (
            !played ||
            !this.playingNames.has(played) ||
            (value !== undefined && this.taken.has(value))
        );
    }

    private wasDeclared({ id, value }: Node): boolean {
        const played = this.playing.nodes.get(id);
        return (
            played?.value === value && Boolean(this.playingNames.get(played))
        );
    }

    /** The claims on a node and on what it is in, now or as it plays. */
    private claimsAround(node: string): Claim[] {
        const around = new Set<string>();
        for (const tree of [this.live, this.playing]) {
            let at: string | undefined = node;
            while (at !== undefined && at !== ROOT) {
                around.add(at);
                at = tree.parents.get(at)?.id;
            }
        }
        for (const id of [...around]) {
            // What stands in the slot of a node now is what took it out.
            const parent = this.playing.parents.get(id);
            const now = parent && this.live.nodes.get(parent.id);
            if (now && !this.live.nodes.has(id)) {
                Object.entries(parent.slots)
                    .filter(([, played]) => played.some((n) => n.id === id))
                    .filter(([slot]) => isSingle(now, slot))
                    .flatMap(([slot]) => now.slots[slot])
                    .forEach((taker) => around.add(taker.id));
            }
        }
        const claims = [...around].flatMap((id) =>
            (['value', 'place', 'off'] as const).flatMap(
                (field) =>
                    (id === node || field !== 'value') &&
                    (this.claimOf.get(fieldKey(id, field)) ?? []),
            ),
        );
        return [...new Set(claims.filter((claim) => claim !== false))];
    }
}

/** The nodes of a tree that are not switched off. */
function liveNodes({ root }: Tree): Node[] {
    const found: Node[] = [];
    const visit = (node: Node) => {
        found.push(node);
        Object.values(node.slots).flat().filter(isLive).forEach(visit);
    };
    visit(root);
    return found;
}

const isSingle = ({ kind }: Node, slot: string) =>
    specOf(kind).slots[slot].arity !== 'many';

const holesOf = ({ kind, slots }: Node) =>
    Object.keys(slots).filter(
        (slot) =>
            specOf(kind).slots[slot].arity === 'one' &&
            slots[slot].length === 0,
    );
