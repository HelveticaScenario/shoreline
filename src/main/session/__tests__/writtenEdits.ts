import type { ModuleSchema } from '@modular/core';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { State, TextEdit } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { cachedFacetParamResolver } from '../facetParamResolver';

export const paramResolver = cachedFacetParamResolver(
    () => schemasJson as unknown as ModuleSchema[],
);

export interface AuthoredEdit extends TextEdit {
    readonly author: string;
}

/** An edit at once, or typed: a key at a time, deleting backwards. */
export function keysOf(edit: TextEdit, isTyped: boolean): TextEdit[] {
    const { end, start, text } = edit;
    if (!isTyped) {
        return [edit];
    }
    return text === ''
        ? Array.from({ length: end - start }, (_, i) => ({
              end: end - i,
              start: end - i - 1,
              text,
          }))
        : text.split('').map((key, i) => ({
              end: i === 0 ? end : start + i,
              start: start + i,
              text: key,
          }));
}

/** What edits to `playing` leave, each where it is in the text by then. */
export function written(
    playing: string,
    edits: readonly AuthoredEdit[],
    isTyped: boolean,
): State {
    const buffer = new Timeline(
        { changes: [], playing, taken: [] },
        paramResolver,
    );
    for (const { author, ...edit } of edits) {
        for (const key of keysOf(edit, isTyped)) {
            buffer.write({ ...key, author, kind: 'typing' });
        }
    }
    return buffer.state;
}
