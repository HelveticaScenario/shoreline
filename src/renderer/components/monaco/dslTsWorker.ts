/**
 * Monaco's TypeScript worker, extended with the DSL's signal-site collector
 * so output-resolution hints reuse the program the editor already keeps warm,
 * with the extract and inline refactors Monaco's code actions leave out,
 * with a plain diagnostic for `$'…'` in place of the parser's, with the
 * names track labels bind (see trackLabelBindings), and with docs examples
 * kept apart from the patch buffers (see docsExampleFiles).
 */

import type {
    CodeFixAction,
    Program,
    SourceFile,
    CompletionInfo,
    DefinitionInfo,
    Diagnostic,
    DocumentHighlights,
    FormatCodeSettings,
    InlayHint,
    NavigationTree,
    QuickInfo,
    ReferenceEntry,
    RenameInfo,
    RenameInfoOptions,
    RenameLocation,
    TextChange,
    TextSpan,
} from 'typescript';
import { initialize } from 'monaco-editor/esm/vs/common/initialize.js';
import { typescript as ts } from 'monaco-editor/esm/vs/language/typescript/lib/typescriptServices.js';
import { TypeScriptWorker } from 'monaco-editor/esm/vs/language/typescript/tsWorker.js';
import { trackNameError } from '../../../shared/dsl/trackLabels';
import { declarationNameAt } from './declarationName';
import { isImplicitAnyError } from '../../../shared/dsl/compilerOptions';
import { isDocsExample, isVisibleFrom } from './docsExampleFiles';
import {
    collectSignalSites,
    type SignalSite,
    type SignalSiteTables,
} from '../../../shared/dsl/signalSites';
import {
    localRefactorEdits,
    localRefactors,
    type LocalRefactor,
    type LocalRefactorEdits,
    type RefactorStyle,
} from '../../../shared/dsl/localRefactors';
import {
    withDollarQuoteDiagnostics,
    withoutDollarQuoteTypeErrors,
} from './dollarQuotes';
import {
    bindingPosition,
    bindingKinds,
    TRACK_BINDING,
    busSoloDiagnostics,
    globalNames,
    groupSuffixDiagnostics,
    globalNameDiagnostics,
    groupSuffixAt,
    groupSuffixesOf,
    isEditorInternal,
    isBindingStart,
    mapSpan,
    onLabelOutsideName,
    renamePosition,
    trackLabelView,
    withinPatch,
    withinPatchDiagnostics,
    withTrackLabelDiagnostics,
    type TrackLabelView,
} from '../../../shared/dsl/trackLabelBindings';

class DslTypeScriptWorker extends TypeScriptWorker {
    private readonly views = new Map<
        string,
        { version: number; view: TrackLabelView }
    >();

    /** Patches are `.mts` models, which Monaco's worker would read as JavaScript. */
    override getScriptKind(fileName: string) {
        return fileName.endsWith('.mts')
            ? ts.ScriptKind.TS
            : super.getScriptKind(fileName);
    }

    /** The track label view of a patch model, or undefined for a lib. */
    private view(fileName: string): TrackLabelView | undefined {
        const model = this._getModel(fileName);
        if (!model) {
            return undefined;
        }
        const cached = this.views.get(fileName);
        if (cached?.version === model.version) {
            return cached.view;
        }
        const view = trackLabelView(ts, model.getValue());
        this.views.set(fileName, { version: model.version, view });
        return view;
    }

    protected override _getScriptText(fileName: string): string | undefined {
        return this.view(fileName)?.text ?? super._getScriptText(fileName);
    }

    // Docs examples show no diagnostics: the tests that run them check them,
    // and the worker's time goes to the patches.
    override async getSyntacticDiagnostics(
        fileName: string,
    ): Promise<Diagnostic[]> {
        if (isDocsExample(fileName)) {
            return [];
        }
        const sourceFile = this.getLanguageService()
            .getProgram()
            ?.getSourceFile(fileName);
        const diagnostics = await super.getSyntacticDiagnostics(fileName);
        const view = this.view(fileName);
        if (!sourceFile || !view) {
            return diagnostics;
        }
        return TypeScriptWorker.clearFiles(
            withTrackLabelDiagnostics(
                ts,
                sourceFile,
                view,
                withDollarQuoteDiagnostics(ts, sourceFile, diagnostics),
            ),
        );
    }

