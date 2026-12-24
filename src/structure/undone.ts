import { type Field, isSameEdit, type Op, type OpOf } from './ops';
import { keyOf, walk } from './syntax';
import { buildTree, fieldKey, type Node, selected, type Tree } from './tree';

const FIELDS: readonly Field[] = ['kind', 'value', 'off', 'gap', 'place'];

/** A line that plays, and the live one that reads the same, if any. */
interface Line {
    readonly played: Node;
    live: Node | null;
}

/**
 * `playing` with every line that reads the same in `live` made the live one, so
 * that no edit to it is left: it was typed again after it was deleted, or its
 * edits were undone. It plays the same.
 */
export function withoutUndone(live: Tree, playing: Tree): Tree {
    const lines = pairLines(live, playing);
    const selection = new Map(playing.selection);
    let isChanged = false;
    for (const { live: line, played } of lines) {
        if (!line || isSettled(live, playing, line)) {
            continue;
        }
        isChanged = true;
        for (const id of idsOf(played)) {
            FIELDS.forEach((field) => selection.delete(fieldKey(id, field)));
        }
    }
    if (!isChanged) {
        return playing;
    }
    const places = lines.map(({ live: line, played }) => {
        const op = selected(playing.selection, played.id, 'place')!;
        return line ? { ...op, node: line.id } : op;
    });
    lines.forEach(({ live: line }, i) => {
        for (const id of line ? idsOf(line) : []) {
            for (const field of FIELDS) {
                const op = selected(live.selection, id, field);
                if (op) {
                    selection.set(fieldKey(id, field), op);
                }
            }
        }
        const moved =
            line && selected(live.selection, line.id, 'place')
                ? selected(live.selection, line.id, 'place')!
                : places[i];
        if (isInOrder(places.with(i, moved))) {
            places[i] = moved;
        }
    });
    places.forEach((op) => selection.set(fieldKey(op.node, 'place'), op));
    return buildTree(selection.values());
}

/** Pairs lines that read the same, so that no node ends up in two of them. */
function pairLines(live: Tree, playing: Tree): Line[] {
    const free = new Set(live.root.slots.items);
    const lines = playing.root.slots.items.map((played): Line => {
        const same = live.nodes.get(played.id);
        const isSame = same && free.has(same) && keyOf(same) === keyOf(played);
        if (isSame) {
            free.delete(same);
        }
        return { live: isSame ? same : null, played };
    });
    for (const line of lines.filter((each) => !each.live)) {
        const same = [...free].find(
            (each) => keyOf(each) === keyOf(line.played),
        );
        if (same) {
            free.delete(same);
            line.live = same;
        }
    }
    for (let isClear = false; !isClear;) {
        isClear = true;
        const owners = new Map<string, Line>();
        for (const line of lines) {
            for (const id of idsOf(line.live ?? line.played)) {
                const other = owners.get(id);
                const clash = [line, other].find((each) => other && each?.live);
                if (clash) {
                    clash.live = null;
                    isClear = false;
                }
                owners.set(id, line);
            }
        }
    }
    return lines;
}

function isSettled(live: Tree, playing: Tree, line: Node): boolean {
    return idsOf(line).every((id) =>
        FIELDS.every((field) =>
            isSameEdit(
                selected(live.selection, id, field) as Op | undefined,
                selected(playing.selection, id, field) as Op | undefined,
            ),
        ),
    );
}

const idsOf = (line: Node) =>
    Array.from(walk(line), (each) => (each as Node).id);

function isInOrder(places: readonly OpOf<'place'>[]): boolean {
    return places.every(({ data, node }, i) => {
        const next = places[i + 1];
        return (
            !next ||
            data!.order < next.data!.order ||
            (data!.order === next.data!.order && node < next.node)
        );
    });
}
