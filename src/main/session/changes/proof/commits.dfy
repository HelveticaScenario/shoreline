include "texts.dfy"
include "edits.dfy"

/** What is left once an update plays. */
module Commits {
  import opened Texts
  import opened Edits

  /** The changes `pick` does not pick, once those it does play. */
  function Rest(cs: seq<Change>, pick: Change -> bool, shift: int, at: nat, end: nat): seq<Change>
    requires Fits(cs, at, end) && at + shift >= 0
  {
    if cs == [] then []
    else
      var c := cs[0];
      if pick(c) then Rest(cs[1..], pick, shift + |c.text| - (c.to - c.from), c.to, end)
      else [Change(c.from + shift, c.to + shift, c.text, c.owner)] + Rest(cs[1..], pick, shift, c.to, end)
  }

  /**
   * `c` moved by `shift`, and on past each insertion in `here`, whole and without
   * what it adds that plays already. `q` is what plays.
   */
  opaque function Places(c: Change, shift: int, here: seq<Change>, q: string): (r: seq<Change>)
    requires c.from <= c.to && c.from + shift >= 0
    ensures forall d <- r :: d.from <= d.to && d.owner == c.owner && IsOf(d.text, c)
    decreases |here|
  {
    [Part(c, shift, 0, |c.text|)]
    + PartsLeft(c, shift, q)
    + (if here == [] then [] else Places(c, shift + |here[0].text|, here[1..], q))
  }

  /** `c` moved by `shift`, without what it adds that plays already. */
  function PartsLeft(c: Change, shift: int, q: string): (r: seq<Change>)
    requires c.from <= c.to && c.from + shift >= 0
    ensures forall d <- r :: d.from <= d.to && d.owner == c.owner && IsOf(d.text, c)
  {
    var (from, to, all) := (c.from + shift, c.to + shift, |c.text|);
    var first := Overlap(if from <= |q| then q[..from] else q, c.text);
    var last := Overlap(c.text, if to <= |q| then q[to..] else "");
    (if 0 < first < all then [Part(c, shift, first, all)] else [])
    + (if 0 < last < all then [Part(c, shift, 0, all - last)] else [])
  }

  /** `c` moved by `shift`, with only what it adds from `i` up to `j`. */
  opaque function Part(c: Change, shift: int, i: nat, j: nat): (d: Change)
    requires c.from <= c.to && c.from + shift >= 0 && i <= j <= |c.text|
    ensures d.from <= d.to && d.owner == c.owner && IsOf(d.text, c)
  {
    reveal IsOf;
    Change(c.from + shift, c.to + shift, c.text[i..j], c.owner)
  }

  /** Whether `text` is all or some of what `c` adds, in one piece. */
  opaque predicate IsOf(text: string, c: Change) {
    exists i: nat, j: nat :: i <= j <= |c.text| && text == c.text[i..j]
  }

  /** How much of the end of `text` is the start of `next`. */
  opaque function Overlap(text: string, next: string): (n: nat)
    ensures n <= |text| && n <= |next| && text[|text| - n..] == next[..n]
  {
    OverlapUpTo(text, next, if |text| < |next| then |text| else |next|)
  }

  function OverlapUpTo(text: string, next: string, most: nat): (n: nat)
    requires most <= |text| && most <= |next|
    ensures n <= most && text[|text| - n..] == next[..n]
  {
    if text[|text| - most..] == next[..most] then most else OverlapUpTo(text, next, most - 1)
  }

  /**
   * Those of `taken` in code that no change that plays is to, moved with it.
   * Code that both insert in one place can be in either order. The start or the
   * end of what one adds can play there already: `q` is what plays.
   */
  function RestTaken(landed: seq<Change>, taken: seq<Change>, end: nat, q: string): (r: seq<Change>)
    requires Fits(landed, 0, end) && forall c <- taken :: c.from <= c.to
    ensures forall c <- r :: c.from <= c.to && exists d <- taken :: d.owner == c.owner && IsOf(c.text, d)
  {
    if taken == [] then []
    else
      var c := taken[0];
      var before := Pick(landed, (d: Change) => d.from < c.to);
      (if forall d <- before :: d.to <= c.from then
         BeforeFits(landed, c, end);
         GrowthLeast(before, 0, c.from);
         var here := Pick(landed, (d: Change) => d.from == d.to && d.from == c.from && d.to == c.to);
         Places(c, Growth(before), here, q)
       else []) + RestTaken(landed, taken[1..], end, q)
  }

