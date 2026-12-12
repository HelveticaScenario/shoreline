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

/** The rest the string spells its rests with: `~` if it has more than `-`. */
export function restOf(source: string): string {
    const tildes = source.match(/~/g)?.length ?? 0;
    const dashes = source.match(/(?<![\w.])-(?![\d.])/g)?.length ?? 0;
    return tildes > dashes ? '~' : '-';
}
