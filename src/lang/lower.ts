import { SpanMapFeature, type SpanMapSegment } from 'typescript-7/ast';
import {
    isInlineBindingExpression,
    isInvalidPatternQuote,
    isTrackStatement,
    outerRange,
    type InlineBindingExpression,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
} from './ast';
import { BrokenNames, writeBrokenText } from './brokenText';
import { typeIsReadEarly } from './bindingUses';
import type { AnalyzedBinding, HoistTarget } from './hoistAnalysis';
import type { BrokenStatement, ParseResult } from './parser';
import { buildScopes, type ScopeIndex } from './scope';
import {
    sl2ConstBinding,
    sl2GlobalCall,
    type Sl2ConstBinding,
    type Sl2GlobalCall,
} from './sl2TopLevel';
import {
    LET_DECL_FEATURES,
    PatchSpanMap,
    SL_BIND_FN,
    SL_EXPECTED_TYPE,
    SL_IN_FN,
    SL_MIXER_FN,
    SL_SLOT_FN,
    SL_TRACK_FN,
    SL_VOID_FN,
    SpanEmitter,
    trackValueName,
} from './spanEmitter';
import {
    extractTopLevelDeclaredNames,
    isTrackSlotKind,
    type PatchDocumentTree,
    type PatchSlotNode,
} from './slotTree';
import { trackMixerOf, trackTypeOf } from './trackTypes';
import type { TrackLabel } from './trackLabels';
import {
    backtickedPattern,
    validateShorelineAst,
    type ValidationResult,
} from './validator';

export {
    SHORELINE_PRELUDE_DTS,
    SL_BIND_FN,
    SL_IN_FN,
    SL_MIXER_FN,
    SL_SLOT_FN,
    SL_TRACK_FN,
    SL_VOID_FN,
    projectOriginalPosition,
} from './spanEmitter';
import { resultsOf } from './nodeQueries';
import { walkAst } from './walk';

export type LowerMode = 'check' | 'runtime';

export interface LoweredSlotsOptions {
    /**
     * Explicit subset of slot IDs to lower (each must have `validity === 'valid'`).
     * Defaults to all valid slots in `tree`.
     */
    includeSlotIds?: ReadonlySet<string>;
}

export interface LoweredSlotsResult {
    code: string;
    spanMap: PatchSpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    /** Canonical slot IDs emitted into `code`, in execution order. */
    emittedSlotIds: readonly string[];
    tree: PatchDocumentTree;
}

export interface TrackCallSpan {
    label: TrackLabel;
    labelStart: number;
    labelEnd: number;
    virtualStart: number;
    virtualEnd: number;
    /** Where the patch has the track's value. */
    valueStart: number;
}

export interface LoweredResult {
    code: string;
    spanMap: PatchSpanMap;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    /** The lowered text that declares each valid track's name. */
    trackDeclarations: readonly SourceSpan[];
    /** The type that each name lowered code gives an expected type stands for. */
    expectedTypeNames: ReadonlyMap<string, string>;
    validation: ValidationResult;
}

const BINDING_SITE_FEATURES =
    SpanMapFeature.Hover |
    SpanMapFeature.Completion |
    SpanMapFeature.References |
    SpanMapFeature.Rename |
    SpanMapFeature.SemanticTokens;

const PATTERN_QUOTE_ATOM_FEATURES =
    SpanMapFeature.Hover |
    SpanMapFeature.SignatureHelp |
    SpanMapFeature.Completion;

/** Values whose type the code around them shapes. */
const SHAPED_VALUES: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'ArrowFunctionExpression',
    'FunctionExpression',
    'ObjectExpression',
    'TemplateLiteral',
]);

/**
 * Whether the value of `binding` can take a shape from the type its place
 * expects: a list, object, function or string. Any other value, such as a
 * call, has the same type wherever it is.
 */
export function takesExpectedType(binding: InlineBindingExpression): boolean {
    return resultsOf(binding.right).some(
        (value) =>
            (isInlineBindingExpression(value) && takesExpectedType(value)) ||
            SHAPED_VALUES.has(value.type) ||
            (value.type === 'Literal' &&
                typeof (value as { value?: unknown }).value === 'string'),
    );
}

