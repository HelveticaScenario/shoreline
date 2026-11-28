/**
 * The extract and inline refactors for patches, from TypeScript 5.9's
 * language service: the TypeScript 7 language server offers none. A patch is
 * read as the track label view the editor's worker reads, its text followed
 * by one declaration per track, so refactors see the names labels bind.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { EDITOR_COMPILER_OPTIONS } from '../../shared/dsl/compilerOptions';
import {
    type LocalRefactor,
    type LocalRefactorEdits,
    type RefactorStyle,
    localRefactorEdits,
    localRefactors,
} from '../../shared/dsl/localRefactors';
import {
    TRACK_BINDING,
    type TrackLabelView,
    trackLabelView,
} from '../../shared/dsl/trackLabelBindings';

const PATCH = '/patch.mts';
const LIB = '/dsl-lib.d.ts';

/** TypeScript's own declaration files, in an ancestor's modules. */
function standardLibDirectory(): string {
    for (let dir = __dirname; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', 'typescript', 'lib');
        if (fs.existsSync(path.join(candidate, 'lib.d.ts'))) {
            return candidate;
        }
        if (dir === path.dirname(dir)) {
            throw new Error('TypeScript declaration files not found');
        }
    }
}

export class PatchRefactors {
    private readonly service: ts.LanguageService;
    private text = '';
    private version = 0;
    private view: TrackLabelView = trackLabelView(ts, '');

    constructor(libSource: string) {
        const libDirectory = standardLibDirectory();
        const standard = (fileName: string) =>
            path.join(libDirectory, path.basename(fileName));
        const read = (fileName: string): string | undefined => {
            if (fileName === PATCH) {
                return this.view.text;
            }
            if (fileName === LIB) {
                return libSource;
            }
            const file = standard(fileName);
            return fs.existsSync(file)
                ? fs.readFileSync(file, 'utf8')
                : undefined;
        };
        this.service = ts.createLanguageService({
            fileExists: (fileName) => read(fileName) !== undefined,
            getCompilationSettings: () =>
                EDITOR_COMPILER_OPTIONS as unknown as ts.CompilerOptions,
            getCurrentDirectory: () => '/',
            getDefaultLibFileName: (options) =>
                `/${ts.getDefaultLibFileName(options)}`,
            getScriptFileNames: () => [LIB, PATCH],
            getScriptSnapshot: (fileName) => {
                const text = read(fileName);
                return text === undefined
                    ? undefined
                    : ts.ScriptSnapshot.fromString(text);
            },
            getScriptVersion: (fileName) =>
                fileName === PATCH ? String(this.version) : '0',
            readFile: read,
        });
    }

    private load(text: string): void {
        if (text !== this.text) {
            this.text = text;
            this.version++;
            this.view = trackLabelView(ts, text);
        }
    }

    refactors(
        text: string,
        start: number,
        end: number,
        invoked: boolean,
    ): LocalRefactor[] {
        this.load(text);
        const refactors = localRefactors(
            ts,
            this.service,
            PATCH,
            start,
            end,
            invoked,
        );
        // A track's name has no value to inline: its binding is the label.
        const definitions = this.service.getDefinitionAtPosition(PATCH, start);
        const isTrackName =
            !!definitions?.length &&
            definitions.every((d) => d.textSpan.start >= this.view.length);
        return isTrackName
            ? refactors.filter((r) => r.kind !== 'refactor.inline.variable')
            : refactors;
    }

    edits(
        text: string,
        start: number,
        end: number,
        refactor: string,
        action: string,
        style: RefactorStyle,
    ): LocalRefactorEdits | null {
        this.load(text);
        const result = localRefactorEdits(
            ts,
            this.service,
            PATCH,
            start,
            end,
            refactor,
            action,
            style,
        );
        if (!result) {
            return null;
        }
        // Edits to the appended declarations land nowhere in the buffer; one
        // that reaches across the patch's end, or writes a binding into it,
        // would corrupt the patch.
        const length = this.view.length;
        const edits = result.edits.filter((e) => e.start < length);
        return edits.some(
            (e) => e.end > length || e.newText.includes(TRACK_BINDING),
        )
            ? null
            : { ...result, edits };
    }
}
