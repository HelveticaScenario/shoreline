/**
 * Track labels as TypeScript reads them, in the patch's lowering
 * (lowerPatch.ts): each track's name declared after the patch's body, typed by
 * what it is bound to (the track's final signal, a send target when the track
 * is a bus). This view serves the rename rules and label checks that read the
 * labels where the patch writes them.
 */
import type * as TS from 'typescript';

import {
    type LoweredPatch,
    type LoweredTrack,
    lowerPatch,
    TRACK_BINDING,
    TRACK_CALL,
    TRACKS,
} from './lowerPatch';

/** The track label diagnostic's code; outside TypeScript's own range. */
export const TRACK_LABEL_CODE = 90002;

/**
 * Whether a name is one of the editor's own, which a patch never writes: a
 * function the lowering declares, or a `__` name the DSL lib (`libSource`)
 * declares.
 */
export function editorInternalNames(
    libSource: string,
): (name: string) => boolean {
    const names = new Set([
        TRACKS,
        TRACK_CALL,
        TRACK_BINDING,
        ...(libSource.match(/\b__\w+/g) ?? []),
    ]);
    return (name) => names.has(name);
}

export interface TrackLabelView {
    source: string;
    lowered: LoweredPatch;
    tracks: LoweredTrack[];
}

/** The track labels of `source`, read through its lowering. */
export function trackLabelView(ts: typeof TS, source: string): TrackLabelView {
    const lowered = lowerPatch(ts, source);
    return { lowered, source, tracks: lowered.tracks };
}

/** The span of the group name in the label suffix `position` is on. */
export function groupSuffixAt(
    view: TrackLabelView,
    position: number,
): TS.TextSpan | null {
    for (const { track, labelStart } of view.tracks) {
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

/** The track named `name`. */
function trackNamed(
    view: TrackLabelView,
    name: string,
): LoweredTrack | undefined {
    return view.tracks.find((t) => t.track.name === name);
}

/**
 * `position` moved onto the name it reads in a label: from a group suffix to
 * the group's own label, where that group is a track.
 */
function namePosition(view: TrackLabelView, position: number): number {
    const suffix = groupSuffixAt(view, position);
    const owner =
        suffix &&
        view.tracks.find(
            (t) => t.labelStart + t.track.groupStart === suffix.start,
        );
    const group = owner && trackNamed(view, owner.track.group!);
    return suffix && group
        ? group.nameStart + position - suffix.start
        : position;
}

/**
 * `position` moved from a label's mute/solo prefix to the start of its name,
 * so a rename asked anywhere before the name's end is the name's.
 */
export function renamePosition(view: TrackLabelView, position: number): number {
    const track = view.tracks.find(
        (t) => position >= t.labelStart && position <= t.labelEnd,
    );
    return Math.max(position, track?.nameStart ?? position);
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
        view.tracks.some(
            (t) =>
                position >= t.labelStart &&
                position <= t.labelEnd &&
                !(position >= t.nameStart && position <= t.nameEnd),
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
    for (const { track, labelStart, labelEnd } of view.tracks) {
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
    return view.tracks.flatMap(
        ({ track, nameStart, nameEnd }): TS.Diagnostic[] => {
            if (!isGlobal(track.name)) {
                return [];
            }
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
        },
    );
}

/** One diagnostic per bus track whose label solos it, on the label's prefix. */
export function busSoloDiagnostics(
    ts: typeof TS,
    kinds: ReadonlyMap<string, TrackKind>,
    sourceFile: TS.SourceFile,
    view: TrackLabelView,
): TS.Diagnostic[] {
    const types = kinds;
    return view.tracks.flatMap(({ track, labelStart }): TS.Diagnostic[] =>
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
        view.source,
        ts.ScriptTarget.Latest,
    );
    return [
        ...globalNameDiagnostics(ts, isGlobal, file, view),
        ...busSoloDiagnostics(ts, kinds, file, view),
        ...groupSuffixDiagnostics(ts, kinds, file, view),
    ];
}
