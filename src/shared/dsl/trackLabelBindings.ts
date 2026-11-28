/**
 * Track labels as TypeScript reads them. A label binds its track's name,
 * which TypeScript knows nothing of, so a patch is read with one declaration
 * per track appended after the patch's own text:
 *
 *     function __tracks(bass, lead) {
 *         return { bass: (<bass's expression>), lead: (<lead's expression>) };
 *     }
 *     var bass = __trackBinding(__tracks().bass)
 *
 * The declarations sit in the patch's own module, so each name gets the type
 * of what it is bound to (the track's final signal, a send target when the
 * track is a bus) and the patch's hover, completion and checking see it.
 * Inside `__tracks` every track name is a parameter typed as a plain track,
 * so no name's type waits on another's and tracks may read each other. Every
 * position in the patch's text is untouched. The content mapper writes the
 * same declarations for the language server (slContentMapper.ts); this view
 * serves main's refactors and the label checks that read the checker's
 * answers.
 */
import type * as TS from 'typescript';

import { analyzeTrackLabels, type TrackLabelAnalysis } from './trackLabels';

/** The track label diagnostic's code; outside TypeScript's own range. */
export const TRACK_LABEL_CODE = 90002;

/** The appended function whose result holds every track's value. */
export const TRACKS = '__tracks';

/** The lib function a track's appended declaration binds its name with. */
export const TRACK_BINDING = '__trackBinding';

/**
 * Whether a name is one of the editor's own, which a patch never writes: the
 * appended function, or a `__` name the DSL lib (`libSource`) declares.
 */
export function editorInternalNames(
    libSource: string,
): (name: string) => boolean {
    const names = new Set([TRACKS, ...(libSource.match(/\b__\w+/g) ?? [])]);
    return (name) => names.has(name);
}

/** One appended declaration and the label name it stands for. */
interface Binding {
    /** Span of the declared name in the appended text. */
    declStart: number;
    declEnd: number;
    /** Span of the name inside the label (without prefix or suffix). */
    nameStart: number;
    nameEnd: number;
}

export interface TrackLabelView {
    /** The patch's own text length; offsets past it are appended text. */
    length: number;
    /** The text the language service reads: the patch, then its bindings. */
    text: string;
    analysis: TrackLabelAnalysis;
    bindings: Binding[];
}

