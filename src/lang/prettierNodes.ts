import type { SourceSpan } from './ast';
import type { OpenNode } from './nodeBase';

export interface TreeSource {
    text: string;
    /** `text` with each comment replaced by spaces. */
    code: string;
}

export function make(
    type: string,
    { end, start }: SourceSpan,
    fields: Record<string, unknown> = {},
): OpenNode {
    return { ...fields, end, range: [start, end], start, type };
}

export function identifier(name: string, start: number): OpenNode {
    return make('Identifier', { end: start + name.length, start }, { name });
}
