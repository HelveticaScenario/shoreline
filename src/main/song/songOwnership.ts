import { slotTextsOf, withSlotFrom } from './composeCue';

/** A buffer run as the song lets it play. */
export interface Overlaid {
    source: string;
    /** The attached slots the run changes, which detach once it lands. */
    detaching: string[];
}

/**
 * The slots a song owns, by name, and which of them a run took back. An
 * attached slot plays what the song plays; a detached one plays only what
 * users run, until it is re-attached.
 */
export class SongOwnership {
    private readonly slots = new Map<string, { detached: boolean }>();

    /** `reference` is the text of a slot a run leaves to the song. */
    constructor(private readonly reference: (name: string) => string | null) {}

    own(names: Iterable<string>): void {
        for (const name of names) {
            if (!this.slots.has(name)) {
                this.slots.set(name, { detached: false });
            }
        }
    }

    get owned(): string[] {
        return [...this.slots.keys()];
    }

    get detached(): string[] {
        return this.owned.filter((name) => this.slots.get(name)!.detached);
    }

    attached(): Set<string> {
        return new Set(
            this.owned.filter((name) => !this.slots.get(name)!.detached),
        );
    }

    /**
     * Buffer run `buffer` with each attached slot whose text is its
     * reference taking the song's text from `latest`, what the song last
     * submitted; an attached slot whose text differs plays the run's and
     * detaches.
     */
    overlay(buffer: string, latest: string): Overlaid {
        const texts = slotTextsOf(buffer);
        const detaching: string[] = [];
        let source = buffer;
        for (const name of this.attached()) {
            if ((texts.get(name) ?? null) !== this.reference(name)) {
                detaching.push(name);
                continue;
            }
            try {
                source = withSlotFrom(source, latest, name);
            } catch {
                // A buffer slot that doesn't parse leaves the song's slot
                // nowhere to go; the run plays the buffer's.
            }
        }
        return { detaching, source };
    }

    detach(names: Iterable<string>): void {
        for (const name of names) {
            const slot = this.slots.get(name);
            if (slot) {
                slot.detached = true;
            }
        }
    }

    /** Whether slot `name` was detached and is attached again. */
    reattach(name: string): boolean {
        const slot = this.slots.get(name);
        if (!slot?.detached) {
            return false;
        }
        slot.detached = false;
        return true;
    }
}

/** A cue the script can reach: a whole node's text, or the slots a map sets from each node's. */
export type ReachableCue =
    | { kind: 'whole'; text: string }
    | { kind: 'map'; slots: [slot: string, text: string][] };

/**
 * The slots a song without `scope(...)` owns: those whose text differs
 * between `base`, the buffer as it plays at the start, and the cues it can
 * reach.
 */
export function inferredScope(
    base: string,
    cues: readonly ReachableCue[],
): string[] {
    const baseTexts = slotTextsOf(base);
    const owned = new Set<string>();
    const differs = (name: string, texts: Map<string, string>) =>
        (texts.get(name) ?? null) !== (baseTexts.get(name) ?? null);
    for (const cue of cues) {
        if (cue.kind === 'whole') {
            const texts = slotTextsOf(cue.text);
            for (const name of new Set([
                ...baseTexts.keys(),
                ...texts.keys(),
            ])) {
                if (differs(name, texts)) {
                    owned.add(name);
                }
            }
            continue;
        }
        for (const [slot, text] of cue.slots) {
            if (differs(slot, slotTextsOf(text))) {
                owned.add(slot);
            }
        }
    }
    return [...owned];
}
