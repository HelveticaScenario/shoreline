/**
 * Renders every module's and global's docs in the real editor and the Docs
 * panel and checks the rendered text: no raw markdown, no `undefined`/`NaN`,
 * every declared range shown, and no horizontal overflow at any panel width.
 *
 * Set DOCS_RENDER_SHOTS=<dir> to also save a screenshot of every hover,
 * completion detail, signature help and reference card.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';
import schemas from '../crates/modular/schemas.json';
import { test, expect, openUntitledBuffer } from './fixtures';
import { formatOutputMeta, paramMeta } from '../src/shared/dsl/paramRange';
import { dslModules } from '../src/shared/dsl/dslModuleDocs';
import { GLOBAL_ENTRIES, GLOBALS } from '../src/shared/dsl/globalDocs';
import {
    allExamples,
    chainNames,
    functionToReferenceEntry,
    type DocContent,
    type ReferenceEntry,
} from '../src/shared/dsl/referenceDocs';
import { requote } from '../src/lang/requote';
import {
    processSchemas,
    qualifiesForChain,
} from '../src/main/dsl/paramsSchema';

type Schema = (typeof schemas)[number];

const SHOTS = process.env.DOCS_RENDER_SHOTS;
const MODULES = schemas.filter(
    (m) => !m.name.startsWith('_') && m.name !== '$buffer',
);
/** The modules the DSL builds from others, listed beside `MODULES`. */
const DSL_MODULES = dslModules(schemas as never);
const CHAINABLE = new Set([
    ...processSchemas(schemas as never)
        .filter(qualifiesForChain)
        .map((s) => s.name),
    ...chainNames(DSL_MODULES).map((name) => `$${name}`),
]);
const DSL_MODULE_ENTRIES = DSL_MODULES.map(functionToReferenceEntry);

