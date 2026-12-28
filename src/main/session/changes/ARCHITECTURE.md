# Whose edit is whose

Performers in a session type in one text at once, and any of it can be broken at
any time. This is what tells their edits apart, so that one performer's code,
broken or not, never affects another's update. That is proved, not only tested.

**Covers:** `src/main/session/changes/`, `scripts/prove/`

## The model

A buffer is the text that plays and a list of **changes** to it that do not play
yet. A change is a stretch of the playing text, what it reads as instead, and
the one performer who holds it. The text everyone sees is the playing text with
every change made. An update is the playing text with its sender's changes made.

Nobody's edits are ever undone to work out an update, so nothing has to parse
for one to be worked out.

People hold entries, and the commas between them and the braces around them are
nobody's in particular. When Bob gives a module options and Fred adds one more,
each holds the one he wrote. Either can update first, and what plays has the
braces and the commas that it needs, whoever typed those (`marks.ts`). Only where
the code beside a comma does not parse without it, or two entries would read as
one, does whoever deletes the comma hold that code.

`changes.ts` holds this and nothing else, with `reorder.ts` and `giveBack.ts` for
what moves. There are eight ways to a new state:

- **`edit`**: someone edits the text, or undoes an edit. It becomes their change.
  If it is in or right beside a change of someone else's, it can take that one
  over, and undoing it gives that one back.
- **`controlEdit`**: a control writes its new value in the text. The value goes in
  the change it is written in, which stays with whoever holds it. Where nobody
  holds one, it is a change of whoever moved the control.
- **`commit`**: an update lands. Its changes are playing, and the rest stay.
- **`rebase`**: a control changes what plays, under the changes to it. So do the
  commas that an update needs.
- **`rediff`**: one performer's changes are told another way that reads the same,
  so that what someone else writes next is beside them and not in them.
- **`rediffTaken`**: the same for edits that someone else took, so that they can
  be given back whatever is edited beside them in the meantime.
- **`reorder`**: someone put the options of one call in another order, which it
  plays the same in. They move in what plays too, with what others changed in them.
- **`giveBack`**: others get back code that they wrote, and that someone who
  reordered it holds.

A control does both `controlEdit` and `rebase`, in either order: its value plays
at once, and is written in the text when the control is let go.

Formatting is nobody's edit. It does a `controlEdit` for nobody and a `commit` of
what nobody then holds: the layout of someone's change stays in it, and the rest
is laid out in what plays (`formatting.ts`).

Putting a call's options in another order is nobody's edit either: the `edit` that
does is followed by a `reorder`. `reordering.ts` finds what moved, `movedOptions.ts`
says which code went where, cut into whole options by `tiling.ts`, and
`remembering.ts` tells what others changed in it as they had it. `reorder` takes
that only if it is so, reading no more of the language than which brackets,
strings, patterns and comments a text opens (`scans.ts`). A move that any of them
refuses is an edit like any other, and so is moving an option to another object,
which changes what both play.

What a performer goes on typing or deleting in one place is one edit, however many
keys it took, so typed code is told as pasted code is. With each key, `moments.ts`
makes the whole edit again at once where it was started, and then what others
typed elsewhere since (`backlog.ts`). What they typed in another statement leaves
the changes it left then (`merging.ts`), and only what is beside the edit is made
again, unless that is more than two dozen edits. What comes of it is only another
way to tell the last key (`goingOn.ts`): it goes through `rediffTaken` and `edit`
like any other. The key is an edit of its own where:

- someone else would lose or gain an edit by it
- it puts code that someone else edited back in another place than it was cut
  from, which leaves the edit theirs
- what the edit wrote is someone else's, such as an entry of theirs that it moved
- code was deleted, and others hold more nearly what they would without the edit
- the text does not parse, and code its author had finished would become part of
  what is broken

Code that someone types, and code beside it that reads the same and that they then
delete, are two edits: what they typed is not what was there.

## What is proved

`proof/session.dfy` states it, for every text, every edit and any number of those
eight steps. Rules 2, 3, 4, 6 and 7 are about the first six, and rules 12 and 13
say what `reorder` and `giveBack` do:

1. **Nothing is lost.** The text is always exactly what was typed and what
   controls wrote.
2. **Your edits stay yours** while others type or move controls anywhere but in
   or right beside them, or in or right beside an edit that is, or land updates.
   Each still replaces the same code with the same.
