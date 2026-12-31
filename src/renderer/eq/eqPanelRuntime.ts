/**
 * Per-panel runtime state and the context the panel operations run in.
 */
import type { EqField, FieldLiteral } from '@shoreline/lang';
import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import {
    blankPanel,
    type PanelContext,
    type WritablePanel,
} from '../inlinePanel/codeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';
import { quantizeGain, quantizeHz, quantizeQ } from './eqMath';
import {
    type EqSectionChange,
    type EqSectionView,
    type LiveSectionValues,
    type RawEqParams,
    decodeSection,
    isPerLane,
    sectionIsModulated,
    sectionLists,
    withLive,
} from './eqPanelModel';
import { SpectrumAnalyzer } from './eqSpectrum';

/** Code-side values of a section that differ from the audio. */
export type CodeGhost = EqSectionChange;

/** Live values per list and section; a section may not have reported yet. */
export type LiveValues = (LiveSectionValues | undefined)[][];

export interface PanelCallbacks {
    /** Calls back after each new spectrum frame; returns an unsubscribe. */
    subscribeFrames: (cb: () => void) => () => void;
    onSelect: (index: number | null) => void;
    onLane: (list: number) => void;
    /** A gesture step (`move`) or its end (`commit`, flushes the code). */
    onChange: (
        index: number,
        change: EqSectionChange,
        phase: ChangePhase,
        codeOnly: boolean,
    ) => void;
    onAdd: (freqHz: number, gainDb: number) => void;
    onRemove: (index: number) => void;
    /** Add a lane list copying the edited one (splits the shared form). */
    onAddLane: () => void;
    onRemoveLane: (list: number) => void;
    /** Write the audio's values over a section's code-only edits (`fields`,
     *  or all when null). */
    onRevert: (index: number, fields: (keyof EqSectionChange)[] | null) => void;
}

export interface PanelRuntime extends WritablePanel {
    def: EqPanelDef;
    params: RawEqParams;
    /** Any section param is signal-driven (the panel then polls live values). */
    modulated: boolean;
    /** The lane list being edited (always 0 in the shared form). */
    lane: number;
    /** Keyed by `sectionKey(list, index)`. */
    ghosts: Map<string, CodeGhost>;
    selected: number | null;
    spectrum: SpectrumAnalyzer;
    /** Scope buffer key per lane list. */
    spectrumKeys: string[];
    /** The engine's running values per list and section, when polled. */
    live: LiveValues | null;
    frameListeners: Set<() => void>;
    /** Keyed like ghosts. */
    pendingCode: Map<string, Partial<Record<EqField, FieldLiteral>>>;
    callbacks: PanelCallbacks;
}

export type EqPanelContext = PanelContext<PanelRuntime>;

/** A panel that holds no patch run's params yet. */
export function emptyEqPanel(
    def: EqPanelDef,
    callbacks: PanelCallbacks,
): PanelRuntime {
    return {
        ...blankPanel(),
        callbacks,
        def,
        frameListeners: new Set(),
        ghosts: new Map(),
        lane: 0,
        live: null,
        modulated: false,
        params: { input: 0, sections: [] },
        pendingCode: new Map(),
        selected: null,
        spectrum: new SpectrumAnalyzer(),
        spectrumKeys: [],
    };
}

export function sectionKey(list: number, index: number): string {
    return `${list}:${index}`;
}

export function parseSectionKey(key: string): { list: number; index: number } {
    const [list, index] = key.split(':').map(Number);
    return { index, list };
}

/** Move each ghost to the list and index `move` gives for its own, or drop it. */
export function moveGhosts(
    panel: PanelRuntime,
    move: (list: number, index: number) => [number, number] | null,
): void {
    panel.ghosts = new Map(
        [...panel.ghosts].flatMap(([key, ghost]) => {
            const { index, list } = parseSectionKey(key);
            const to = move(list, index);
            return to ? [[sectionKey(...to), ghost] as const] : [];
        }),
    );
}

export const FIELD_OF: Record<keyof EqSectionChange, EqField> = {
    freqHz: 'freq',
    gainDb: 'gain',
    q: 'q',
    type: 'type',
};

