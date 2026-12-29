import {
    buildScopes,
    canBePicture,
    diffEdit,
    diffEdits,
    isTrackStatement,
    type PatchSlotNode,
    type SourceEdit,
    trackCallOf,
    trackKindOf,
    walkAst,
} from '@shoreline/lang';
import { VIDEO_LEVELS } from '../../../shared/video/videoMix';
import { type Change, NOBODY, type State, textOf } from './changes';
import { playedOf, readPatch } from './patches';

/**
 * What code that a control adds sets: `gain:`, `.track(`, `$setMainGain(` or
 * `$v.setMainOpacity(`, which the whole patch has one of.
 */
const SETTING = String.raw`(?:\$v(?=\.set[A-Z]))?\.?[\w$]+\s*[:(]`;
const SET = new RegExp(String.raw`^[\s,]*(${SETTING})`);
const SETTINGS = new RegExp(SETTING, 'g');

/** Code whose first option is one of a picture's. */
const PICTURE_OPTION = new RegExp(
    String.raw`^[^:]*?\b(?:${['blend', ...VIDEO_LEVELS].join('|')})\s*:`,
);

/** The edits that a control made to what plays: one where it added code. */
export function movesIn(before: string, after: string): SourceEdit[] {
    const all = diffEdit(before, after);
    return all && all.start === all.end && SET.test(all.text)
        ? [all]
        : diffEdits(before, after);
}

/**
 * Who holds an edit that `added`, which a control adds to what plays at `at`, has
 * no place beside: it sets the same, or makes the track a picture or a sound,
 * which takes other options. Their update leaves `added` out.
 */
export function holderOf(state: State, at: number, added: string): string {
    const { changes, playing } = state;
    const set = SET.exec(added)?.[1].replace(/\s/g, '');
    if (!set) {
        return NOBODY;
    }
    const isSetIn = ({ text }: Change) =>
        (text.match(SETTINGS) ?? []).some(
            (each) => each.replace(/\s/g, '') === set,
        );
    const { end, start } = scopeOf(playing, at, set);
    return (
        changes.findLast(
            (change) =>
                change.owner !== NOBODY &&
                start <= change.from &&
                change.to <= end &&
                isSetIn(change),
        )?.owner ?? (set.startsWith('$') ? NOBODY : refuserOf(state, at, added))
    );
}

/**
 * Who holds an edit that makes the track playing at `at` one that `added` is
 * never written on: a picture for an option of a sound's, or the reverse.
 */
function refuserOf(state: State, at: number, added: string): string {
    const { changes, playing } = state;
    const { slots } = readPatch(playing).tree;
    const played = slots.find(
        ({ span: { end, start } }) => start <= at && at <= end,
    );
    const track = played && trackAt(playing, played);
    const call = track && trackCallOf(track.body)?.node;
    const isInCall = call?.type === 'CallExpression' && call.callee.end <= at;
    if (!track || !(isInCall || added.startsWith('.track('))) {
        return NOBODY;
    }
    // A send of a sound has the name of a bus, which can be any.
    const isPictures =
        PICTURE_OPTION.test(added) && canBePicture(track.body, track.scopes);
    const isRefusedBy = (owner: string) => {
        const theirs: State = {
            ...state,
            changes: changes.filter((change) => change.owner === owner),
        };
        const slot = playedOf(theirs)
            .entries()
            .find(([, was]) => was === played)?.[0];
        const now = slot && trackAt(textOf(theirs), slot);
        return (
            !!now &&
            (isPictures
                ? !canBePicture(now.body, now.scopes)
                : trackKindOf(now.body, now.scopes) === 'video')
        );
    };
    return (
        [...new Set(changes.map(({ owner }) => owner))].find(
            (owner) => owner !== NOBODY && isRefusedBy(owner),
        ) ?? NOBODY
    );
}

/** The value of the track that the statement `slot` of `source` is, or null. */
function trackAt(source: string, { span }: PatchSlotNode) {
    const { program } = readPatch(source).tree.parsed;
    const track = program.body.find(({ start }) => start === span.start);
    return track && isTrackStatement(track)
        ? { body: track.body, scopes: buildScopes(program) }
        : null;
}

/** Where `set` counts once: in its object, its statement or the whole patch. */
function scopeOf(playing: string, at: number, set: string) {
    const { parsed, slots } = readPatch(playing).tree;
    let scope = { end: playing.length, start: 0 };
    if (set.endsWith(':')) {
        walkAst(parsed.program, ({ end, start, type }) => {
            if (type === 'ObjectExpression' && start < at && at < end) {
                scope = { end, start };
            }
        });
    } else if (set.startsWith('.')) {
        scope =
            slots.find(({ span }) => span.start <= at && at <= span.end)
                ?.span ?? scope;
    }
    return scope;
}