3. **What others write elsewhere never reaches your update.** It plays the same,
   to the character, but for the commas of rule 11. The one thing it can gain is
   an edit of yours that they took and give back.
4. **Writing in the text never changes what plays.**
5. **Updates add up.** After someone else's lands, yours plays both.
6. **An update can land late.** It plays what it was asked to, with controls as
   they are by then, and what was typed since is still in the text and still
   waiting, typed again in as many edits or in fewer that leave the same text.
7. **Nobody can put code in your update** by typing, even in your edits. An edit
   given back to you does to the code that plays just what yours did, or nothing,
   but for space, commas and braces, which can be others'.
8. **A control reaches everyone.** Its new value is in every update that has no
   edit to it, and changes nothing else there.
9. **A control never changes who holds the code.** What it writes in stays with
   someone who held it, and everyone else holds what they held.
10. **Telling an edit another way changes nothing** that anyone sees or plays.
11. **Nothing but space, commas and braces of others' comes along unasked.**
    Without those, your update is what plays with your own edits, the ones you
    agreed to and the layout that nobody holds.
12. **Reordering a call's options is nobody's edit.** What plays has the same options
    in another order, each whole and with a comma between any two. So has your
    update when someone else reorders them, unless your own code is broken before
    them. You hold each edit that you held, to the same code, and gain only what was
    remembered as yours, none of it twice.
13. **Giving code back changes nothing that plays.** You hold what you held when
    someone else gives code back, and gain only edits that were remembered as yours,
    each once, or an option that is in one.

In both, the update of whoever reorders or gives back reads as it did, together with
the edits of those who are given any. Commas and the space right in braces are left
out of all this: they can be others than they were, and anyone's. An update that
plays edits of whoever reorders and of others who are given nothing is not covered.
Nor is what is remembered in the options that move: an edit that cannot go along is
forgotten. A comment can move apart from the option it is beside.

An edit that someone else takes from you, by deleting it or typing in it, is
remembered (`taken`) until you hold it again. It is yours again once they undo
that, delete what they added in it, or have what they typed against it stand as
code of its own. Typing or undoing that puts the text back as it was, since when
nobody else wrote anything and nothing else has come to play, leaves everyone
what they held then (`goneBack` in `goingBack.ts`). Any other undo goes on with
the edit that it is in, as typing does, or is matched with what was taken
(`undoing.ts`).
`recalling.ts` keeps each in every form it can be told in, since edits beside it
can leave room for only one of them. Once an update plays the start or the end of
one, such as the line break left of a deleted track, the rest is kept too. Only
the last hundred or so are remembered, and one is forgotten once an update plays
other code in its place.
Typing the same code again by hand is an edit like any other, so it is theirs,
unless they go on where they deleted it, or the text is then as it was: then neither
was an edit.

