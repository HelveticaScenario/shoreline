/** What is wrong with the numbers that `$v.src` reads pictures by. */
import {
    isTrackStatement,
    type Program,
    type SourceSpan,
    type Statement,
} from './ast';
import { callArguments, signedNumericLiteral } from './astLiterals';
import { HeldValues } from './heldValues';
import { unwrapAssertions } from './nodeQueries';
import type { ScopeIndex } from './scope';
import { parseTrackLabel, pictureNumberOf } from './trackLabels';
import { canBePicture } from './trackKinds';
import {
    isPictureNumber,
    NO_PICTURE_NUMBER_MESSAGE,
    pictureNumberMessage,
    unplayedPictureMessage,
} from './videoErrors';
import { walkAst } from './walk';

/**
 * The picture that `statement` plays into, or null for none. A label with an error
 * of its own counts, as does a value that cannot be told, whose track or run says so.
 */
function pictureOf(statement: Statement, scopes: ScopeIndex): number | null {
    if (isTrackStatement(statement)) {
        const { body, label, loose } = statement;
        return loose || canBePicture(body, scopes)
            ? pictureNumberOf(label.parsed)
            : null;
    }
    if (statement.type !== 'LabeledStatement') {
        return null;
    }
    const parsed = parseTrackLabel(statement.label.name);
    return 'error' in parsed ? null : pictureNumberOf(parsed);
}

/**
 * The `$v.src` calls that name no picture, or one that no track plays into. With
 * `isScreenUsed`, the screen counts as played into even without a track.
 */
export function pictureReadErrors(
    program: Program,
    scopes: ScopeIndex,
    isScreenUsed: boolean,
): (SourceSpan & { message: string })[] {
    const reads: { at: SourceSpan; picture: number | null }[] = [];
    const values = new HeldValues(scopes);
    walkAst(program, (node) => {
        if (node.type !== 'CallExpression') {
            return;
        }
        const callee = unwrapAssertions(node.callee);
        const member = values.memberAt(callee);
        if (
            member?.name === 'src' &&
            values.globalAt(values.valueOf(member.object)) === '$v'
        ) {
            const name =
                callee.type === 'MemberExpression' ? callee.property : callee;
            const [at = name] = callArguments(node);
            const picture = signedNumericLiteral(unwrapAssertions(at));
            reads.push({ at, picture });
        }
    });
    if (reads.length === 0) {
        return [];
    }
    const played = new Set(
        program.body.map((statement) => pictureOf(statement, scopes)),
    );
    if (isScreenUsed) {
        played.add(0);
    }
    return reads.flatMap(({ at: { end, start }, picture }) => {
        if (picture === null) {
            return { end, message: NO_PICTURE_NUMBER_MESSAGE, start };
        }
        if (!isPictureNumber(picture)) {
            return { end, message: pictureNumberMessage(picture), start };
        }
        return played.has(picture)
            ? []
            : { end, message: unplayedPictureMessage(picture), start };
    });
}
