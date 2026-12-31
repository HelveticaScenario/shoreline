/**
 * Where the controls that a buffer's model previews have their literals, so a
 * drag reads the patch on its first step and only replaces text after it.
 */
import {
    applyEdit,
    growth,
    isSameSpan,
    overlaps,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import type { SliderScale } from '../../shared/controlCommitValidation';
import { literalTexts, type LiteralPlaces } from '../../shared/controlLiterals';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { controlIdentity } from '../app/controlMoves';

/** What reading the patch told of a control. */
export interface ControlLiterals {
    places: LiteralPlaces;
    /** The scale of a slider. */
    scale?: SliderScale;
}

/** Where `place` is once `edit` is made: null when the edit is in part of it. */
function placeAfter(place: SourceSpan, edit: SourceEdit): SourceSpan | null {
    if (isSameSpan(place, edit)) {
        return { end: place.start + edit.text.length, start: place.start };
    }
    if (overlaps(place, edit)) {
        return null;
    }
    const shift = edit.end <= place.start ? growth(edit) : 0;
    return { end: place.end + shift, start: place.start + shift };
}

/** `literals` once `edit` is made, or null when it changes more than their text. */
function literalsAfter(
    literals: ControlLiterals,
    edit: SourceEdit,
): ControlLiterals | null {
    const places = new Map<string, SourceSpan | null>();
    for (const [key, place] of literals.places) {
        const moved = place && placeAfter(place, edit);
        if (place && !moved) {
            return null;
        }
        places.set(key, moved);
    }
    return { ...literals, places };
}

const keyOf = (intent: SemanticControlIntent) =>
    JSON.stringify(controlIdentity(intent));

/** The literals in one text of a buffer, by the control that writes them. */
export class ShownLiterals {
    private readonly controls = new Map<string, ControlLiterals>();

    /** `text` is what the model shows; in any other text the places are wrong. */
    constructor(readonly text: string) {}

    /**
     * The edits that show `intent`, each in the text the ones before it leave,
     * or null when the patch has to be read to know them.
     */
    editsOf(intent: SemanticControlIntent): SourceEdit[] | null {
        const known = this.controls.get(keyOf(intent));
        const texts = known && literalTexts(intent, known.scale);
        if (!known || !texts) {
            return null;
        }
        const edits: SourceEdit[] = [];
        for (const [key, textOf] of texts) {
            const place = known.places.get(key);
            if (place === undefined) {
                return null;
            }
            if (place) {
                const current = this.text.slice(place.start, place.end);
                const text = textOf(current[0]);
                if (text !== current) {
                    edits.push({ ...place, text });
                }
            }
        }
        // From the end back, so none moves the text of the next.
        return edits.sort((a, b) => b.start - a.start);
    }

    /** Whether the text is known to have every literal that `intent` writes. */
    holds(intent: SemanticControlIntent): boolean {
        const known = this.controls.get(keyOf(intent));
        const texts = known && literalTexts(intent, known.scale);
        return (
            !!texts && [...texts.keys()].every((key) => known.places.get(key))
        );
    }

    /** The literals once `edits` are made, each in the text the last one left. */
    after(edits: readonly SourceEdit[]): ShownLiterals {
        const next = new ShownLiterals(edits.reduce(applyEdit, this.text));
        for (const [key, literals] of this.controls) {
            const moved = edits.reduce<ControlLiterals | null>(
                (now, edit) => now && literalsAfter(now, edit),
                literals,
            );
            if (moved) {
                next.controls.set(key, moved);
            }
        }
        return next;
    }

    /** Remember what reading `text` told of the control that `intent` moves. */
    learn(intent: SemanticControlIntent, literals: ControlLiterals): void {
        const key = keyOf(intent);
        const known = this.controls.get(key)?.places ?? [];
        this.controls.set(key, {
            ...literals,
            places: new Map([...known, ...literals.places]),
        });
    }
}
