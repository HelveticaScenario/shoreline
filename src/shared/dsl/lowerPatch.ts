/**
 * Shoreline lowered to TypeScript: the one text a patch both runs and is
 * checked as, with every run of it copied from the patch or written for it.
 *
 *     bass$2: $saw(n := $`c2 e2`).amp($perc(n))
 *
 * lowers to
 *
 *     const n = $`c2 e2`;
 *     bass$2: __track(0, $saw(n).amp($perc(n)))
 *     ;function __tracks(bass: TrackTap) { return {
 *     bass: ($saw(n).amp($perc(n)))
 *     }; }
 *     ;declare const bass: __TrackBinding<ReturnType<typeof __tracks>['bass']>;
 *
 * followed by the declarations of `__track` and `__TrackBinding`.
 *
 * Inline bindings are hoisted first (inlineBindings.ts). Each track label
 * stays a label and hands its expression to `__track` with the track's index,
 * which registers the track when the run reaches it. After the body come
 * declarations only the checker reads: one per track's name, typed by what it
 * is bound to (trackLabelBindings.ts), a reference to each group a suffix
 * names, and the functions the lowering calls. The run takes the body alone;
 * the language server, main's refactors and the label checks read the whole
 * text.
 */
import type * as TS from 'typescript';
import {
    desugarInlineBindings,
    type InlineBinding,
    PatchOffsets,
    type Segment,
} from './inlineBindings';
import { analyzeTrackLabels, type TrackLabel } from './trackLabels';

/** The function a track label hands its expression to. */
export const TRACK_CALL = '__track';

/** The declared function whose result holds every track's value. */
export const TRACKS = '__tracks';

/** The type a track's declaration gives its name, from the track's value. */
export const TRACK_BINDING = '__TrackBinding';

/**
 * The checker's declarations of what the lowering names. The run defines
 * `__track` itself (trackLabelRuntime.ts). `__TrackBinding` is a track's name
 * as the track's final signal, which `sends` also takes when the track is a
 * bus, and label suffixes name when it is a group.
 */
const TRACK_DECLARATIONS =
    `\n;declare function ${TRACK_CALL}(index: number, value: unknown): void;` +
    `\n;type ${TRACK_BINDING}<T> = 0 extends 1 & T ? TrackTap : [T] extends [BusRooted | Track<BusRooted>] ? BusTap : [T] extends [GroupRooted | Track<GroupRooted>] ? GroupTap : TrackTap;`;

/** A track a label declares, as the patch writes it and as it is lowered. */
export interface LoweredTrack {
    track: TrackLabel;
    /** The label's span in the patch. */
    labelStart: number;
    labelEnd: number;
    /** The label's name in the patch, without prefix or suffix. */
    nameStart: number;
    nameEnd: number;
    /** Where the label and the expression it hands on start in the body. */
    bodyLabelStart: number;
    bodyValueStart: number;
}

/** Why the patch cannot be lowered as written, on its span in the patch. */
export interface LoweringError {
    start: number;
    end: number;
    message: string;
    /** Which construct the error is about. */
    kind: 'binding' | 'track';
}

export interface LoweredPatch {
    /** The body, then the checker's declarations. */
    text: string;
    /** Where the declarations start; the run reads the text before it. */
    bodyLength: number;
    /** Every run of `text`, in order. */
    segments: Segment[];
    bindings: InlineBinding[];
    tracks: LoweredTrack[];
    /** In the order they stand in the patch. */
    errors: LoweringError[];
}

/** Builds text from runs of a desugared patch and text written for it. */
class Writer {
    text = '';
    readonly segments: Segment[] = [];

    constructor(
        private readonly from: string,
        private readonly offsets: PatchOffsets,
    ) {}

    write(written: string): void {
        if (written.length > 0) {
            this.segments.push({
                length: written.length,
                source: null,
                start: this.text.length,
            });
            this.text += written;
        }
    }

