import type {
    Node,
    SignatureDeclaration,
    SourceFile,
    TypeLiteralNode,
} from 'typescript-7/ast';
import {
    isClassDeclaration,
    isFunctionDeclaration,
    isIdentifier,
    isInterfaceDeclaration,
    isMethodDeclaration,
    isMethodSignatureDeclaration,
    isModuleDeclaration,
    isPropertySignatureDeclaration,
    isTypeAliasDeclaration,
    isTypeLiteralNode,
    isTypeReferenceNode,
    isVariableStatement,
} from 'typescript-7/ast/is';
import { hasHints } from './docHints';
import {
    entityText,
    libDeclarations,
    memberName,
    push,
    typeParts,
    type LibDeclarations,
} from './libNodes';
import {
    LibTypes,
    takesSignal,
    type ApiMember,
    type ApiParam,
    type ApiSignature,
} from './libTypes';

/**
 * Audio and video values have methods of the same name (`range`, `fold`) with
 * other parameters.
 */
export type Family = 'audio' | 'video';

/** The interface whose methods are the chain modules. */
const CHAIN_INTERFACE = 'ModuleChain';
const MAX_CHAIN_DEPTH = 8;

/** A function or method the DSL lib declares. */
export interface LibCallable {
    family: Family;
    /** Its name: dotted for a function (`$phase.bend`), bare for a method. */
    name: string;
    /** The path it has as a chain module (`lpf`, `mi.chorus`), if it has one. */
    chain: string | null;
    /** Its parameters, the same for every overload. */
    readonly signature: ApiSignature;
}

interface Declared extends Omit<LibCallable, 'signature'> {
    declarations: SignatureDeclaration[];
}

/** Every function and method of the DSL lib, by where it is declared. */
export class LibIndex {
    private readonly byStart = new Map<number, Declared>();
    private readonly byKey = new Map<string, Declared>();
    private readonly functionsByLastName = new Map<string, Declared[]>();
    private readonly methods = new Map<string, Declared>();
    private readonly chains = new Map<string, Declared>();
    private readonly signatures = new Map<Declared, ApiSignature>();
    private readonly types: LibTypes;

    constructor(file: SourceFile) {
        const lib = libDeclarations(file);
        this.types = new LibTypes(lib);
        const chainInterfaces = this.addChains(lib);
        this.addCallables(file, '', chainInterfaces);
    }

    /** True when the indexed file contained no DSL declarations (e.g. startup placeholder `export {};`). */
    get isEmpty(): boolean {
        return this.byStart.size === 0;
    }

    /** The callable a declaration starting at `start` is part of. */
    at(start: number): LibCallable | null {
        return this.callable(this.byStart.get(start));
    }

    /** The function of that dotted name. */
    function(name: string): LibCallable | null {
        return this.callable(this.byKey.get(`function ${name}`));
    }

    /** The chain module at a dotted path. */
    chain(path: string): LibCallable | null {
        return this.callable(this.chains.get(path));
    }

    /** The method of that name, whichever type has it. */
    method(family: Family, name: string): LibCallable | null {
        return this.callable(this.methods.get(`${family} ${name}`));
    }

    private callable(declared: Declared | undefined): LibCallable | null {
        if (!declared) {
            return null;
        }
        const { chain, family, name } = declared;
        const signatureOf = () => this.signatureOf(declared);
        return {
            chain,
            family,
            name,
            get signature() {
                return signatureOf();
            },
        };
    }

    private signatureOf(declared: Declared): ApiSignature {
        const known = this.signatures.get(declared);
        if (known) {
            return known;
        }
        const own = mergeSignatures(
            declared.declarations.map((d) => this.types.signature(d)),
        );
        const signature =
            this.byKey.get(`function ${declared.name}`) === declared
                ? own
                : this.withFunctionHints(declared, own);
        this.signatures.set(declared, signature);
        return signature;
    }

    /**
     * A method often documents only a summary, while the function it forwards
     * to (`.osc` to `$v.osc`) documents each parameter. One without hints takes
     * those of the same-named parameter on the only function of its family
     * whose name ends in the method's.
     */
    private withFunctionHints(
        { family, name }: Declared,
        own: ApiSignature,
    ): ApiSignature {
        const functions = (this.functionsByLastName.get(name) ?? [])
            .filter((fn) => fn.family === family)
            .map((fn) => this.signatureOf(fn))
            .filter((signature) => signature.some(takesSignal));
        if (functions.length !== 1) {
            return own;
        }
        const byName = new Map(functions[0].map((p) => [p.name, p]));
        return own.map((param) => {
            const source = byName.get(param.name);
            return source ? withHintsOf(param, source) : param;
        });
    }

    private add(
        container: string,
        declared: Omit<Declared, 'declarations'>,
        declaration: SignatureDeclaration,
    ): void {
        const key = `${container} ${declared.name}`;
        let known = this.byKey.get(key);
        if (!known) {
            known = { ...declared, declarations: [] };
            this.byKey.set(key, known);
            if (container === 'function') {
                push(
                    this.functionsByLastName,
                    declared.name.slice(declared.name.lastIndexOf('.') + 1),
                    known,
                );
            } else {
                const method = `${declared.family} ${declared.name}`;
                if (!this.methods.has(method)) {
                    this.methods.set(method, known);
                }
            }
        }
        known.declarations.push(declaration);
        this.byStart.set(declaration.pos, known);
    }