/** Text that means markdown reached the reader unrendered. */
const LEAKS: [string, RegExp][] = [
    ['table rule', /\|\s*:?-{3,}/],
    ['table row', /^\s*\|.*\|\s*$/m],
    ['heading', /(^|\n)\s*#{1,6}\s/],
    ['code fence', /```/],
    ['bold marker', /\*\*/],
    ['backtick outside code', /`/],
    ['raw link tag', /\{@link/],
    // A gate input's docs tell the reader to write `undefined` to unpatch it.
    ['undefined', /\bundefined\b(?! leaves it unpatched)/],
    ['NaN', /\bNaN\b/],
    ['object', /\[object /],
];

/** The chain path after `.`, e.g. `mi.chorus` for `$mi.chorus`. */
function chainPath(name: string): string {
    return name.replace(/^\$/, '');
}

function leaks(text: string): string[] {
    return LEAKS.filter(([, re]) => re.test(text)).map(([what]) => what);
}

function shotPath(...parts: string[]): string | undefined {
    if (!SHOTS) {
        return undefined;
    }
    const file = path.join(SHOTS, ...parts) + '.png';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
}

const safe = (name: string) => name.replace(/[^\w.-]+/g, '_');

/** Put `code` in the patch editor with the caret at `column` (1-based). */
async function setCode(page: Page, code: string, column: number) {
    await page.evaluate(
        (at) => {
            const ed = window.monaco.editor
                .getEditors()
                .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
            ed.setValue(at.code);
            ed.setPosition({ column: at.column, lineNumber: 1 });
            ed.focus();
        },
        { code, column },
    );
}

async function trigger(page: Page, action: string) {
    await page.evaluate((id) => {
        const ed = window.monaco.editor
            .getEditors()
            .find((e) => e.getModel()?.getLanguageId() === 'typescript')!;
        ed.trigger('e2e', id, {});
    }, action);
}

/**
 * The visible widget's rendered text, minus code blocks: the signature and
 * examples are code, where `|` and `undefined` are legitimate.
 */
async function widgetText(page: Page, selector: string): Promise<string> {
    return page
        .locator(selector)
        .first()
        .evaluate((el) => {
            const clone = el.cloneNode(true) as HTMLElement;
            clone
                .querySelectorAll('pre, .monaco-tokenized-source')
                .forEach((n) => n.remove());
            // Code may hold backticks of its own; any left after this sit
            // outside code.
            clone.querySelectorAll('code').forEach((n) => {
                n.textContent = n.textContent.replaceAll('`', '');
            });
            return clone.innerText;
        });
}

/**
 * Run `action` until `selector` shows: the TS worker can miss a request made
 * while it is still processing the previous edit.
 */
async function triggerUntilVisible(
    page: Page,
    action: string,
    selector: string,
) {
    const widget = page.locator(selector).first();
    for (let attempt = 0; attempt < 8; attempt++) {
        await trigger(page, action);
        try {
            await expect(widget).toBeVisible({ timeout: 2_500 });
            return;
        } catch {
            // Retry below.
        }
    }
    await expect(widget).toBeVisible();
}

async function captureWidget(
    page: Page,
    selector: string,
    expectText: string,
    shot: string | undefined,
): Promise<string> {
    const widget = page.locator(selector).first();
    await expect(widget).toBeVisible({ timeout: 20_000 });
    await expect(widget).toContainText(expectText, { timeout: 20_000 });
    if (shot) {
        // Let the widget finish fading in.
        await page.waitForTimeout(300);
        await widget.screenshot({ path: shot });
    }
    return widgetText(page, selector);
}

const HOVER = '.monaco-hover:not(.hidden)';
const SUGGEST_DETAILS = '.suggest-details-container .suggest-details';
const SIGNATURE = '.parameter-hints-widget.visible';

function expectedMetas(module: Schema): string[] {
    const metas: string[] = [];
    for (const name of Object.keys(module.paramsSchema.properties ?? {})) {
        const meta = paramMeta(module, name);
        if (meta) {
            metas.push(`(${meta})`);
        }
    }
    return metas;
}

/** Whether a module takes a `config`: only one with non-positional params does. */
function hasConfig(module: Schema): boolean {
    const positional = new Set(module.positionalArgs.map(({ name }) => name));
    return Object.keys(module.paramsSchema.properties ?? {}).some(
        (name) => !positional.has(name),
    );
}

/** Globals with type params, e.g. `$cartesian<A extends unknown[][]>`. */
const GENERIC = new Set(
    GLOBALS.filter((fn) => /^[^(]*</.test(fn.declarations[0])).map(
        (fn) => functionToReferenceEntry(fn).name,
    ),
);

/** Globals that are values, which a card names without a call. */
const VALUES = new Set(
    GLOBAL_ENTRIES.filter((g) => g.signature === g.name).map((g) => g.name),
);

/** The text of `name`'s card heading, from its start. */
function headingOf(name: string): RegExp {
    const escaped = name.replace(/[.$]/g, '\\$&');
    return new RegExp(VALUES.has(name) ? `^${escaped}$` : `^${escaped}\\(`);
}

/** Each `meta` among `docs`, as `(meta)`. */
const metasOf = (docs: { meta?: string }[]): string[] =>
    docs.flatMap(({ meta }) => (meta ? [`(${meta})`] : []));

/** The ranges and defaults a DSL function's hover shows: its params' and
 *  return's. */
const functionMetas = (fn: ReferenceEntry): string[] =>
    metasOf([...fn.params, ...(fn.returns ? [fn.returns] : [])]);

/** What the editor shows for one module or global. */
interface EditorSpec {
    name: string;
    /** Text the hover and completion details show once loaded. */
    anchor: string;
    /** Ranges and defaults the hover shows, each as `(meta)`. */
    hoverMetas: string[];
    chainable: boolean;
    /** Each signature-help stop: the param it names and the range it shows. */
    signatures: { param: string; meta?: string }[];
}

/**
 * Arguments a hover needs to show a module's main form: `$cycle` also has one
 * for kits, which takes no `lanes`.
 */
const HOVER_ARGS: Record<string, string> = { $cycle: '$`c4 e4`' };

const EDITOR_SPECS: EditorSpec[] = [
    ...MODULES.map((module): EditorSpec => {
        const main = module.outputs.find((o) => o.default) ?? module.outputs[0];
        const outMeta = main && formatOutputMeta(main);
        return {
            anchor: module.name.split('.').pop()!,
            chainable: CHAINABLE.has(module.name),
            hoverMetas: [
                ...expectedMetas(module),
                ...(outMeta ? [`(${outMeta})`] : []),
            ],
            name: module.name,
            signatures: [
                ...module.positionalArgs.map(({ name }) => ({
                    meta: paramMeta(module, name),
                    param: name,
                })),
                ...(hasConfig(module) ? [{ param: 'config' }] : []),
            ],
        };
    }),
    ...[...DSL_MODULE_ENTRIES, ...GLOBAL_ENTRIES].map((fn): EditorSpec => ({
        anchor: fn.name,
        chainable: CHAINABLE.has(fn.name),
        hoverMetas: functionMetas(fn),
        name: fn.name,
        // A rest param typed by a type param infers an empty tuple with
        // no arguments, so signature help names no param.
        signatures: fn.params
            .filter((p) => !(p.rest && GENERIC.has(fn.name)))
            .map((p) => ({ meta: p.meta, param: p.name })),
    })),
];

/** One card a Docs panel tab lists, with the ranges it must show. */
interface CardSpec {
    name: string;
    docs: DocContent;
    metas: string[];
}

const TABS: { tab: string; cards: CardSpec[] }[] = [
    {
        cards: [
            ...MODULES.map((m) => ({
                docs: m.docs,
                metas: expectedMetas(m),
                name: m.name,
            })),
            ...DSL_MODULE_ENTRIES.map((m) => ({
                docs: m.docs,
                metas: functionMetas(m),
                name: m.name,
            })),
        ],
        tab: 'Modules',
    },
    {
        cards: GLOBAL_ENTRIES.map((g) => ({
            docs: g.docs,
            metas: [...functionMetas(g), ...metasOf(g.returns?.members ?? [])],
            name: g.name,
        })),
        tab: 'Globals',
    },
];

test.describe('docs render', () => {
    test.setTimeout(60 * 60_000);

    test('editor hover, completion and signature help', async ({ window }) => {
        await openUntitledBuffer(window);
        if (SHOTS) {
            // Screenshots show each widget's whole content, not its
            // scrolled first screen.
            await window.addStyleTag({
                content:
                    '.monaco-hover, .monaco-hover-content, .monaco-hover .monaco-scrollable-element, .suggest-details, .suggest-details .monaco-scrollable-element, .parameter-hints-widget, .parameter-hints-widget .monaco-scrollable-element { max-height: none !important; height: auto !important; }',
            });
        }
        const failures: string[] = [];
        const check = (where: string, text: string) => {
            const found = leaks(text);
            if (found.length > 0) {
                failures.push(`${where}: ${found.join(', ')}`);
            }
        };

        for (const spec of EDITOR_SPECS) {
            const { name, anchor } = spec;
            const shotName = safe(name);

            // Hover on the factory.
            await setCode(
                window,
                `${name}(${HOVER_ARGS[name] ?? ''})`,
                name.length,
            );
            await triggerUntilVisible(window, 'editor.action.showHover', HOVER);
            const hover = await captureWidget(
                window,
                HOVER,
                anchor,
                shotPath('hover', shotName),
            );
            check(`${name} hover`, hover);
            for (const meta of spec.hoverMetas) {
                // The hover renders inline code, so its text has no backticks.
                if (!hover.includes(meta.replaceAll('`', ''))) {
                    failures.push(`${name} hover: missing ${meta}`);
                }
            }
            await window.keyboard.press('Escape');

            // Hover on the chain form.
            if (spec.chainable) {
                const code = `$saw('c3').${chainPath(name)}()`;
                await setCode(window, code, code.length - 2);
                await triggerUntilVisible(
                    window,
                    'editor.action.showHover',
                    HOVER,
                );
                const text = await captureWidget(
                    window,
                    HOVER,
                    'Chain through',
                    shotPath('hoverChain', shotName),
                );
                check(`${name} chain hover`, text);
                await window.keyboard.press('Escape');
            }

            // Completion details.
            await setCode(window, name, name.length + 1);
            await triggerUntilVisible(
                window,
                'editor.action.triggerSuggest',
                '.suggest-widget.visible',
            );
            const detailsVisible = await window
                .locator(SUGGEST_DETAILS)
                .isVisible();
            if (!detailsVisible) {
                await trigger(window, 'toggleSuggestionDetails');
            }
            const details = await captureWidget(
                window,
                SUGGEST_DETAILS,
                anchor,
                shotPath('completion', shotName),
            );
            check(`${name} completion`, details);
            await window.keyboard.press('Escape');

            // Signature help at each param in turn.
            for (const [i, { param, meta }] of spec.signatures.entries()) {
                // Placeholder arguments: a run of empty ones stops TS
                // offering signature help.
                const code = `${name}(${'0, '.repeat(i)}`;
                await setCode(window, code, code.length + 1);
                await triggerUntilVisible(
                    window,
                    'editor.action.triggerParameterHints',
                    SIGNATURE,
                );
                const text = await captureWidget(
                    window,
                    SIGNATURE,
                    param,
                    shotPath('signature', `${shotName}-${i}-${param}`),
                );
                check(`${name} signature ${param}`, text);
                if (meta && !text.includes(`(${meta})`)) {
                    failures.push(
                        `${name} signature ${param}: missing (${meta})`,
                    );
                }
                await window.keyboard.press('Escape');
            }
        }

        expect(failures, failures.join('\n')).toEqual([]);
    });

    // At the bottom the docs share the editor column, so a wider sidebar
    // narrows them; in the sidebar they take its width.
    // Each width also takes a quote style; `single` is the one the schema's
    // sources are written in, so its cards must show them exactly.
    for (const { label, docsLocation, sidebarWidth, wide, quotes } of [
        {
            label: 'wide',
            docsLocation: 'bottom',
            quotes: 'single',
            sidebarWidth: 160,
            wide: true,
        },
        {
            label: 'narrow',
            docsLocation: 'bottom',
            quotes: 'backtick',
            sidebarWidth: 1320,
            wide: false,
        },
        {
            label: 'sidebar',
            docsLocation: 'sidebar',
            quotes: 'double',
            sidebarWidth: 160,
            wide: false,
        },
    ] as const) {
        test(`docs cards at ${label} width`, async ({ window }) => {
            await window.evaluate(
                async ({ location, quoteStyle, width }) => {
                    await window.electronAPI.config.write({
                        docsLocation: location,
                        prettier: { quotes: quoteStyle },
                    });
                    localStorage.setItem(
                        'modular_sidebar_width',
                        String(width),
                    );
                },
                {
                    location: docsLocation,
                    quoteStyle: quotes,
                    width: sidebarWidth,
                },
            );
            await window.setViewportSize({ height: 1000, width: 1600 });
            await window.reload();
            await window.waitForLoadState('networkidle');
            await window.getByRole('button', { name: 'Docs' }).click();
            const docs = window.locator('.docs-panel');
            const search = docs.locator('input[type="search"], input').first();

            const failures: string[] = [];
            for (const { tab, cards } of TABS) {
                await docs.getByRole('button', { name: tab }).click();
                for (const spec of cards) {
                    await search.fill('');
                    await search.fill(spec.name);
                    const card = docs
                        .locator('.module-card')
                        .filter({
                            has: window.locator('h3 code', {
                                hasText: headingOf(spec.name),
                            }),
                        })
                        .first();
                    // Exact name matches lead the results; bring the list to its
                    // top so the virtualizer mounts that card.
                    await expect(async () => {
                        await docs.evaluate((el) => {
                            el.scrollTop = 0;
                            el.querySelectorAll('*').forEach((n) => {
                                if (n.scrollTop > 0) n.scrollTop = 0;
                            });
                        });
                        await expect(card).toBeVisible({ timeout: 1_000 });
                    }).toPass({ timeout: 15_000 });
                    const text = await card.evaluate((el) => {
                        const clone = el.cloneNode(true) as HTMLElement;
                        clone
                            .querySelectorAll('pre, .code-example-editor')
                            .forEach((n) => n.remove());
                        clone.querySelectorAll('code').forEach((n) => {
                            n.textContent = n.textContent.replaceAll('`', '');
                        });
                        return clone.innerText;
                    });
                    if (!text.includes(spec.docs.summary)) {
                        failures.push(`${spec.name}: summary missing`);
                    }
                    const examples = allExamples(spec.docs);
                    if (
                        (await card.locator('pre').count()) !== examples.length
                    ) {
                        failures.push(`${spec.name}: examples not all shown`);
                    }
                    // Each example shows its source, in editor colours.
                    const colored = await expect
                        .poll(() =>
                            card.evaluate((el) =>
                                [...el.querySelectorAll('pre')].every((pre) =>
                                    pre.querySelector('[class^="mtk"]'),
                                ),
                            ),
                        )
                        .toBe(true)
                        .then(
                            () => true,
                            () => false,
                        );
                    if (!colored) {
                        failures.push(`${spec.name}: examples not colourized`);
                    }
                    const codes = examples.map((e) =>
                        quotes === 'single' ? e.code : requote(e.code, quotes),
                    );
                    const texts = await card.evaluate((el) =>
                        [...el.querySelectorAll('pre')].map((pre) =>
                            pre.innerText.trimEnd(),
                        ),
                    );
                    for (const code of codes) {
                        if (!texts.includes(code)) {
                            failures.push(
                                `${spec.name}: example text differs from its source`,
                            );
                        }
                    }
                    const tables = spec.docs.sections.filter((s) => s.table);
                    if (
                        (await card.locator('table.doc-table').count()) !==
                        tables.length
                    ) {
                        failures.push(`${spec.name}: tables not all shown`);
                    }
                    if (tables.length > 0) {
                        // Wide cards show the header row; narrow ones stack rows
                        // under their keys instead.
                        const headerShown = await card
                            .locator('table.doc-table thead')
                            .first()
                            .isVisible();
                        if (headerShown !== wide) {
                            failures.push(
                                `${spec.name}: table ${headerShown ? 'not stacked' : 'stacked'} at ${label} width`,
                            );
                        }
                    }
                    const found = leaks(text);
                    if (found.length > 0) {
                        failures.push(`${spec.name}: ${found.join(', ')}`);
                    }
                    // Cards render inline code and keep numbers on the line
                    // of their unit, so the text has no backticks and a
                    // no-break space before each unit.
                    const spaced = text.replaceAll('\u00a0', ' ');
                    for (const meta of spec.metas) {
                        const bare = meta.slice(1, -1).replaceAll('`', '');
                        if (!spaced.includes(bare)) {
                            failures.push(`${spec.name}: missing ${bare}`);
                        }
                    }
                    const overflow = await card.evaluate(
                        (el) => el.scrollWidth - el.clientWidth,
                    );
                    if (overflow > 1) {
                        failures.push(
                            `${spec.name}: overflows by ${overflow}px`,
                        );
                    }
                    const shot = shotPath(
                        `${tab.toLowerCase()}-${label}`,
                        safe(spec.name),
                    );
                    if (shot) {
                        await card.screenshot({ path: shot });
                    }
                }
            }
            expect(failures, failures.join('\n')).toEqual([]);
        });
    }
});
