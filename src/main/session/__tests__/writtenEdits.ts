import type { ModuleSchema } from '@modular/core';
import schemasJson from '../../../../crates/modular/schemas.json';
import type { TextEdit } from '../changes/changes';
import type { Tracked } from '../changes/items';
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

/**
 * The edits in turn that move lines past the one below them or above: the editor
 * writes that line on their other side and deletes it where it was.
 */
export function linesMoved(
    source: string,
    lines: string,
    by: 1 | -1,
): TextEdit[] {
    const start = source.indexOf(lines);
    const end = start + lines.length;
    if (by === 1) {
        const past = source.slice(end + 1, source.indexOf('\n', end + 1) + 1);
        const { length } = past;
        return [
            { end: start, start, text: past },
            { end: end + 2 * length, start: end + length, text: '' },
        ];
    }
    const from = source.lastIndexOf('\n', start - 2) + 1;
    const past = `\n${source.slice(from, start - 1)}`;
    const at = end - (start - from);
    return [
        { end: start, start: from, text: '' },
        { end: at, start: at, text: past },
    ];
}

/** What edits to `playing` leave, each where it is in the text by then. */
export function written(
    playing: string,
    edits: readonly AuthoredEdit[],
    isTyped: boolean,
): Tracked {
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