The proof is in [Dafny](https://dafny.org), about its own copy of the functions in
`changes.ts`, `reorder.ts`, `giveBack.ts` and `scans.ts`, where the eight steps have the same names
but capitalized.
`pnpm prove` checks the proof, checks that it assumes nothing, and runs both
copies side by side on random steps to check that they do the same. Run it after
any change to those four or `proof/`. The unit tests do not.

`proof/texts.dfy` is about texts with changes to them, `proof/edits.dfy` about
`edit`, `proof/controlEdits.dfy` about `controlEdit`, `proof/commits.dfy` about
`commit`, `proof/rebases.dfy` about `rebase`, `proof/rediffs.dfy` about `rediff`
and `rediffTaken`, `proof/marks.dfy` about space, commas and braces,
`proof/giveBacks.dfy` about `giveBack`, and `proof/reorders.dfy` and
`proof/movedEdits.dfy` about `reorder`, with `proof/scans.dfy`,
`proof/stretches.dfy` and `proof/gaps.dfy` about the code that moves.

## What is not proved

Everything that reads the language is outside the proof. A mistake in it can
divide edits badly but cannot break the rules above. Two more things are taken on
trust. A call plays the same whatever order its options are in: the proof says only
that they are the same options. `reordering.ts` moves them only where that is so, and
`movedOptions.ts` only where what plays and everyone's own update play the same one
of two options with one name. And undoing a reorder gives back the state that the
options were moved in, which nobody else has edited since and no update has played in
(`goingBack.ts`).

What reads the language:

- **How an edit is told.** `clearing.ts` first tells what others added or deleted
  as beside the edit where it can (`sliding.ts`), a comma or space at the end of
  what they added as apart from it (`parting.ts`), what they are typing right
  before code that plays as only that, and a deletion from the end of the code
  before it as one of that code alone. A line that someone emptied is one
  they deleted and a blank one, so whoever writes on it takes only that.
  `typing.ts` picks which changes an edit joins, and `undoing.ts` which one that
  puts code back does. Each then offers a tidier way to tell the result:
  `placing.ts` says which side of a deletion new code goes (`crossing.ts` where
  their update can be read with it on one side only, by the tests in
  `reading.ts`), and that code which goes on
  from what someone else started is part of that, though a comment goes on from
  nothing. `settle.ts` divides an
  author's changes into one for each thing they edited (`units.ts`, `wholes.ts`,
  `dividing.ts`, `cutting.ts`, `unmixing.ts`, `src/lang/textDiff.ts`), telling the entries of an object by
  name, and `returning.ts` gives back what they took and left whole
  (`toldBack.ts`). Code that its author deleted and wrote again with only
  deletions between the two is no change. `edit` takes it only if the text is the same and nobody gained
  or lost a change by it (`isFair`), and keeps the plain change otherwise. The
  editor moves lines by writing the one that they go past on their other side.
  They are told as cut and pasted (`movedLines.ts`), so what moved is what was
  picked, unless someone would lose an edit by that or it takes back less of an
  earlier move. Where someone deletes what someone else moved or renamed, at once
  or a key at a time from its end, that is first told where it plays, so the
  deletion is theirs alone (`unmoving.ts`). If they delete all that it went past
  too, it is told as one change to all of that.
- **What a control wrote.** Text is typed unless the editor it came from says that
  a control wrote it, as `src/main/session/ARCHITECTURE.md` describes.
  `controlEditing.ts` picks the change that a value is part of, and writes only
  what is new.
- **What formatting is.** The editor says that too. `formatting.ts` divides it at
  the words that both layouts have, and writes each piece in the change it is in,
  or as nobody's. What plays is laid out too as far as it, and every update, stays
  the same program (`sameProgram` in `src/lang/`). Without a line break that two
  performers' edits share, one of their updates can need the other's edit. What an
  edit changes besides the layout is written as a control's value is, so it takes
  no one's edit either.
- **What a claim is.** A track or a module that has never played is one change, so
  whoever types in any of it takes all of it. So are the modules that someone put
  in another order, though not the rest of their chain, nor any that someone else
  changed. In code that plays, or that someone took out of a comment, each value is
  its own, and so is each entry added to a list. New options of a module
  or method that plays are not one claim: each option in them is its own
  (`takesOptions` in `src/lang/facets/params.ts`). They are one claim where one of
  them is required, after another new argument, which they are nothing without, or
  in a call of the patch's own function, which can tell whether it was given any.
  Someone's options are divided the same way if someone else closed the braces
  that they opened (`settleBeside` in `settle.ts`).
- **What order options are in.** A module or a method plays the same whatever that
  is, so moving one among them is nobody's edit: it moves in what plays too
  (rule 12), and undoing that puts what plays back in the order it was in. Another
  option that someone deleted since stays deleted, as their edit. If they deleted
  the one that moved, undoing the cut puts it back: as nobody's edit if it reads as
  it plays, or as an edit of whoever undoes if someone had changed it, and then it
  stays deleted for whoever deleted it. If the cut and the paste are undone at once,
  it stays deleted.
  What someone else changed in it or added stays theirs, and so does an option
  that they wrote where others come back by an undo. With more than eight people's
  changes in one option, it is an edit. It is an edit in a list, though
  only of the entry that moves (`diffSlot` in `src/lang/facets/slotDiff.ts`), in an
  object that is no call's options, such as an EQ band or a groove, and in a call
  of the patch's own function. So it is between two options whose code could tell
  which runs first: one binds a name with `:=` or changes something, and the other
  changes or reads something (`orderedEntries` in `src/lang/facets/options.ts`).