    /**
     * Adds the chain modules: the methods of `ModuleChain` and of the
     * namespaces its properties name. Gives the interfaces they are in.
     */
    private addChains(lib: LibDeclarations): ReadonlySet<string> {
        const found = new Set<string>();
        const visit = (prefix: string, type: string, depth: number): void => {
            if (depth > MAX_CHAIN_DEPTH) {
                return;
            }
            found.add(type);
            for (const iface of lib.interfaces.get(type) ?? []) {
                for (const member of iface.members) {
                    if (isMethodSignatureDeclaration(member)) {
                        const name = memberName(member.name);
                        if (!name) {
                            continue;
                        }
                        const chain = prefix + name;
                        this.add(
                            type,
                            { chain, family: 'audio', name },
                            member,
                        );
                        this.chains.set(
                            chain,
                            this.byKey.get(`${type} ${name}`)!,
                        );
                    } else if (
                        isPropertySignatureDeclaration(member) &&
                        isTypeReferenceNode(member.type)
                    ) {
                        visit(
                            `${prefix}${memberName(member.name)}.`,
                            entityText(member.type.typeName),
                            depth + 1,
                        );
                    }
                }
            }
        };
        visit('', CHAIN_INTERFACE, 0);
        return found;
    }

    private addFunction(name: string, declaration: SignatureDeclaration): void {
        const family = this.types.isVideo(declaration.type) ? 'video' : 'audio';
        this.add('function', { chain: null, family, name }, declaration);
    }

    private addMethods(
        container: string,
        family: Family,
        members: Iterable<Node>,
    ): void {
        for (const member of members) {
            if (
                isMethodSignatureDeclaration(member) ||
                isMethodDeclaration(member)
            ) {
                const name = memberName(member.name);
                if (name) {
                    // A ranged signal overloads the chain modules it has.
                    const chain =
                        family === 'audio' && this.chains.has(name)
                            ? name
                            : null;
                    this.add(container, { chain, family, name }, member);
                }
            }
        }
    }

    /** The methods of a declared object (`$v`, `$phase`), as functions. */
    private addObjectMembers(prefix: string, type: TypeLiteralNode): void {
        for (const member of type.members) {
            if (isMethodSignatureDeclaration(member)) {
                const name = memberName(member.name);
                if (name) {
                    this.addFunction(`${prefix}.${name}`, member);
                }
            } else if (
                isPropertySignatureDeclaration(member) &&
                isTypeLiteralNode(member.type)
            ) {
                this.addObjectMembers(
                    `${prefix}.${memberName(member.name)}`,
                    member.type,
                );
            }
        }
    }

    private addCallables(
        node: Node,
        prefix: string,
        chainInterfaces: ReadonlySet<string>,
    ): void {
        const familyOf = (type: string): Family =>
            this.types.isVideoInterface(type) ? 'video' : 'audio';
        if (isFunctionDeclaration(node)) {
            if (node.name) {
                this.addFunction(prefix + node.name.text, node);
            }
        } else if (isModuleDeclaration(node)) {
            // `declare global` is a module named `global`.
            const inner =
                isIdentifier(node.name) && node.name.text !== 'global'
                    ? `${prefix}${node.name.text}.`
                    : prefix;
            node.body?.forEachChild((child) =>
                this.addCallables(child, inner, chainInterfaces),
            );
        } else if (isVariableStatement(node)) {
            for (const { name, type } of node.declarationList.declarations) {
                if (isIdentifier(name) && type && isTypeLiteralNode(type)) {
                    this.addObjectMembers(prefix + name.text, type);
                }
            }
        } else if (isInterfaceDeclaration(node)) {
            const name = node.name.text;
            if (!chainInterfaces.has(name)) {
                this.addMethods(name, familyOf(name), node.members);
            }
        } else if (isClassDeclaration(node)) {
            const name = node.name?.text ?? '';
            this.addMethods(name, familyOf(name), node.members);
        } else if (isTypeAliasDeclaration(node)) {
            for (const { members } of typeParts(node.type).filter(
                isTypeLiteralNode,
            )) {
                this.addMethods(node.name.text, 'audio', members);
            }
        } else {
            node.forEachChild((child) =>
                this.addCallables(child, prefix, chainInterfaces),
            );
        }
    }
}

function withHintsOf(param: ApiParam, source: ApiParam): ApiParam {
    let options = param.options;
    if (options && source.options) {
        const merged = new Map(options);
        for (const [key, member] of options) {
            const from = source.options.get(key);
            if (from && !hasHints(member.hints)) {
                merged.set(key, { ...member, hints: from.hints });
            }
        }
        options = merged;
    }
    return {
        ...param,
        hints: hasHints(param.hints) ? param.hints : source.hints,
        options,
    };
}

/**
 * One signature for every overload: a parameter, member or slot takes a signal
 * only when each overload that has it says so, and a parameter is optional
 * when any overload may leave it out.
 */
function mergeSignatures(overloads: ApiParam[][]): ApiParam[] {
    const length = Math.max(...overloads.map((s) => s.length));
    const merged: ApiParam[] = [];
    for (let i = 0; i < length; i++) {
        const at = overloads.map((s) => s[i]).filter((p) => p !== undefined);
        let options: Map<string, ApiMember> | null = null;
        for (const p of at) {
            for (const [key, member] of p.options ?? []) {
                options ??= new Map();
                const prev = options.get(key);
                options.set(
                    key,
                    prev
                        ? {
                              hints: prev.hints,
                              signal: prev.signal && member.signal,
                          }
                        : member,
                );
            }
        }
        merged.push({
            hints: at[0].hints,
            name: at[0].name,
            optional:
                at.length < overloads.length || at.some((p) => p.optional),
            options,
            rest: at.some((p) => p.rest),
            signal: at.every((p) => p.signal),
            slot: (path) => {
                const slots = at.map((p) => p.slot(path));
                return slots.every((s) => s !== null) ? slots[0] : null;
            },
        });
    }
    return merged;
}
