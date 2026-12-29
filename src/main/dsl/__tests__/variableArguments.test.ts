/**
 * A variable plays as the value it holds: every example builds the same patch
 * when each value written in a call is kept in a `const` first. Together the
 * examples use every module.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import schemas from '@modular/core/schemas.json';
import { parseSyx } from '@modular/core';
import { parseShoreline, walkAst, type ShorelineNode } from '@shoreline/lang';
import { expect, test } from 'vitest';
import { loadWav, runPatch } from './runPatch';
import { PATCH_EXAMPLES } from './patchExamples';

/** The Control panel reads and rewrites the literals of these calls. */
const CONTROLS = new Set(['$slider', '$btn', '$toggleBtn', '$cGroup']);

/** Whether `node` is a literal, or a list or object of nothing but literals. */
function isPlainValue(node: ShorelineNode | null): boolean {
    switch (node?.type) {
        case 'Literal':
            return true;
        case 'UnaryExpression':
            return node.argument.type === 'Literal';
        case 'ArrayExpression':
            return node.elements.every(isPlainValue);
        case 'ObjectExpression':
            return node.properties.every(
                (prop) =>
                    prop.type === 'Property' &&
                    !prop.shorthand &&
                    isPlainValue(prop.value),
            );
        default:
            return false;
    }
}

/** `code` with each plain value in its calls' arguments kept in a `const`. */
function withVariables(code: string): string {
    const values: ShorelineNode[] = [];
    const collect = (node: ShorelineNode | null): void => {
        if (node === null) {
            return;
        }
        if (isPlainValue(node)) {
            values.push(node);
        } else if (node.type === 'ArrayExpression') {
            node.elements.forEach(collect);
        } else if (node.type === 'ObjectExpression') {
            for (const prop of node.properties) {
                if (prop.type === 'Property') {
                    collect(prop.value);
                }
            }
        }
    };
    walkAst(parseShoreline(code, { cache: false }).program, (node) => {
        if (node.type !== 'CallExpression') {
            return;
        }
        const { callee } = node;
        if (callee.type === 'Identifier' && CONTROLS.has(callee.name)) {
            return false;
        }
        const isPictureRead = /^\$v\s*\.src$/.test(
            code.slice(callee.start, callee.end),
        );
        // The number of a picture is written in place, so that the editor can
        // tell which one is read.
        node.arguments.slice(isPictureRead ? 1 : 0).forEach(collect);
    });
    let declarations = '';
    let body = code;
    for (const [i, { end, start }] of values
        .toSorted((a, b) => b.start - a.start)
        .entries()) {
        declarations += `const value${i} = ${code.slice(start, end)};\n`;
        body = `${body.slice(0, start)}value${i}${body.slice(end)}`;
    }
    return declarations + body;
}

/** The patch as text, without places in the code and names made from them. */
function patchOf(code: string): string {
    const { patch } = runPatch(code, {
        loadDrawing: (path) => ({ mtime: 0, path }),
        loadMediaAudio: (path) => ({ ...loadWav(path), bitDepth: 32 }),
        loadSyx: (path) =>
            parseSyx(readFileSync(join(__dirname, '../../../../assets', path))),
        loadWav,
    });
    return JSON.stringify(patch, (key, value) =>
        /span|location|offset$/i.test(key) ? undefined : value,
    ).replace(/stmt:\w+\//g, 'stmt/');
}

test('the examples use every module', () => {
    const code = PATCH_EXAMPLES.map((example) => example.code).join('\n');
    const unused = schemas
        .map(({ name }) => name)
        .filter((name) => name.startsWith('$'))
        .filter(
            (name) =>
                !code.includes(`${name}(`) &&
                !code.includes(`.${name.slice(1)}(`),
        );
    expect(unused).toEqual([]);
});

test.each(PATCH_EXAMPLES)('$title', ({ code }) => {
    expect(patchOf(withVariables(code))).toBe(patchOf(code));
});