- **Whether an update can play.** `marks.ts` first brings along the braces that
  others typed around the sender's own entries, and `commas.ts` leaves one comma
  between each two, looking only where code that was apart now meets
  (`src/lang/edits/seams.ts`), and what someone commented out in the comment.
  `needs.ts` refuses an update whose own code still does not play (`faults.ts`),
  and finds the changes of others that it makes no sense without: those that
  declare a name it uses, that hold an argument without which its own does not
  parse, that take out the option its own has the name of or what its own options
  or call are in place of, that are the other half of a rename or a move, or
  without which its code would be in another statement than it was written in, or
  in a comment (`straying.ts`). Nothing else of anyone's plays but what the
  sender was shown and agreed to: braces are brought along only if they are nothing
  but braces, and `marked` drops the commas if they would change any code. Layout that nobody holds, such as a
  bracket that formatting added, comes along unasked where the code does not parse
  without it.
- **What moved.** A statement, method or list entry that was renamed or moved is
  gone in one change and new in another, and either can have become someone else's
  since. An update has both or neither (`halves.ts`). Which code is which is not
  read off the text, where two can look alike. Each item that is gone (`items.ts`)
  is followed from edit to edit (`following.ts`): what is left of it where it was,
  or, once whoever took it away writes the same again, that (`finding.ts`), with
  whatever anyone makes of it from then on. A comment or an entry that is written
  before it is none of it. An item is followed too if it plays and is not where
  the changes have it, since code that is part of a change can be told in more
  than one place. Someone who deletes an item from where it moved to is
  asked for the change that took it away. Someone who edits a moved method or
  entry can take the whole move with it, and then nobody is asked.
- **What is outlined.** `owners.ts` says who holds each part of a statement. It
  tells which statement is which with `pairSlots` (`src/lang/pairing.ts`), as the
  editor's outlines do, so both mean the same one by an ID. While a statement does
  not parse, both tell its parts as they were when it last did.
- **What a control changed.** `moments.ts` works out the moves from the
  statements that play. Where a control adds an option or a call that someone has
  typed but not played, `adding.ts` has their update leave the added one out. It
  also holds the buffer as it was when each update was asked for, and types what
  came after on top once it lands, with what one performer went on typing in one
  place as one edit if that leaves the text as it is.

`src/main/session/__tests__/brokenCode.test.ts` checks rule 3 through all of
this, `src/main/session/__tests__/besideEdits.test.ts` and
`src/main/session/__tests__/besideEntries.test.ts` check code written right
beside someone else's, and `src/main/session/__tests__/facetFuzz.test.ts` and
`src/main/session/__tests__/trackFuzz.test.ts` check who ends up holding what.
`src/main/session/__tests__/sharedLines.test.ts` and
`src/main/session/__tests__/renamedTracks.test.ts` check edits to the same lines,
and `src/main/session/__tests__/lineFuzz.test.ts` that random ones play as whoever
made them left them.
`src/main/session/__tests__/sharedOptions.test.ts` and
`src/main/session/__tests__/optionsFuzz.test.ts` check options that several
performers write at once, undo and play in any order, and
`src/main/session/__tests__/reorder.test.ts` what `reorder` and `giveBack` refuse.
`src/main/session/__tests__/typedEntries.test.ts` and the `typed` tests beside it
check that code typed key by key is held as pasted code is, and plays as whoever
wrote each entry left it, also where code is commented out
(`src/main/session/__tests__/typedCommentedOut.test.ts` and
`src/main/session/__tests__/typedCommentedLines.test.ts`).
`src/main/session/__tests__/movedLines.test.ts` checks lines moved past someone
else's, and `src/main/session/__tests__/movedHalves.test.ts` and
`src/main/session/__tests__/followedMoves.test.ts` that what moved plays in one
place whoever changes or deletes it, and `src/main/session/__tests__/movedInTurn.test.ts`
that what is beside it stays whose it is. `src/main/session/__tests__/mergedIn.test.ts` checks that
making what others typed in other statements again leaves what it left.
`src/main/session/__tests__/undoneEdits.test.ts` checks that undoing an edit to
someone else's gives it back, whatever else happened since, and
`src/main/session/__tests__/undoneInTurn.test.ts` that two performers can undo and
redo what they wrote in each other's code in any order.
`src/main/session/__tests__/controlHolders.test.ts` checks rules 8 and 9, and
`src/main/session/__tests__/formatFuzz.test.ts` that formatting changes nothing
that anyone plays or holds, whatever controls move and updates land around it.
