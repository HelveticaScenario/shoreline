import {
    DiagnosticSeverity,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import {
    LineIndex,
    readSongScript,
    type SongRef,
    type SourceSpan,
} from '@shoreline/lang';
import { cueLabel, writtenCue } from '../../shared/song/songCues';
import { rangeFromOffsets } from '../lspHelpers';
import type { SongContext } from '../protocol';

const shoreline = (
    lines: LineIndex,
    span: SourceSpan,
    message: string,
    severity: DiagnosticSeverity = DiagnosticSeverity.Error,
): Diagnostic => ({
    message,
    range: rangeFromOffsets(lines, span),
    severity,
    source: 'shoreline',
});

/** Each scene or node name `ref` writes out, with where it is written. */
function namesOf({
    span,
    target,
}: SongRef): { name: string; span: SourceSpan }[] {
    switch (target.kind) {
        case 'node':
            return [{ name: target.name, span }];
        case 'map':
            return target.entries.flatMap(({ name, valueSpan }) =>
                name === null ? [] : [{ name, span: valueSpan }],
            );
        case 'dynamic':
            return [];
    }
}

/**
 * Warnings on the cues of a song script that won't play as written: a name
 * the patch's history has neither as a scene nor as a node, and each problem
 * the song's background check found, on every cue that names what it names
 * (or, for a ref the script computes, on its line). A cue with an unknown
 * name gets no problem beside it, which would follow from that name.
 */
function cueDiagnostics(
    lines: LineIndex,
    refs: readonly SongRef[],
    context: SongContext,
): Diagnostic[] {
    const known = new Set([
        ...context.scenes.map(({ name }) => name),
        ...context.nodes.map(({ id }) => id),
    ]);
    const labels = refs.map((ref) => {
        const cue = writtenCue(ref);
        return cue === null ? null : cueLabel(cue);
    });
    return refs.flatMap((ref, i) => {
        const unknown = namesOf(ref).filter(({ name }) => !known.has(name));
        if (unknown.length > 0) {
            return unknown.map(({ name, span }) =>
                shoreline(
                    lines,
                    span,
                    `No scene or history node of this patch is named ${name}.`,
                    DiagnosticSeverity.Warning,
                ),
            );
        }
        return context.problems
            .filter(({ line, ref: named }) =>
                labels.includes(named)
                    ? labels[i] === named
                    : labels[i] === null && line === ref.line,
            )
            .map(({ message }) =>
                shoreline(lines, ref.span, message, DiagnosticSeverity.Warning),
            );
    });
}

/**
 * What a song script must be beyond type-correct TypeScript: it exports
 * `arrange`, imports nothing, and calls `scope` at its top level only; with
 * `context`, what its patch has, its cues name what the history has and
 * play as written. A script that doesn't parse gets none of these; tsc
 * reports why.
 */
export function songScriptDiagnostics(
    text: string,
    context?: SongContext,
): Diagnostic[] {
    const script = readSongScript(text);
    if (script.syntaxError) {
        return [];
    }
    const lines = new LineIndex(text);
    return [
        ...(script.arrange
            ? []
            : [
                  shoreline(
                      lines,
                      { end: 0, start: 0 },
                      'A song script exports `async function arrange()`, which plays the song.',
                  ),
              ]),
        ...script.imports.map(({ span }) =>
            shoreline(
                lines,
                span,
                'A song script imports nothing: the song API is all it uses.',
            ),
        ),
        ...script.scopes
            .filter(({ topLevel }) => !topLevel)
            .map(({ span }) =>
                shoreline(
                    lines,
                    span,
                    'Call `scope(...)` once, at the top level of the script.',
                ),
            ),
        ...(context ? cueDiagnostics(lines, script.refs, context) : []),
    ];
}
