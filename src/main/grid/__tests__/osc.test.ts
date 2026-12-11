import { describe, expect, it } from 'vitest';
import { decodeOsc, encodeOsc, oscFloat, oscInt, oscString } from '../osc';

describe('osc', () => {
    it('encodes a message to the bytes OSC 1.0 specifies', () => {
        const bytes = encodeOsc('/a', [oscInt(1), oscString('hi')]);
        expect([...bytes]).toEqual([
            ...[0x2f, 0x61, 0, 0],
            ...[0x2c, 0x69, 0x73, 0],
            ...[0, 0, 0, 1],
            ...[0x68, 0x69, 0, 0],
        ]);
    });

    it('pads every string to 4 bytes with at least one null', () => {
        for (const text of ['', 'a', 'ab', 'abc', 'abcd', 'abcde']) {
            const bytes = encodeOsc('/x', [oscString(text)]);
            expect(bytes.length % 4).toBe(0);
            expect(decodeOsc(bytes)?.args).toEqual([oscString(text)]);
        }
        expect(encodeOsc('/abc', []).subarray(0, 4).toString()).toBe('/abc');
        expect(encodeOsc('/abc', []).length).toBe(8 + 4);
    });

    it('round-trips ints, floats and strings', () => {
        const args = [
            oscInt(-7),
            oscInt(2147483647),
            oscFloat(0.5),
            oscString('127.0.0.1'),
            oscInt(0),
        ];
        expect(decodeOsc(encodeOsc('/serialosc/device', args))).toEqual({
            address: '/serialosc/device',
            args,
        });
    });

    it('rejects bundles and malformed packets', () => {
        expect(decodeOsc(Buffer.from('#bundle\0\0\0\0\0\0\0\0\0'))).toBeNull();
        expect(decodeOsc(Buffer.alloc(0))).toBeNull();
        expect(decodeOsc(Buffer.from('/abc'))).toBeNull();
        const full = encodeOsc('/k', [oscInt(1), oscInt(2)]);
        expect(decodeOsc(full.subarray(0, full.length - 2))).toBeNull();
        expect(decodeOsc(Buffer.from('/k\0\0,b\0\0'))).toBeNull();
    });
});
