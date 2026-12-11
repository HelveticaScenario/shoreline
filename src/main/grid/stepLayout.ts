/**
 * A steps string as the grid edits it: its comma voices, each a list of step
 * tokens with the text around them, so writing a step back keeps the
 * string's layout.
 */

export interface VoiceText {
    /** Text before the first step. */
    lead: string;
    tokens: string[];
    /** `seps[k]` is the text before `tokens[k]`; `seps[0]` is unused. */
    seps: string[];
    /** Text after the last step. */
    trail: string;
}

/** The comma voices of `source`, each split into its steps. */
export function splitVoices(source: string): VoiceText[] {
    const voices: VoiceText[] = [];
    let voice = emptyVoice();
    let gap = '';
    let token = '';
    let depth = 0;
    const endToken = () => {
        if (token === '') {
            return;
        }
        if (voice.tokens.length === 0) {
            voice.lead = gap;
        }
        voice.seps.push(gap);
        voice.tokens.push(token);
        gap = '';
        token = '';
    };
    for (const char of source) {
        if ('[<{('.includes(char)) {
            depth++;
        } else if (']>})'.includes(char)) {
            depth = Math.max(0, depth - 1);
        }
        if (depth === 0 && char === ',') {
            endToken();
            if (voice.tokens.length === 0) {
                voice.lead = gap;
            } else {
                voice.trail = gap;
            }
            voices.push(voice);
            voice = emptyVoice();
            gap = '';
        } else if (depth === 0 && /\s/.test(char)) {
            endToken();
            gap += char;
        } else {
            token += char;
        }
    }
    endToken();
    if (voice.tokens.length === 0) {
        voice.lead = gap;
    } else {
        voice.trail = gap;
    }
    voices.push(voice);
    return voices;
}

function emptyVoice(): VoiceText {
    return { lead: '', seps: [], tokens: [], trail: '' };
}

/** The text of `voice`. */
export function voiceText({ lead, seps, tokens, trail }: VoiceText): string {
    return (
        lead +
        tokens.map((token, k) => (k > 0 ? seps[k] : '') + token).join('') +
        trail
    );
}

/** The steps string of `voices`. */
export function joinVoices(voices: VoiceText[]): string {
    return voices.map(voiceText).join(',');
}

/**
 * Set step `k` of `voice` to `text`. With `align`, the space after it grows
 * or shrinks so the steps after it keep their columns.
 */
export function setToken(
    voice: VoiceText,
    k: number,
    text: string,
    align: boolean,
): void {
    const grown = text.length - voice.tokens[k].length;
    voice.tokens[k] = text;
    const after = voice.seps[k + 1];
    if (align && after !== undefined && /^ +$/.test(after)) {
        voice.seps[k + 1] = ' '.repeat(Math.max(1, after.length - grown));
    }
}

/**
 * Make `voice` `length` steps long: drop steps from its end, or add the steps
 * `fill` gives, keeping its steps per line. Returns the steps dropped.
 */
export function setVoiceLength(
    voice: VoiceText,
    length: number,
    fill: (k: number) => string,
): string[] {
    const spacing = lineSpacing(voice);
    const dropped = voice.tokens.splice(length);
    voice.seps.splice(length);
    for (let k = voice.tokens.length; k < length; k++) {
        voice.seps.push(k === 0 ? '' : spacing(k));
        voice.tokens.push(fill(k));
    }
    return dropped;
}

/**
 * Make `voice` `length` steps long, lengthening it with `tail`, the steps a
 * shortening dropped, then `rest`. Returns the new tail: the steps this drops,
 * then those of `tail` it didn't bring back.
 */
export function resizeVoice(
    voice: VoiceText,
    length: number,
    tail: readonly string[],
    rest: string,
): string[] {
    const from = voice.tokens.length;
    const dropped = setVoiceLength(
        voice,
        length,
        (k) => tail[k - from] ?? rest,
    );
    return length < from ? [...dropped, ...tail] : tail.slice(length - from);
}

/**
 * The text before step `k` of `voice` as its lines space it: a voice
 * written over several lines breaks a line where its first line ended.
 */