/** Values that `satisfies` takes whole without parentheses around them. */
const SATISFIES_OPERANDS: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'AwaitExpression',
    'CallExpression',
    'ChainExpression',
    'ClassExpression',
    'FunctionExpression',
    'Identifier',
    'InvalidPatternQuote',
    'Literal',
    'MemberExpression',
    'NewExpression',
    'ObjectExpression',
    'TaggedTemplateExpression',
    'TemplateLiteral',
    'ThisExpression',
    'TSNonNullExpression',
    'UnaryExpression',
    'UpdateExpression',
]);

/** Generated text around a hoist target, outside its declarations. */
const HOIST_WRAPPERS: Record<HoistTarget['kind'], [string, string]> = {
    arrow: ['{ ', '; }'],
    braceless: ['{ ', ' }'],
    branch: ['(() => { ', '; })()'],
    statement: ['', ''],
};

/** Writes one patch as TypeScript. */
class PatchLowerer {
    readonly emitter: SpanEmitter;
    readonly trackCallSpans: TrackCallSpan[] = [];
    readonly trackDeclarations: SourceSpan[] = [];
    private readonly source: string;
    private readonly scopes: ScopeIndex;
    private readonly trackIndexes: ReadonlyMap<TrackStatement, number>;
    private readonly topLevelConst: ReadonlyMap<ShorelineNode, Sl2ConstBinding>;
    private readonly topLevelCalls: ReadonlyMap<ShorelineNode, Sl2GlobalCall>;
    private readonly bindings: ReadonlyMap<ShorelineNode, AnalyzedBinding>;
    private readonly hoists: ReadonlyMap<ShorelineNode, AnalyzedBinding[]>;
    private readonly brokenNames: BrokenNames;
    readonly expectedTypeNames = new Map<string, string>();
    private readonly expectedNames = new Map<InlineBindingExpression, string>();
    private readonly expectedNamesIn = new Map<
        ShorelineNode,
        Map<string, string>
    >();

    constructor(
        private readonly parsed: ParseResult,
        private readonly mode: LowerMode,
        private readonly validation: ValidationResult,
        private readonly expectedTypes: ExpectedTypes,
    ) {
        this.source = parsed.source;
        this.scopes = buildScopes(parsed.program);
        this.emitter = new SpanEmitter(parsed.source);
        this.brokenNames = new BrokenNames(this.emitter, this.scopes, true);
        this.trackIndexes = new Map(
            validation.validTracks.map((track, index) => [track, index]),
        );
        const topLevelConst = new Map<ShorelineNode, Sl2ConstBinding>();
        const topLevelCalls = new Map<ShorelineNode, Sl2GlobalCall>();
        for (const stmt of parsed.program.body) {
            const binding = sl2ConstBinding(stmt);
            if (binding) {
                topLevelConst.set(stmt, binding);
                continue;
            }
            const call = sl2GlobalCall(stmt, this.scopes);
            if (call) {
                topLevelCalls.set(stmt, call);
            }
        }
        this.topLevelConst = topLevelConst;
        this.topLevelCalls = topLevelCalls;
        const { bindings } = validation;
        this.bindings = new Map(bindings.map((b) => [b.node, b]));
        this.hoists = Map.groupBy(bindings, ({ hoist }) => hoist.node);
    }

    emitPatch(): void {
        const { broken, program } = this.parsed;
        const pieces: (SourceSpan & { emit: () => void })[] = [
            ...broken.map((span) => ({
                emit: () => this.emitBroken(span),
                end: span.end,
                start: span.start,
            })),
            ...program.body
                .filter(
                    ({ start }) =>
                        !broken.some((b) => b.start <= start && start < b.end),
                )
                .map((node) => ({
                    emit: () => this.emitTopLevel(node),
                    end: node.end,
                    start: node.start,
                })),
        ];
        pieces.sort((a, b) => a.start - b.start);
        let cursor = 0;
        for (const { emit, end, start } of pieces) {
            this.emitter.writeVerbatim(cursor, start);
            emit();
            cursor = end;
        }
        this.emitter.writeVerbatim(cursor, this.source.length);
        if (this.mode === 'check') {
            this.emitCheckerText();
        }
    }

