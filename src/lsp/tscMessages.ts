import type { Diagnostic } from 'vscode-languageserver-protocol';
import {
    declaredTypes,
    dotMember,
    GENERATED_NAMES,
    GENERATED_WORDS,
    isIdentifier,
    MISSING_MEMBERS,
    missingOnUntoldMessage,
    nameAt,
    noFileSoundMessage,
    NOT_A_PICTURE_MESSAGE,
    PICTURE_AS_SOUND_MESSAGE,
    sendsPlaceAt,
    SendsReader,
    SL_LISTED_TYPE,
    SL_PICTURE_TYPE,
    SL_UNMIXED_TYPE,
    trackOfValueName,
    trackOptionMessage,
    unwrittenKindMessage,
    type SourceSpan,
    type TrackKind,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import {
    levelPartMistake,
    optionMistake,
    PICTURE_TYPE,
    TEXT_SUGGESTION,
    unquotedKey,
    type Mismatch,
} from './pictureOptionMessages';
import { videoCallMistake } from './videoCallMessages';

const CANNOT_ASSIGN_TO_CONSTANT = 2588;

/** "Not assignable" and "missing properties", of values and arguments. */
const MISMATCH_CODES: ReadonlySet<unknown> = new Set([
    2322, 2345, 2739, 2740, 2741, 2769, 2820,
]);

/** An object literal with a property that the type it is given to lacks. */
const UNKNOWN_PROPERTY_CODES: ReadonlySet<unknown> = new Set([2353, 2561]);

/** Nothing in an object is a property of the type it is given to. */
const NOTHING_IN_COMMON = 2559;

const ABOUT_BUSES = 'A bus is a track whose value is $bus().';
const SENDS_MESSAGE = `\`sends\` takes a bus track's name, a [name, level] pair, or an array of them. ${ABOUT_BUSES}`;
const SEND_LEVEL_MESSAGE = `${SENDS_MESSAGE} To set a send's level from a track, wrap the track's name, as in [bus, $c(name)].`;
const BUS_AUDIO_MESSAGE =
    "A bus's audio is processed only on its own track, in the function given to its $bus.";
const BUS_AS_SIGNAL_MESSAGE = `A bus track's name is not a signal. ${BUS_AUDIO_MESSAGE}`;
/** Where the type arguments that start at `open` end. */
function endOfTypeArguments(text: string, open: number): number {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === '<') {
            depth++;
        } else if (text[i] === '>' && text[i - 1] !== '=') {
            depth--;
            if (depth === 0) {
                return i + 1;
            }
        }
    }
    return text.length;
}

/** `message` without the names that only lowered code has. */
export function withoutGeneratedNames(
    message: string,
    doc: OpenDocumentState,
): string {
    const wordFor = (name: string): string | undefined => {
        const track = trackOfValueName(name);
        return track === null
            ? (GENERATED_WORDS.get(name) ??
                  doc.lowered.expectedTypeNames.get(name))
            : doc.validation.validTracks[track]?.name.value;
    };
    let out = '';
    let cursor = 0;
    for (const { 0: name, index } of message.matchAll(GENERATED_NAMES)) {
        const word = wordFor(name);
        if (index < cursor || word === undefined) {
            continue;
        }
        out += message.slice(cursor, index) + word;
        cursor = index + name.length;
        if (message[cursor] === '<') {
            cursor = endOfTypeArguments(message, cursor);
        }
    }
    return out + message.slice(cursor);
}

const MISMATCH_LINES = [
    /^(?:Argument of type|Type) '(.*)' is not assignable to (?:parameter of )?type '(.*)'/,
    /^Type '(.*)' is missing the following properties from type '(.*)': /,
    /^Property '.*' is missing in type '(.*)' but required in type '(.*)'/,
];

/** The mismatches in `message`, the whole before its parts. */
function readMismatches(message: string): Mismatch[] {
    return message
        .replace(TEXT_SUGGESTION, '')
        .split('\n')
        .flatMap((line) =>
            MISMATCH_LINES.flatMap((pattern) => {
                const found = pattern.exec(line.trim());
                return found ? [{ source: found[1], target: found[2] }] : [];
            }),
        );
}

const PAIR_TYPE = '[bus: BusTap, level: SendLevel]';
const SEND_TYPES = new Set(['Send', 'Send[]', 'SendLevel', PAIR_TYPE]);

