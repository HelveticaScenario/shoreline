import type {
    Definition,
    LocationLink,
    Range,
} from 'vscode-languageclient/browser';

/**
 * Where the first definition a server answered with points: its document and
 * the name it declares. A server answers with locations or, for a client
 * that takes them, links.
 */
export function definitionTarget(
    result: Definition | LocationLink[] | null,
): { uri: string; range: Range } | null {
    const [first] = Array.isArray(result) ? result : result ? [result] : [];
    if (!first) {
        return null;
    }
    return 'targetUri' in first
        ? { range: first.targetSelectionRange, uri: first.targetUri }
        : { range: first.range, uri: first.uri };
}