/** The language service's view of `source`. */
export function trackLabelView(ts: typeof TS, source: string): TrackLabelView {
    const file = ts.createSourceFile(
        'patch.ts',
        source,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    const analysis = analyzeTrackLabels(ts, file);
    const parseDiagnostics = (
        file as unknown as { parseDiagnostics: TS.DiagnosticWithLocation[] }
    ).parseDiagnostics;
    let text = source;
    const bindings: Binding[] = [];
    const { tracks } = analysis;
    if (tracks.length > 0) {
        const parameters = tracks
            .map(({ track }) => `${track.name}: TrackTap`)
            .join(', ');
        const values = tracks
            .map(({ track, expression }) => {
                const value = source.slice(
                    expression.getStart(file),
                    expression.end,
                );
                return `${track.name}: (${value})`;
            })
            .join(',\n');
        text += `\n;function ${TRACKS}(${parameters}) { return {\n${values}\n}; }`;
    }
    for (const { track, labelStart } of tracks) {
        const head = `\n;var `;
        const declStart = text.length + head.length;
        text += `${head}${track.name} = ${TRACK_BINDING}(${TRACKS}().${track.name});`;
        const nameStart = labelStart + track.prefixLength;
        bindings.push({
            declEnd: declStart + track.name.length,
            declStart,
            nameEnd: nameStart + track.name.length,
            nameStart,
        });
    }
    if (bindings.length === 0) {
        return { analysis, bindings, length: source.length, text };
    }
    // A construct the patch leaves open (a block, a string) swallows the
    // appended text, which then binds nothing and would only add errors.
    if (parseDiagnostics.length > 0) {
        const viewFile = ts.createSourceFile(
            'patch.ts',
            text,
            ts.ScriptTarget.Latest,
            false,
            ts.ScriptKind.TS,
        );
        const declared = new Set(
            viewFile.statements
                .filter(ts.isVariableStatement)
                .map((st) => st.declarationList.declarations[0]?.name.pos),
        );
        if (!bindings.every((b) => declared.has(b.declStart - 1))) {
            return {
                analysis,
                bindings: [],
                length: source.length,
                text: source,
            };
        }
    }
    return { analysis, bindings, length: source.length, text };
}

/** The span of the group name in the label suffix `position` is on. */
export function groupSuffixAt(
    view: TrackLabelView,
    position: number,
): TS.TextSpan | null {
    for (const { track, labelStart } of view.analysis.tracks) {
        const start = labelStart + track.groupStart;
        if (
            track.group !== null &&
            position >= start &&
            position <= start + track.group.length
        ) {
            return { length: track.group.length, start };
        }
    }
    return null;
}

/** The binding of the track named `name`. */
function bindingNamed(view: TrackLabelView, name: string): Binding | undefined {
    return view.bindings[
        view.analysis.tracks.findIndex((t) => t.track.name === name)
    ];
}

/**
 * `position` moved onto the name it reads in a label: from a group suffix to
 * the group's own label, where that group is a track.
 */
function namePosition(view: TrackLabelView, position: number): number {
    const suffix = groupSuffixAt(view, position);
    const group =
        suffix &&
        bindingNamed(
            view,
            view.text.slice(suffix.start, suffix.start + suffix.length),
        );
    return suffix && group
        ? group.nameStart + position - suffix.start
        : position;
}

/**
 * `position` moved from a label's mute/solo prefix to the start of its name,
 * so a rename asked anywhere before the name's end is the name's.
 */
export function renamePosition(view: TrackLabelView, position: number): number {
    const index = view.analysis.tracks.findIndex(
        (t) => position >= t.labelStart && position <= t.labelEnd,
    );
    const nameStart = view.bindings[index]?.nameStart ?? position;
    return Math.max(position, nameStart);
}

/**
 * Whether `position` is on a track label but on neither its name nor a group
 * name the patch binds.
 */
export function onLabelOutsideName(
    view: TrackLabelView,
    position: number,
): boolean {
    return (
        namePosition(view, position) === position &&
        view.analysis.tracks.some(
            (t, i) =>
                position >= t.labelStart &&
                position <= t.labelEnd &&
                !(
                    position >= (view.bindings[i]?.nameStart ?? -1) &&
                    position <= (view.bindings[i]?.nameEnd ?? -1)
                ),
        )
    );
}

/** What a track's name is bound as; `unknown` for an untyped value. */
export type TrackKind = 'group' | 'bus' | 'track' | 'unknown';

/**
 * One diagnostic per label whose suffix names a track that is not a group,
 * and per bus track given a group, on the suffix's name.
 */
export function groupSuffixDiagnostics(
    ts: typeof TS,
    kinds: ReadonlyMap<string, TrackKind>,
    sourceFile: TS.SourceFile,
    view: TrackLabelView,
): TS.Diagnostic[] {
    const types = kinds;
    const diagnostics: TS.Diagnostic[] = [];
    for (const { track, labelStart, labelEnd } of view.analysis.tracks) {
        if (track.group === null || !types.has(track.group)) {
            continue;
        }
        const target = types.get(track.group);
        const message =
            types.get(track.name) === 'bus'
                ? `${track.name} is a bus, and a bus cannot play into a group`
                : target === 'group' || target === 'unknown'
                  ? null
                  : `${track.group} is not a group. A group is a track whose signal is $group() or methods chained on it`;
        if (message !== null) {
            const start = labelStart + track.groupStart;
            diagnostics.push({
                category: ts.DiagnosticCategory.Error,
                code: TRACK_LABEL_CODE,
                file: sourceFile,
                length: labelEnd - start,
                messageText: message,
                start,
            });
        }
    }
    return diagnostics;
}

/**
 * One diagnostic per label whose name a global already has, on the name. The
 * appended declaration sits in a module, where it would shadow the global
 * without complaint, while the run cannot bind such a name.
 */
export function globalNameDiagnostics(
    ts: typeof TS,
    isGlobal: (name: string) => boolean,
    sourceFile: TS.SourceFile,
    view: TrackLabelView,
): TS.Diagnostic[] {
    return view.analysis.tracks.flatMap(({ track }, i): TS.Diagnostic[] => {
        if (!isGlobal(track.name)) {
            return [];
        }
        const { nameStart, nameEnd } = view.bindings[i];
        return [
            {
                category: ts.DiagnosticCategory.Error,
                code: TRACK_LABEL_CODE,
                file: sourceFile,
                length: nameEnd - nameStart,
                messageText: `${track.name} is already taken, so this track label cannot bind it`,
                start: nameStart,
            },
        ];
    });
}

/** One diagnostic per bus track whose label solos it, on the label's prefix. */
export function busSoloDiagnostics(
    ts: typeof TS,
    kinds: ReadonlyMap<string, TrackKind>,
    sourceFile: TS.SourceFile,
    view: TrackLabelView,
): TS.Diagnostic[] {
    const types = kinds;
    return view.analysis.tracks.flatMap(
        ({ track, labelStart }): TS.Diagnostic[] =>
            track.state.solo && types.get(track.name) === 'bus'
                ? [
                      {
                          category: ts.DiagnosticCategory.Error,
                          code: TRACK_LABEL_CODE,
                          file: sourceFile,
                          length: track.prefixLength,
                          messageText: `${track.name} is a bus, and a bus cannot be soloed`,
                          start: labelStart,
                      },
                  ]
                : [],
    );
}

/**
 * The label checks that need the checker's answers for `view`: what each
 * track is bound as, and whether a name is a global's.
 */
export function trackLabelChecks(
    ts: typeof TS,
    view: TrackLabelView,
    kinds: ReadonlyMap<string, TrackKind>,
    isGlobal: (name: string) => boolean,
): TS.Diagnostic[] {
    const file = ts.createSourceFile(
        'patch.ts',
        view.text,
        ts.ScriptTarget.Latest,
    );
    return [
        ...globalNameDiagnostics(ts, isGlobal, file, view),
        ...busSoloDiagnostics(ts, kinds, file, view),
        ...groupSuffixDiagnostics(ts, kinds, file, view),
    ];
}