    /**
     * Emits only the selected valid `.sl2` slots wrapped in `__sl_slot(...)`,
     * skipping broken/errored slots while preserving exact `SpanMap` segments
     * back to the original patch text.
     */
    emitSelectedSlots(
        tree: PatchDocumentTree,
        include: ReadonlySet<string>,
    ): string[] {
        const emitted: string[] = [];
        let trackCursor = 0;
        for (const slot of tree.slots) {
            if (
                !include.has(slot.id) ||
                slot.validity !== 'valid' ||
                slot.kind === 'type' ||
                !slot.node
            ) {
                continue;
            }
            if (emitted.length > 0) {
                this.emitter.writeSynthetic('\n');
            }
            if (this.emitSlotRuntime(slot, trackCursor)) {
                emitted.push(slot.id);
                if (isTrackSlotKind(slot.kind)) {
                    trackCursor += 1;
                }
            }
        }
        return emitted;
    }

    private bindingCaptureCounter = 0;
    private hoistedRuntimeBindings = new Set<string>();

    private emitHoistedBindings(names: readonly string[]): void {
        const fresh = names.filter((n) => !this.hoistedRuntimeBindings.has(n));
        if (fresh.length === 0) {
            return;
        }
        for (const n of fresh) {
            this.hoistedRuntimeBindings.add(n);
        }
        this.emitter.writeSynthetic(`let ${fresh.join(', ')};\n`);
    }

    private nestedRootVarsIn(span: SourceSpan): string[] {
        const out: string[] = [];
        for (const [name, binding] of this.scopes.root.bindings) {
            if (binding.kind !== 'var') {
                continue;
            }
            const decls = this.scopes.declarationsOf(binding);
            if (decls.some((d) => d.start >= span.start && d.end <= span.end)) {
                out.push(name);
            }
        }
        return out;
    }

    private emitPatternWithoutTypeAnnotation(pattern: ShorelineNode): void {
        const typed = pattern as ShorelineNode & {
            typeAnnotation?: SourceSpan | null;
        };
        if (typed.typeAnnotation) {
            this.emitter.writeVerbatim(
                pattern.start,
                typed.typeAnnotation.start,
            );
            return;
        }
        this.emitter.writeVerbatim(pattern.start, pattern.end);
    }

