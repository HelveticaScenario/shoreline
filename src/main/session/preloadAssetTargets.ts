import {
    buildScopes,
    isIdentifier,
    isInlineBindingExpression,
    memberName,
    parseShoreline,
    propertyName,
    stringLiteral,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import { assetKind } from '../../shared/assetFiles';
import { BUILTIN_PREFIX } from '../../shared/builtinAssets';
import type { AssetManifestEntry } from '../../shared/sessionTypes';
import { cleanAssetLiteral, extractStringLiterals } from './assetHelpers';

export type PreloadAssetTarget =
    | {
          kind: 'wav' | 'mediaAudio';
          /** `/...` or `builtin/...` for wav; workspace-relative POSIX path for mediaAudio. */
          path: string;
      }
    | {
          kind: 'drawing';
          /** `/...` or `builtin/...`. */
          path: string;
          /** Whether an `$svg` that may play it sets `blend`, which needs its frames' in-betweens. */
          blend: boolean;
      };

/** Whether `node` is an object that sets `blend` to anything but `false`. */
function setsBlend(node: ShorelineNode): boolean {
    return (
        node.type === 'ObjectExpression' &&
        node.properties.some(
            (prop) =>
                prop.type === 'Property' &&
                propertyName(prop) === 'blend' &&
                !(prop.value.type === 'Literal' && prop.value.value === false),
        )
    );
}

/**
 * Whether the drawing at each path is played blended. An `$svg` call whose
 * path and config are both written in it decides for its path alone. A path or
 * config kept elsewhere, or a path worked out while the patch runs, could meet
 * any other, so there any `blend` in the patch counts.
 */
function blendedDrawings(source: string): (drawing: string) => boolean {
    const blendByPath = new Map<string, boolean>();
    const heldElsewhere = new Set<string>();
    const readByCall = new Set<ShorelineNode>();
    let anyBlend = false;
    walkAst(parseShoreline(source).program, (node) => {
        anyBlend ||= setsBlend(node);
        if (
            node.type === 'CallExpression' &&
            node.callee.type === 'Identifier' &&
            node.callee.name === '$svg'
        ) {
            const [file, , config] = node.arguments;
            const drawing = stringLiteral(file);
            if (
                drawing !== null &&
                (!config || config.type === 'ObjectExpression')
            ) {
                readByCall.add(file);
                blendByPath.set(
                    drawing,
                    blendByPath.get(drawing) === true ||
                        (config !== undefined && setsBlend(config)),
                );
            }
        }
        const literal = stringLiteral(node);
        if (literal !== null && !readByCall.has(node)) {
            heldElsewhere.add(literal);
        }
    });
    return (drawing) =>
        blendByPath.get(drawing) === true ||
        (anyBlend && (heldElsewhere.has(drawing) || !blendByPath.has(drawing)));
}

/** Which `$v` function `node` calls, or null when it calls none. */
function videoFunction(node: ShorelineNode): string | null {
    return node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        isIdentifier(node.callee.object) &&
        node.callee.object.name === '$v'
        ? memberName(node.callee)
        : null;
}

/**
 * Whether the patch reads the sound of the video at each path. `.audio` of a
 * video whose path cannot be told from the code could be any video's, so then
 * every one counts.
 */
function videosHeard(source: string): (video: string) => boolean {
    const heard = new Set<string>();
    let anyHeard = false;
    const { program } = parseShoreline(source);
    const scopes = buildScopes(program);

    /** What `node` stands for: the value of a name, however many names away. */
    const valueOf = (node: ShorelineNode): ShorelineNode | null => {
        const seen = new Set<ShorelineNode>();
        let value: ShorelineNode | null = node;
        while (value && !seen.has(value)) {
            seen.add(value);
            if (isIdentifier(value)) {
                value = scopes.resolve(value)?.init ?? null;
            } else if (isInlineBindingExpression(value)) {
                value = value.right;
            } else {
                return value;
            }
        }
        return null;
    };
    /** The files `value` plays, with null for any that the code does not tell. */
    const filesOf = (value: ShorelineNode | null): (string | null)[] => {
        if (value?.type !== 'CallExpression' || !value.arguments[0]) {
            return [null];
        }
        const fn = videoFunction(value);
        const files = valueOf(value.arguments[0]);
        if (fn === 'video') {
            return [stringLiteral(files)];
        }
        return fn === 'videoPlaylist' && files?.type === 'ArrayExpression'
            ? files.elements.map((file) => file && stringLiteral(valueOf(file)))
            : [null];
    };
    const noteAudioOf = (owner: ShorelineNode) => {
        if (isIdentifier(owner) && scopes.resolve(owner) === null) {
            return;
        }
        for (const file of filesOf(valueOf(owner))) {
            if (file === null) {
                anyHeard = true;
            } else {
                heard.add(file);
            }
        }
    };

    walkAst(program, (node) => {
        if (node.type === 'MemberExpression' && memberName(node) === 'audio') {
            noteAudioOf(node.object);
        } else if (
            node.type === 'VariableDeclarator' &&
            node.init &&
            node.id.type === 'ObjectPattern' &&
            node.id.properties.some((prop) => propertyName(prop) === 'audio')
        ) {
            noteAudioOf(node.init);
        }
    });
    return (video) => anyHeard || heard.has(video);
}

/**
 * The audio and drawing files a run of `source` loads, so they can be decoded
 * off the main thread before `node:vm` runs (avoiding the 5s VM timeout and
 * main-thread network stalls): those its string literals name, and those of
 * `accessed`, the files a run of it is known to read. A video counts only
 * where the patch reads its sound.
 */
export function extractPreloadAssetTargets(
    source: string,
    accessed: readonly AssetManifestEntry[] = [],
): PreloadAssetTarget[] {
    const literals = extractStringLiterals(source);
    if (!literals) {
        return [];
    }
    const isBlended = blendedDrawings(source);
    const isHeard = videosHeard(source);
    const seen = new Set<string>();
    const out: PreloadAssetTarget[] = [];
    const add = (raw: string) => {
        if (seen.has(raw)) {
            return;
        }
        seen.add(raw);
        const kind = assetKind(raw);
        if (kind === 'wav') {
            out.push({ kind, path: raw });
        } else if (kind === 'drawing') {
            out.push({ blend: isBlended(raw), kind, path: raw });
        } else if (
            kind === 'video' &&
            !raw.startsWith(BUILTIN_PREFIX) &&
            isHeard(raw)
        ) {
            out.push({ kind: 'mediaAudio', path: raw.slice(1) });
        }
    };

    for (const raw of literals) {
        if (raw.includes('\\')) {
            continue;
        }
        if (raw.startsWith(BUILTIN_PREFIX)) {
            add(raw);
            continue;
        }
        if (!raw.startsWith('/')) {
            continue;
        }
        const segments = raw.slice(1).split('/');
        if (!segments.some((s) => s === '' || s === '.' || s === '..')) {
            add(raw);
        }
    }
    for (const entry of accessed) {
        add(`/${cleanAssetLiteral(entry.path)}`);
    }
    return out;
}
