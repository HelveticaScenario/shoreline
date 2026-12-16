import {
    buildScopes,
    isIdentifier,
    isNode,
    isTrackStatement,
    namesIn,
    parseShoreline,
    unusedName,
    type Identifier,
    type ShorelineNode,
} from '@shoreline/lang';

/**
 * Handcrafted idiomatic `.sl2` rewrites for examples that use constructs
 * removed or redesigned in `.sl2` (`$cycle`, `.cycle()`, top-level `for..of`,
 * `$deferred` feedback, multi-statement `$v.buffer` ping-pong, top-level destructuring).
 */
export const MANUAL_SL2_REWRITES: Readonly<Record<string, string>> = {
    '$cycle: Swung hats over a straight bass': [
        '~groove: $setGroove($swing(0.6))',
        '~hats: $`c5*8`',
        '~bass: $`c2*4`.groove(0)',
        "noise: $noise('white')",
        '  .amp($perc(~hats, { decay: 0.05 }))',
        '  .amp(~hats._velocity)',
        "melody: $saw(~bass).lpf('c4', 1).amp($adsr(~bass))",
    ].join('\n'),

    '$groove: Shuffled eighths with soft offbeats': [
        '~g: $groove({',
        '  timing: [0, 0.3],',
        '  velocity: [1, 0.6],',
        '  grid: 8,',
        '})',
        '~seq: $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(~g).velocity(~g._velocity)',
        'melody: $sine(~seq).amp($adsr(~seq)).amp(~seq._velocity)',
    ].join('\n'),

    'Pattern.cycle': '~seq: $`c e g`.ribbon(0, 2)',

    'Collection: 4': [
        '~chord: {',
        "  const c = $saw('c3:m7')",
        '  for (const voice of c) voice.scope() // one voice at a time',
        '  c',
        '}',
    ].join('\n'),

    'DeferredCollection: 1': [
        'lead: {',
        '  const fb = $deferred()',
        "  const echo = $noise('white').add(fb.amp(3)).delay(0.25)",
        '  fb.set(echo)',
        '  echo',
        '}',
    ].join('\n'),

    '$deferred: Noise feeding back through a delay': [
        'noise: {',
        '  const fb = $deferred()',
        "  const echoed = $delay($noise('white').amp(fb[0]), 0.25)",
        '  fb.set(echoed)',
        '  echoed',
        '}',
    ].join('\n'),

    "declarations: const [low, high] = $saw(['c3', 'e3', 'g3', 'b3']).chunk(2)":
        [
            "~chunks: $saw(['c3', 'e3', 'g3', 'b3']).chunk(2)",
            'sound: ~chunks[0].track({ pan: -5 })',
            'sound2: ~chunks[1].track({ pan: 5 })',
        ].join('\n'),

    "declarations: const voices = $c($sine('c3'), $sine('e3'), $sine('g3'))": [
        "~voices: $c($sine('c3'), $sine('e3'), $sine('g3'))",
        'keys: ~voices.amp(0.5)',
        '~scoped: {',
        '  for (const v of ~voices) v.scope()',
        '}',
        '~arr: [...~voices]',
        '~first: ~voices[0]',
    ].join('\n'),

    'declarations: melody: $`c4 e4 g4`.cycle({ ribbon: [0, 2] }).saw()':
        'melody: $`c4 e4 g4`.ribbon(0, 2).saw()',
};