  lemma BeforeFits(landed: seq<Change>, c: Change, end: nat)
    requires Fits(landed, 0, end)
    requires forall d <- Pick(landed, (d: Change) => d.from < c.to) :: d.to <= c.from
    ensures Fits(Pick(landed, (d: Change) => d.from < c.to), 0, c.from)
  {
    PickFits(landed, (d: Change) => d.from < c.to, 0, end);
    FitsUpTo(Pick(landed, (d: Change) => d.from < c.to), 0, end, c.from);
  }

  lemma FitsUpTo(cs: seq<Change>, at: nat, end: nat, most: nat)
    requires Fits(cs, at, end) && at <= most && forall c <- cs :: c.to <= most
    ensures Fits(cs, at, most)
  {
    if cs != [] { FitsUpTo(cs[1..], cs[0].to, end, most); }
  }

  /** Changes take no more out than there is. */
  lemma GrowthLeast(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures Growth(cs) >= at - end
  {
    if cs != [] {
      GrowthLeast(cs[1..], cs[0].to, end);
      assert cs == [cs[0]] + cs[1..];
      GrowthJoin([cs[0]], cs[1..]);
    }
  }

  /** What `pick` picks of `s` plays. */
  function Commit(s: State, pick: Change -> bool): State requires Valid(s) {
    PickFits(s.changes, pick, 0, |s.playing|);
    State(
      Update(s, pick),
      Rest(s.changes, pick, 0, 0, |s.playing|),
      RestTaken(Pick(s.changes, pick), s.taken, |s.playing|, Update(s, pick))
    )
  }

  /**
   * With `also` of the rest made, what plays reads as it did with both made.
   * `q` is what plays: from `at + shift` on, `p` with the picked changes made.
   */
  lemma RestReads(
    p: string, cs: seq<Change>, pick: Change -> bool, also: string -> bool,
    shift: int, at: nat, end: nat, q: string, last: nat
  )
    requires Fits(cs, at, end) && end <= |p| && at + shift >= 0
    requires Fits(Pick(cs, pick), at, end) && at + shift <= last <= |q|
    requires q[at + shift..last] == Read(p, Pick(cs, pick), at, end)
    ensures Fits(Rest(cs, pick, shift, at, end), at + shift, last)
    ensures Fits(Pick(Rest(cs, pick, shift, at, end), By(also)), at + shift, last)
    ensures Fits(Pick(cs, (c: Change) => pick(c) || also(c.owner)), at, end)
    ensures Read(q, Pick(Rest(cs, pick, shift, at, end), By(also)), at + shift, last)
         == Read(p, Pick(cs, (c: Change) => pick(c) || also(c.owner)), at, end)
  {
    if cs == [] { return; }
    var both := (c: Change) => pick(c) || also(c.owner);
    var (c, tail) := (cs[0], cs[1..]);
    PickFits(cs, both, at, end);
    PickFits(tail, both, c.to, end);
    PickFits(tail, pick, c.to, end);
    FitsOrder(tail, c.to, end);
    var rest := Pick(tail, pick);
    var next := if pick(c) then shift + |c.text| - (c.to - c.from) else shift;
    if pick(c) {
      assert Pick(cs, pick) == [c] + rest && ([c] + rest)[1..] == rest;
      assert Read(p, Pick(cs, pick), at, end) == p[at..c.from] + c.text + Read(p, rest, c.to, end);
      assert Pick(Rest(cs, pick, shift, at, end), By(also)) == Pick(Rest(tail, pick, next, c.to, end), By(also));
    } else {
      assert Pick(cs, pick) == rest;
      ReadFrom(p, rest, at, c.to, end);
    }
    ReadLength(p, rest, c.to, end);
    assert q[c.to + next..last] == Read(p, rest, c.to, end) by {
      assert q[c.to + next..last] == q[at + shift..last][c.to + next - at - shift..];
    }
    RestReads(p, tail, pick, also, next, c.to, end, q, last);
    var kept := Pick(Rest(tail, pick, next, c.to, end), By(also));
    var full := Pick(tail, both);
    var head := q[at + shift..c.to + next];
    assert head == q[at + shift..last][..c.to + next - at - shift];
    if pick(c) {
      assert head == p[at..c.from] + c.text;
      ReadFrom(q, kept, at + shift, c.to + next, last);
      assert Pick(cs, both) == [c] + full && ([c] + full)[1..] == full;
    } else {
      assert head == p[at..c.to];
      var moved := Change(c.from + shift, c.to + shift, c.text, c.owner);
      if also(c.owner) {
        assert Pick(Rest(cs, pick, shift, at, end), By(also)) == [moved] + kept && ([moved] + kept)[1..] == kept;
        assert Pick(cs, both) == [c] + full && ([c] + full)[1..] == full;
        assert q[at + shift..c.from + shift] == p[at..c.from] by {
          assert q[at + shift..c.from + shift] == head[..c.from - at];
          assert p[at..c.to][..c.from - at] == p[at..c.from];
        }
        assert Read(q, [moved] + kept, at + shift, last)
            == q[at + shift..c.from + shift] + c.text + Read(q, kept, c.to + shift, last);
        assert Read(p, [c] + full, at, end) == p[at..c.from] + c.text + Read(p, full, c.to, end);
      } else {
        assert Pick(Rest(cs, pick, shift, at, end), By(also)) == kept;
        ReadFrom(q, kept, at + shift, c.to + next, last);
        ReadFrom(p, full, at, c.to, end);
        assert Pick(cs, both) == full;
      }
    }
  }

  // 4. When changes play, every update since plays them too, and the text
  // everyone sees stays as it is.
  lemma CommitKeepsOthers(s: State, pick: Change -> bool, also: string -> bool)
    requires Valid(s)
    ensures Valid(Commit(s, pick))
    ensures Update(Commit(s, pick), By(also)) == Update(s, (c: Change) => pick(c) || also(c.owner))
  {
    var (p, cs, q) := (s.playing, s.changes, Update(s, pick));
    PickFits(cs, pick, 0, |p|);
    assert q[0..|q|] == q;
    RestReads(p, cs, pick, also, 0, 0, |p|, q, |q|);
  }

  lemma CommitKeepsText(s: State, pick: Change -> bool)
    requires Valid(s)
    ensures Valid(Commit(s, pick)) && Text(Commit(s, pick)) == Text(s)
  {
    var all := (who: string) => true;
    CommitKeepsOthers(s, pick, all);
    PickAll(Commit(s, pick).changes, By(all));
    PickAll(s.changes, (c: Change) => pick(c) || all(c.owner));
  }

  lemma RestFirst(cs: seq<Change>, pick: Change -> bool, shift: int, at: nat, end: nat)
    requires cs != [] && Fits(cs, at, end) && at + shift >= 0
    ensures var c := cs[0];
      Rest(cs, pick, shift, at, end) ==
        if pick(c) then Rest(cs[1..], pick, shift + |c.text| - (c.to - c.from), c.to, end)
        else [Change(c.from + shift, c.to + shift, c.text, c.owner)] + Rest(cs[1..], pick, shift, c.to, end)
  {}

  /** Past the first change, what plays goes on as the playing text did. */
  lemma RestStep(
    p: string, cs: seq<Change>, pick: Change -> bool,
    shift: int, at: nat, end: nat, q: string, last: nat
  ) returns (next: int)
    requires cs != [] && Fits(cs, at, end) && end <= |p| && at + shift >= 0
    requires Fits(Pick(cs, pick), at, end) && at + shift <= last <= |q|
    requires q[at + shift..last] == Read(p, Pick(cs, pick), at, end)
    ensures var (c, tail) := (cs[0], cs[1..]);
      && at <= c.from <= c.to <= |p|
      && next == (if pick(c) then shift + |c.text| - (c.to - c.from) else shift)
      && Fits(Pick(tail, pick), c.to, end) && 0 <= c.to + next <= last
      && q[c.to + next..last] == Read(p, Pick(tail, pick), c.to, end)
      && (!pick(c) ==> q[at + shift..c.to + shift] == p[at..c.to])
  {
    var (c, tail) := (cs[0], cs[1..]);
    PickFits(tail, pick, c.to, end);
    FitsOrder(tail, c.to, end);
    var rest := Pick(tail, pick);
    next := if pick(c) then shift + |c.text| - (c.to - c.from) else shift;
    if pick(c) {
      assert Pick(cs, pick) == [c] + rest && ([c] + rest)[1..] == rest;
      assert Read(p, Pick(cs, pick), at, end) == p[at..c.from] + c.text + Read(p, rest, c.to, end);
    } else {
      assert Pick(cs, pick) == rest;
      ReadFrom(p, rest, at, c.to, end);
    }
    ReadLength(p, rest, c.to, end);
    assert q[c.to + next..last] == q[at + shift..last][c.to + next - at - shift..];
    if !pick(c) {
      assert q[at + shift..c.to + shift] == q[at + shift..last][..c.to - at];
    }
  }

  /** What is left to play replaces the same code with the same. */
  lemma RestSwaps(
    p: string, cs: seq<Change>, pick: Change -> bool, you: string,
    shift: int, at: nat, end: nat, q: string, last: nat
  )
    requires Fits(cs, at, end) && end <= |p| && at + shift >= 0
    requires Fits(Pick(cs, pick), at, end) && at + shift <= last <= |q|
    requires q[at + shift..last] == Read(p, Pick(cs, pick), at, end)
    requires forall c <- cs :: c.owner == you ==> !pick(c)
    ensures forall c <- Pick(cs, IsBy(you)) :: c.from <= c.to <= |p|
    ensures forall c <- Pick(Rest(cs, pick, shift, at, end), IsBy(you)) :: c.from <= c.to <= |q|
    ensures Swaps(q, Pick(Rest(cs, pick, shift, at, end), IsBy(you))) == Swaps(p, Pick(cs, IsBy(you)))
  {
    if cs == [] { return; }
    var (c, tail) := (cs[0], cs[1..]);
    FitsOrder(tail, c.to, end);
    var next := RestStep(p, cs, pick, shift, at, end, q, last);
    RestSwaps(p, tail, pick, you, next, c.to, end, q, last);
    var rest := Rest(tail, pick, next, c.to, end);
    RestFirst(cs, pick, shift, at, end);
    assert cs == [c] + tail;
    if pick(c) {
      PickFirst(c, tail, IsBy(you));
    } else {
      var moved := Change(c.from + shift, c.to + shift, c.text, c.owner);
      assert p[c.from..c.to] == q[moved.from..moved.to] by {
        SliceOfSlice(q, at + shift, c.to + shift, moved.from, moved.to);
        SliceOfSlice(p, at, c.to, c.from, c.to);
        assert moved.from - (at + shift) == c.from - at && moved.to - (at + shift) == c.to - at;
      }
      SwapsStep(p, c, tail, q, moved, rest, you);
    }
  }

  // An update that plays none of your edits leaves you every one of them.
  lemma CommitKeepsPending(s: State, pick: Change -> bool, you: string)
    requires Valid(s) && forall c <- s.changes :: c.owner == you ==> !pick(c)
    ensures Valid(Commit(s, pick)) && Pending(Commit(s, pick), you) == Pending(s, you)
  {
    CommitKeepsText(s, pick);
    PickFits(s.changes, pick, 0, |s.playing|);
    var q := Update(s, pick);
    assert q[0..|q|] == q;
    RestSwaps(s.playing, s.changes, pick, you, 0, 0, |s.playing|, q, |q|);
  }
}
