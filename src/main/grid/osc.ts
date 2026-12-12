/**
 * OSC messages as serialosc speaks them: whole numbers go out as int32, and
 * every number or string that comes in is read as its plain value.
 */
import { decode, encode, Message } from 'node-osc';

export type OscValue = number | string;

export interface OscMessage {
    address: string;
    args: OscValue[];
}

export function encodeOsc(address: string, args: OscValue[]): Buffer {
    return encode(new Message(address, ...args));
}

/** The message in `buf`, or null for a bundle or anything malformed. */
export function decodeOsc(buf: Buffer): OscMessage | null {
    try {
        const packet = decode(buf);
        if (packet.oscType !== 'message') return null;
        return {
            address: packet.address,
            args: packet.args.map((arg: { value: unknown }) => arg.value),
        };
    } catch {
        return null;
    }
}
