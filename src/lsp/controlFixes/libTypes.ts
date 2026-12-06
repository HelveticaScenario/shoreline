import {
    SyntaxKind,
    type NodeArray,
    type SignatureDeclaration,
    type TypeElement,
    type TypeNode,
    type TypeReferenceNode,
} from 'typescript-7/ast';
import {
    isArrayTypeNode,
    isIdentifier,
    isPropertySignatureDeclaration,
    isTypeLiteralNode,
    isTypeReferenceNode,
} from 'typescript-7/ast/is';
import { docHints, hasHints, type DocHints } from './docHints';
import {
    declarationsOf,
    entityText,
    jsDocText,
    memberName,
    OUTPUT_TYPES,
    paramDocTexts,
    typeParts,
    type LibDeclarations,
} from './libNodes';
import { LibSlots, type ApiSlot } from './libSlots';
import type { SlotStep } from '@shoreline/lang';

export interface ApiMember {
    signal: boolean;
    hints: DocHints;
}

export interface ApiParam {
    name: string;
    /** Takes a signal as the argument itself. */
    signal: boolean;
    rest: boolean;
    /** May be left out: marked optional, given a default, or a rest. */
    optional: boolean;
    hints: DocHints;
    /** Members of an option object this parameter accepts, by key. */
    options: ReadonlyMap<string, ApiMember> | null;
    /** The slot at `path` inside the argument; null when it takes no signal. */
    slot(path: readonly SlotStep[]): ApiSlot | null;
}

export type ApiSignature = readonly ApiParam[];

/** Whether a signal can be given to `p`, or to one of its options. */
export function takesSignal(p: ApiParam): boolean {
    return p.signal || [...(p.options?.values() ?? [])].some((m) => m.signal);
}

const SIGNAL_ALIASES = new Set(['Signal', 'Poly', 'LaneSum']);

/**
 * Reads the DSL lib's declarations: which parameter and member types accept a
 * signal, which option members a type offers, which types are video values,
 * and the range and default their docs state.
 */
export class LibTypes {
    private readonly signalMemo = new Map<string, boolean>();
    /** The `Video*` interfaces and every interface extending one. */
    private readonly videoInterfaces: ReadonlySet<string>;
    private readonly slots: LibSlots;

    constructor(private readonly lib: LibDeclarations) {
        const isVideoName = (name: string) =>
            declarationsOf(lib, name).some((i) =>
                i.name.text.startsWith('Video'),
            );
        this.videoInterfaces = new Set(
            [...lib.interfaces.keys()].filter(isVideoName),
        );
        this.slots = new LibSlots(lib, {
            isSignal: (type) => this.isSignal(type),
            memberHints: (member) => {
                const hints = docHints(jsDocText(member));
                return hasHints(hints) ? hints : undefined;
            },
        });
    }

    signature(decl: SignatureDeclaration): ApiParam[] {
        const paramDocs = paramDocTexts(decl);
        const params = decl.parameters.map((p): ApiParam => {
            const name = isIdentifier(p.name) ? p.name.text : '';
            const rest = p.dotDotDotToken !== undefined;
            // A rest parameter's type is the array of what each argument takes.
            const type =
                rest && p.type && isArrayTypeNode(p.type)
                    ? p.type.elementType
                    : p.type;
            return {
                hints: docHints(paramDocs.get(name) ?? ''),
                name,
                // `@param config.zoom` documents the `zoom` member of `config`.
                options: type
                    ? this.options(type, (key) =>
                          paramDocs.get(`${name}.${key}`),
                      )
                    : null,
                optional:
                    rest ||
                    p.questionToken !== undefined ||
                    p.initializer !== undefined,
                rest,
                signal: type ? this.isSignal(type) : false,
                slot: (path) => (type ? this.slots.slot(type, path) : null),
            };
        });
        // The summary describes an undocumented first parameter unless it
        // names another parameter or option member: then its range and
        // default are that one's.
        const [first, ...rest] = params;
        const summary = jsDocText(decl);
        const others = rest.flatMap((p) => [
            p.name,
            ...(p.options?.keys() ?? []),
        ]);
        if (
            first &&
            !paramDocs.has(first.name) &&
            !others.some((name) => summary.includes(`\`${name}\``))
        ) {
            params[0] = { ...first, hints: docHints(summary) };
        }
        return params;
    }

    private isSignal(type: TypeNode): boolean {
        const parts = typeParts(type);
        const references = parts.filter(isTypeReferenceNode);
        const hasNumber = parts.some(
            ({ kind }) => kind === SyntaxKind.NumberKeyword,
        );
        const hasOutput = references.some(({ typeName }) =>
            OUTPUT_TYPES.has(entityText(typeName)),
        );
        return (
            (hasNumber && hasOutput) ||
            references.some((reference) => this.isSignalReference(reference))
        );
    }

    private isSignalReference({
        typeArguments,
        typeName,
    }: TypeReferenceNode): boolean {
        const name = entityText(typeName);
        if (SIGNAL_ALIASES.has(name)) {
            return true;
        }
        const arg = typeArguments?.[0];
        if (name === 'OrArray' && arg) {
            return this.isSignal(arg);
        }
        const memo = this.signalMemo.get(name);
        if (memo !== undefined) {
            return memo;
        }
        const alias = this.lib.aliases.get(name);
        this.signalMemo.set(name, false);
        const result = alias ? this.isSignal(alias) : false;
        this.signalMemo.set(name, result);
        return result;
    }

    isVideoInterface(name: string): boolean {
        return this.videoInterfaces.has(name);
    }

    /** Whether `type` is a video value. */
    isVideo(type: TypeNode | undefined): boolean {
        return (
            type !== undefined &&
            typeParts(type).some(
                (part) =>
                    isTypeReferenceNode(part) &&
                    this.videoInterfaces.has(entityText(part.typeName)),
            )
        );
    }

    /**
     * Members of the option objects `type` accepts, or null for none. A member
     * without docs of its own takes `memberDoc(key)`.
     */
    private options(
        type: TypeNode,
        memberDoc: (key: string) => string | undefined,
    ): Map<string, ApiMember> | null {
        const members = new Map<string, ApiMember>();
        for (const part of typeParts(type)) {
            // Own members first, so an override shadows the inherited member.
            const lists = isTypeLiteralNode(part)
                ? [part]
                : isTypeReferenceNode(part)
                  ? declarationsOf(this.lib, entityText(part.typeName))
                  : [];
            for (const list of lists) {
                this.addMembers(list.members, members, memberDoc);
            }
        }
        return members.size > 0 ? members : null;
    }

    private addMembers(
        list: NodeArray<TypeElement>,
        into: Map<string, ApiMember>,
        memberDoc: (key: string) => string | undefined,
    ): void {
        for (const m of list) {
            const name = isPropertySignatureDeclaration(m)
                ? memberName(m.name)
                : null;
            if (!name || into.has(name)) {
                continue;
            }
            const own = docHints(jsDocText(m));
            const { type } = m as { type?: TypeNode };
            into.set(name, {
                hints: hasHints(own) ? own : docHints(memberDoc(name) ?? ''),
                signal: type ? this.isSignal(type) : false,
            });
        }
    }
}
