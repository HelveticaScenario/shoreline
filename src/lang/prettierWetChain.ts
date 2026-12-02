import type { AstPath, Doc, Printer } from 'prettier';
import { builders } from 'prettier/doc';
import { isNode, type ShorelineNode } from './ast';

const WET_LABEL = 'dsl-wet-chain';

function isWetCallee(node: unknown): boolean {
    const member = node as ShorelineNode | undefined;
    return (
        member?.type === 'MemberExpression' &&
        !member.computed &&
        isNode(member.property) &&
        member.property.type === 'Identifier' &&
        member.property.name === 'wet'
    );
}

function isWetProperty(path: AstPath<ShorelineNode>): boolean {
    const { node, parent, grandparent } = path;
    return (
        node.type === 'Identifier' &&
        parent?.property === node &&
        isWetCallee(parent) &&
        (grandparent?.type === 'CallExpression' ||
            grandparent?.type === 'OptionalCallExpression') &&
        grandparent.callee === parent
    );
}

function chainHasWet(node: ShorelineNode): boolean {
    let current: ShorelineNode | undefined = node;
    while (current) {
        if (current.type === 'ChainExpression' && isNode(current.expression)) {
            current = current.expression;
            continue;
        }
        if (
            (current.type === 'CallExpression' ||
                current.type === 'OptionalCallExpression') &&
            isWetCallee(current.callee)
        ) {
            return true;
        }
        current = (current.callee ?? current.object) as
            ShorelineNode | undefined;
    }
    return false;
}

function isHardline(doc: Doc): boolean {
    return (
        Array.isArray(doc) &&
        doc.length === 2 &&
        typeof doc[0] === 'object' &&
        (doc[0] as { type?: string }).type === 'line' &&
        (doc[0] as { hard?: boolean }).hard === true &&
        !(doc[0] as { literal?: boolean }).literal &&
        (doc[1] as { type?: string }).type === 'break-parent'
    );
}

function collectPieces(doc: Doc, out: Doc[], limit: number): void {
    if (out.length >= limit) {
        return;
    }
    if (typeof doc === 'string') {
        if (doc !== '') {
            out.push(doc);
        }
    } else if (Array.isArray(doc)) {
        for (const part of doc) {
            collectPieces(part, out, limit);
        }
    } else if (doc.type === 'label' && doc.label === WET_LABEL) {
        out.push(doc);
    } else if (
        doc.type === 'label' ||
        doc.type === 'group' ||
        doc.type === 'indent' ||
        doc.type === 'align'
    ) {
        collectPieces(doc.contents, out, limit);
    } else {
        out.push(doc);
    }
}

function startsWithWet(doc: Doc): boolean {
    const pieces: Doc[] = [];
    collectPieces(doc, pieces, 2);
    return (
        (pieces[0] === '.' || pieces[0] === '?.') &&
        typeof pieces[1] === 'object' &&
        (pieces[1] as { label?: unknown }).label === WET_LABEL
    );
}

function endsInBreak(doc: Doc): boolean {
    if (typeof doc === 'string') {
        return false;
    }
    if (Array.isArray(doc)) {
        for (let i = doc.length - 1; i >= 0; i--) {
            const part = doc[i];
            if (
                part === '' ||
                (part as { type?: string }).type === 'break-parent'
            ) {
                continue;
            }
            return endsInBreak(part);
        }
        return false;
    }
    if (doc.type === 'line-suffix' || (doc.type === 'line' && doc.hard)) {
        return true;
    }
    return 'contents' in doc && endsInBreak(doc.contents);
}

const joinedDocs = new WeakSet<object>();

function joinParts(parts: Doc[], before: Doc): Doc[] {
    const out: Doc[] = [];
    let previous = before;
    for (let i = 0; i < parts.length; i++) {
        const piece = joinWetDoc(parts[i], previous);
        const next = parts[i + 1];
        if (
            isHardline(piece) &&
            next !== undefined &&
            startsWithWet(next) &&
            !endsInBreak(previous)
        ) {
            continue;
        }
        out.push(piece);
        if (piece !== '') {
            previous = piece;
        }
    }
    return out;
}

function joinWetDoc(doc: Doc, before: Doc = ''): Doc {
    if (typeof doc === 'string' || joinedDocs.has(doc)) {
        return doc;
    }
    if (Array.isArray(doc)) {
        return joinParts(doc, before);
    }
    switch (doc.type) {
        case 'group': {
            const expandedStates = doc.expandedStates?.map((state) =>
                joinWetDoc(state, before),
            );
            return {
                ...doc,
                contents:
                    expandedStates?.[0] ?? joinWetDoc(doc.contents, before),
                expandedStates,
            };
        }
        case 'fill':
            return { ...doc, parts: joinParts(doc.parts, before) };
        case 'if-break':
            return {
                ...doc,
                breakContents: joinWetDoc(doc.breakContents, before),
                flatContents: joinWetDoc(doc.flatContents, before),
            };
        case 'align':
        case 'indent':
        case 'label':
        case 'line-suffix':
            return { ...doc, contents: joinWetDoc(doc.contents, before) };
        case 'indent-if-break':
            return 'contents' in doc
                ? ({
                      ...doc,
                      contents: joinWetDoc(
                          (doc as { contents: Doc }).contents,
                          before,
                      ),
                  } as Doc)
                : doc;
        default:
            return doc;
    }
}

export function withWetChains(printer: Printer): Printer {
    return {
        ...printer,
        print(path, options, print, args) {
            const doc = printer.print(path, options, print, args);
            const wetEnabled =
                options.wetOnSameLine !== false &&
                options.shorelineWetSameLine !== false;
            if (!wetEnabled) {
                return doc;
            }
            const node = path.node as ShorelineNode;
            if (isWetProperty(path as AstPath<ShorelineNode>)) {
                return builders.label(WET_LABEL, doc);
            }
            if (
                (node.type === 'CallExpression' ||
                    node.type === 'OptionalCallExpression') &&
                chainHasWet(node) &&
                path.parent?.type !== 'MemberExpression'
            ) {
                const joined = joinWetDoc(doc);
                if (typeof joined === 'object') {
                    joinedDocs.add(joined);
                }
                return joined;
            }
            return doc;
        },
    };
}
