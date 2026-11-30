/**
 * The extract and inline refactors for patches, from TypeScript 5.9's
 * language service: the TypeScript 7 language server offers none. A patch is
 * read as its lowering (lowerPatch.ts), so refactors see the names labels and
 * inline bindings bind; positions go into the lowering and edits come back
 * as the patch's.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import ts from 'typescript';
import { patchCompilerOptions } from '../../shared/dsl/compilerOptions';
import {
    type LocalRefactor,
    type LocalRefactorEdits,
    type RefactorStyle,
    localRefactorEdits,
    localRefactors,
} from '../../shared/dsl/localRefactors';
import { PatchOffsets } from '../../shared/dsl/inlineBindings';
import {
    type LoweredPatch,
    lowerPatch,
    TRACK_BINDING,
    TRACK_CALL,
} from '../../shared/dsl/lowerPatch';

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
    private lowered: LoweredPatch = lowerPatch(ts, '');
    private offsets = new PatchOffsets([]);

    constructor(libSource: string) {
        const libDirectory = standardLibDirectory();
        const standard = (fileName: string) =>
            path.join(libDirectory, path.basename(fileName));
        const read = (fileName: string): string | undefined => {
            if (fileName === PATCH) {
                return this.lowered.text;
            }
            if (fileName === LIB) {
                return libSource;
            }
            const file = standard(fileName);
            return fs.existsSync(file)
                ? fs.readFileSync(file, 'utf8')
                : undefined;
        };
        const options = patchCompilerOptions(ts);
        this.service = ts.createLanguageService({
            fileExists: (fileName) => read(fileName) !== undefined,
            getCompilationSettings: () => options,
            getCurrentDirectory: () => '/',
            getDefaultLibFileName: (settings) =>
                `/${ts.getDefaultLibFileName(settings)}`,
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
            this.lowered = lowerPatch(ts, text);
            this.offsets = new PatchOffsets(this.lowered.segments);
        }
    }

    /** The span of the patch `[start, end)` in the lowering, or null. */
    private toLowered(
        start: number,
        end: number,
    ): { start: number; end: number } | null {
        const limit = this.lowered.bodyLength;
        const from = this.offsets.fromPatch(start, limit);
        const to = this.offsets.fromPatch(end, limit);
        return from === null || to === null || to < from
            ? null
            : { end: to, start: from };
    }

    refactors(
        text: string,
        start: number,
        end: number,
        invoked: boolean,
    ): LocalRefactor[] {
        this.load(text);
        const span = this.toLowered(start, end);
        if (!span) {
            return [];
        }
        const refactors = localRefactors(
            ts,
            this.service,
            PATCH,
            span.start,
            span.end,
            invoked,
        );
        // A track's name has no value to inline: its binding is the label.
        const definitions = this.service.getDefinitionAtPosition(
            PATCH,
            span.start,
        );
        const isTrackName =
            !!definitions?.length &&
            definitions.every(
                (d) => d.textSpan.start >= this.lowered.bodyLength,
            );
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
        const span = this.toLowered(start, end);
        const result =
            span &&
            localRefactorEdits(
                ts,
                this.service,
                PATCH,
                span.start,
                span.end,
                refactor,
                action,
                style,
            );
        if (!result) {
            return null;
        }
        // Edits to the declarations land nowhere in the patch. One that
        // touches text written for the patch, or writes lowered text into
        // it, would corrupt the patch.
        const bodyLength = this.lowered.bodyLength;
        const edits = [];
        for (const edit of result.edits) {
            if (edit.start >= bodyLength) {
                continue;
            }
            const at = this.offsets.spanToPatch(edit.start, edit.end);
            if (
                !at ||
                edit.newText.includes(TRACK_BINDING) ||
                edit.newText.includes(TRACK_CALL)
            ) {
                return null;
            }
            edits.push({ ...edit, end: at.end, start: at.start });
        }
        if (result.renameOffset === undefined) {
            return { ...result, edits };
        }
        const renameOffset = this.renameOffsetInPatch(
            result.renameOffset,
            result.edits,
        );
        return renameOffset === null ? null : { edits, renameOffset };
    }

    /**
     * `offset` in the lowering once `edits` apply, as the patch's once the
     * same edits apply to it. Each edit replaces a span the patch copies, so
     * it moves what follows it by as much in both texts.
     */
    private renameOffsetInPatch(
        offset: number,
        edits: readonly { start: number; end: number; newText: string }[],
    ): number | null {
        let moved = 0;
        for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
            const start = edit.start + moved;
            if (offset < start) {
                break;
            }
            if (offset <= start + edit.newText.length) {
                const at = this.offsets.spanToPatch(edit.start, edit.end);
                return at && offset + at.start - edit.start;
            }
            moved += edit.newText.length - (edit.end - edit.start);
        }
        const at = this.offsets.spanToPatch(offset - moved, offset - moved);
        return at && at.start + moved;
    }
}
