import { describe, expect, test } from 'vitest';
import {
    isIdentifier,
    isNode,
    LineIndex,
    parseShoreline,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import schemas from '@modular/core/schemas.json';
import { buildDeclarations } from '../../../main/dsl/typescriptLibGen';
import { outputName } from '../../../main/dsl/outputNames';
import {
    docsPageUri,
    lookupDocsTargetAtPosition,
    lookupDocsTargetByName,
    parseDocsPageUri,
} from '../docsIndex';
import { dslModules } from '../dslModuleDocs';
import { GLOBAL_ENTRIES } from '../globalDocs';
import {
    CLOCK_GLOBAL,
    CLOCK_MODULE,
    qualifiedMultiOutputInterfaceName,
} from '../libTypeNames';
import { functionName } from '../referenceDocs';
import { DOCS_ALIASES, DSL_TYPE_NAMES } from '../typeDocs';
import { VIDEO_CHAIN, VIDEO_DOCS } from '../videoDocs';
import { page } from './docsPageName';

const { docsIndex, libSource } = buildDeclarations(schemas);
const libLines = new LineIndex(libSource);

/** JavaScript's own names, and the DSL's internal ones: no page covers them. */
const NO_PAGE = new Set(['Array', 'Console', 'console']);

/** Whether no page covers the name at `path`. Arrays' `pipe` is the DSL's own. */
const isOffPage = (path: readonly string[]) =>
    NO_PAGE.has(path[0]) && !(path[0] === 'Array' && path.length > 1);

const pageAt = (offset: number) => {
    const { line, character } = libLines.positionAt(offset);
    return page(
        lookupDocsTargetAtPosition(docsIndex, libLines, line, character),
    );
};

const pageOf = (name: string) => page(lookupDocsTargetByName(docsIndex, name));

/** Every page, card and entry the Docs panel shows. */
const DOCS_PAGES = new Set([
    ...DSL_TYPE_NAMES.map((name) => `type ${name}`),
    ...schemas
        .filter((s) => !s.name.startsWith('_'))
        .map((s) => `module ${s.name}`),
    ...dslModules(schemas).map((fn) => `module ${functionName(fn)}`),
    `module ${CLOCK_GLOBAL}`,
    ...schemas.flatMap((s) => {
        const segments = s.name.split('.');
        return segments
            .slice(1)
            .map((_, i) => `namespace ${segments.slice(0, i + 1).join('.')}`);
    }),
    ...GLOBAL_ENTRIES.map((e) => `global ${e.name}`),
    'video $v',
    ...VIDEO_DOCS.map((d) => `video $v.${d.name}`),
    ...VIDEO_CHAIN.map((d) => `video .${d.name}`),
]);

const DECLARATIONS = new Set([
    'ClassDeclaration',
    'FunctionDeclaration',
    'TSDeclareFunction',
    'TSInterfaceDeclaration',
    'TSModuleDeclaration',
    'TSTypeAliasDeclaration',
    'VariableDeclarator',
]);

const MEMBERS = new Set([
    'MethodDefinition',
    'PropertyDefinition',
    'TSAbstractMethodDefinition',
    'TSAbstractPropertyDefinition',
    'TSDeclareMethod',
    'TSMethodSignature',
    'TSPropertySignature',
]);

interface Declared {
    kind: 'declaration' | 'member' | 'param';
    /** The names it is in, outermost first, then its own. */
    path: string[];
    start: number;
}

/** Every name the lib declares. */
function declaredNames(): Declared[] {
    const { program } = parseShoreline(libSource, { cache: false });
    const found: Declared[] = [];
    const paths = new Map<ShorelineNode, string[]>();
    walkAst(program, (node, parent, key) => {
        const outer = (parent && paths.get(parent)) ?? [];
        const named = (kind: Declared['kind'], name: unknown) => {
            if (!isNode(name) || !isIdentifier(name)) {
                return outer;
            }
            const path = [...outer, name.name];
            found.push({ kind, path, start: name.start });
            return path;
        };
        const isGlobalBlock =
            node.type === 'TSModuleDeclaration' &&
            isNode(node.id) &&
            isIdentifier(node.id) &&
            node.id.name === 'global';
        if (DECLARATIONS.has(node.type) && !isGlobalBlock) {
            paths.set(
                node,
                named('declaration', 'id' in node ? node.id : null),
            );
        } else if (MEMBERS.has(node.type)) {
            paths.set(node, named('member', 'key' in node ? node.key : null));
        } else if (key === 'params' || key === 'parameters') {
            paths.set(
                node,
                named(
                    'param',
                    node.type === 'RestElement' ? node.argument : node,
                ),
            );
        } else {
            paths.set(node, outer);
        }
    });
    return found;
}

describe('the generated index', () => {
    const declared = declaredNames();

    test('the lib parses without recovery', () => {
        const parsed = parseShoreline(libSource, { cache: false });
        expect(parsed.diagnostics).toEqual([]);
        expect(parsed.broken).toEqual([]);
    });

    test('every declaration, member and parameter is on a page, but for the skip list', () => {
        for (const [kind, least] of [
            ['declaration', 300],
            ['member', 1000],
            ['param', 1000],
        ] as const) {
            const of = declared.filter((d) => d.kind === kind);
            expect(of.length, kind).toBeGreaterThan(least);
        }
        const without = declared.filter((d) => pageAt(d.start) === null);
        expect(
            without
                .filter((d) => !isOffPage(d.path))
                .map((d) => d.path.join('.')),
        ).toEqual([]);
        expect(new Set(without.map((d) => d.path[0]))).toEqual(NO_PAGE);
    });

    test('every entry and every symbol names a page the Docs panel has', () => {
        const pages = [
            ...docsIndex.entries.map((e) => e.page),
            ...Object.values(docsIndex.bySymbol),
        ].map(page);
        expect(pages.filter((p) => !DOCS_PAGES.has(p!))).toEqual([]);
    });

    test('every page but a title that names nothing is reachable', () => {
        const reached = new Set(docsIndex.entries.map((e) => page(e.page)));
        expect([...DOCS_PAGES].filter((p) => !reached.has(p))).toEqual([
            'type Multi-output modules',
            'type Track labels',
        ]);
    });

    test('every {@link} leads to a page', () => {
        const links = [...libSource.matchAll(/\{@link ([^}|\n]+)/g)].map((m) =>
            m[1].trim(),
        );
        expect(links.length).toBeGreaterThan(100);
        expect(links.filter((name) => pageOf(name) === null)).toEqual([]);
        expect(pageOf('Poly<Signal>')).toBe('type Poly<Signal>');
        expect(pageOf('CollectionWithRange.range')).toBe(
            'type CollectionWithRange',
        );
    });

    test('an entry names the type its declaration extends', () => {
        const { program } = parseShoreline(libSource, { cache: false });
        const bases = new Map<string, string | undefined>();
        for (const { base, name } of docsIndex.entries) {
            bases.set(name, bases.get(name) ?? base);
        }
        const wrong: string[] = [];
        let checked = 0;
        walkAst(program, (node, parent, key) => {
            if (!parent || (key !== 'superClass' && key !== 'extends')) {
                return;
            }
            const base =
                node.type === 'TSExpressionWithTypeArguments'
                    ? node.expression
                    : node;
            if (!isNode(base) || !isIdentifier(base)) {
                return;
            }
            const owner = docsIndex.entries.findLast(
                (e) => e.start <= parent.start && e.end >= parent.end,
            )!.name;
            const namespace = owner.slice(0, owner.lastIndexOf('.') + 1);
            checked += 1;
            if (
                ![base.name, namespace + base.name].includes(bases.get(owner)!)
            ) {
                wrong.push(`${owner} extends ${base.name}`);
            }
        });
        expect(wrong).toEqual([]);
        expect(checked).toBeGreaterThan(50);
    });
});

describe('a position', () => {
    test("every output is on its module's page", () => {
        const aliases = new Map(
            docsIndex.entries.map((e) => [e.name, e] as const),
        );
        for (const schema of schemas) {
            if (
                schema.outputs.length <= 1 ||
                (schema.name.startsWith('_') && schema.name !== CLOCK_MODULE)
            ) {
                continue;
            }
            const alias = aliases.get(
                qualifiedMultiOutputInterfaceName(schema),
            )!;
            for (const output of schema.outputs) {
                const member = `_${outputName(output.name)}: `;
                const at = libSource.indexOf(member, alias.start);
                expect(at, `${schema.name} ${member}`).toBeGreaterThan(0);
                expect(at, `${schema.name} ${member}`).toBeLessThan(alias.end);
                expect(pageAt(at)).toBe(
                    `module ${schema.name === CLOCK_MODULE ? CLOCK_GLOBAL : schema.name}`,
                );
            }
        }
    });

    test("every param of a factory and a chain method is on its module's page", () => {
        const modules = new Map(
            schemas.flatMap(({ name }): [string, string][] => {
                const segments = name.slice(1).split('.');
                const namespace = segments
                    .slice(0, -1)
                    .map((s) => s[0].toUpperCase() + s.slice(1))
                    .join('');
                return [
                    [name, name],
                    [`ModuleChain${namespace}.${segments.at(-1)}`, name],
                ];
            }),
        );
        const checked = new Set<string>();
        const wrong: string[] = [];
        for (const { path, start } of declaredNames()) {
            const owner = [2, 1]
                .filter((length) => length < path.length)
                .map((length) => path.slice(0, length).join('.'))
                .find((name) => modules.has(name));
            // A namespace's own value, on a card of its own.
            if (!owner || (path[0] === '$enosc' && path[1] === 'scale')) {
                continue;
            }
            checked.add(owner);
            if (pageAt(start) !== `module ${modules.get(owner)}`) {
                wrong.push(path.join('.'));
            }
        }
        expect(wrong).toEqual([]);
        expect(checked).toContain('$mi.chorus');
        expect(checked).toContain('ModuleChain.lpf');
        expect(checked).toContain('ModuleChainMi.chorus');
        expect(checked.size).toBeGreaterThan(250);
    });

    test('a member of an options type is on the page of that type', () => {
        for (const [type, member] of [
            ['TrackOptions', 'gain'],
            ['TrackOptions', 'pan'],
            ['BusTrackOptions', 'spread'],
        ]) {
            const at = libSource.indexOf(
                `  ${member}?:`,
                libSource.indexOf(`interface ${type} {`),
            );
            expect(pageAt(at + 2)).toBe(`type ${type}`);
        }
    });

    test('anywhere in a declaration is on its page, and outside is on none', () => {
        const saw = docsIndex.entries.find((e) => e.name === '$saw')!;
        for (const at of [saw.start, (saw.start + saw.end) >> 1, saw.end - 1]) {
            expect(pageAt(at)).toBe('module $saw');
        }
        expect(pageAt(saw.start - 1)).not.toBe('module $saw');
        expect(pageAt(saw.end)).not.toBe('module $saw');
        expect(pageAt(0)).toBeNull();
        expect(pageAt(libSource.length - 1)).toBeNull();
    });
});

describe('a name', () => {
    test.each([
        ['$sine', 'module $sine'],
        ['$delay', 'module $delay'],
        ['$mi', 'namespace $mi'],
        ['$setTempo', 'global $setTempo'],
        ['Collection', 'type Collection'],
        ['ModuleChain.lpf', 'module $lpf'],
        ['ModuleChainMi.chorus', 'module $mi.chorus'],
        ['ModuleChainMi', 'namespace $mi'],
        ['Collection.lpf', 'module $lpf'],
        ['Collection.track', 'type Collection'],
        ['Pattern.fast', 'type Pattern'],
        ['Pattern.trans', 'type Pattern'],
        ['Pattern.shift', 'type Pattern'],
        ['Shift', 'type Pattern'],
        ['Pattern.cycle', 'module $cycle'],
        ['KitPattern.cycle', 'module $cycle'],
        ['CycleConfig', 'module $cycle'],
        ['KitCycleConfig', 'module $cycle'],
        ['Pattern.groove', 'type Pattern'],
        ['LpfOutputs.hpf', 'module $hpf'],
        ['$enosc.concat', 'module $enosc'],
        ['Array.pipe', 'type Collection'],
        ['Poly', 'type Poly<Signal>'],
        ['Bus.track', 'type Bus'],
        ['LpfOutputs._24db', 'module $lpf'],
        ['$tr808.HiHatOutputs', 'module $tr808.hiHat'],
        ['_clockOutputs', 'module $clock'],
        ['$phase.mirror', 'type PhaseWarp'],
        ['$v.osc', 'video $v.osc'],
        ['$scopeXY', 'video $v.scopeXY'],
        ['VideoFile._playhead', 'type VideoFile'],
        ['VideoSignal.hsv', 'video .hsv'],
        ['`$sine`', 'module $sine'],
    ])('%s is on %s', (name, expected) => {
        expect(pageOf(name)).toBe(expected);
    });

    test('a name no docs cover is on no page', () => {
        for (const name of [
            '__TrackBinding',
            'Internal.thing',
            'ModuleChainNowhere.chorus',
            'constructor',
            CLOCK_MODULE,
            ...NO_PAGE,
        ]) {
            expect(pageOf(name), name).toBeNull();
        }
    });

    test('a member leads where its declaration does', () => {
        const wrong = declaredNames()
            .filter(
                ({ kind, path }) =>
                    kind === 'member' && path.length === 2 && !isOffPage(path),
            )
            .filter(
                ({ path, start }) => pageOf(path.join('.')) !== pageAt(start),
            )
            .map(({ path }) => path.join('.'));
        expect(wrong).toEqual([]);
    });

    test('every alias leads to the page it names', () => {
        for (const [name, target] of Object.entries(DOCS_ALIASES)) {
            expect(pageOf(name)).toBe(page(target));
        }
    });
});

test('a page URI gives its page back', () => {
    for (const { page: target } of docsIndex.entries) {
        const uri = docsPageUri(target);
        expect(parseDocsPageUri(uri)).toEqual(target);
        expect(parseDocsPageUri(uri.replace('///', '/'))).toEqual(target);
    }
    expect(parseDocsPageUri('file:///patch.sl')).toBeNull();
    expect(parseDocsPageUri('shoreline-docs-page:///nowhere/x')).toBeNull();
    expect(parseDocsPageUri('shoreline-docs-page:///module/')).toBeNull();
    expect(
        parseDocsPageUri('shoreline-docs-page:///module/%E0%A4%A'),
    ).toBeNull();
});
