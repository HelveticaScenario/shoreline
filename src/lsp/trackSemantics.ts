import { SymbolFlags, TypeFlags, type Type } from 'typescript-7/async';
import {
    diagnostic,
    trackValueName,
    type ShorelineDiagnostic,
    type SourceSpan,
    type TrackKind,
    type TrackStatement,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { isLibraryName } from './tscQuery';

export interface TrackChecks {
    diagnostics: ShorelineDiagnostic[];
    kinds: ReadonlyMap<string, TrackKind>;
}

/** The types the checker gives the names of tracks that are not plain ones. */
const TAP_KINDS: ReadonlyMap<string, TrackKind> = new Map([
    ['BusTap', 'bus'],
    ['GroupTap', 'group'],
]);

interface TrackFacts {
    kind: TrackKind;
    isGlobalName: boolean;
}

/** What the checker knows of `tracks`, in the same order. */
async function readTracks(
    context: CheckerContext,
    tracks: readonly TrackStatement[],
    libPath: string,
): Promise<TrackFacts[]> {
    const { checker, sourceFile } = context;
    const typeOf = async (name: string): Promise<Type | undefined> => {
        const symbol = await checker.resolveName(name, SymbolFlags.Value, {
            document: sourceFile.fileName,
            position: sourceFile.end,
        });
        return symbol && checker.getTypeOfSymbol(symbol);
    };
    const kindOf = async (name: string, index: number): Promise<TrackKind> => {
        const [value, tap] = await Promise.all([
            typeOf(trackValueName(index)),
            typeOf(name).then((type) => type?.getSymbol()),
        ]);
        return !value || value.flags & TypeFlags.AnyOrUnknown
            ? 'unknown'
            : (TAP_KINDS.get(tap?.name ?? '') ?? 'track');
    };
    return Promise.all(
        tracks.map(async ({ name }, index) => {
            const [kind, isGlobalName] = await Promise.all([
                kindOf(name.value, index),
                isLibraryName(context, name.value, libPath),
            ]);
            return { isGlobalName, kind };
        }),
    );
}

/** The errors in labels that depend on the types of the patch. */
export async function checkTracks(
    context: CheckerContext,
    doc: OpenDocumentState,
    libPath: string,
): Promise<TrackChecks> {
    const tracks = doc.validation.validTracks;
    const facts = await readTracks(context, tracks, libPath);
    const kinds = new Map(
        tracks.map(({ name }, i) => [name.value, facts[i].kind]),
    );
    const diagnostics: ShorelineDiagnostic[] = [];
    const report = (
        code: Parameters<typeof diagnostic>[0],
        at: SourceSpan,
        message: string,
    ): void => {
        diagnostics.push(diagnostic(code, at, message));
    };

    tracks.forEach(({ label: { parsed }, name: label, prefix, suffix }, i) => {
        const { value: name } = label;
        const { isGlobalName, kind } = facts[i];
        if (isGlobalName) {
            report(
                'TAKEN_NAME',
                label,
                `${name} is already taken, so this track label cannot bind it`,
            );
        }
        if (parsed.state.solo && kind === 'bus') {
            report(
                'SOLOED_BUS',
                prefix,
                `${name} is a bus, and a bus cannot be soloed`,
            );
        }
        if (!suffix || parsed.group === null) {
            return;
        }
        const target = kinds.get(parsed.group);
        if (kind === 'bus') {
            report(
                'GROUPED_BUS',
                suffix,
                `${name} is a bus, and a bus cannot play into a group`,
            );
        } else if (target === 'bus' || target === 'track') {
            report(
                'NOT_A_GROUP',
                suffix,
                `${parsed.group} is not a group. A group is a track whose signal is $group() or methods chained on it`,
            );
        }
    });
    return { diagnostics, kinds };
}
