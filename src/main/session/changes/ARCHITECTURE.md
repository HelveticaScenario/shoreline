# Whose edit is whose

Performers in a session type in one text at once, and any of it can be broken at
any time. This is what tells their edits apart, so that one performer's code,
broken or not, never affects another's update. That is proved, not only tested.

**Covers:** `src/main/session/changes/`, `scripts/prove/`

## The rules

What performers can count on. Everything below serves these, and a change that
breaks one is a bug, even where the result plays.

1. **What you touch is yours until it matches what is playing again.** Typing,
   pasting, dragging, moving and renaming all count, the first key as much as the
   last. Moving an option is an edit to it like any other: with what someone else
   changed inside it, it becomes the mover's. Whoever then changes it has the
   whole move.
2. **A new track or module is one piece until it plays.** Whoever touched any of
   it last holds all of it, with the options and values in it.
3. **Once it plays, each option, value and list entry is its own piece.** So are
   the new ones that several performers add to it at once, also in options that
   the module did not have before.
4. **Layout, braces, commas and empty options around code that plays are
   nobody's.** Space typed in someone's new track does not take it from them
   either: that takes code.
5. **Formatting and controls take nothing from anyone.**
6. **Undo takes back only what you did, and makes nothing yours.** What you had
   taken goes back to whoever held it before you. If someone else has touched it
   since, it stays theirs.
7. **Putting the text back as it was leaves everyone what they held then**, such
   as deleting a stray key, or pasting code back where it was cut. Typing the same
   code anywhere else is an edit.
8. **Nobody's unfinished code stops anyone else's update.**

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

`changes.ts` holds this and nothing else. It has six ways to a new state:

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

A control does both `controlEdit` and `rebase`, in either order: its value plays
at once, and is written in the text when the control is let go.

Formatting is nobody's edit. It does a `controlEdit` for nobody and a `commit` of
what nobody then holds: the layout of someone's change stays in it, and the rest
is laid out in what plays (`formatting.ts`). Space that someone types in code that
someone else holds is written as a control's value is, and stays with the holder
(`isLayoutIn` in `controlEditing.ts`).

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
six steps:

1. **Nothing is lost.** The text is always exactly what was typed and what
   controls wrote.
2. **Your edits stay yours** while others type or move controls anywhere but in
   or right beside them, or in or right beside an edit that is, or land updates.
   Each still replaces the same code with the same.
3. **What others write elsewhere never reaches your update.** It plays the same,
   to the character, but for the commas of point 11. The one thing it can gain is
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

An edit that someone else takes from you, by deleting it or typing in it, is
remembered (`taken`) until you hold it again. It is yours again once they undo that,
delete what they added in it, or have what they typed against it stand as code of its
own. Typing or undoing that puts the text back as it was, since when nobody else wrote
anything and nothing else has come to play, leaves everyone what they held then
(`goneBack` in `goingBack.ts`). The text from before a control wrote the value that it
plays is none of those: typed again, it is an edit, or it would never play. Any other
undo goes on with the edit that it is in, as typing does,
or is matched with what was taken (`undoing.ts`). In code that someone else has
changed since, it is written as a control's value is, so it stays theirs. What it puts
back is whoever's it was taken from, also where code beside it was deleted then and is
back too, so that it goes after that and not before it (`putBack` in `untouched.ts`).
Redoing is making the edit again, so it takes that code like any edit. A statement
that reads as it plays has no changes, whoever put back what in it, a control too
(`asPlayed.ts`).
`recalling.ts` keeps each in every form it can be told in, since edits beside it
can leave room for only one of them. Once an update plays the start or the end of
one, such as the line break left of a deleted track, the rest is kept too. Only
the last hundred or so are remembered, and one is forgotten once an update plays
other code in its place.
Typing the same code again by hand is an edit like any other, so it is theirs,
unless they go on where they deleted it, or the text is then as it was: then neither
was an edit.

