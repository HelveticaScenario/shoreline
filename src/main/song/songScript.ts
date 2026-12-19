import {
    LineIndex,
    type SongRefTarget,
    type SongScript,
    type TranspileResult,
} from '@shoreline/lang';
import type { SongStartRefusal } from '../../shared/song/songTypes';
import { inferredScope, type ReachableCue } from './songOwnership';

export function refusalOf(
    script: SongScript,
    compiled: TranspileResult,
    text: string,
): SongStartRefusal | null {
    if (script.syntaxError) {
        const { line, message } = script.syntaxError;
        return { line, message };
    }
    if (!script.arrange) {
        return { message: 'The song exports no arrange() function.' };
    }
    if (compiled.status === 'unavailable') {
        return { message: compiled.reason };
    }
    if (compiled.status === 'refused') {
        const first = compiled.diagnostics[0];
        return first
            ? {
                  line: new LineIndex(text).positionAt(first.start).line + 1,
                  message: first.message,
              }
            : { message: "The song doesn't compile." };
    }
    return null;
}

/** The cues `script` names literally, with the texts they play. */
function reachableCues(
    script: SongScript,
    nodeText: (name: string) => string | null,
    naming: ReadonlySet<string> | null,
): ReachableCue[] {
    const cues: ReachableCue[] = [];
    for (const { target } of script.refs) {
        if (
            naming !== null &&
            !literalNamesOf(target).some((name) => naming.has(name))
        ) {
            continue;
        }
        if (target.kind === 'node') {
            const text = nodeText(target.name);
            if (text !== null) {
                cues.push({ kind: 'whole', text });
            }
        } else if (target.kind === 'map') {
            const slots: [string, string][] = [];
            for (const { name, slot } of target.entries) {
                const text = name === null ? null : nodeText(name);
                if (slot !== null && text !== null) {
                    slots.push([slot, text]);
                }
            }
            cues.push({ kind: 'map', slots });
        }
    }
    return cues;
}

const literalNamesOf = (target: SongRefTarget): string[] =>
    target.kind === 'node'
        ? [target.name]
        : target.kind === 'map'
          ? target.entries.flatMap(({ name }) => (name === null ? [] : [name]))
          : [];

export const literalNames = (script: SongScript): string[] =>
    script.refs.flatMap(({ target }) => literalNamesOf(target));

/**
 * The slots a song owns: those its `scope(...)` calls name, or, without
 * one, those its literal cues change from `base`, only the cues naming one
 * of `naming` when given. `nodeText` gives the text of each scene or node
 * read so far.
 */
export function scopeOf(
    script: SongScript,
    base: string,
    nodeText: (name: string) => string | null,
    naming: ReadonlySet<string> | null = null,
): string[] {
    if (script.scopes.length > 0) {
        return script.scopes.flatMap(({ slots }) => slots);
    }
    return inferredScope(base, reachableCues(script, nodeText, naming));
}