    private emitSlotRuntime(slot: PatchSlotNode, trackIndex: number): boolean {
        const { emitter } = this;
        const depsJson = JSON.stringify(slot.deps.consts);
        const node = slot.node!;
        const constBinding = this.topLevelConst.get(node);
        if (constBinding) {
            const { init, name } = constBinding;
            const initRange = outerRange(init);
            this.emitHoistedBindings([name]);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${name} = ${SL_IN_FN}(${JSON.stringify(name)}, () => (`,
            );
            this.emitRange(init, initRange);
            emitter.writeSynthetic(')); });');
            return true;
        }
        if (node.type === 'FunctionDeclaration') {
            // Preserve JS function hoisting at top-level scope.
            this.emitRange(node, node);
            return true;
        }
        if (
            node.type === 'TSEnumDeclaration' ||
            node.type === 'TSModuleDeclaration'
        ) {
            const declaredNames =
                slot.declaredNames && slot.declaredNames.length > 0
                    ? slot.declaredNames
                    : extractTopLevelDeclaredNames(node);
            if (declaredNames.length === 1) {
                const name = declaredNames[0];
                const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
                this.emitHoistedBindings([name]);
                emitter.writeSynthetic(`let ${captureVar};\n`);
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(name)}, () => {\n`,
                );
                this.emitRange(node, node);
                emitter.writeSynthetic(
                    `\n${captureVar} = ${name};\n}); });\nif (${captureVar} !== undefined) { ${name} = ${name} && typeof ${name} === "object" && typeof ${captureVar} === "object" ? Object.assign(${name}, ${captureVar}) : ${captureVar}; }`,
                );
                return true;
            }
            this.emitRange(node, node);
            return true;
        }
        if (node.type === 'VariableDeclaration') {
            const declaredNames =
                slot.declaredNames && slot.declaredNames.length > 0
                    ? slot.declaredNames
                    : extractTopLevelDeclaredNames(node);
            if (declaredNames.length > 0) {
                this.emitHoistedBindings(declaredNames);
                const scopePrefix = slot.name ?? slot.id;
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(scopePrefix)}, () => {\n`,
                );
                for (const decl of node.declarations) {
                    if (!decl.init) {
                        continue;
                    }
                    const initRange = outerRange(decl.init);
                    emitter.writeSynthetic('(');
                    this.emitPatternWithoutTypeAnnotation(decl.id);
                    emitter.writeSynthetic(' = (');
                    this.emitRange(decl.init, initRange);
                    emitter.writeSynthetic('));\n');
                }
                emitter.writeSynthetic('}); });');
                return true;
            }
        }
        const declaredNames =
            slot.kind === 'const'
                ? slot.declaredNames && slot.declaredNames.length > 0
                    ? slot.declaredNames
                    : extractTopLevelDeclaredNames(node)
                : [];
        if (declaredNames.length > 0) {
            const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
            const namesList = declaredNames.join(', ');
            this.emitHoistedBindings(declaredNames);
            emitter.writeSynthetic(`let ${captureVar};\n`);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "const", ${depsJson}, () => {\n`,
            );
            this.emitRange(node, node);
            emitter.writeSynthetic(
                `\n${captureVar} = [${namesList}];\n});\nif (${captureVar}) { [${namesList}] = ${captureVar}; }`,
            );
            return true;
        }
        const globalCall = this.topLevelCalls.get(node);
        if (globalCall) {
            const { call, calleeName } = globalCall;
            const callRange = outerRange(call);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, ${JSON.stringify(slot.kind)}, ${depsJson}, () => { ${SL_VOID_FN}(${JSON.stringify(calleeName)}, ${call.start}, () => (`,
            );
            this.emitRange(call, callRange);
            emitter.writeSynthetic(')); });');
            return true;
        }
        if (isTrackStatement(node)) {
            const body = outerRange(node.body);
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, ${JSON.stringify(slot.kind)}, ${depsJson}, () => { `,
            );
            this.emitTrackCall(node, trackIndex, () => {
                emitter.writeSynthetic(
                    ` ${SL_IN_FN}(${JSON.stringify(node.label.parsed.name)}, () => (`,
                );
                this.emitRange(node.body, body);
                emitter.writeSynthetic(')));');
            });
            emitter.writeSynthetic(' });');
            return true;
        }
        if (slot.kind === 'statement') {
            const nestedVars =
                slot.declaredNames && slot.declaredNames.length > 0
                    ? slot.declaredNames
                    : this.nestedRootVarsIn(node);
            if (nestedVars.length > 0) {
                const captureVar = `__sl_b_${this.bindingCaptureCounter++}`;
                const namesList = nestedVars.join(', ');
                this.emitHoistedBindings(nestedVars);
                emitter.writeSynthetic(`let ${captureVar};\n`);
                emitter.writeSynthetic(
                    `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "statement", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(slot.id)}, () => {\n`,
                );
                this.emitRange(node, node);
                emitter.writeSynthetic(
                    `\n${captureVar} = [${namesList}];\n}); });\nif (${captureVar}) { [${namesList}] = ${captureVar}; }`,
                );
                return true;
            }
            emitter.writeSynthetic(
                `${SL_SLOT_FN}(${JSON.stringify(slot.id)}, "statement", ${depsJson}, () => { ${SL_IN_FN}(${JSON.stringify(slot.id)}, () => {\n`,
            );
            this.emitRange(node, node);
            emitter.writeSynthetic('\n}); });');
            return true;
        }
        return false;
    }

    private emitTopLevel(node: ShorelineNode): void {
        const constBinding =
            this.mode === 'runtime' ? this.topLevelConst.get(node) : undefined;
        if (constBinding) {
            this.emitSl2Const(constBinding);
            return;
        }
        const globalCall = this.topLevelCalls.get(node);
        if (globalCall) {
            this.emitSl2GlobalCall(globalCall);
            return;
        }
        this.emitRange(node, node);
    }

    /**
     * Makes the patch a module with its tracks' names. It goes last, so that a
     * comment for the checker can be the first thing in the file.
     */
    private emitCheckerText(): void {
        const { emitter } = this;
        emitter.writeSynthetic('\nexport {};\n');
        this.validation.validTracks.forEach((track) => {
            const start = emitter.code.length;
            const type = trackTypeOf(track.body, this.scopes);
            emitter.writeSynthetic('declare const ');
            emitter.writeVerbatim(track.name.start, track.name.end);
            emitter.writeSynthetic(`: ${type};\n`);
            this.trackDeclarations.push({ end: emitter.code.length, start });
        });
    }

    /** Nodes inside `root`, or `root` itself, that are not written as they are. */
    private rewrittenNodes(
        root: ShorelineNode,
        hoisted: ShorelineNode | null,
    ): ShorelineNode[] {
        const found: ShorelineNode[] = [];
        walkAst(root, (node) => {
            if (
                (node !== hoisted && this.hoists.has(node)) ||
                isTrackStatement(node) ||
                isInlineBindingExpression(node) ||
                isInvalidPatternQuote(node)
            ) {
                found.push(node);
                return false;
            }
        });
        return found.sort((a, b) => a.start - b.start || b.end - a.end);
    }

    /**
     * Writes `range`, whose nodes are all in `root`. The declarations that go
     * before or around `hoisted` are written already.
     */
    private emitRange(
        root: ShorelineNode,
        range: SourceSpan,
        hoisted: ShorelineNode | null = null,
    ): void {
        let cursor = range.start;
        for (const node of this.rewrittenNodes(root, hoisted)) {
            const hoist = node === hoisted ? undefined : this.hoists.get(node);
            const replaced = hoist?.[0].hoist ?? node;
            // Shorthand properties hold one node twice.
            if (replaced.start < cursor) {
                continue;
            }
            this.emitter.writeVerbatim(cursor, replaced.start);
            if (hoist) {
                this.emitHoist(hoist);
            } else {
                this.emitNode(node);
            }
            cursor = replaced.end;
        }
        this.emitter.writeVerbatim(cursor, range.end);
    }

    /** The expected type of `node` as lowered code names it, if it has one. */
    private expectedOf(node: InlineBindingExpression): string | undefined {
        const binding = this.bindings.get(node);
        return this.mode === 'check' &&
            binding &&
            !binding.typeSpan &&
            takesExpectedType(node)
            ? this.expectedTypes.get(node)
            : undefined;
    }

    /**
     * Declares each expected type of `bindings` once in the scope their names
     * are declared in, where any name it uses is in scope. Every value that
     * expects one type then expects the same type, which tsc compares with
     * once.
     */
    private emitExpectedTypes(bindings: readonly AnalyzedBinding[]): void {
        const { hoist } = bindings[0];
        const scope =
            hoist.kind === 'statement'
                ? (this.scopes.parentOf(hoist.node) ?? hoist.node)
                : hoist.node;
        let names = this.expectedNamesIn.get(scope);
        if (!names) {
            names = new Map();
            this.expectedNamesIn.set(scope, names);
        }
        for (const { node } of bindings) {
            const type = this.expectedOf(node);
            if (type === undefined) {
                continue;
            }
            let name = names.get(type);
            if (name === undefined) {
                name = `${SL_EXPECTED_TYPE}${this.expectedTypeNames.size}`;
                names.set(type, name);
                this.expectedTypeNames.set(name, type);
                this.emitter.writeSynthetic(`type ${name} = ${type}; `);
            }
            this.expectedNames.set(node, name);
        }
    }

    private emitHoistDecls(bindings: readonly AnalyzedBinding[]): void {
        for (const binding of bindings) {
            const { nameEnd, nameStart, typeSpan } = binding;
            this.emitter.writeSynthetic('let ');
            this.emitter.writeVerbatim(nameStart, nameEnd, LET_DECL_FEATURES);
            if (typeSpan) {
                this.emitter.writeSynthetic(': ');
                this.emitter.writeVerbatim(typeSpan.start, typeSpan.end);
            } else if (
                this.mode === 'check' &&
                typeIsReadEarly(binding, this.scopes)
            ) {
                this.emitter.writeSynthetic(': any');
            }
            this.emitter.writeSynthetic('; ');
        }
    }

    private emitHoist(bindings: readonly AnalyzedBinding[]): void {
        const { hoist: target } = bindings[0];
        const [before, after] = HOIST_WRAPPERS[target.kind];
        this.emitter.writeSynthetic(before);
        this.emitExpectedTypes(bindings);
        this.emitHoistDecls(bindings);
        if (target.kind === 'arrow' || target.kind === 'branch') {
            this.emitter.writeSynthetic('return ');
        }
        this.emitRange(target.node, target, target.node);
        this.emitter.writeSynthetic(after);
    }

    private emitNode(node: ShorelineNode): void {
        if (isTrackStatement(node)) {
            this.emitTrack(node);
        } else if (isInlineBindingExpression(node)) {
            this.emitBinding(node);
        } else if (isInvalidPatternQuote(node)) {
            this.emitter.writeAtom(
                backtickedPattern(node),
                node.start,
                node.end,
                PATTERN_QUOTE_ATOM_FEATURES,
            );
        }
    }

    private emitSl2Const({ declaration, init, name }: Sl2ConstBinding): void {
        const { emitter } = this;
        const initRange = outerRange(init);
        const semicolon =
            declaration.end > initRange.end &&
            this.source[declaration.end - 1] === ';';
        emitter.writeVerbatim(declaration.start, initRange.start);
        emitter.writeSynthetic(`${SL_IN_FN}(${JSON.stringify(name)}, () => (`);
        this.emitRange(init, initRange);
        emitter.writeSynthetic(semicolon ? '))' : '));');
        emitter.writeVerbatim(initRange.end, declaration.end);
    }

    private emitSl2GlobalCall({
        call,
        calleeName,
        statement,
    }: Sl2GlobalCall): void {
        const { emitter } = this;
        const callRange = outerRange(call);
        const semicolon =
            statement.end > callRange.end &&
            this.source[statement.end - 1] === ';';
        emitter.writeVerbatim(statement.start, callRange.start);
        if (this.mode === 'check') {
            emitter.writeSynthetic(`${SL_VOID_FN}(`);
            this.emitRange(call, callRange);
            emitter.writeSynthetic(semicolon ? ')' : ');');
        } else {
            emitter.writeSynthetic(
                `${SL_VOID_FN}(${JSON.stringify(calleeName)}, ${call.start}, () => (`,
            );
            this.emitRange(call, callRange);
            emitter.writeSynthetic(semicolon ? '))' : '));');
        }
        emitter.writeVerbatim(callRange.end, statement.end);
    }

    private emitBinding(node: InlineBindingExpression): void {
        const binding = this.bindings.get(node);
        const value = outerRange(node.right);
        if (!binding) {
            this.emitRange(node.right, value);
            return;
        }
        const bind = this.mode === 'check' && !binding.typeSpan;
        const expected = this.expectedNames.get(node);
        // Without parentheses where it can be: tsc offers no strings inside them.
        const bracket =
            expected !== undefined &&
            value.start === node.right.start &&
            !SATISFIES_OPERANDS.has(node.right.type);
        this.emitter.writeSynthetic('(');
        this.emitter.writeVerbatim(
            binding.nameStart,
            binding.nameEnd,
            BINDING_SITE_FEATURES,
        );
        this.emitter.writeSynthetic(bind ? ` = ${SL_BIND_FN}(` : ' = ');
        this.emitter.writeSynthetic(bracket ? '(' : '');
        this.emitRange(node.right, value);
        this.emitter.writeSynthetic(bracket ? ')' : '');
        this.emitter.writeSynthetic(
            expected === undefined ? '' : ` satisfies ${expected}`,
        );
        this.emitter.writeSynthetic(bind ? '))' : ')');
    }

    private emitTrack(track: TrackStatement): void {
        const { emitter } = this;
        const index = this.trackIndexes.get(track);
        const body = outerRange(track.body);
        const semicolon =
            track.end > body.end && this.source[track.end - 1] === ';';
        const wrapBinding = index !== undefined && this.mode === 'runtime';
        const writeValue = () => {
            if (wrapBinding) {
                emitter.writeSynthetic(
                    ` ${SL_IN_FN}(${JSON.stringify(track.label.parsed.name)}, () => (`,
                );
            }
            emitter.writeVerbatim(track.colonEnd, body.start);
            this.emitRange(track.body, body);
            if (wrapBinding) {
                emitter.writeSynthetic(semicolon ? ')))' : ')));');
            } else {
                emitter.writeSynthetic(semicolon ? ')' : ');');
            }
            emitter.writeVerbatim(body.end, track.end);
        };
        if (index === undefined) {
            emitter.writeSynthetic('void (');
            writeValue();
        } else {
            this.emitTrackCall(track, index, writeValue);
        }
    }

    /** Writes a track's call. `writeValue` writes its value and the call's end. */
    private emitTrackCall(
        track: TrackStatement,
        index: number,
        writeValue: () => void,
    ): void {
        const { emitter } = this;
        const { body, label, suffix } = track;
        const { group } = label.parsed;
        if (
            this.mode === 'check' &&
            group !== null &&
            suffix &&
            this.validation.validTrackByName.has(group)
        ) {
            emitter.writeSynthetic('void ');
            emitter.writeVerbatim(suffix.start, suffix.end);
            emitter.writeSynthetic('; ');
        }
        const virtualStart = emitter.code.length;
        // The checker and the run are told a track's kind by the function it
        // is given to.
        const call = trackMixerOf(body, this.scopes)
            ? SL_MIXER_FN
            : SL_TRACK_FN;
        emitter.writeSynthetic(
            `const ${trackValueName(index)} = ${call}(${index},`,
        );
        writeValue();
        this.trackCallSpans.push({
            label: label.parsed,
            labelEnd: label.end,
            labelStart: label.start,
            valueStart: outerRange(body).start,
            virtualEnd: emitter.code.length,
            virtualStart,
        });
    }

    /**
     * Writes text that does not parse as it stands, closed off so that the
     * statements after it are read on their own. Its tracks and `:=` names are
     * declared for the rest of the patch.
     */
    private emitBroken(span: BrokenStatement): void {
        if (span.tooDeep) {
            // tsc would take minutes to check it.
            return;
        }
        const tracks = this.validation.validTracks.filter(
            ({ start }) => span.start <= start && start < span.end,
        );
        const firstStart = tracks[0]?.start ?? span.end;
        if (firstStart > span.start) {
            const text = this.brokenNames.declare(span, span.start, firstStart);
            writeBrokenText(this.emitter, text, ';');
        }
        tracks.forEach((track, i) => {
            const end = tracks[i + 1]?.start ?? span.end;
            const text = this.brokenNames.declare(span, track.colonEnd, end);
            this.emitTrackCall(track, this.trackIndexes.get(track)!, () =>
                writeBrokenText(this.emitter, text, ');'),
            );
        });
    }
}

/**
 * The type that the code around each `:=` with no written type expects of its
 * value, as TypeScript, where it expects one and it is not the value's own.
 */
export type ExpectedTypes = ReadonlyMap<InlineBindingExpression, string>;

/**
 * Lowers a parsed patch to TypeScript: for the checker, as a module with the
 * tracks' names declared, or to run. Both put each track and `:=` name the same
 * way, and map every position back to the patch. For the checker, the value
 * of each `:=` in `expectedTypes` satisfies that type, and its name keeps the
 * value's own type.
 */
export function lowerShoreline(
    parsed: ParseResult,
    mode: LowerMode,
    validation: ValidationResult = validateShorelineAst(parsed),
    expectedTypes: ExpectedTypes = new Map(),
): LoweredResult {
    const lowerer = new PatchLowerer(parsed, mode, validation, expectedTypes);
    lowerer.emitPatch();
    const { emitter, expectedTypeNames, trackCallSpans, trackDeclarations } =
        lowerer;
    return {
        code: emitter.code,
        expectedTypeNames,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, parsed.source),
        trackCallSpans,
        trackDeclarations,
        validation,
    };
}

/**
 * Lowers only the valid (and optionally selected) top-level `.sl2` slots of
 * `tree` for isolated runtime execution, skipping broken/errored slots cleanly
 * while preserving exact `SpanMap` positions back to `tree.source`.
 */
export function lowerSlotsForRuntime(
    tree: PatchDocumentTree,
    options: LoweredSlotsOptions = {},
): LoweredSlotsResult {
    const include =
        options.includeSlotIds ??
        new Set(
            tree.slots
                .filter((slot) => slot.validity === 'valid')
                .map((slot) => slot.id),
        );
    const lowerer = new PatchLowerer(
        tree.parsed,
        'runtime',
        tree.validation,
        new Map(),
    );
    const emittedSlotIds = lowerer.emitSelectedSlots(tree, include);
    const { emitter, trackCallSpans } = lowerer;
    return {
        code: emitter.code,
        emittedSlotIds,
        segments: emitter.segments,
        spanMap: new PatchSpanMap(emitter.segments, tree.source),
        trackCallSpans,
        tree,
    };
}