    override async getSemanticDiagnostics(
        fileName: string,
    ): Promise<Diagnostic[]> {
        if (isDocsExample(fileName)) {
            return [];
        }
        const program = this.getLanguageService().getProgram();
        const sourceFile = program?.getSourceFile(fileName);
        const diagnostics = (
            await super.getSemanticDiagnostics(fileName)
        ).filter((d) => !isImplicitAnyError(d.code));
        const view = this.view(fileName);
        if (!program || !sourceFile || !view) {
            return diagnostics;
        }
        return TypeScriptWorker.clearFiles(
            [
                ...withinPatchDiagnostics(
                    view,
                    withoutDollarQuoteTypeErrors(ts, sourceFile, diagnostics),
                ),
                ...this.trackDiagnostics(program, sourceFile, view),
            ].sort((a, b) => (a.start ?? 0) - (b.start ?? 0)),
        );
    }

    /** The label checks that need the checker: globals, buses and groups. */
    private trackDiagnostics(
        program: Program,
        sourceFile: SourceFile,
        view: TrackLabelView,
    ): Diagnostic[] {
        if (view.bindings.length === 0) {
            return [];
        }
        const globals = globalNames(ts, program);
        const kinds = bindingKinds(
            ts,
            program.getTypeChecker(),
            sourceFile,
            view,
        );
        return [
            ...globalNameDiagnostics(
                ts,
                (name) => globals.has(name),
                sourceFile,
                view,
            ),
            ...busSoloDiagnostics(ts, kinds, sourceFile, view),
            ...groupSuffixDiagnostics(ts, kinds, sourceFile, view),
        ];
    }

    override async getCompletionsAtPosition(
        fileName: string,
        position: number,
    ): Promise<CompletionInfo | undefined> {
        const info = await super.getCompletionsAtPosition(fileName, position);
        return (
            info && {
                ...info,
                entries: info.entries.filter((e) => !isEditorInternal(e)),
            }
        );
    }

    override async getSuggestionDiagnostics(
        fileName: string,
    ): Promise<Diagnostic[]> {
        if (isDocsExample(fileName)) {
            return [];
        }
        const diagnostics = await super.getSuggestionDiagnostics(fileName);
        const view = this.view(fileName);
        return view ? withinPatch(view, diagnostics) : diagnostics;
    }

    /** `position` moved from a track label's name onto its declaration. */
    private at(fileName: string, position: number): number {
        const view = this.view(fileName);
        return view ? bindingPosition(view, position) : position;
    }

    /** Whether `span` in `fileName` lies within the patch's own text. */
    private inPatch(fileName: string, span: TextSpan): boolean {
        const view = this.view(fileName);
        return !view || span.start + span.length <= view.length;
    }

    /** `span` in `fileName` moved onto the patch's own text, or null. */
    private patchSpan(fileName: string, span: TextSpan): TextSpan | null {
        const view = this.view(fileName);
        return view ? mapSpan(view, span) : span;
    }

    /**
     * `entries` that a request in `from` may see, with their spans moved onto
     * the patch's own text.
     */
    private mapEntries<T extends { fileName: string; textSpan: TextSpan }>(
        from: string,
        entries: readonly T[] | undefined,
    ): T[] | undefined {
        return entries?.flatMap((entry) => {
            if (!isVisibleFrom(from, entry.fileName)) {
                return [];
            }
            const textSpan = this.patchSpan(entry.fileName, entry.textSpan);
            if (!textSpan) {
                return [];
            }
            // Context and prefix spans describe the appended text; a moved
            // entry keeps only its own span.
            return textSpan === entry.textSpan
                ? [entry]
                : [{ ...entry, contextSpan: undefined, textSpan }];
        });
    }

    /**
     * `entries` with one more per group suffix naming a track among them, so
     * what finds a group track's name finds the labels that play into it.
     */
    private withGroupSuffixes<T extends { textSpan: TextSpan }>(
        fileName: string,
        entries: readonly T[],
        entryFile: (entry: T) => string,
    ): T[] {
        const view = this.view(fileName);
        return entries.flatMap((entry) => [
            entry,
            ...(view && entryFile(entry) === fileName
                ? groupSuffixesOf(view, entry.textSpan.start).map(
                      (textSpan) => ({
                          ...entry,
                          contextSpan: undefined,
                          textSpan,
                      }),
                  )
                : []),
        ]);
    }

    override async getDefinitionAtPosition(
        fileName: string,
        position: number,
    ): Promise<readonly DefinitionInfo[] | undefined> {
        return this.mapEntries(
            fileName,
            await super.getDefinitionAtPosition(
                fileName,
                this.at(fileName, position),
            ),
        );
    }

    override async getReferencesAtPosition(
        fileName: string,
        position: number,
    ): Promise<ReferenceEntry[] | undefined> {
        const references = this.mapEntries(
            fileName,
            await super.getReferencesAtPosition(
                fileName,
                this.at(fileName, position),
            ),
        );
        return (
            references &&
            this.withGroupSuffixes(fileName, references, (r) => r.fileName)
        );
    }

