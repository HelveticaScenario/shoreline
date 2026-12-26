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

`changes.ts` holds this and nothing else. It has six ways to a new state:

- **`type`**: someone edits the text, or undoes an edit. It becomes their change.
  If it is in or right beside a change of someone else's, it can take that one
  over, and undoing it gives that one back.
- **`turn`**: a control writes its new value in the text. The value goes in the
  change it is written in, which stays with whoever holds it. Where nobody holds
  one, it is a change of whoever moved the control.
- **`play`**: an update lands. Its changes are playing, and the rest stay.
- **`move`**: a control changes what plays.
- **`retell`**: one performer's changes are told another way that reads the same,
  so that what someone else writes next is beside them and not in them.
- **`recall`**: the same for edits that someone else took, so that they can be
  given back whatever is edited beside them in the meantime.

A control does both `turn` and `move`, in either order: its value plays at once,
and is written in the text when the control is let go.

Formatting is nobody's edit. It does a `turn` for nobody and a `play` of what
nobody then holds: the layout of someone's change stays in it, and the rest is
laid out in what plays (`formatting.ts`).

## What is proved

`proof/session.dfy` states it, for every text, every edit and any number of
steps:

1. **Nothing is lost.** The text is always exactly what was typed and what
   controls wrote.
2. **Your edits stay yours** while others type or move controls anywhere but in
   or right beside them, or in or right beside an edit that is, or land updates.
   Each still replaces the same code with the same.
3. **What others write elsewhere never reaches your update.** It plays the same,
   to the character. The one thing it can gain is an edit of yours that they took
   and give back.
4. **Writing in the text never changes what plays.**
5. **Updates add up.** After someone else's lands, yours plays both.
6. **An update can land late.** It plays what it was asked to, and what was typed
   since is still in the text and still waiting.
7. **Nobody can put code in your update** by typing, even in your edits. An edit
   given back to you does to what plays just what yours did.
8. **A control reaches everyone.** Its new value is in every update that has no
   edit to it, and changes nothing else there.
9. **A control never changes who holds the code.** What it writes in stays with
   someone who held it, and everyone else holds what they held.
10. **Telling an edit another way changes nothing** that anyone sees or plays.

An edit that someone else takes from you, by deleting it or typing in it, is
remembered (`taken`), and is yours again once they undo that, delete what they
added in it, or have what they typed against it stand as code of its own.
An undo that leaves the text as others' edits alone would have left it leaves
everyone what they would hold then (`unwriting.ts`). Any other is matched with
what was taken (`undoing.ts`).
`recalling.ts` keeps each in every form it can be told in, since edits beside it
can leave room for only one of them. Once an update plays the start or the end of
one, such as the line break left of a deleted track, the rest is kept too. Only
the last hundred or so are remembered, and one is forgotten once an update plays
other code in its place.
Typing the same code again by hand is an edit like any other: it is theirs.

The proof is in [Dafny](https://dafny.org), about its own copy of the functions in
`changes.ts`. `pnpm prove` checks the proof, checks that it assumes nothing,
and runs both copies side by side on random steps to check that they do the same.
Run it after any change to `changes.ts` or `proof/`. The unit tests do not.

`proof/texts.dfy` is about texts with changes to them, `proof/edits.dfy` about
`type`, `proof/turns.dfy` about `turn`, `proof/landings.dfy` about `play`,
`proof/controls.dfy` about `move` and `proof/tellings.dfy` about `retell` and
`recall`.

## What is not proved

Everything that reads the language is outside the proof, so a mistake in it can
divide edits badly but cannot break the rules above:

- **How an edit is told.** `clearing.ts` first tells what others added or deleted
  as beside the edit where it can (`sliding.ts`), and a deletion from the end of the code before
  it as one of that code alone. A line that someone emptied is one they deleted
  and a blank one, so whoever writes on it takes only that. `typing.ts` picks which changes an edit joins, and
  `undoing.ts` which one that puts code back does. Each then offers a tidier way
  to tell the result: `placing.ts` says which side of a deletion new code goes,
  and that code which goes on from what someone else started is part of that,
  `settle.ts` divides an author's changes into one for each thing they edited
  (`units.ts`, `dividing.ts`, `src/lang/textDiff.ts`), and `returning.ts` gives
  back what they took and left whole. `type` takes it only if the text is the
  same and nobody gained or lost a change by it (`isFair`), and keeps the plain
  change otherwise.
- **What a control wrote.** Text is typed unless the editor it came from says that
  a control wrote it, as `src/main/session/ARCHITECTURE.md` describes. `turning.ts`
  picks the change that a value is part of, and writes only what is new.
- **What formatting is.** The editor says that too. `formatting.ts` divides it at
  the words that both layouts have, and writes each piece in the change it is in,
  or as nobody's. What plays is laid out too as far as it, and every update, stays
  the same program (`sameProgram` in `src/lang/`). Without a line break that two
  performers' edits share, one of their updates can need the other's edit. What an
  edit changes besides the layout is written as a control's value is, so it takes
  no one's edit either.
- **What a claim is.** A track or a module that has never played is one change, so
  whoever types in any of it takes all of it. So are the modules that someone put
  in another order, though not the rest of their chain. In code that plays, each
  value is its own, and so is each entry added to a list, with one comma.
- **Whether an update can play.** `needs.ts` refuses one whose own code does not
  parse, and finds the changes of others that it makes no sense without: those
  that declare a name it uses, that hold the entry its own comes after, that are
  the other half of a rename (`renaming.ts`), or without which its code would be
  in another statement than it was written in (`straying.ts`).
  Nothing of anyone else's plays but what the sender was shown and agreed to.
  Layout that nobody holds, such as a bracket that formatting added, comes along
  unasked where the code does not parse without it.
- **What is outlined.** `owners.ts` says who holds each part of a statement. It
  tells which statement is which with `pairSlots` (`src/lang/pairing.ts`), as the
  editor's outlines do, so both mean the same one by an ID. While a statement does
  not parse, both tell its parts as they were when it last did.
- **What a control changed.** `moments.ts` works out the moves from the
  statements that play. Where a control adds an option or a call that someone has
  typed but not played, `adding.ts` has their update leave the added one out. It
  also holds the buffer as it was when each update was asked for, and types what
  came after on top once it lands. `backlog.ts` keeps that, with what one performer
  goes on typing in one place as one edit.

`src/main/session/__tests__/brokenCode.test.ts` checks rule 3 through all of
this, `src/main/session/__tests__/besideEdits.test.ts` and
`src/main/session/__tests__/besideEntries.test.ts` check code written right
beside someone else's, and `src/main/session/__tests__/facetFuzz.test.ts` and
`src/main/session/__tests__/trackFuzz.test.ts` check who ends up holding what.
`src/main/session/__tests__/sharedLines.test.ts` and
`src/main/session/__tests__/renamedTracks.test.ts` check edits to the same lines,
and `src/main/session/__tests__/lineFuzz.test.ts` that random ones play as whoever
made them left them.
`src/main/session/__tests__/undoneEdits.test.ts` checks that undoing an edit to
someone else's gives it back, whatever else happened since.
`src/main/session/__tests__/controlHolders.test.ts` checks rules 8 and 9, and
`src/main/session/__tests__/formatFuzz.test.ts` that formatting changes nothing
that anyone plays or holds, whatever controls move and updates land around it.
