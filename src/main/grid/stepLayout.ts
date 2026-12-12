/**
 * The comma voices of a steps string, each a list of its step tokens: the
 * words between whitespace outside brackets.
 */
export function splitVoices(source: string): string[][] {
    const voices: string[][] = [[]];
    let token = '';
    let depth = 0;
    const endToken = () => {
        if (token !== '') {
            voices[voices.length - 1].push(token);
            token = '';
        }
    };
    for (const char of source) {
        if ('[<{('.includes(char)) {
            depth++;
        } else if (']>})'.includes(char)) {
            depth = Math.max(0, depth - 1);
        }
        if (depth === 0 && char === ',') {
            endToken();
            voices.push([]);
        } else if (depth === 0 && /\s/.test(char)) {
            endToken();
        } else {
            token += char;
        }
    }
    endToken();
    return voices;
}

/**
 * Make `tokens` `length` steps long, lengthening it with `tail`, the steps a
 * shortening dropped, then `rest`. Returns the new tail: the steps this drops,
 * then those of `tail` it didn't bring back.
 */
export function resizeVoice(
    tokens: string[],
    length: number,
    tail: readonly string[],
    rest: string,
): string[] {
    const from = tokens.length;
    const dropped = tokens.splice(length);
    for (let k = from; k < length; k++) {
        tokens.push(tail[k - from] ?? rest);
    }
    return length < from ? [...dropped, ...tail] : tail.slice(length - from);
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

/** Make `frame` play `stepsPerCycle` steps to a cycle. */
export function setStepsPerCycle(frame: GridText, stepsPerCycle: number): void {
    frame.stepsPerCycle = stepsPerCycle;
    frame.tail = frame.tail.replace(/\d+/, String(stepsPerCycle));
}

/** The `$grid` string of `frame` playing `voices`, laid out by `inLines`. */
export function printGridText(frame: GridText, voices: string[][]): string {
    const steps = voices.map((tokens) => tokens.join(' ')).join(', ');
    return inLines(
        `${frame.head}${steps}${frame.tail}`,
        stepsPerLine(frame.stepsPerCycle),
    );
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
    const voices = splitVoices(text.steps).filter(
        (tokens, v, all) => tokens.length > 0 || all.length === 1,
    );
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

/** A part of a kit's steps string: a `<steps>*N` and where it starts. */
export interface GridGroup {
    text: GridText;
    offset: number;
}

/**
 * A kit's steps string read as `<steps>*N` parts between top-level commas,
 * each playing its lanes at its own N; an empty string is one part with no
 * steps. Null when a part isn't `<steps>*N`.
 */
export function readGridGroups(source: string): GridGroup[] | null {
    if (source.trim() === '') {
        return [{ offset: 0, text: readGridText('')! }];
    }
    const groups: GridGroup[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i <= source.length; i++) {
        const char = source[i];
        if (char !== undefined && '[<{('.includes(char)) {
            depth++;
        } else if (char !== undefined && ']>})'.includes(char)) {
            depth--;
        } else if (char === undefined || (char === ',' && depth === 0)) {
            const text = readGridText(source.slice(start, i));
            if (!text || source.slice(start, i).trim() === '') {
                return null;
            }
            groups.push({ offset: start, text });
            start = i + 1;
        }
    }
    return groups;
}

/**
 * The kit steps string playing each of `groups`' voices at its steps per
 * cycle: one `<steps>*N` per speed, each laid out by `inLines`, on lines of
 * their own when there are several.
 */
export function printGridGroups(
    groups: { stepsPerCycle: number; voices: string[][] }[],
): string {
    const parts = groups.map(({ stepsPerCycle, voices }) =>
        inLines(
            `<${voices.map((tokens) => tokens.join(' ')).join(', ')}>*${stepsPerCycle}`,
            stepsPerLine(stepsPerCycle),
        ),
    );
    if (parts.length === 1) {
        return parts[0];
    }
    const lines = parts.map((part) =>
        part.includes('\n') ? part.slice(1, -1) : `  ${part}`,
    );
    return `\n${lines.join(',\n')}\n`;
}
