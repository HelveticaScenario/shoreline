import {
    isIdentifier,
    isTrackStatement,
    type ShorelineNode,
    type Statement,
} from '../ast';
import type { ScopeIndex } from '../scope';
import { walkAst } from '../walk';

/** The IDs of the slots that declare each top-level value name, in source order. */
export type SlotNames = ReadonlyMap<string, readonly string[]>;

/** The top-level value name that `node` reads, if it reads one. */
function readName(node: ShorelineNode, scopes: ScopeIndex): string | null {
    if (!isIdentifier(node)) {
        return null;
    }
    const meaning = scopes.meaningOf(node);
    if (meaning === null || meaning === 'type') {
        return null;
    }
    const resolved = scopes.resolve(node);
    // Text that does not parse declares names the scopes do not have.
    return !resolved ||
        (resolved.scope === scopes.root &&
            resolved.kind !== 'inline' &&
            resolved.kind !== 'track')
        ? node.name
        : null;
}

/**
 * The slots that declare the values the slot `slotId` holding `node` names:
 * each of them where several declare one name, as merged `enum`s and
 * `namespace`s do. A slot that declares the name too reads only the
 * declarations before it.
 */
export function readSlots(
    slotId: string,
    node: Statement,
    scopes: ScopeIndex,
    names: SlotNames,
): string[] {
    const found = new Set<string>();
    walkAst(isTrackStatement(node) ? node.body : node, (child) => {
        const name = readName(child, scopes);
        const declarers = (name !== null && names.get(name)) || [];
        const own = declarers.indexOf(slotId);
        for (const id of own === -1 ? declarers : declarers.slice(0, own)) {
            found.add(id);
        }
    });
    return [...found];
}
