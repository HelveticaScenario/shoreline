import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tokens } from './tokens';

const RENDERER_DIR = path.resolve(import.meta.dirname, '..');
const TOKENS_CSS_PATH = path.resolve(import.meta.dirname, 'tokens.css');

/** Tokens shared between TS (`tokens.ts`) and CSS (`tokens.css`). */
const SHARED_CSS_TOKENS: Readonly<Record<string, string>> = {
    '--accent-muted': tokens.color.accent.muted,
    '--accent-primary': tokens.color.accent.primary,
    '--accent-secondary': tokens.color.accent.secondary,
    '--bg-active': tokens.color.bg.active,
    '--bg-canvas': tokens.color.bg.canvas,
    '--bg-hover': tokens.color.bg.hover,
    '--bg-primary': tokens.color.bg.primary,
    '--bg-secondary': tokens.color.bg.secondary,
    '--bg-tertiary': tokens.color.bg.tertiary,
    '--border-default': tokens.color.border.default,
    '--border-subtle': tokens.color.border.subtle,
    '--color-error': tokens.color.status.error,
    '--color-info': tokens.color.status.info,
    '--color-success': tokens.color.status.success,
    '--color-warning': tokens.color.status.warning,
    '--color-white': tokens.color.text.white,
    '--editor-active-seq-step': tokens.color.editor.activeSeqStep,
    '--font-mono': tokens.font.mono,
    '--palette-amber': tokens.color.palette.amber,
    '--palette-apricot': tokens.color.palette.apricot,
    '--palette-coral': tokens.color.palette.coral,
    '--palette-frost': tokens.color.palette.frost,
    '--palette-gold': tokens.color.palette.gold,
    '--palette-mauve': tokens.color.palette.mauve,
    '--palette-sky': tokens.color.palette.sky,
    '--palette-teal': tokens.color.palette.teal,
    '--session-accent': tokens.color.session.accent,
    '--session-error': tokens.color.session.error,
    '--session-ink': tokens.color.session.ink,
    '--session-orphaned': tokens.color.session.orphaned,
    '--session-warning': tokens.color.session.warning,
    '--text-bright': tokens.color.text.bright,
    '--text-inverse': tokens.color.text.inverse,
    '--text-muted': tokens.color.text.muted,
    '--text-primary': tokens.color.text.primary,
    '--text-secondary': tokens.color.text.secondary,
    '--viz-scope-lane-r': tokens.color.viz.scopeLanes[0],
    '--viz-scope-trigger': tokens.color.viz.scopeTrigger,
};

/** CSS custom properties set dynamically on elements by JS/CSS layout code. */
const RUNTIME_CSS_VARS = new Set([
    '--chip-color',
    '--code-backdrop-opacity',
    '--lock-color',
    '--pianoroll-ruler',
    '--pianoroll-chords',
    '--pianoroll-cell-padding',
    '--pianoroll-now-width',
    '--shoreline-slot-flash-duration',
]);

function collectFiles(
    dir: string,
    predicate: (name: string) => boolean,
): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectFiles(full, predicate));
        } else if (predicate(entry.name)) {
            out.push(full);
        }
    }
    return out.sort();
}

function collectCssFiles(dir: string): string[] {
    return collectFiles(dir, (name) => name.endsWith('.css'));
}

function collectRendererSourceFiles(dir: string): string[] {
    return collectFiles(
        dir,
        (name) =>
            (name.endsWith('.ts') || name.endsWith('.tsx')) &&
            !name.includes('.test.'),
    );
}

function readNormalized(file: string): string {
    return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function stripCssComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
        match.replace(/[^\n]/g, ''),
    );
}

function parseRootCustomProperties(source: string): Map<string, string> {
    const props = new Map<string, string>();
    for (const match of stripCssComments(source).matchAll(
        /(?:^|[;{\s])(--[a-zA-Z0-9-]+)\s*:\s*([^;]+);/gm,
    )) {
        props.set(match[1], match[2].trim());
    }
    return props;
}

describe('design tokens', () => {
    it('keeps shared tokens in sync between tokens.ts and tokens.css', () => {
        const cssProps = parseRootCustomProperties(
            readNormalized(TOKENS_CSS_PATH),
        );
        for (const [name, expected] of Object.entries(SHARED_CSS_TOKENS)) {
            expect(cssProps.get(name), name).toBe(expected);
        }
    });

    it('uses only defined CSS custom properties across renderer stylesheets and sources', () => {
        const defined = parseRootCustomProperties(
            readNormalized(TOKENS_CSS_PATH),
        );
        const unknown: string[] = [];
        for (const file of collectCssFiles(RENDERER_DIR)) {
            const source = stripCssComments(readNormalized(file));
            const localDefs = new Set<string>();
            for (const match of source.matchAll(
                /(?:^|[;{\s])(--[a-zA-Z0-9-]+)\s*:/gm,
            )) {
                localDefs.add(match[1]);
            }
            for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
                const name = match[1];
                if (
                    !defined.has(name) &&
                    !RUNTIME_CSS_VARS.has(name) &&
                    !localDefs.has(name)
                ) {
                    unknown.push(
                        `${path.relative(RENDERER_DIR, file)}: ${name}`,
                    );
                }
            }
        }
        for (const file of collectRendererSourceFiles(RENDERER_DIR)) {
            const source = readNormalized(file);
            for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
                const name = match[1];
                if (!defined.has(name) && !RUNTIME_CSS_VARS.has(name)) {
                    unknown.push(
                        `${path.relative(RENDERER_DIR, file)}: ${name}`,
                    );
                }
            }
        }
        expect(unknown).toEqual([]);
    });

    it('forbids raw color literals outside tokens.css', () => {
        const violations: string[] = [];
        const rawColorPattern =
            /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklch|oklab|color)\s*\(/gi;
        const declarationPattern =
            /([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^{};]+)(?=[;}])/g;
        for (const file of collectCssFiles(RENDERER_DIR)) {
            if (file === TOKENS_CSS_PATH) continue;
            const rel = path.relative(RENDERER_DIR, file);
            // Strip comments and `url(...)` while preserving newlines so
            // multiline declaration values stay checked with exact line numbers.
            const source = stripCssComments(readNormalized(file)).replace(
                /url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)/gi,
                (match) => match.replace(/[^\n]/g, ' '),
            );
            for (const decl of source.matchAll(declarationPattern)) {
                const value = decl[2];
                const valueStart = decl.index + decl[0].length - value.length;
                for (const match of value.matchAll(rawColorPattern)) {
                    const offset = valueStart + match.index;
                    const line = source.slice(0, offset).split('\n').length;
                    violations.push(`${rel}:${line}: ${match[0]}`);
                }
            }
        }
        expect(violations).toEqual([]);
    });
});
