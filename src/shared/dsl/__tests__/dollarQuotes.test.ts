import { describe, expect, test } from 'vitest';
import { backtickedPattern, templateBody } from '../dollarQuotes';

describe('templateBody', () => {
    test('escapes what a template would read', () => {
        expect(templateBody("a\\'b`c${d}")).toBe("a'b\\`c\\${d}");
    });

    test('keeps an escaped backslash before a quote', () => {
        expect(templateBody('x\\\\"y')).toBe('x\\\\"y');
    });
});

describe('backtickedPattern', () => {
    test('rewrites either quote style', () => {
        expect(backtickedPattern("$'c e g'")).toBe('$`c e g`');
        expect(backtickedPattern('$"c e"')).toBe('$`c e`');
    });

    test('declines text that is not a quoted pattern', () => {
        expect(backtickedPattern("$'c e")).toBeNull();
        expect(backtickedPattern('$\'c"')).toBeNull();
        expect(backtickedPattern('const x')).toBeNull();
    });
});
