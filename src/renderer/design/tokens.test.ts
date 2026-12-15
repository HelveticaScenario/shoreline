import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFINED_CSS_TOKEN_NAMES, renderTokensCss } from './cssTokens';

const RENDERER_DIR = path.resolve(import.meta.dirname, '..');
const TOKENS_CSS_PATH = path.resolve(import.meta.dirname, 'tokens.css');

/** CSS custom properties set dynamically on elements by JS/CSS layout code. */
const RUNTIME_CSS_VARS = new Set([
    '--chip-color',
    '--code-backdrop-opacity',
    '--pianoroll-ruler',
    '--pianoroll-chords',
    '--pianoroll-cell-padding',
    '--pianoroll-now-width',
]);

function collectCssFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            out.push(...collectCssFiles(full));
        } else if (entry.name.endsWith('.css')) {
            out.push(full);
        }
    }
    return out.sort();
}

function stripCssComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, '');
}

describe('design tokens', () => {
    it('keeps tokens.css in sync with tokens.ts', () => {
        const onDisk = fs.readFileSync(TOKENS_CSS_PATH, 'utf8');
        expect(onDisk).toBe(renderTokensCss());
    });

    it('uses only defined CSS custom properties across renderer stylesheets', () => {
        const unknown: string[] = [];
        for (const file of collectCssFiles(RENDERER_DIR)) {
            const source = stripCssComments(fs.readFileSync(file, 'utf8'));
            const localDefs = new Set<string>();
            for (const match of source.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
                localDefs.add(match[1]);
            }
            for (const match of source.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)/g)) {
                const name = match[1];
                if (
                    !DEFINED_CSS_TOKEN_NAMES.has(name) &&
                    !RUNTIME_CSS_VARS.has(name) &&
                    !localDefs.has(name)
                ) {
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
            /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\s*\(/g;
        for (const file of collectCssFiles(RENDERER_DIR)) {
            if (file === TOKENS_CSS_PATH) continue;
            const rel = path.relative(RENDERER_DIR, file);
            const lines = stripCssComments(fs.readFileSync(file, 'utf8')).split(
                '\n',
            );
            lines.forEach((line, index) => {
                // Skip url(...) data URIs or font paths if any
                if (line.includes('url(')) return;
                for (const match of line.matchAll(rawColorPattern)) {
                    violations.push(`${rel}:${index + 1}: ${match[0]}`);
                }
            });
        }
        expect(violations).toEqual([]);
    });
});
