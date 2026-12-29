import {
    buildScopes,
    canBePicture,
    diffEdit,
    diffEdits,
    isTrackStatement,
    type PatchSlotNode,
    type SourceEdit,
    type SourceSpan,
    trackCallOf,
    trackKindOf,
    walkAst,
} from '@shoreline/lang';
import { VIDEO_LEVELS } from '../../../shared/video/videoMix';
import { NOBODY, type State, textOf } from './changes';
import { playedOf, readPatch } from './patches';

/**
 * What code that a control adds sets: `gain:`, `.track(`, `$setMainGain(` or
 * `$v.setMainOpacity(`, which the whole patch has one of.
 */
const SETTING = String.raw`(?:\$v(?=\.set[A-Z]))?\.?[\w$]+\s*[:(]`;
const SET = new RegExp(String.raw`^[\s,]*(${SETTING})`);
/** All that some code sets. */
const SETTINGS = new RegExp(SETTING, 'g');
/** The same with the value of each, less the calls with options. */
export const VALUES = new RegExp(String.raw`${SETTING}\s*[^\s,(){}]+`, 'g');

/** What code that a control adds sets, if anything. */
const settingOf = (added: string) => SET.exec(added)?.[1].replace(/\s/g, '');

/**
 * Whether some code sets `set`, one of `SETTINGS`. A call before others can be
 * told with the dot after it and not the one before.
 */
const isSetIn = (code: string, set: string): boolean => {
    const nameIn = (each: string) => each.replaceAll(/^\.|\s/g, '');
    return (code.match(SETTINGS) ?? []).some(
        (each) => nameIn(each) === nameIn(set),
    );
};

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
    const set = settingOf(added);
    const isOfTrack = set !== undefined && !set.startsWith('$');
    return (
        setterOf(state, at, added) ??
        (isOfTrack ? refuserOf(state, at, added) : NOBODY)
    );
}

/** Who holds an edit that sets the same as `added`, if anyone does. */
export function setterOf(
    { changes, playing }: State,
    at: number,
    added: string,
): string | undefined {
    const set = settingOf(added);
    if (!set) {
        return undefined;
    }
    const { end, start } = scopeOf(playing, at, set);
    return changes.findLast(
        (change) =>
            change.owner !== NOBODY &&
            start <= change.from &&
            change.to <= end &&
            isSetIn(change.text, set),
    )?.owner;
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
export function scopeOf(source: string, at: number, set: string): SourceSpan {
    const { parsed, slots } = readPatch(source).tree;
    const statement = slots.find(
        ({ span }) => span.start <= at && at <= span.end,
    );
    let scope = { end: source.length, start: 0 };
    if (statement && !set.startsWith('$')) {
        scope = statement.span;
    }
    if (set.endsWith(':')) {
        walkAst(parsed.program, ({ end, start, type }) => {
            if (type === 'ObjectExpression' && start < at && at < end) {
                scope = { end, start };
            }
        });
    }
    return scope;
}