/** A section's live value for `k`, quantized like a written value. */
export function quantizedLive(
    view: EqSectionView,
    k: keyof EqSectionChange,
): EqSectionChange[keyof EqSectionChange] | null {
    switch (k) {
        case 'type':
            return view.type;
        case 'freqHz':
            return view.freqHz === null ? null : quantizeHz(view.freqHz);
        case 'gainDb':
            return view.gainDb === null ? null : quantizeGain(view.gainDb);
        case 'q':
            return view.q === null ? null : quantizeQ(view.q);
    }
}

/**
 * A poll's live values, with each section the poll lacks keeping its last
 * known value. A patch run starts the engine's live slot blank until the
 * next audio callback fills it, and a poll landing in that gap would
 * otherwise blank modulated sections.
 */
export function mergeLive(
    panel: PanelRuntime,
    next: LiveValues | null,
): LiveValues | null {
    if (!next) {
        return panel.live;
    }
    return sectionLists(panel.params).map((list, l) =>
        list.map((_, i) => next[l]?.[i] ?? panel.live?.[l]?.[i]),
    );
}

/** Every list's sections as shown: params plus live driven values. */
export function shownLists(panel: PanelRuntime): EqSectionView[][] {
    return sectionLists(panel.params).map((list, l) =>
        list.map((raw, i) =>
            withLive(decodeSection(raw), panel.live?.[l]?.[i]),
        ),
    );
}

/** What a panel draws of its sections. */
export interface ShownSections {
    /** The edited list's sections, with live values for driven params. */
    sections: EqSectionView[];
    /** For each section the code holds differently, the code's view of it. */
    ghosts: (EqSectionView | null)[];
    /** Every lane's list in the per-lane form, else null. */
    laneLists: EqSectionView[][] | null;
}

export function shownSections(panel: PanelRuntime): ShownSections {
    const lists = shownLists(panel);
    const sections = lists[panel.lane] ?? [];
    const ghosts = sections.map((s, i) => {
        const g = panel.ghosts.get(sectionKey(panel.lane, i));
        return g
            ? {
                  ...s,
                  ...(g.type !== undefined && { type: g.type }),
                  ...(g.freqHz !== undefined && { freqHz: g.freqHz }),
                  ...(g.gainDb !== undefined && { gainDb: g.gainDb }),
                  ...(g.q !== undefined && { q: g.q }),
              }
            : null;
    });
    return {
        ghosts,
        laneLists: isPerLane(panel.params) ? lists : null,
        sections,
    };
}

export function paramsAreModulated(params: RawEqParams): boolean {
    return sectionLists(params).some((l) =>
        l.some((raw) => sectionIsModulated(decodeSection(raw))),
    );
}

/** Whether `a` and `b` have the same lists of the same section counts, so a
 *  section key names the same section in both. */
function sameShape(a: RawEqParams, b: RawEqParams): boolean {
    const listsA = sectionLists(a);
    const listsB = sectionLists(b);
    return (
        isPerLane(a) === isPerLane(b) &&
        listsA.length === listsB.length &&
        listsA.every((list, l) => list.length === listsB[l].length)
    );
}

/**
 * The ghosts that stay when a patch run whose audio has `params` applies to
 * a panel that had `before`. A ghost marks a code value the audio lacks:
 * fields the run's audio now holds drop, and the rest, from code-only edits
 * made while the run compiled, stay. None stay when the section lists change
 * shape, since a ghost's key could then name another section.
 */
export function ghostsAfterCommit(
    ghosts: ReadonlyMap<string, CodeGhost>,
    before: RawEqParams,
    params: RawEqParams,
): Map<string, CodeGhost> {
    const kept = new Map<string, CodeGhost>();
    if (!sameShape(before, params)) {
        return kept;
    }
    const lists = sectionLists(params);
    for (const [key, ghost] of ghosts) {
        const { index, list } = parseSectionKey(key);
        const raw = lists[list]?.[index];
        if (!raw) {
            continue;
        }
        const view = decodeSection(raw);
        const lacking = Object.fromEntries(
            Object.entries(ghost).filter(
                ([k, v]) => v !== quantizedLive(view, k as keyof CodeGhost),
            ),
        ) as CodeGhost;
        if (Object.keys(lacking).length > 0) {
            kept.set(key, lacking);
        }
    }
    return kept;
}