    /** `position` as a rename reads it, moved onto the declaration it names. */
    private renameAt(fileName: string, position: number): number {
        const view = this.view(fileName);
        return view
            ? bindingPosition(view, renamePosition(view, position))
            : position;
    }

    override async findRenameLocations(
        fileName: string,
        position: number,
        findInStrings: boolean,
        findInComments: boolean,
        providePrefixAndSuffixTextForRename: boolean,
    ): Promise<readonly RenameLocation[] | undefined> {
        const locations = this.mapEntries(
            fileName,
            await super.findRenameLocations(
                fileName,
                this.renameAt(fileName, position),
                findInStrings,
                findInComments,
                providePrefixAndSuffixTextForRename,
            ),
        );
        return (
            locations &&
            this.withGroupSuffixes(fileName, locations, (l) => l.fileName)
        );
    }

    /**
     * Why the name at `position` cannot be renamed to `newName`, or null. Only
     * a track's name has rules beyond JavaScript's own.
     */
    async getTrackRenameError(
        fileName: string,
        position: number,
        newName: string,
    ): Promise<string | null> {
        const view = this.view(fileName);
        if (!view) {
            return null;
        }
        const locations = await super.findRenameLocations(
            fileName,
            this.renameAt(fileName, position),
            false,
            false,
            false,
        );
        const track = locations?.some(
            (l) =>
                l.fileName === fileName &&
                isBindingStart(view, l.textSpan.start),
        );
        return track ? trackNameError(newName) : null;
    }

    override async getDocumentHighlights(
        fileName: string,
        position: number,
        filesToSearch: string[],
    ): Promise<DocumentHighlights[] | undefined> {
        const highlights = await super.getDocumentHighlights(
            fileName,
            this.at(fileName, position),
            filesToSearch,
        );
        return highlights
            ?.filter((h) => isVisibleFrom(fileName, h.fileName))
            .map((h) => ({
                ...h,
                highlightSpans: this.withGroupSuffixes(
                    fileName,
                    h.highlightSpans.flatMap((span) => {
                        const textSpan = this.patchSpan(
                            h.fileName,
                            span.textSpan,
                        );
                        return textSpan
                            ? [{ ...span, contextSpan: undefined, textSpan }]
                            : [];
                    }),
                    () => h.fileName,
                ),
            }));
    }

    override async getQuickInfoAtPosition(
        fileName: string,
        position: number,
    ): Promise<QuickInfo | undefined> {
        const info = await super.getQuickInfoAtPosition(
            fileName,
            this.at(fileName, position),
        );
        const textSpan = info && this.patchSpan(fileName, info.textSpan);
        return info && textSpan ? { ...info, textSpan } : undefined;
    }

    override async getRenameInfo(
        fileName: string,
        position: number,
        options: RenameInfoOptions,
    ): Promise<RenameInfo> {
        const view = this.view(fileName);
        if (view && onLabelOutsideName(view, renamePosition(view, position))) {
            // A suffix naming no track reads as any undeclared name does.
            return {
                canRename: false,
                localizedErrorMessage: groupSuffixAt(view, position)
                    ? 'You cannot rename this element.'
                    : "Rename a track from its name, not its label's channel",
            };
        }
        const info = await super.getRenameInfo(
            fileName,
            this.renameAt(fileName, position),
            options,
        );
        if (!info.canRename) {
            return info;
        }
        // A rename asked on a group suffix edits the name there.
        const triggerSpan =
            (view && groupSuffixAt(view, position)) ??
            this.patchSpan(fileName, info.triggerSpan);
        return triggerSpan
            ? { ...info, triggerSpan }
            : { canRename: false, localizedErrorMessage: 'Nothing to rename' };
    }

    override async getNavigationTree(
        fileName: string,
    ): Promise<NavigationTree | undefined> {
        const tree = await super.getNavigationTree(fileName);
        const keep = (node: NavigationTree): NavigationTree | null => {
            const spans = node.spans.filter((span) =>
                this.inPatch(fileName, span),
            );
            if (spans.length === 0) {
                return null;
            }
            return {
                ...node,
                childItems: node.childItems
                    ?.map(keep)
                    .filter((n): n is NavigationTree => n !== null),
                spans,
            };
        };
        return tree && (keep(tree) ?? undefined);
    }

