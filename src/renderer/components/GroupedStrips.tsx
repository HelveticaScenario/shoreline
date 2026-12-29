import type { ReactNode } from 'react';
import { type MixerStore, useMixerSnapshot } from '../mixer/mixerStore';

/** A track's strip, which can stand in a group or be a group's own. */
interface GroupableStrip {
    key: string;
    /** The key of the group it plays into. */
    group?: string | null;
    isGroup?: boolean;
}

/** For a group's strip: whether its members are hidden, and the toggle. */
export interface StripFold {
    folded: boolean;
    onToggle: () => void;
}

/** What the place of a strip among the others decides of how it shows. */
export interface StripPlace {
    /** Its number in the order shown, hidden members included. */
    index: number;
    /** True when the track, or a group around it, is not heard or shown. */
    suppressed: boolean;
    /** Set on a group's strip alone. */
    fold?: StripFold;
}

interface GroupedStripsProps<S> {
    store: MixerStore;
    strips: readonly S[];
    /** Draws one strip, keyed by its track. */
    renderStrip: (strip: S, place: StripPlace) => ReactNode;
}

/** The strips of a mixer's tracks in order, each group's members beside it. */
export function GroupedStrips<S extends GroupableStrip>({
    store,
    strips,
    renderStrip,
}: GroupedStripsProps<S>) {
    const { folded, gates } = useMixerSnapshot(store);
    const byKey = new Map(strips.map((strip) => [strip.key, strip]));
    // A track naming a group that is not there stands on its own.
    const parentOf = ({ group }: S): S | null => {
        const parent = group == null ? undefined : byKey.get(group);
        return parent?.isGroup ? parent : null;
    };
    const membersOf = (group: S | null) =>
        strips.filter((strip) => parentOf(strip) === group);
    const isOpen = (strip: S): boolean => {
        const parent = parentOf(strip);
        return (
            gates.get(strip.key) !== false &&
            (parent === null || isOpen(parent))
        );
    };
    const indexOf = new Map<string, number>();
    const number = (group: S | null) => {
        for (const strip of membersOf(group)) {
            indexOf.set(strip.key, indexOf.size + 1);
            number(strip);
        }
    };
    number(null);

    const render = (strip: S): ReactNode => {
        const { key, isGroup } = strip;
        const place = {
            index: indexOf.get(key)!,
            suppressed: !isOpen(strip),
        };
        if (!isGroup) {
            return renderStrip(strip, place);
        }
        const fold = {
            folded: folded.has(key),
            onToggle: () => store.toggleFold(key),
        };
        return (
            <div key={key} className="vu-group" data-vu-group={key}>
                {renderStrip(strip, { ...place, fold })}
                {!fold.folded && membersOf(strip).map(render)}
            </div>
        );
    };
    return membersOf(null).map(render);
}

/** The button on a group's strip that hides its members, or shows them. */
export function GroupFoldButton({ folded, onToggle }: StripFold) {
    return (
        <button
            className="vu-group-fold"
            aria-expanded={!folded}
            title={folded ? 'Show tracks' : 'Hide tracks'}
            onClick={onToggle}
        >
            {folded ? '▸' : '▾'}
        </button>
    );
}
