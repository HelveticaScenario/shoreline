# The patch tree

A patch as a tree that several performers edit at once. Whatever they do, in
whatever order it reaches each of them, two things hold:

- **The tree is never broken.** Every state prints as code that parses.
- **An update plays one performer's edits.** It holds what was playing plus
  their own changes, and nothing anyone else has yet to play.

A session's host uses it to tell performers' edits apart. The editor uses part of
it to keep the text whole, in a session and while Structural Editing is on in the
settings. Files stay ordinary Shoreline. It depends only on `@shoreline/lang`,
and uses no Node, Electron or DOM API.

**Covers:** `src/structure/`

## The language

The tree is written as Shoreline, with two additions: `_` is a hole, and code
that is commented out is still in the tree, switched off. A hole stops
its author's updates and nobody else's. Comments that hold no code are notes.

A name can be given a new value with `let` and `name = value`. Every such line
is a declaration in the tree, whichever word it starts with, and a name means
the nearest one above it. `naming.ts` picks the words when a patch is written:
the first line of a name says `let` if a later one gives it another value, and
`const` if none does. So taking out the first line, or two performers declaring
the same name, leaves code that runs.

A line inside a function can give a new value only to a name the function
declares. What a function did to a variable outside it would depend on when it
is called, so no one line of the patch would say what a name means, and one
performer's edits could not be told apart.

`kinds.ts` is the grammar: which pieces there are, what each holds and where it
fits. `parser.ts` reads any text at all and reports what it had to leave out.
`print.ts` writes a tree back, either whole or only the code that runs.

## An edit

1. `guard.ts` turns what was typed into text that is whole, by closing
   brackets, putting them around the code after them or stepping over what is
   there. `marks.ts` pairs brackets and quotes, and `commentMarks.ts` comments.
2. `replica.ts` parses only the lines that were edited, so no edit can reach
   into the lines around them.
3. `diff.ts` compares them with the tree and makes edits (`ops.ts`), each of
   one field of one node: its value, its place, or whether it is off. Code that
   moved in its line keeps its nodes, so what others do to it follows it. Code
   that was just deleted and is typed back is itself again, as after an undo.
4. Every copy adds the edits to its log and builds the tree from it
   (`tree.ts`). For each field the latest edit wins, by a clock all copies
   agree on.

`buildTree` accepts any edits: it leaves out a node that does not fit and a
move into itself. This is why no merge can fail.

## A claim

A claim (`claims.ts`) is edits that are not playing yet and that only play
together. Whoever made the last of them holds it, all of it.

- Code that has never played is one claim with everything inside it, whether it
  is a track, a line, a step or an argument. Any edit in it, even taking a piece
  out, claims the whole. Blank lines do not count.
- In code that plays, each value, switch and moved piece is a claim. So is what
  stands in a slot, and so are the arguments of a call, since adding one moves
  the others.

Claims follow from the edits and from what plays, so nothing stores them and
every copy works out the same ones.

## An update

`composeRun` (`run.ts`) adds all of one performer's claims to what is playing. A
claim plays whole, as everyone sees it, or not at all. The update is refused for
one of two reasons:

1. **Something in it is broken**: a hole, or a name that plays and that nothing
   would declare any more. These are its `problems`.
2. **It needs someone else's claim**, such as a `const` they have not played.
   These are its `needs`, and theirs in turn. The performer can bring them in,
   and then only a problem in those can refuse the update.

No other code can refuse it, whatever state it is in.

A run holds what everyone's code was when it was asked for. Claims it brings in
stay with whoever holds them until it lands, so dropping it changes nothing.
When it lands, what it held is playing and is no longer claimed, and anything
written since still is.

## Shared text

In a session, performers write one text, and `sharedPatch.ts` keeps the tree of
it on the host.

- `statements.ts` reads the text one statement at a time. One that the tree has no
  place for, such as a loop, is kept as written, as one piece. One that does not
  parse is a hole.
- Each edit is the difference between the tree and the text after it.
- `readable.ts` stands between the two. The text can be broken in several places
  at once, by different performers, and what it reads as always parses. A
  stretch that only lacks an ending is completed, and any other reads as it did
  before it broke. Edits elsewhere, even in the same line, go through, and a
  stretch reads as written again once it parses. Everyone who wrote in it since
  it broke has their updates refused until then.
- `undone.ts` forgets the edits to a line that reads as it plays.
- An update is written with the text of each statement as someone wrote it, with
  its comments and spacing. Only a statement that mixes performers' code is
  printed from the tree.

## In the editor

`src/renderer/components/patchEditor/structuralEdits.ts` hands each edit to
`settle.ts`, which completes it or leaves it.

- `typing.ts` does this for Shoreline text. It tries what the edit could mean,
  the likeliest first, and takes the first that `@shoreline/lang` parses, with a
  `_` at the caret where code is missing. It works on the statements the edit
  touches, and those around them stay as they are.
- An edit that nothing completes stays as it was made, and the editor marks where
  it stops making sense. Its brackets and quotes are still closed where they can
  be, so the statements around it are read as before and typing in them is
  completed as usual. Only a paste is taken back instead, all of it.
- A key typed at a `_` takes its place. `holes.ts` finds them for the editor.
- A statement that does not parse, such as one in an old file, takes any edit.
- A `_` left in the text refuses Update, which says where it is.

## Limits

- The tree has no place for some code, such as a loop or a function that changes
  a variable outside it. In shared text, such a statement is one claim.
- The engine can still refuse an update the tree allows, such as one that leaves
  out an argument a module needs.

## Prior work

The code here is Shoreline's own; these ideas come from others.

- [Hazel](https://hazel.org/): holes, which keep an unfinished program whole. Hazel runs
  a program around its holes; here a hole refuses its author's update.
- [tylr](https://tylr.fun), Hazel's editor: typing almost as in plain text while
  the editor supplies what is missing.
- [Grove](https://arxiv.org/abs/2412.18116): a shared program as pieces with
  permanent IDs, whose edits can arrive in any order. Grove keeps conflicting
  edits for people to settle; here the latest wins.
- Fractional indexing, as David Greenspan describes it and the
  `fractional-indexing` package implements it: `order.ts` puts an item between two
  others without renumbering any.
- Edits ordered by logical clocks, and moves into oneself left out, are common in
  research on replicated trees.

## Tests

`__tests__/jam.test.ts` has performers type, delete, move and switch off code over a
network that delays and repeats, and checks both promises at every step. Set
`FUZZ_SEEDS` and `FUZZ_FROM` to run more of them.
