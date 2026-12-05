import { expect } from 'vitest';
import {
    buildScopes,
    isIdentifier,
    parseShoreline,
    walkAst,
    type Binding,
    type Identifier,
    type ShorelineNode,
} from '@shoreline/lang';

export function read(source: string) {
    const { program, recovered } = parseShoreline(source, { cache: false });
    expect(recovered, source).toBe(false);
    const identifiers = new Map<number, Identifier[]>();
    walkAst(program, (node) => {
        if (isIdentifier(node)) {
            const list = identifiers.get(node.start);
            identifiers.set(node.start, [...(list ?? []), node]);
        }
    });
    return { identifiers, program, scopes: buildScopes(program) };
}

/** Where each `x` in `source` is written. */
export function writtenAt(source: string): number[] {
    return [...source.matchAll(/(?<![A-Za-z$])x(?![\w$])/g)].map(
        (m) => m.index,
    );
}

/**
 * What each `x` in `source` names: the number of the `x` that declares it,
 * counting from 0, or `-` for a global or something that is no name.
 */
export function names(source: string): string {
    const { identifiers, scopes } = read(source);
    const at = writtenAt(source);
    const track = scopes.root.bindings.get('x');
    return at
        .map((offset) => {
            const binding = [
                ...(identifiers.get(offset) ?? []).map((n) =>
                    scopes.resolve(n),
                ),
                track?.kind === 'track' && track.node.start === offset
                    ? track
                    : null,
            ].find((found) => found);
            return binding ? at.indexOf(binding.node.start) : '-';
        })
        .join(' ');
}

/** The binding the `index`th `x` names. */
export function bindingOf(source: string, index: number): Binding | null {
    const { identifiers, scopes } = read(source);
    const [node] = identifiers.get(writtenAt(source)[index]) ?? [];
    return node ? scopes.resolve(node) : null;
}

export function text(source: string, node: ShorelineNode | null | undefined) {
    return node ? source.slice(node.start, node.end) : null;
}
