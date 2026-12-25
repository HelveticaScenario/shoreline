import { describe, expect, it } from 'vitest';
import {
    patchIdOf,
    stampPatchVersionSource,
    stripPatchVersionStamp,
} from './patchVersionStamp';

const PATCH = `// Simple 440 Hz sine wave\nout: $sine('a3');\n`;

describe('stampPatchVersionSource', () => {
    it('prepends a metadata block above the patch body', () => {
        const stamped = stampPatchVersionSource(PATCH, '0.0.101');
        expect(stamped).toBe(
            `/**\n * @shoreline\n * @version 0.0.101\n */\n\n${PATCH}`,
        );
    });

    it('round-trips: strip undoes stamp exactly', () => {
        expect(
            stripPatchVersionStamp(stampPatchVersionSource(PATCH, '1.2.3')),
        ).toBe(PATCH);
    });

    it('is idempotent — re-stamping replaces rather than stacks blocks', () => {
        const once = stampPatchVersionSource(PATCH, '0.0.1');
        const twice = stampPatchVersionSource(once, '0.0.1');
        expect(twice).toBe(once);
    });

    it('updates the version on re-stamp without leaving the old one', () => {
        const old = stampPatchVersionSource(PATCH, '0.0.1');
        const next = stampPatchVersionSource(old, '0.0.2');
        expect(next).toContain('@version 0.0.2');
        expect(next).not.toContain('@version 0.0.1');
        expect(next.match(/@shoreline/g)).toHaveLength(1);
    });

    it('handles an empty patch', () => {
        const stamped = stampPatchVersionSource('', '0.0.1');
        expect(stamped).toBe(`/**\n * @shoreline\n * @version 0.0.1\n */\n`);
        expect(stripPatchVersionStamp(stamped)).toBe('');
    });
});

describe('patchIdOf', () => {
    it('reads the history id a stamp holds, whatever its line endings', () => {
        const stamped = stampPatchVersionSource(PATCH, '0.0.1', 'abc-123');
        expect(patchIdOf(stamped)).toBe('abc-123');
        expect(patchIdOf(stamped.replace(/\n/g, '\r\n'))).toBe('abc-123');
        expect(stripPatchVersionStamp(stamped)).toBe(PATCH);
        expect(patchIdOf(stampPatchVersionSource(stamped, '0.0.2'))).toBeNull();
    });

    it('finds none outside the block, or one that names no file', () => {
        expect(patchIdOf(PATCH)).toBeNull();
        expect(patchIdOf(`/**\n * @id mine\n */\n${PATCH}`)).toBeNull();
        expect(
            patchIdOf('/**\n * @shoreline\n * @id ../../etc\n */\n'),
        ).toBeNull();
    });
});

describe('stripPatchVersionStamp', () => {
    it('leaves an unstamped patch untouched (backward compatible)', () => {
        expect(stripPatchVersionStamp(PATCH)).toBe(PATCH);
    });

    it("leaves a user's own leading JSDoc untouched", () => {
        const withDoc = `/**\n * My cool patch\n * @author me\n */\n\n${PATCH}`;
        expect(stripPatchVersionStamp(withDoc)).toBe(withDoc);
    });

    it('does not treat @shoreline inside prose or an email as the block', () => {
        const prose = `// see @shorelineX docs\n${PATCH}`;
        expect(stripPatchVersionStamp(prose)).toBe(prose);
        const email = `/* contact me@shoreline.com */\n${PATCH}`;
        expect(stripPatchVersionStamp(email)).toBe(email);
    });

    it('strips a leading BOM-prefixed block', () => {
        const stamped = `\uFEFF${stampPatchVersionSource(PATCH, '0.0.1')}`;
        expect(stripPatchVersionStamp(stamped)).toBe(PATCH);
    });

    it('tolerates a hand-edited block with a single trailing newline', () => {
        const stamped = `/**\n * @shoreline\n * @version 0.0.1\n */\n${PATCH}`;
        expect(stripPatchVersionStamp(stamped)).toBe(PATCH);
    });

    it('handles CRLF line endings around the block', () => {
        const body = `line1\r\nline2\r\n`;
        const stamped = stampPatchVersionSource(body, '0.0.1');
        expect(stripPatchVersionStamp(stamped)).toBe(body);
    });
});
