include "texts.dfy"
include "marks.dfy"

/** Changes, those that are remembered too, told another way. */
module Rediffs {
  import opened Texts
  import opened Marks

  /** Whether `cs` say from `from` to `to` what changes `i` up to `j` do, by the same one. */
  predicate IsRediffed(s: State, i: nat, j: nat, from: nat, to: nat, cs: seq<Change>)
    requires Valid(s)
  {
    i < j <= |s.changes| && from <= to <= |s.playing| &&
    var mid := s.changes[i..j];
    Fits(s.changes[..i], 0, from) && Fits(mid, from, to) && Fits(s.changes[j..], to, |s.playing|) &&
    Fits(cs, from, to) && Read(s.playing, cs, from, to) == Read(s.playing, mid, from, to) &&
    forall c <- mid + cs :: c.owner == mid[0].owner
  }

  function Rediff(s: State, i: nat, j: nat, from: nat, to: nat, cs: seq<Change>): State
    requires Valid(s)
  {
    if IsRediffed(s, i, j, from, to, cs)
    then s.(changes := s.changes[..i] + cs + s.changes[j..])
    else s
  }

  // The text everyone sees is the same.
  lemma RediffKeepsText(s: State, i: nat, j: nat, from: nat, to: nat, cs: seq<Change>)
    requires Valid(s)
    ensures var t := Rediff(s, i, j, from, to, cs); Valid(t) && Text(t) == Text(s)
  {
    if IsRediffed(s, i, j, from, to, cs) {
      var (left, mid, right) := (s.changes[..i], s.changes[i..j], s.changes[j..]);
      assert s.changes == left + mid + right;
      ThreeRead(s.playing, left, mid, right, from, to);
      ThreeRead(s.playing, left, cs, right, from, to);
    }
  }

  // So is everyone's update, whose changes were told otherwise too.
  lemma RediffKeepsUpdates(
    s: State, i: nat, j: nat, from: nat, to: nat, cs: seq<Change>, who: string -> bool
  )
    requires Valid(s)
    ensures var t := Rediff(s, i, j, from, to, cs); Valid(t) && Update(t, By(who)) == Update(s, By(who))
  {
    RediffKeepsText(s, i, j, from, to, cs);
    if IsRediffed(s, i, j, from, to, cs) {
      var (left, mid, right) := (s.changes[..i], s.changes[i..j], s.changes[j..]);
      assert s.changes == left + mid + right;
      if who(mid[0].owner) {
        PickThree(left, mid, right, By(who));
        PickThree(left, cs, right, By(who));
        PickFits(left, By(who), 0, from);
        PickFits(right, By(who), to, |s.playing|);
        ThreeRead(s.playing, Pick(left, By(who)), mid, Pick(right, By(who)), from, to);
        ThreeRead(s.playing, Pick(left, By(who)), cs, Pick(right, By(who)), from, to);
      } else {
        PickSwap(left, mid, right, cs, By(who));
      }
    }
  }

  lemma PickThree(left: seq<Change>, mid: seq<Change>, right: seq<Change>, pick: Change -> bool)
    requires forall c <- mid :: pick(c)
    ensures Pick(left + mid + right, pick) == Pick(left, pick) + mid + Pick(right, pick)
  {
    PickJoin(left + mid, right, pick);
    PickJoin(left, mid, pick);
    PickAll(mid, pick);
  }

  // Everyone else holds just what they held.
  lemma RediffKeepsPending(s: State, i: nat, j: nat, from: nat, to: nat, cs: seq<Change>, you: string)
    requires Valid(s) && (i < |s.changes| ==> s.changes[i].owner != you)
    ensures var t := Rediff(s, i, j, from, to, cs);
      Valid(t) && Pick(t.changes, IsBy(you)) == Pick(s.changes, IsBy(you))
  {
    RediffKeepsText(s, i, j, from, to, cs);
    if IsRediffed(s, i, j, from, to, cs) {
      var (left, mid, right) := (s.changes[..i], s.changes[i..j], s.changes[j..]);
      assert s.changes == left + mid + right && mid[0] == s.changes[i];
      PickSwap(left, mid, right, cs, IsBy(you));
    }
  }

  /** Whether both change what plays into the same but for marks, by the same one. */
  predicate IsAsGood(p: string, c: Change, d: Change) {
    && c.owner == d.owner
    && Fits([c], 0, |p|) && Fits([d], 0, |p|)
    && Code(Read(p, [c], 0, |p|)) == Code(Read(p, [d], 0, |p|))
  }

  lemma AsGoodJoin(p: string, c: Change, d: Change, e: Change)
    requires IsAsGood(p, c, d) && IsAsGood(p, d, e)
    ensures IsAsGood(p, c, e)
  {}

  /** Whether a change leaves the code that plays as it is, whatever it does to the marks. */
  predicate IsNoCode(p: string, c: Change) {
    Fits([c], 0, |p|) && Code(Read(p, [c], 0, |p|)) == Code(p)
  }

  lemma AsGoodAsNoCode(p: string, c: Change, d: Change)
    requires IsAsGood(p, c, d) && IsNoCode(p, c)
    ensures IsNoCode(p, d)
  {}

  /**
   * Whether each of `cs` does what a change that is remembered does, or changes
   * no code.
   */
  predicate IsTakenRediffed(s: State, cs: seq<Change>) {
    forall c <- cs ::
      c in s.taken || IsNoCode(s.playing, c) || exists d <- s.taken :: IsAsGood(s.playing, d, c)
  }

  /** What is remembered of others' edits told as `cs`. */
  function RediffTaken(s: State, cs: seq<Change>): (t: State)
    requires Valid(s)
    ensures Valid(t) && t.playing == s.playing && t.changes == s.changes
  {
    if IsTakenRediffed(s, cs) then s.(taken := cs) else s
  }
}