    override async getCodeFixesAtPosition(
        fileName: string,
        start: number,
        end: number,
        errorCodes: number[],
        formatOptions: FormatCodeSettings,
    ): Promise<readonly CodeFixAction[]> {
        const fixes = await super.getCodeFixesAtPosition(
            fileName,
            start,
            end,
            errorCodes,
            formatOptions,
        );
        return fixes.filter((fix) =>
            fix.changes.every((change) =>
                change.textChanges.every((c) =>
                    this.inPatch(change.fileName, c.span),
                ),
            ),
        );
    }

    override async getFormattingEditsForDocument(
        fileName: string,
        options: FormatCodeSettings,
    ): Promise<TextChange[]> {
        const edits = await super.getFormattingEditsForDocument(
            fileName,
            options,
        );
        return edits.filter((e) => this.inPatch(fileName, e.span));
    }

    override async getFormattingEditsForRange(
        fileName: string,
        start: number,
        end: number,
        options: FormatCodeSettings,
    ): Promise<TextChange[]> {
        const edits = await super.getFormattingEditsForRange(
            fileName,
            start,
            end,
            options,
        );
        return edits.filter((e) => this.inPatch(fileName, e.span));
    }

    override async getFormattingEditsAfterKeystroke(
        fileName: string,
        position: number,
        ch: string,
        options: FormatCodeSettings,
    ): Promise<TextChange[]> {
        const edits = await super.getFormattingEditsAfterKeystroke(
            fileName,
            position,
            ch,
            options,
        );
        return edits.filter((e) => this.inPatch(fileName, e.span));
    }

    override async provideInlayHints(
        fileName: string,
        start: number,
        end: number,
    ): Promise<readonly InlayHint[]> {
        const hints = await super.provideInlayHints(fileName, start, end);
        const view = this.view(fileName);
        return view
            ? hints.filter((hint) => hint.position < view.length)
            : hints;
    }

    /**
     * `tables` rides every call: Monaco stops an idle worker and starts a
     * fresh one, so nothing set once on the worker would last.
     */
    async getSignalSites(
        fileName: string,
        tables: SignalSiteTables,
    ): Promise<SignalSite[]> {
        const program = this.getLanguageService().getProgram();
        const sourceFile = program?.getSourceFile(fileName);
        if (!program || !sourceFile) {
            return [];
        }
        const sites = collectSignalSites(
            ts,
            sourceFile,
            program.getTypeChecker(),
            tables,
        );
        const view = this.view(fileName);
        return view ? sites.filter((site) => site.start < view.length) : sites;
    }

    /** `declarationNameAt` over the current program, or null before one exists. */
    async getDeclarationName(
        fileName: string,
        position: number,
    ): Promise<string | null> {
        const program = this.getLanguageService().getProgram();
        return program
            ? declarationNameAt(ts, program, fileName, position)
            : null;
    }

    async getLocalRefactors(
        fileName: string,
        start: number,
        end: number,
        invoked: boolean,
    ): Promise<LocalRefactor[]> {
        const refactors = localRefactors(
            ts,
            this.getLanguageService(),
            fileName,
            start,
            end,
            invoked,
        );
        // A track's name has no value to inline: its binding is the label.
        const view = this.view(fileName);
        const definitions =
            view &&
            this.getLanguageService().getDefinitionAtPosition(fileName, start);
        const isTrackName =
            !!view &&
            !!definitions?.length &&
            definitions.every((d) => d.textSpan.start >= view.length);
        return isTrackName
            ? refactors.filter((r) => r.kind !== 'refactor.inline.variable')
            : refactors;
    }

    async getLocalRefactorEdits(
        fileName: string,
        start: number,
        end: number,
        refactor: string,
        action: string,
        style: RefactorStyle,
    ): Promise<LocalRefactorEdits | null> {
        const result = localRefactorEdits(
            ts,
            this.getLanguageService(),
            fileName,
            start,
            end,
            refactor,
            action,
            style,
        );
        const view = this.view(fileName);
        if (!result || !view) {
            return result;
        }
        // Edits to the appended declarations land nowhere in the buffer; one
        // that reaches across the patch's end, or writes a binding into it,
        // would corrupt the patch.
        const edits = result.edits.filter((e) => e.start < view.length);
        if (
            edits.some(
                (e) => e.end > view.length || e.newText.includes(TRACK_BINDING),
            )
        ) {
            return null;
        }
        return { ...result, edits };
    }
}

/** The methods the renderer calls on the worker beyond Monaco's own. */
export type DslTypeScriptWorkerApi = Pick<
    DslTypeScriptWorker,
    | 'getSignalSites'
    | 'getLocalRefactors'
    | 'getLocalRefactorEdits'
    | 'getTrackRenameError'
    | 'getDeclarationName'
>;

self.onmessage = () => {
    initialize((ctx, createData) => new DslTypeScriptWorker(ctx, createData));
};