function inferBindingBase(stmtText: string): string {
    const trimmed = stmtText.trim();
    if (/^\$setTempo\b/.test(trimmed)) return 'tempo';
    if (/^\$setGroove\b/.test(trimmed)) return 'groove';
    if (/^\$setTimeSignature\b/.test(trimmed)) return 'timeSig';
    if (/^\$setMainGain\b/.test(trimmed)) return 'mainGain';
    if (/^\$setEndOfChainCb\b/.test(trimmed)) return 'master';
    if (/^\$scopeXY\b/.test(trimmed)) return 'xy';
    if (/^\$v\./.test(trimmed) || /\.out\s*\(/.test(trimmed)) return 'video';
    if (/\.scope\s*\(/.test(trimmed)) return 'view';
    if (/^['"`]/.test(trimmed)) return 'val';
    if (/^\$`/.test(trimmed)) return 'pat';
    return 'expr';
}

/**
 * Rewrites a valid `.sl` documentation or guide example into `.sl2`.
 * Converts top-level `const`, `function`, and bare expression statements into
 * `~name:` label bindings and rewrites every reference to those bindings to
 * `~name` (expanding shorthand properties like `{ playhead }` to
 * `{ playhead: ~playhead }`).
 */
export function rewriteSlToSl2(source: string, title?: string): string {
    if (title && Object.hasOwn(MANUAL_SL2_REWRITES, title)) {
        return MANUAL_SL2_REWRITES[title];
    }

    const parsed = parseShoreline(source, { cache: false, dialect: 'sl' });
    const body = parsed.program.body;
    const scopes = buildScopes(parsed.program);
    const taken = new Set<string>(namesIn(parsed.program));

    // Group imperative video buffer write / feedback patches into a single `~video: { ... }` block.
    const hasWriteStmt = body.some(
        (s) =>
            s.type === 'ExpressionStatement' &&
            /\.(write|set)\s*\(/.test(source.slice(s.start, s.end)),
    );
    if (hasWriteStmt && !body.some(isTrackStatement)) {
        const indented = source
            .split('\n')
            .map((line) => (line.trim() === '' ? '' : `  ${line}`))
            .join('\n');
        const name = unusedName('video', taken, '', 1);
        return `~${name}: {\n${indented}\n}`;
    }

    const edits: { start: number; end: number; text: string }[] = [];
    const convertedIds: Identifier[] = [];

    for (const stmt of body) {
        if (isTrackStatement(stmt)) {
            continue;
        }
        if (stmt.type === 'VariableDeclaration') {
            const decls = (stmt as unknown as { declarations: ShorelineNode[] })
                .declarations;
            if (decls.length === 1) {
                const decl = decls[0] as unknown as {
                    id: ShorelineNode & {
                        name?: string;
                        typeAnnotation?: ShorelineNode;
                    };
                    init: ShorelineNode | null;
                };
                if (isIdentifier(decl.id) && decl.init) {
                    const name = decl.id.name;
                    convertedIds.push(decl.id);
                    const typeAnn = decl.id.typeAnnotation
                        ? source
                              .slice(
                                  decl.id.typeAnnotation.start,
                                  decl.id.typeAnnotation.end,
                              )
                              .replace(/^:\s*/, '')
                        : null;
                    if (typeAnn) {
                        edits.push({
                            end: decl.init.start,
                            start: stmt.start,
                            text: `~${name}: (`,
                        });
                        edits.push({
                            end: decl.init.end,
                            start: decl.init.end,
                            text: `) satisfies ${typeAnn}`,
                        });
                    } else {
                        edits.push({
                            end: decl.init.start,
                            start: stmt.start,
                            text: `~${name}: `,
                        });
                    }
                    continue;
                }
            }
        }
        if (stmt.type === 'FunctionDeclaration') {
            const fn = stmt as unknown as {
                id: Identifier | null;
                params: ShorelineNode[];
                body: ShorelineNode;
                returnType?: ShorelineNode;
                typeParameters?: ShorelineNode;
            };
            if (fn.id) {
                convertedIds.push(fn.id);
                const sigStart = fn.typeParameters
                    ? fn.typeParameters.start
                    : source.indexOf('(', fn.id.end);
                edits.push({
                    end: sigStart,
                    start: stmt.start,
                    text: `~${fn.id.name}: `,
                });
                edits.push({
                    end: fn.body.start,
                    start: fn.body.start,
                    text: '=> ',
                });
                continue;
            }
        }
        if (stmt.type === 'ExpressionStatement' && isNode(stmt.expression)) {
            const exprText = source.slice(
                stmt.expression.start,
                stmt.expression.end,
            );
            const base = inferBindingBase(exprText);
            const name = unusedName(base, taken, '', 1);
            taken.add(name);
            edits.push({
                end: stmt.start,
                start: stmt.start,
                text: `~${name}: `,
            });
            continue;
        }
    }

    // Rewrite every reference to converted top-level bindings to `~name`.
    for (const id of convertedIds) {
        const binding = scopes.root.bindings.get(id.name);
        if (!binding) {
            continue;
        }
        for (const ref of scopes.references(binding)) {
            const parent = scopes.parentOf(ref);
            const isShorthand =
                parent?.type === 'Property' &&
                (parent as unknown as { shorthand?: boolean }).shorthand ===
                    true &&
                (parent as unknown as { value?: ShorelineNode }).value === ref;
            edits.push({
                end: ref.end,
                start: ref.start,
                text: isShorthand
                    ? `${ref.name}: ~${ref.name}`
                    : `~${ref.name}`,
            });
        }
    }

    if (edits.length === 0) {
        return source;
    }

    let out = source;
    for (const edit of [...edits].sort(
        (a, b) => b.start - a.start || b.end - a.end,
    )) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}
