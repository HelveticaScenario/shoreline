import type { Syntax } from './syntax';

/** What each name stands for. Null where nothing above declares it. */
export type Names<S extends Syntax = Syntax> = ReadonlyMap<S, S | null>;

type Scope<S> = ReadonlyMap<string, S>;

/**
 * What each name in a patch stands for: what declares it. A name means the
 * nearest declaration above it; a track's name means the track anywhere.
 */
export function resolveNames<S extends Syntax>(patch: S): Names<S> {
    const found = new Map<S, S | null>();
    const tracks = new Map<string, S>();
    for (const item of patch.slots.items as readonly S[]) {
        const name = trackName(item.value);
        if (item.kind === 'track' && !item.off && !tracks.has(name)) {
            tracks.set(name, item);
        }
        // A function can be called above the line it is on.
        for (const declared of declaredBy(item)) {
            tracks.set(declared.value, declared);
        }
    }
    readItems(patch.slots.items as readonly S[], tracks, found);
    return found;
}

/** The name other code calls a track by, without its mute and output parts. */
export const trackName = (label: string) =>
    label.replace(/^(?:_|[sS]_)/, '').replace(/\$.*$/s, '');

const childrenOf = <S extends Syntax>({ slots }: S) =>
    Object.values(slots).flat() as S[];

/** The names that a line kept as written declares. */
const declaredBy = <S extends Syntax>({ kind, off, slots }: S) =>
    kind === 'code' && !off ? (slots.declares as readonly S[]) : [];

function readItems<S extends Syntax>(
    items: readonly S[],
    outer: Scope<S>,
    found: Map<S, S | null>,
): void {
    const names = new Map(outer);
    for (const item of items) {
        if (item.off) {
            continue;
        }
        const own = new Map(names);
        for (const bind of bindsIn(item)) {
            own.set(bind.value, bind);
        }
        read(item, own, found);
        if (item.kind === 'decl' && item.value) {
            names.set(item.value, item);
        }
        for (const declared of declaredBy(item)) {
            names.set(declared.value, declared);
        }
    }
}

/** The `:=` names of a line, which the rest of the line can use. */
function bindsIn<S extends Syntax>(node: S): S[] {
    const inner = childrenOf(node)
        .filter((child) => !child.off && child.kind !== 'block')
        .flatMap(bindsIn);
    return node.kind === 'bind' && node.value ? [node, ...inner] : inner;
}

function read<S extends Syntax>(
    node: S,
    names: Scope<S>,
    found: Map<S, S | null>,
): void {
    if (node.off) {
        return;
    }
    if (node.kind === 'name') {
        found.set(node, names.get(node.value) ?? null);
    } else if (node.kind === 'block') {
        readItems(childrenOf(node), names, found);
    } else if (node.kind === 'lambda') {
        const own = new Map(names);
        for (const param of node.slots.params as readonly S[]) {
            for (const each of [param, ...(param.slots.items ?? [])] as S[]) {
                read(each, own, found);
                own.set(each.value, each);
            }
        }
        for (const body of node.slots.body as readonly S[]) {
            read(body, own, found);
        }
    } else {
        for (const child of childrenOf(node)) {
            read(child, names, found);
        }
    }
}