    /** `[start, end)` of the desugared text, its runs kept. */
    copy(start: number, end: number): void {
        let at = start;
        for (const run of this.offsets.copiedIn(start, end)) {
            this.write(this.from.slice(at, run.start));
            const last = this.segments.at(-1);
            if (
                last &&
                last.source !== null &&
                last.source + last.length === run.source &&
                last.start + last.length === this.text.length
            ) {
                last.length += run.length;
            } else {
                this.segments.push({
                    length: run.length,
                    source: run.source,
                    start: this.text.length,
                });
            }
            this.text += this.from.slice(run.start, run.start + run.length);
            at = run.start + run.length;
        }
        this.write(this.from.slice(at, end));
    }
}

/** `source` lowered to the TypeScript it runs and is checked as. */
export function lowerPatch(ts: typeof TS, source: string): LoweredPatch {
    const desugared = desugarInlineBindings(ts, source);
    const from = desugared.text;
    const offsets = new PatchOffsets(desugared.segments);
    const file = ts.createSourceFile(
        'patch.ts',
        from,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    const analysis = analyzeTrackLabels(ts, file);
    const toPatch = (start: number, end: number) =>
        offsets.spanToPatch(start, end);

    const errors: LoweringError[] = [
        ...desugared.errors.map(({ start, end, message }): LoweringError => ({
            end,
            kind: 'binding',
            message,
            start,
        })),
        ...analysis.errors.flatMap(({ start, end, message }) => {
            const span = toPatch(start, end);
            return span ? [{ ...span, kind: 'track' as const, message }] : [];
        }),
    ].sort((a, b) => a.start - b.start);

    const writer = new Writer(from, offsets);
    const tracks: LoweredTrack[] = [];
    let at = 0;
    for (const statement of analysis.tracks) {
        const { track, labelStart, labelEnd, expression } = statement;
        const label = toPatch(labelStart, labelEnd);
        if (!label) {
            continue;
        }
        const valueStart = expression.getStart(file);
        writer.copy(at, labelStart);
        const bodyLabelStart = writer.text.length;
        writer.copy(labelStart, valueStart);
        writer.write(`${TRACK_CALL}(${tracks.length}, `);
        const bodyValueStart = writer.text.length;
        writer.copy(valueStart, expression.end);
        writer.write(')');
        at = expression.end;
        const nameStart = label.start + track.prefixLength;
        tracks.push({
            bodyLabelStart,
            bodyValueStart,
            labelEnd: label.end,
            labelStart: label.start,
            nameEnd: nameStart + track.name.length,
            nameStart,
            track,
        });
    }
    writer.copy(at, from.length);
    const bodyLength = writer.text.length;

    if (tracks.length > 0) {
        const parameters = tracks
            .map(({ track }) => `${track.name}: TrackTap`)
            .join(', ');
        const values = analysis.tracks
            .map(
                ({ track, expression }) =>
                    `${track.name}: (${from.slice(expression.getStart(file), expression.end)})`,
            )
            .join(',\n');
        writer.write(
            `\n;function ${TRACKS}(${parameters}) { return {\n${values}\n}; }`,
        );
        const byName = new Map(analysis.tracks.map((t) => [t.track.name, t]));
        for (const { track, labelStart } of analysis.tracks) {
            const nameStart = labelStart + track.prefixLength;
            // Ambient, so the body reads the name above its declaration, as
            // the run does, and constant, so the body cannot assign it.
            writer.write('\n;declare const ');
            writer.copy(nameStart, nameStart + track.name.length);
            writer.write(
                `: ${TRACK_BINDING}<ReturnType<typeof ${TRACKS}>['${track.name}']>;`,
            );
        }
        for (const { track, labelStart } of analysis.tracks) {
            if (track.group !== null && byName.has(track.group)) {
                const groupStart = labelStart + track.groupStart;
                writer.write('\n;');
                writer.copy(groupStart, groupStart + track.group.length);
                writer.write(';');
            }
        }
        // A track nothing reads is still a track.
        writer.write(
            `\n;void [${tracks.map(({ track }) => track.name).join(', ')}];`,
        );
        writer.write(TRACK_DECLARATIONS);
    }

    return {
        bindings: desugared.bindings,
        bodyLength,
        errors,
        segments: writer.segments,
        text: writer.text,
        tracks,
    };
}
