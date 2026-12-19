import {
    isIdentifier,
    isTrackStatement,
    type Identifier,
    type ShorelineNode,
    type Statement,
    type TrackStatement,
} from '../ast';
import { dotMember, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
import { topLevelConstBinding } from '../topLevelStatements';
import { walkAst } from '../walk';
import type { SlotDependencies } from './types';

/** Slot IDs of the patch's top-level names, each the first slot to declare it. */
export interface SlotNames {
    readonly consts: ReadonlyMap<string, string>;
    readonly tracks: ReadonlyMap<string, string>;
    readonly types: ReadonlyMap<string, string>;
}

/** Collects `Identifier` nodes inside `.track({ sends: ... })` of a track body. */
function sendIdentifierNodes(track: TrackStatement): Set<Identifier> {
    const found = new Set<Identifier>();
    let cur: ShorelineNode = unwrapAssertions(track.body);
    while (cur.type === 'CallExpression') {
        const member = dotMember(cur.callee);
        if (!member) {
            break;
        }
        if (member.name === 'scope') {
            cur = unwrapAssertions(member.object);
            continue;
        }
        if (member.name === 'track' && cur.arguments.length >= 1) {
            const arg = unwrapAssertions(cur.arguments[0]);
            if (arg.type === 'ObjectExpression') {
                for (const prop of arg.properties) {
                    const key = prop.type === 'Property' ? prop.key : null;
                    const isSends =
                        prop.type === 'Property' &&
                        !prop.computed &&
                        key !== null &&
                        ((isIdentifier(key) && key.name === 'sends') ||
                            (key.type === 'Literal' && key.value === 'sends'));
                    if (isSends) {
                        walkAst(prop.value, (node) => {
                            if (isIdentifier(node)) {
                                found.add(node);
                            }
                        });
                    }
                }
            }
        }
        break;
    }
    return found;
}

/**
 * The direct dependencies of the slot `slotId` holding `node`: the consts,
 * types and tracks its code names. A name that resolves to nothing links to a
 * broken slot that declares it, so its error reaches the slots that read it.
 */
export function collectSlotDeps(
    slotId: string,
    node: Statement,
    scopes: ScopeIndex,
    names: SlotNames,
): SlotDependencies {
    const consts = new Set<string>();
    const types = new Set<string>();
    const trackTaps = new Set<string>();
    const busSends = new Set<string>();
    let groupParent: string | null = null;

    let sendIds: Set<Identifier> | null = null;
    if (isTrackStatement(node)) {
        const group = node.label.parsed.group;
        if (group !== null) {
            groupParent = names.tracks.get(group) ?? `track:${group}`;
        }
        sendIds = sendIdentifierNodes(node);
    }
    const tapOrSend = (id: Identifier, targetId: string): void => {
        (sendIds?.has(id) ? busSends : trackTaps).add(targetId);
    };
    const addType = (id: Identifier): void => {
        const typeId = names.types.get(id.name);
        if (typeId && typeId !== slotId) {
            types.add(typeId);
        }
    };

    // The slot's own declaration identifier is not walked, so it never reads
    // as a self-reference.
    const constBinding = topLevelConstBinding(node);
    const walked: ShorelineNode = isTrackStatement(node)
        ? node.body
        : (constBinding?.init ??
          (node.type === 'TSTypeAliasDeclaration'
              ? node.typeAnnotation
              : node));

    walkAst(walked, (child) => {
        if (!isIdentifier(child)) {
            return;
        }
        const meaning = scopes.meaningOf(child);
        if (meaning === null) {
            return;
        }
        if (meaning === 'type') {
            addType(child);
            return;
        }
        const resolved = scopes.resolve(child);
        if (resolved) {
            if (resolved.scope !== scopes.root || resolved.kind === 'inline') {
                return;
            }
            const targetId =
                resolved.kind === 'track'
                    ? names.tracks.get(resolved.name)
                    : names.consts.get(resolved.name);
            if (!targetId) {
                return;
            }
            if (resolved.kind === 'track') {
                tapOrSend(child, targetId);
            } else if (targetId !== slotId) {
                consts.add(targetId);
            }
            return;
        }
        const brokenConstId = names.consts.get(child.name);
        if (brokenConstId && brokenConstId !== slotId) {
            consts.add(brokenConstId);
            return;
        }
        const brokenTrackId = names.tracks.get(child.name);
        if (brokenTrackId) {
            tapOrSend(child, brokenTrackId);
        }
    });

    const typeAnnotation = (
        constBinding?.id as { typeAnnotation?: ShorelineNode } | undefined
    )?.typeAnnotation;
    if (typeAnnotation) {
        walkAst(typeAnnotation, (child) => {
            if (isIdentifier(child) && scopes.meaningOf(child) === 'type') {
                addType(child);
            }
        });
    }

    return {
        busSends: [...busSends],
        consts: [...consts],
        groupParent,
        trackTaps: [...trackTaps],
        types: [...types],
    };
}