The proof is in [Dafny](https://dafny.org), about its own copy of the functions in
`changes.ts`, where the six steps have the same names but capitalized.
`pnpm prove` checks the proof, checks that it assumes nothing, and runs both
copies side by side on random steps to check that they do the same. Run it after
any change to `changes.ts` or `proof/`. The unit tests do not.

`proof/texts.dfy` is about texts with changes to them, `proof/edits.dfy` about
`edit`, `proof/controlEdits.dfy` about `controlEdit`, `proof/commits.dfy` about
`commit`, `proof/rebases.dfy` about `rebase`, `proof/rediffs.dfy` about `rediff`
and `rediffTaken`, and `proof/marks.dfy` about space, commas and braces.

## What is not proved

Everything that reads the language is outside the proof. A mistake in it can
divide edits badly but cannot break what is proved, but for one: where what plays
comes back around code that someone else wrote, `untouched.ts` tells that as theirs
by a `commit` and a `rebase`, and has to pick whoever held it.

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
- **What a control wrote.** Text is typed unless the editor it came from says that a
  control wrote it, as `src/main/session/ARCHITECTURE.md` describes.
  `controlEditing.ts` picks the change that a value is part of, and writes only what
  is new. A control moved in the code alone writes a value that does not play, so that
  is an edit of whoever moved it. A value that plays already is no edit of theirs:
  every update has it once, and is otherwise as it was. So `hearing.ts` tries the ways
  to tell it, and takes the first that leaves the least amiss in the updates: as one
  edit with all that the only performer to change its object, or its statement, did
  there, where a change left it out, or in or beside what someone holds. `settle.ts`
  divides what is told as one edit again, so each option stays its own piece where it
  can, and only what cannot be divided goes whole to whoever types in it. Where
  several performers have changed one object, an update of someone who deleted the
  option can still be without it, or ask for what another wrote beside it. So can
  one after a control that was moved in the code alone, where that lays the options
  out over lines anew. An option that a control moves twice, first in the call that
  plays and then in one after code that someone typed, can play in both.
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
- **Who holds an option that moved.** Whoever moved it, as with any code that is cut
  and pasted, and it goes from one to another whole: whoever changes or deletes it
  where it is takes the deletion of it from where it plays too, and gives both back
  (`optionMoves.ts`), so nobody is asked for the other half. An option that reads the
  same in another track moved there. An update has the
  options in the order that it was written in, which plays the same. Once an option
  is back where whoever wrote it had it, it is theirs again.
- **What an undo gives back.** `reversing.ts` finds the edit that an undo takes back
  among the latest ones, with whose the code was then: what someone deleted and has
  back is not told by how it reads, where others can have written the same.
  `restoring.ts` has all that comes back held as it was then, however many
  performers' edits were in it. What someone else deleted beside it stays theirs.
  Once someone undoes part of code that someone else holds, `originals.ts` has what
  each had of it before remembered without that part, so that it still goes back to
  them.
- **What nobody holds.** Options with nothing in them, on a module or method that
  plays the same without them, are no edit (`isNothing` in
  `src/lang/facets/callArgs.ts`), and options that are only in another order
  from what plays have no outline.
- **Whether an update can play.** `marks.ts` first brings along the braces that
  others typed around the sender's own entries, or puts some there where whoever
  typed them has deleted only one of the two and it does not play without. Whoever
  deletes one of two braces that someone else typed, or the comma before them, has
  only their own update broken: they hold the other brace (`loneBraces.ts`), and
  an update leaves out braces that no single comma parts from the argument before
  them. `commas.ts` leaves one comma between each two entries, looking only where
  code that was apart now meets (`src/lang/edits/seams.ts`) or where a new option
  has a comma beside one that plays, and what someone commented out in the comment.
  `needs.ts` refuses an update whose own code still does not play (`faults.ts`), and
  finds the changes of others that it makes no sense without: those that declare a
  name it uses, a group that a label of its own plays into, a track that it taps or a
  picture that it reads by its number, that hold an argument without which its own
  does not parse, that take out the option its own has the name of or what its own
  options or call are in place of, that are the other half of a rename or a move, or
  without which its code would be in another statement than it was written in, or in a
  comment (`straying.ts`). Nothing else of anyone's plays but what the sender was
  shown and agreed to: braces are brought along only if they are nothing but braces,
  and `marked` drops the commas if they would change any code. Layout that nobody
  holds, such as a bracket that formatting added, comes along unasked where the code
  does not parse without it.
- **What moved.** A statement, method or list entry that was renamed or moved is
  gone in one change and new in another, and either can have become someone else's
  since. An update has both or neither (`halves.ts`). Which code is which is not
  read off the text, where two can look alike. Each item that is gone (`items.ts`)
  is followed from edit to edit (`following.ts`): what is left of it where it was,
  or, once whoever took it away writes the same again, that (`finding.ts`), with
  whatever anyone makes of it from then on. One that is deleted key by key is what
  it was before the first key. A comment or an entry that is written before it is
  none of it, nor is one written after it in the same place. An item is followed too if it plays and is not where
  the changes have it, since code that is part of a change can be told in more
  than one place. Someone who deletes a method, list entry or statement from
  where it moved to is asked for the change that took it away. Someone who edits it
  there can take the whole move with it, and then nobody is asked.
- **What is outlined.** `owners.ts` says who holds each part of a statement. It
  tells which statement is which with `pairSlots` (`src/lang/pairing.ts`), as the
  editor's outlines do, so both mean the same one by an ID. While a statement does
  not parse, both tell its parts as they were when it last did.
- **What a control changed.** `moments.ts` works out the moves from the statements
  that play. Where a control adds an option or a call that someone has typed but not
  played, `adding.ts` has their update leave the added one out. Of a call with
  options, that is only the options that they typed too (`withMoves` in `moving.ts`).
  So it does with an option of a sound's track that someone made a picture, and the
  reverse. `moments.ts` also holds the buffer as it was when each update was asked
  for, and types what came after on top once it lands, with what one performer went on
  typing in one place as one edit if that leaves the text as it is.
- **What a cancelled update leaves.** While an update waits for its bar, the host
  keeps a second copy of all this as if the update had not landed (`fork` in
  `moments.ts`), and makes every step in both. Cancelling goes on with that copy, so
  it is no step of its own, and what the update played is pending again.

`src/main/session/__tests__/brokenCode.test.ts` checks point 3 of what is
proved through all of this, `src/main/session/__tests__/besideEdits.test.ts` and
`src/main/session/__tests__/besideEntries.test.ts` check code written right
beside someone else's, and `src/main/session/__tests__/facetFuzz.test.ts` and
`src/main/session/__tests__/trackFuzz.test.ts` check who ends up holding what.
`src/main/session/__tests__/sharedLines.test.ts` and
`src/main/session/__tests__/renamedTracks.test.ts` check edits to the same lines,
and `src/main/session/__tests__/lineFuzz.test.ts` that random ones play as whoever
made them left them.
`src/main/session/__tests__/sharedOptions.test.ts` and
`src/main/session/__tests__/optionsFuzz.test.ts` check options that several
performers write at once, move, undo and play in any order, and
`src/main/session/__tests__/heldBy.test.ts` checks the rules at the top of this
page one by one. `src/main/session/__tests__/guideRules.test.ts` checks each rule
that the app's guide gives, and that the guide has no others.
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
`src/main/session/__tests__/movedByKeys.test.ts` checks code that is moved, by keys
as by a paste, and that someone else changes there, and
`src/main/session/__tests__/undoneMoves.test.ts` undoing such a move.
`src/main/session/__tests__/undoneEdits.test.ts` checks that undoing an edit to
someone else's gives it back, whatever else happened since, and
`src/main/session/__tests__/undoneInTurn.test.ts` that two performers can undo and
redo what they wrote in each other's code in any order.
`src/main/session/__tests__/controlHolders.test.ts` checks points 8 and 9 of
what is proved, `src/main/session/__tests__/controlsAdding.test.ts` them for options
that a control adds beside someone's edit,
`src/main/session/__tests__/typedOverControls.test.ts` that a value typed over a
control's plays, `src/main/session/__tests__/readTracks.test.ts` that an update asks
for the tracks that it reads, and
`src/main/session/__tests__/formatFuzz.test.ts` that formatting changes nothing
that anyone plays or holds, whatever controls move and updates land around it.