function lineSpacing({ seps }: VoiceText): (k: number) => string {
    const perLine = seps.findIndex((sep, k) => k > 0 && sep.includes('\n'));
    if (perLine < 1) {
        return () => ' ';
    }
    const lineBreak = seps[perLine];
    const firstLine = seps.slice(0, perLine);
    return (k) =>
        k % perLine === 0 ? lineBreak : (firstLine[k % perLine] ?? ' ');
}

/** The most steps a line of a steps string holds. */
const LINE_STEPS = 16;

/** The steps a line holds: a cycle, or the largest even part of one that
 *  fits on a line. */
export function stepsPerLine(stepsPerCycle: number): number {
    if (stepsPerCycle <= LINE_STEPS) {
        return stepsPerCycle;
    }
    for (let n = LINE_STEPS; n >= 4; n--) {
        if (stepsPerCycle % n === 0) {
            return n;
        }
    }
    return LINE_STEPS;
}

/** The steps per cycle a `$grid` plays until its string says. */
export const DEFAULT_STEPS_PER_CYCLE = 16;

/**
 * A `$grid`'s string, `<steps>*N`: the text up to and including the `<`, the
 * steps, and the text from the `>` on, which names N.
 */
export interface GridText {
    head: string;
    steps: string;
    tail: string;
    stepsPerCycle: number;
}

/** `source` read as `<steps>*N`; an empty string has no steps at the
 *  default speed. Null for anything else. */
export function readGridText(source: string): GridText | null {
    if (source.trim() === '') {
        return {
            head: '<',
            steps: '',
            stepsPerCycle: DEFAULT_STEPS_PER_CYCLE,
            tail: `>*${DEFAULT_STEPS_PER_CYCLE}`,
        };
    }
    const open = source.search(/\S/);
    if (source[open] !== '<') {
        return null;
    }
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        const char = source[i];
        if ('[<{('.includes(char)) {
            depth++;
        } else if (']>})'.includes(char) && --depth === 0) {
            const tail = source.slice(i);
            const speed = /^>\*(\d+)\s*$/.exec(tail);
            return speed
                ? {
                      head: source.slice(0, open + 1),
                      steps: source.slice(open + 1, i),
                      stepsPerCycle: Number(speed[1]),
                      tail,
                  }
                : null;
        }
    }
    return null;
}

/** The text of `text`, its steps replaced by `steps`. */
export function writeGridText(text: GridText, steps: string): string {
    return `${text.head}${steps}${text.tail}`;
}

/**
 * The `$grid` string `source` laid out as the grid writes it, whatever its
 * layout: on one line when it is one voice of at most `perLine` steps,
 * otherwise each comma voice starting a line of at most `perLine` steps in
 * columns, between `<` and `>*N` on lines of their own, the whole opening and
 * closing on a line of its own.
 */
export function inLines(source: string, perLine: number): string {
    const text = readGridText(source);
    if (!text || source.trim() === '') {
        return source;
    }
    const tail = text.tail.trim();
    const voices = splitVoices(text.steps)
        .map(({ tokens }) => tokens)
        .filter((tokens, v, all) => tokens.length > 0 || all.length === 1);
    if (voices.length === 1 && voices[0].length <= perLine) {
        return `<${voices[0].join(' ')}${tail}`;
    }
    const lines = voices.map((tokens) =>
        Array.from({ length: Math.ceil(tokens.length / perLine) }, (_, l) =>
            tokens.slice(l * perLine, (l + 1) * perLine),
        ),
    );
    const widths = Array.from({ length: perLine }, (_, k) =>
        Math.max(0, ...lines.flat().map((line) => line[k]?.length ?? 0)),
    );
    const voiceLines = lines.map((voice) =>
        voice
            .map(
                (line) =>
                    '    ' +
                    line
                        .map((token, k) =>
                            k < line.length - 1
                                ? token.padEnd(widths[k])
                                : token,
                        )
                        .join(' '),
            )
            .join('\n'),
    );
    return `\n  <\n${voiceLines.join(',\n')}\n  ${tail}\n`;
}

/** The rest the string spells its rests with: `~` if it has more than `-`. */
export function restOf(source: string): string {
    const tildes = source.match(/~/g)?.length ?? 0;
    const dashes = source.match(/(?<![\w.])-(?![\d.])/g)?.length ?? 0;
    return tildes > dashes ? '~' : '-';
}