function isSendType(type: string): boolean {
    const members = type.split(' | ');
    return (
        members.some((member) => SEND_TYPES.has(member)) &&
        members.every((m) => SEND_TYPES.has(m) || m === 'BusTap')
    );
}

const SIGNAL_TYPE =
    /^(?:(?:Scope|Ranged)?Signal|SignalGroup|(?:Base|Ranged|Deferred)?Collection(?:WithRange)?(?:<.*>)?|VideoLevel|(?:Poly|LaneSum|OrArray)<.*Signal>)(?:\[\])*$/;

function isBusAsSignal({ source, target }: Mismatch): boolean {
    return (
        source === 'BusTap' &&
        target.split(' | ').some((member) => SIGNAL_TYPE.test(member))
    );
}

/** The kind that a type which can be a bus, a group or a picture has. */
function kindIn(type: string): 'bus' | 'group' | 'video' {
    if (/\bBus\b/.test(type)) {
        return 'bus';
    }
    return PICTURE_TYPE.test(type) ? 'video' : 'group';
}

/** An option that `.track()` lacks, and the type of the options it takes. */
const UNKNOWN_OPTION =
    /(?:and|but) '(.+)' does not exist in type '((?:Bus|Video)?TrackOptions)'\.( Did you mean to write '.+'\?)?/;

/** A name that a value lacks, and the type of the value. */
const MISSING_MEMBER = /^Property '(.+)' does not exist on type '(.+)'\./;

/** How tsc starts to write the type of `$v`, which has no name. */
const VIDEO_LIBRARY = '{ readonly time: VideoSignal; ramp(';

interface Reworded {
    message: string;
    span: SourceSpan;
    /** The span is around the mistake, which another error may be on. */
    isVague?: boolean;
}

/** Says what tsc reports on `doc` in Shoreline's words. */
export class TscRewording {
    private readonly sends: SendsReader;
    private readonly patchTypes: ReadonlySet<string>;

    constructor(
        private readonly doc: OpenDocumentState,
        private readonly kinds: ReadonlyMap<string, TrackKind>,
    ) {
        this.sends = new SendsReader(doc.scopes, kinds);
        this.patchTypes = new Set(
            declaredTypes(doc.parsed.program).map(({ name }) => name),
        );
    }

    /** What `item`, which is at `span`, says, and where: an item about a
     *  `sends` option says it of each wrong part. */
    reword(item: Diagnostic, span: SourceSpan): Reworded[] {
        const said =
            typeof item.message === 'string'
                ? item.message
                : item.message.value;
        const code = item.code;
        const isMismatch = MISMATCH_CODES.has(code);
        const inLevel =
            isMismatch || UNKNOWN_PROPERTY_CODES.has(code)
                ? levelPartMistake(this.doc, span)
                : null;
        const reworded = inLevel
            ? [inLevel]
            : isMismatch
              ? (this.rewordMismatch(said, span) ?? [{ message: said, span }])
              : [this.inShorelineWords({ code, message: said }, span)];
        return reworded.map((one) => ({
            ...one,
            message: withoutGeneratedNames(one.message, this.doc),
        }));
    }

    private inShorelineWords(
        { code, message }: { code: Diagnostic['code']; message: string },
        span: SourceSpan,
    ): Reworded {
        if (code === CANNOT_ASSIGN_TO_CONSTANT) {
            const name = nameAt(this.doc.parsed.program, span.start);
            return name && this.doc.scopes.resolve(name)?.kind === 'track'
                ? { message: `Cannot assign to track '${name.name}'.`, span }
                : { message, span };
        }
        const unknown = UNKNOWN_OPTION.exec(message);
        if (unknown && this.isOfLib(unknown[2])) {
            const [, key, options, suggestion = ''] = unknown;
            const option = unquotedKey(key);
            const on = options === 'VideoTrackOptions' ? 'picture' : 'sound';
            return {
                message:
                    options === 'BusTrackOptions' && option === 'sends'
                        ? 'A bus cannot send to another bus.'
                        : `${trackOptionMessage(option, on)}${suggestion && `.${suggestion}`}`,
                span,
            };
        }
        if (code === NOTHING_IN_COMMON) {
            return { isVague: true, message, span };
        }
        const fileSound =
            /^Property '(audio|_playhead)' does not exist on type 'VideoTrackTap'\./.exec(
                message,
            );
        if (fileSound && this.isOfLib('VideoTrackTap')) {
            return { message: noFileSoundMessage(fileSound[1]), span };
        }
        const missing = MISSING_MEMBER.exec(message);
        const instead =
            missing &&
            (this.insteadOf(missing[1], missing[2]) ??
                this.untoldPicture(missing[1], missing[2], span));
        if (instead) {
            return { message: instead, span };
        }
        const noProperty =
            /^(Property '.*' does not exist on) type 'BusTap'\.$/.exec(message);
        return {
            message:
                noProperty && this.isOfLib('BusTap')
                    ? `${noProperty[1]} a bus track. ${BUS_AUDIO_MESSAGE}`
                    : message,
            span,
        };
    }

