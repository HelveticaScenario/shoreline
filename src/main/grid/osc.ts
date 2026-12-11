/**
 * OSC 1.0 messages with int32, float32 and string arguments, the subset
 * serialosc speaks. Every field is padded to a multiple of 4 bytes and
 * numbers are big-endian.
 */

export type OscArg =
    | { type: 'i'; value: number }
    | { type: 'f'; value: number }
    | { type: 's'; value: string };

export interface OscMessage {
    address: string;
    args: OscArg[];
}

export const oscInt = (value: number): OscArg => ({ type: 'i', value });
export const oscFloat = (value: number): OscArg => ({ type: 'f', value });
export const oscString = (value: string): OscArg => ({ type: 's', value });

function paddedString(text: string): Buffer {
    const bytes = Buffer.from(text, 'utf8');
    const out = Buffer.alloc((bytes.length + 4) & ~3);
    bytes.copy(out);
    return out;
}

export function encodeOsc(address: string, args: OscArg[]): Buffer {
    const parts = [
        paddedString(address),
        paddedString(',' + args.map((a) => a.type).join('')),
    ];
    for (const arg of args) {
        if (arg.type === 's') {
            parts.push(paddedString(arg.value));
            continue;
        }
        const word = Buffer.alloc(4);
        if (arg.type === 'i') word.writeInt32BE(arg.value | 0);
        else word.writeFloatBE(arg.value);
        parts.push(word);
    }
    return Buffer.concat(parts);
}

/** Reads a padded string at `offset`: the text and the offset after its padding. */
function readString(buf: Buffer, offset: number): [string, number] | null {
    const end = buf.indexOf(0, offset);
    if (end < 0) return null;
    const next = (end + 4) & ~3;
    if (next > buf.length) return null;
    return [buf.toString('utf8', offset, end), next];
}

/** The message in `buf`, or null for a bundle or anything malformed. */
export function decodeOsc(buf: Buffer): OscMessage | null {
    if (buf.length === 0 || buf[0] !== 0x2f /* '/' */) return null;
    const address = readString(buf, 0);
    if (!address) return null;
    const tags = readString(buf, address[1]);
    if (!tags || !tags[0].startsWith(',')) return null;
    let offset = tags[1];
    const args: OscArg[] = [];
    for (const tag of tags[0].slice(1)) {
        if (tag === 's') {
            const value = readString(buf, offset);
            if (!value) return null;
            args.push({ type: 's', value: value[0] });
            offset = value[1];
        } else if (tag === 'i' || tag === 'f') {
            if (offset + 4 > buf.length) return null;
            const value =
                tag === 'i' ? buf.readInt32BE(offset) : buf.readFloatBE(offset);
            args.push({ type: tag, value });
            offset += 4;
        } else {
            return null;
        }
    }
    return { address: address[0], args };
}
