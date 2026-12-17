import type { ModuleSchema } from '@modular/core';
import type { Diagnostic, Program } from 'typescript-7/async';
import {
    buildRunTable,
    firstNewError,
    lowerShoreline,
    parseShoreline,
    type ParseResult,
    validateShorelineAst,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { expectedTypesOf } from './expectedTypes';
import { tscText } from './tscOverlays';

/** Says that a name has no written type, which a patch need not give. */
const UNTYPED_NAME_CODES = new Set([7005, 7006, 7019, 7031, 7034]);

/** Errors that suggest a name, with the same error when no name is like it. */
const UNSUGGESTED: ReadonlyMap<number, number> = new Map([
    [2551, 2339],
    [2552, 2304],
    [2561, 2353],
    [2662, 2304],
    [2663, 2304],
    [2724, 2694],
    [2820, 2322],
]);

const SUGGESTION = / Did you mean [^\n]*/g;

/** The code of `error`, whichever names there are to suggest. */
function errorKind({ code }: Diagnostic): number {
    return UNSUGGESTED.get(code) ?? code;
}

async function typeErrors(
    program: Program,
    file: string,
): Promise<readonly Diagnostic[]> {
    const found = await Promise.all([
        program.getSyntacticDiagnostics(file),
        program.getSemanticDiagnostics(file),
    ]);
    return found.flat().filter(({ code }) => !UNTYPED_NAME_CODES.has(code));
}

/** What the checker finds wrong with the open patch. */
function currentTypeErrors({
    program,
    sourceFile,
}: CheckerContext): Promise<readonly Diagnostic[]> {
    return typeErrors(program, sourceFile.fileName);
}

/** What it finds wrong with `code` in the patch's place, or null if it cannot. */
async function typeErrorsWith(
    { api, snapshot, sourceFile }: CheckerContext,
    code: string,
): Promise<readonly Diagnostic[] | null> {
    const file = sourceFile.fileName;
    let errors: readonly Diagnostic[] | null = null;
    await api.runWithTemporaryFileUpdate(
        snapshot,
        file,
        tscText(code),
        async (edited) => {
            const project = await edited.getDefaultProjectForFile(file);
            errors = project ? await typeErrors(project.program, file) : null;
        },
    );
    return errors;
}

const ownKey = ({ code, message }: ShorelineDiagnostic): string =>
    `${code} ${message}`;

const typeKey = (error: Diagnostic): string =>
    `${errorKind(error)} ${error.text.replace(SUGGESTION, '')}`;

/** The controls of a patch by group, in any order, and their errors. */
function readControls(
    parsed: ParseResult,
    schemas: readonly ModuleSchema[],
): { groups: string; errors: readonly ShorelineDiagnostic[] } {
    const { controlErrors, controls } = buildRunTable(parsed, schemas);
    return {
        errors: controlErrors,
        groups: controls
            .map(({ group }) => JSON.stringify(group))
            .sort()
            .join(),
    };
}

/** Finds whether an edited patch has errors that the open one does not. */
export class EditChecker {
    private readonly controls: ReturnType<typeof readControls>;
    private known: Promise<string[]> | null = null;

    constructor(
        private readonly doc: OpenDocumentState,
        private readonly schemas: readonly ModuleSchema[],
    ) {
        this.controls = readControls(doc.parsed, schemas);
    }

    /** `text` lowered, or null if it has an error that its text shows. */
    lowered(text: string): string | null {
        const parsed = parseShoreline(text, {
            cache: false,
            dialect: this.doc.parsed.dialect,
        });
        if (parsed.recovered) {
            return null;
        }
        const validation = validateShorelineAst(parsed);
        const { code } = lowerShoreline(
            parsed,
            'check',
            validation,
            expectedTypesOf(validation, this.doc.expected),
        );
        const controls = readControls(parsed, this.schemas);
        const isWrong =
            firstNewError(
                this.doc.validation.diagnostics.map(ownKey),
                validation.diagnostics,
                ownKey,
            ) ??
            firstNewError(
                this.controls.errors.map(ownKey),
                controls.errors,
                ownKey,
            );
        return isWrong || controls.groups !== this.controls.groups
            ? null
            : code;
    }

    /** Whether the type checker finds nothing new in the lowered `code`. */
    async hasTypes(context: CheckerContext, code: string): Promise<boolean> {
        this.known ??= currentTypeErrors(context).then((errors) =>
            errors.map(typeKey),
        );
        const [known, errors] = await Promise.all([
            this.known,
            typeErrorsWith(context, code),
        ]);
        return !!errors && !firstNewError(known, errors, typeKey);
    }
}
