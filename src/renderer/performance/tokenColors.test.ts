import type * as MonacoNamespace from 'monaco-editor';
import { describe, expect, it } from 'vitest';
import { tokens } from '../design';
import { TokenColors } from './tokenColors';

const themeData = (
    rules: MonacoNamespace.editor.ITokenThemeRule[],
    colors: Record<string, string> = {},
): MonacoNamespace.editor.IStandaloneThemeData => ({
    base: 'vs-dark',
    colors: { 'editor.foreground': '#cccccc', ...colors },
    inherit: true,
    rules,
});

describe('TokenColors', () => {
    it('defaults to Modular Dark token colors', () => {
        const colors = new TokenColors();
        expect(colors.style('keyword.js').color).toBe(
            tokens.color.syntax.keyword,
        );
        expect(colors.style('comment.js')).toEqual({
            bold: false,
            color: tokens.color.syntax.comment,
            italic: true,
        });
    });

    it('colors a token by the theme rule for its type', () => {
        const colors = new TokenColors(
            themeData([
                {
                    fontStyle: 'bold',
                    foreground: '00ff00',
                    token: 'string',
                },
            ]),
        );
        expect(colors.style('string.js')).toEqual({
            bold: true,
            color: '#00ff00',
            italic: false,
        });
    });

    it('falls back from a dotted type to its parent', () => {
        const colors = new TokenColors(
            themeData([{ foreground: '777777', token: 'comment' }]),
        );
        expect(colors.style('comment.doc.js').color).toBe('#777777');
    });

    it("takes the base theme's color for a type the theme leaves out", () => {
        const colors = new TokenColors(themeData([]));
        expect(colors.style('number.js').color).toBe('#b5cea8');
        expect(colors.style('identifier.js').color).toBe('#cccccc');
    });

    it('ignores a dotted TextMate scope, as the editor does', () => {
        const colors = new TokenColors(
            themeData([
                { foreground: '61afef', token: 'entity name function' },
            ]),
        );
        expect(colors.style('identifier.js').color).toBe('#cccccc');
    });

    it('cycles bracket colors by nesting level, skipping transparent ones', () => {
        const colors = new TokenColors(
            themeData([], {
                'editorBracketHighlight.foreground1': '#111111',
                'editorBracketHighlight.foreground2': '#22222200',
                'editorBracketHighlight.foreground3': '#333333',
            }),
        );
        expect([0, 1, 2].map((level) => colors.bracket(level))).toEqual([
            '#111111',
            '#333333',
            '#111111',
        ]);
    });

    it("takes Monaco's bracket colors where the theme sets none", () => {
        const colors = new TokenColors(themeData([]));
        expect(colors.bracket(0)).toBe('#ffd700');
        expect(colors.bracket(3)).toBe('#ffd700');
        expect(colors.bracket(null)).toBe('rgba(255, 18, 18, 0.8)');
    });
});
