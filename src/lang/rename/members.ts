import {
    isIdentifier,
    type ClassNode,
    type Program,
    type ShorelineNode,
} from '../ast';
import { isClass, keyName } from '../nodeQueries';
import { buildScopes } from '../scope';
import { walkAst } from '../walk';
import { alreadyTaken, type PatchRename } from './checks';

interface Member {
    name: string;
    /** Whether it is on the class, and not on what the class makes. */
    isStatic: boolean;
    isRenamed: boolean;
}

/** Names a member cannot have without changing what its object is. */
const OBJECT_NAMES = new Set(['__proto__', 'constructor']);

/** The fields a constructor's parameters declare. */
function parameterFields(member: ShorelineNode): ShorelineNode[] {
    return member.type === 'MethodDefinition' && member.kind === 'constructor'
        ? member.value.params.filter(
              ({ type }) => type === 'TSParameterProperty',
          )
        : [];
}

function memberNodes(node: ShorelineNode): ShorelineNode[] {
    switch (node.type) {
        case 'ObjectExpression':
            return node.properties;
        case 'ClassBody':
        case 'TSInterfaceBody':
            return node.body.flatMap((member) => [
                member,
                ...parameterFields(member),
            ]);
        case 'TSTypeLiteral':
        case 'TSEnumDeclaration':
            return node.members;
        default:
            return [];
    }
}

/** The node that names `member`, if any. */
function keyOf(member: ShorelineNode): ShorelineNode | null {
    if (member.type === 'TSParameterProperty') {
        const { parameter } = member;
        return parameter.type === 'AssignmentPattern'
            ? parameter.left
            : parameter;
    }
    return member.type === 'TSEnumMember'
        ? member.id
        : 'key' in member
          ? member.key
          : null;
}

/** The members of each object, type and class of a patch. */
function memberLists(program: Program, edited: readonly number[]) {
    const lists = new Map<ShorelineNode, Member[]>();
    walkAst(program, (node) => {
        const members = memberNodes(node).flatMap((member) => {
            const key = keyOf(member);
            const computed = 'computed' in member && member.computed;
            const name = keyName(key, computed);
            return key && name !== null
                ? {
                      // An edit of a quoted name starts after its quote.
                      isRenamed: edited.some(
                          (at) => key.start <= at && at < key.end,
                      ),
                      isStatic: 'static' in member && member.static === true,
                      name,
                  }
                : [];
        });
        if (members.length > 0) {
            lists.set(node, members);
        }
    });
    return lists;
}

/** The members of each class, with those of the classes it extends. */
function withInherited(
    program: Program,
    lists: ReadonlyMap<ShorelineNode, Member[]>,
): Member[][] {
    const scopes = buildScopes(program);
    const classes = new Map<ShorelineNode, ClassNode>();
    const found: ClassNode[] = [];
    walkAst(program, (node) => {
        if (isClass(node)) {
            found.push(node);
            if (node.id) {
                classes.set(node.id, node);
            }
        } else if (
            node.type === 'VariableDeclarator' &&
            node.init?.type === 'ClassExpression'
        ) {
            classes.set(node.id, node.init);
        }
    });
    const parentOf = ({ superClass }: ClassNode) => {
        const binding = isIdentifier(superClass)
            ? scopes.resolve(superClass)
            : null;
        return binding ? classes.get(binding.node) : undefined;
    };
    return found.map((node) => {
        const chain = new Set<ClassNode>();
        for (
            let at: ClassNode | undefined = node;
            at && !chain.has(at);
            at = parentOf(at)
        ) {
            chain.add(at);
        }
        return [...chain].flatMap(({ body }, i) =>
            (lists.get(body) ?? []).filter(
                ({ name }) => i === 0 || !name.startsWith('#'),
            ),
        );
    });
}

/** Whether `members` has the new name both renamed and from before. */
function clashes(members: readonly Member[], newName: string): boolean {
    const named = members.filter(({ name }) => name === newName);
    return named.some(
        (a) =>
            a.isRenamed &&
            named.some(
                (b) =>
                    !b.isRenamed &&
                    (a.isStatic === b.isStatic || newName.startsWith('#')),
            ),
    );
}

/** Why `rename` cannot change the member it changes in `program`, if so. */
export function memberProblem(
    program: Program,
    rename: PatchRename,
): string | null {
    const { newName } = rename;
    const lists = memberLists(
        program,
        rename.edited.spans.map(({ start }) => start),
    );
    const renamed = [...lists.values()]
        .flat()
        .filter((m) => m.isRenamed && m.name === newName);
    if (renamed.length === 0) {
        return null;
    }
    if (OBJECT_NAMES.has(newName)) {
        return `${newName} cannot name a member: every object has one of its own`;
    }
    return [...lists.values(), ...withInherited(program, lists)].some((list) =>
        clashes(list, newName),
    )
        ? alreadyTaken(newName)
        : null;
}