    /** What to write for `name`, which `type` lacks, where a label does what it is for. */
    private insteadOf(name: string, type: string): string | undefined {
        if (type.startsWith(VIDEO_LIBRARY)) {
            return MISSING_MEMBERS.$v.get(name);
        }
        const isPicture = type
            .split(' | ')
            .some(
                (part) =>
                    PICTURE_TYPE.exec(part)?.[0] === part && this.isOfLib(part),
            );
        return isPicture ? MISSING_MEMBERS.picture.get(name) : undefined;
    }

    /** Why the track before a picture's method `name` at `span`, a `type`, lacks it. */
    private untoldPicture(
        name: string,
        type: string,
        span: SourceSpan,
    ): string | null {
        if (type !== 'TrackTap' || !this.isOfLib(type)) {
            return null;
        }
        const { parsed, scopes } = this.doc;
        const id = nameAt(parsed.program, span.start);
        const member = id && scopes.parentOf(id);
        const object = member && dotMember(member)?.object;
        // The types can tell that a value is a sound where its line does not.
        const isSound =
            isIdentifier(object) && this.kinds.get(object.name) === 'track';
        return object && !isSound
            ? missingOnUntoldMessage(name, object, scopes)
            : null;
    }

    /** Whether the patch declares none of the types that `type` names. */
    private isOfLib(type: string): boolean {
        return !type
            .match(/[\w$]+/g)
            ?.some((name) => this.patchTypes.has(name));
    }

    private rewordMismatch(
        message: string,
        span: SourceSpan,
    ): Reworded[] | null {
        const all = readMismatches(message);
        if (all[0]?.target === SL_UNMIXED_TYPE) {
            return [
                { message: unwrittenKindMessage(kindIn(all[0].source)), span },
            ];
        }
        if (all[0]?.target === SL_PICTURE_TYPE) {
            // An error inside the value can be why, and says more.
            return [{ isVague: true, message: NOT_A_PICTURE_MESSAGE, span }];
        }
        if (all[0]?.target.includes(SL_LISTED_TYPE)) {
            return [{ message: PICTURE_AS_SOUND_MESSAGE, span }];
        }
        const known = all.filter(({ source, target }) =>
            this.isOfLib(`${source} ${target}`),
        );
        const isBusSignal = known.some(isBusAsSignal);
        const mistake =
            !isBusSignal && optionMistake(this.doc, message, span, known);
        if (mistake) {
            return [mistake];
        }
        const inCall = videoCallMistake(this.doc, message, span, known);
        if (inCall) {
            return [{ ...inCall, span }];
        }
        const wantsBus = known[0] === all[0] && known[0]?.target === 'BusTap';
        const place = sendsPlaceAt(this.doc.parsed.program, span);
        const isEntry = place?.part && place.part !== place.value;
        if (
            known.some(({ target }) => isSendType(target)) ||
            (isEntry && wantsBus) ||
            (place && isBusSignal && this.sends.isMistaken(place))
        ) {
            const wrong = place ? this.sends.blame(place) : [];
            const wantsLevel = known.some(
                ({ target }) => target === 'SendLevel',
            );
            const blamed =
                wrong.length > 0
                    ? wrong
                    : [{ ...span, isLevel: wantsLevel, isVague: false }];
            return blamed.map(({ end, isLevel, isVague, start }) => ({
                isVague,
                message: isLevel ? SEND_LEVEL_MESSAGE : SENDS_MESSAGE,
                span: { end, start },
            }));
        }
        if (isBusSignal) {
            return [{ message: BUS_AS_SIGNAL_MESSAGE, span }];
        }
        return wantsBus
            ? [{ message: `This is not a bus. ${ABOUT_BUSES}`, span }]
            : null;
    }
}
