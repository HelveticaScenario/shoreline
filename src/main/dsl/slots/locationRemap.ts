import {
    buildPatchDocumentTree,
    LineIndex,
    parseShoreline,
    type PatchDocumentTree,
    type PatchLocation,
} from '@shoreline/lang';
import type { DSLExecutionResult } from '../executor';
import { buildOffsetMapper } from './offsetMapper';

export function editorTreeOf(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(parseShoreline(source));
}

interface Placed {
    sourceLocation?: PatchLocation;
}

/**
 * Moves the locations in `execution`, a run of `ran`, onto the text an editor
 * holds. Locations in slots the text lacks, or in changed text that cannot be
 * aligned, are left out until a text that has them comes. Its `stepLocations`
 * name the text they are in and stay as they are.
 */
export function locationRemap(
    execution: DSLExecutionResult,
    ran: PatchDocumentTree,
): (editorSource: string) => void {
    const { patch } = execution;
    const asRun = { ...execution };
    const placed = [
        execution.buttons,
        execution.eqPanels,
        execution.keyframesPanels,
        execution.pianorolls,
        execution.sliders,
        execution.videoPreviews,
        execution.videoStrips,
        patch.scopes as Placed[],
        patch.vuMeters as Placed[],
    ]
        .flat<Placed[][]>()
        .map((item) => ({ item, location: item.sourceLocation }));
    const ranLines = new LineIndex(ran.source);
    let placedIn = ran.source;

    return (editorSource) => {
        if (editorSource === placedIn) {
            return;
        }
        placedIn = editorSource;
        const { mapOffset, mapSpan } = buildOffsetMapper(
            ran,
            editorTreeOf(editorSource),
        );
        const lines = new LineIndex(editorSource);
        const lineOf = (offset: number) => lines.positionAt(offset).line + 1;

        const moved = <T extends PatchLocation>(location: T): T | undefined => {
            const offset = mapOffset(location.offset);
            if (offset === null) {
                return undefined;
            }
            const { character, line } = lines.positionAt(offset);
            return {
                ...location,
                column: character + 1,
                line: line + 1,
                offset,
            };
        };
        for (const { item, location } of placed) {
            if (location) {
                item.sourceLocation = moved(location);
            }
        }
        execution.sourceLocationMap = new Map(
            [...asRun.sourceLocationMap].flatMap(([id, location]) => {
                const now = moved(location);
                return now ? [[id, now]] : [];
            }),
        );

        const movedCalls = <T extends { callAnchor: number }>(calls: T[]) =>
            calls.flatMap((call) => {
                const callAnchor = mapOffset(call.callAnchor);
                return callAnchor === null ? [] : [{ ...call, callAnchor }];
            });
        execution.outputResolutions = movedCalls(asRun.outputResolutions);
        execution.moduleChannels = movedCalls(asRun.moduleChannels);

        /** The line a call ends on: its last token there maps like any span. */
        const endLineOf = (anchor: number, now: number, endLine: number) => {
            const text = ran.source.slice(
                anchor,
                ranLines.offsetAt(endLine - 1, Infinity),
            );
            const call = mapSpan(anchor, anchor + text.trimEnd().length);
            return call
                ? lineOf(call.end)
                : endLine + lineOf(now) - ranLines.positionAt(anchor).line - 1;
        };
        execution.callEndLines = Object.fromEntries(
            Object.entries(asRun.callEndLines).flatMap(([key, endLine]) => {
                const anchor = Number(key);
                const now = mapOffset(anchor);
                return now === null
                    ? []
                    : [[now, endLineOf(anchor, now, endLine)]];
            }),
        );
    };
}
