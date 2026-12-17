import type { Diagnostic } from 'vscode-languageserver-protocol';
import {
    declaredTypes,
    GENERATED_NAMES,
    GENERATED_WORDS,
    isSameSpan,
    nameAt,
    outerRange,
    sendsPlaceAt,
    SendsReader,
    SL_UNMIXED_TYPE,
    sl2GlobalCall,
    trackOfValueName,
    unwrittenMixerMessage,
    type SourceSpan,
    type TrackKind,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';

const CANNOT_ASSIGN_TO_CONSTANT = 2588;

/** "Not assignable" and "missing properties", of values and arguments. */
const MISMATCH_CODES: ReadonlySet<unknown> = new Set([
    2322, 2345, 2739, 2740, 2741, 2769,
]);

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

/** One line of tsc's message: a `source` where a `target` is wanted. */
interface Mismatch {
    source: string;
    target: string;
}

const MISMATCH_LINES = [
    /^(?:Argument of type|Type) '(.*)' is not assignable to (?:parameter of )?type '(.*)'/,
    /^Type '(.*)' is missing the following properties from type '(.*)': /,
    /^Property '.*' is missing in type '(.*)' but required in type '(.*)'/,
];

/** The mismatches in `message`, the whole before its parts. */
function readMismatches(message: string): Mismatch[] {
    return message.split('\n').flatMap((line) =>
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
    /^(?:(?:Scope|Ranged)?Signal|SignalGroup|(?:Base|Ranged|Deferred)?Collection(?:WithRange)?(?:<.*>)?|(?:Poly|LaneSum|OrArray)<.*Signal>)(?:\[\])*$/;

function isBusAsSignal({ source, target }: Mismatch): boolean {
    return (
        source === 'BusTap' &&
        target.split(' | ').some((member) => SIGNAL_TYPE.test(member))
    );
}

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
        kinds: ReadonlyMap<string, TrackKind>,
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
        const reworded = MISMATCH_CODES.has(code)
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
        if (
            this.isOfLib('BusTrackOptions') &&
            /'sends' does not exist in type 'BusTrackOptions'/.test(message)
        ) {
            return { message: 'A bus cannot send to another bus.', span };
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

    /** Whether the patch declares none of the types that `type` names. */
    private isOfLib(type: string): boolean {
        return !type
            .match(/[\w$]+/g)
            ?.some((name) => this.patchTypes.has(name));
    }

    private isTopLevelGlobalCall(span: SourceSpan): boolean {
        const { parsed, scopes } = this.doc;
        if (parsed.dialect !== 'sl2') {
            return false;
        }
        return parsed.program.body.some((stmt) => {
            const call = sl2GlobalCall(stmt, scopes);
            return (
                call !== null &&
                (isSameSpan(call.call, span) ||
                    isSameSpan(outerRange(call.call), span))
            );
        });
    }

    private rewordMismatch(
        message: string,
        span: SourceSpan,
    ): Reworded[] | null {
        const all = readMismatches(message);
        if (all[0]?.target === 'void' && this.isTopLevelGlobalCall(span)) {
            return [
                {
                    message: `Top-level call returns '${all[0].source}' instead of 'void'; assign it to a track or \`const\`.`,
                    span,
                },
            ];
        }
        const unwritten =
            all[0]?.target === SL_UNMIXED_TYPE &&
            unwrittenMixerMessage(
                /\bBus\b/.test(all[0].source) ? 'bus' : 'group',
            );
        if (unwritten) {
            return [{ message: unwritten, span }];
        }
        const known = all.filter(({ source, target }) =>
            this.isOfLib(`${source} ${target}`),
        );
        const isBusSignal = known.some(isBusAsSignal);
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
