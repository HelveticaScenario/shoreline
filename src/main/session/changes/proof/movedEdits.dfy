include "texts.dfy"
include "edits.dfy"
include "rebases.dfy"
include "gaps.dfy"
include "stretches.dfy"
include "reorders.dfy"

/** Whose edits those in code that moved are, and that none is lost or made up. */
module MovedEdits {
  import opened Texts
  import opened Edits
  import opened Rebases
  import opened Gaps
  import opened Stretches
  import opened Reorders

  /** The code that `c` is in place of. */
  function Before(p: string, c: Change): string { if c.from <= c.to <= |p| then p[c.from..c.to] else "" }

  function MadeOne(p: string, c: Change, you: string): seq<(string, string)> {
    EditOf(Held(Before(p, c), c.text, c.owner), you)
  }

  /** What `you` made of what plays, without the commas and space around either. */
  function MadeBy(p: string, cs: seq<Change>, you: string): seq<(string, string)> {
    if cs == [] then [] else MadeOne(p, cs[0], you) + MadeBy(p, cs[1..], you)
  }

  lemma MadeJoin(p: string, xs: seq<Change>, ys: seq<Change>, you: string)
    ensures MadeBy(p, xs + ys, you) == MadeBy(p, xs, you) + MadeBy(p, ys, you)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; MadeJoin(p, xs[1..], ys, you); }
  }

  lemma {:induction false} PartsMade(p: string, cs: seq<Change>, at: nat, end: nat, you: string)
    requires Fits(cs, at, end) && end <= |p|
    ensures EditsOf(PartsOf(p, cs, at, end), you) == MadeBy(p, cs, you)
    decreases |cs|
  {
    if cs != [] {
      var (c, rest) := (cs[0], cs[1..]);
      FitsOrder(rest, c.to, end);
      PartsMade(p, rest, c.to, end, you);
      var (keep, held) := (Keep(p[at..c.from]), Held(p[c.from..c.to], c.text, c.owner));
      var more := PartsOf(p, rest, c.to, end);
      EditsJoin(keep + [held], more, you);
      EditsJoin(keep, [held], you);
      assert EditsOf([held], you) == EditOf(held, you);
      if keep != [] { assert EditsOf(keep, you) == EditOf(keep[0], you) + EditsOf(keep[1..], you); }
    }
  }

  lemma EditsJoin(xs: seq<Part>, ys: seq<Part>, you: string)
    ensures EditsOf(xs + ys, you) == EditsOf(xs, you) + EditsOf(ys, you)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; EditsJoin(xs[1..], ys, you); }
  }

  function AllEdits(things: seq<seq<Part>>, you: string): seq<(string, string)> {
    if things == [] then [] else EditsOf(things[0], you) + AllEdits(things[1..], you)
  }

  lemma AllEditsJoin(xs: seq<seq<Part>>, ys: seq<seq<Part>>, you: string)
    ensures AllEdits(xs + ys, you) == AllEdits(xs, you) + AllEdits(ys, you)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; AllEditsJoin(xs[1..], ys, you); }
  }

  lemma {:induction false} SameEdits(xs: seq<seq<Part>>, ys: seq<seq<Part>>, you: string)
    requires multiset(xs) == multiset(ys)
    ensures multiset(AllEdits(xs, you)) == multiset(AllEdits(ys, you))
    decreases |xs|
  {
    if xs == [] { assert |ys| == |multiset(ys)| == 0; }
    else {
      var k := SameRest(xs, ys);
      SameEdits(xs[1..], ys[..k] + ys[k + 1..], you);
      AllEditsJoin(ys[..k], ys[k + 1..], you);
      AllEditsJoin(ys[..k] + [xs[0]], ys[k + 1..], you);
      AllEditsJoin(ys[..k], [xs[0]], you);
      AllEditsJoin([xs[0]], xs[1..], you);
      assert xs == [xs[0]] + xs[1..];
    }
  }

  lemma {:induction false} ThingsMade(p: string, tiles: seq<Tile>, at: nat, end: nat, you: string)
    requires Covers(tiles, at, end) && end <= |p|
    ensures AllEdits(Things(p, tiles, at, end), you) == MadeBy(p, In(tiles), you)
  {
    CoversOne(tiles, at, end);
    if tiles != [] {
      var (t, rest) := (tiles[0], tiles[1..]);
      ThingsMade(p, rest, t.to, end, you);
      PartsMade(p, t.cs, at, t.to, you);
      MeantEdits(PartsOf(p, t.cs, at, t.to), you);
      MadeJoin(p, t.cs, In(rest), you);
      ThingsFirst(p, tiles, at, end);
      var one := Meant(PartsOf(p, t.cs, at, t.to));
      AllEditsJoin(if one == [] then [] else [one], Things(p, rest, t.to, end), you);
      OneEdits(one, you);
    }
  }

  lemma OneEdits(one: seq<Part>, you: string)
    ensures AllEdits(if one == [] then [] else [one], you) == EditsOf(one, you)
  {
    if one != [] { assert AllEdits([one], you) == EditsOf(one, you) + AllEdits([one][1..], you); }
  }

  lemma {:induction false} ThingsFirst(p: string, tiles: seq<Tile>, at: nat, end: nat)
    requires tiles != [] && Covers(tiles, at, end) && end <= |p|
    ensures tiles[0].from == at && tiles[0].to <= end && Fits(tiles[0].cs, at, tiles[0].to)
    ensures var one := Meant(PartsOf(p, tiles[0].cs, at, tiles[0].to));
      Things(p, tiles, at, end) == (if one == [] then [] else [one]) + Things(p, tiles[1..], tiles[0].to, end)
  {
    CoversOne(tiles, at, end);
  }

  lemma {:induction false} MovedMade(p: string, q: string, cs: seq<Change>, shift: int, at: nat, end: nat, you: string)
    requires Fits(cs, at, end) && at + shift >= 0 && at <= end <= |p| && end + shift <= |q|
    requires q[at + shift..end + shift] == p[at..end]
    ensures MadeBy(q, Moved(cs, shift, at, end), you) == MadeBy(p, cs, you)
    decreases |cs|
  {
    if cs != [] {
      var c := cs[0];
      FitsOrder(cs[1..], c.to, end);
      SliceOfSlice(q, at + shift, end + shift, c.from + shift, c.to + shift);
      SliceOfSlice(p, at, end, c.from, c.to);
      SliceOfSlice(q, at + shift, end + shift, c.to + shift, end + shift);
      SliceOfSlice(p, at, end, c.to, end);
      MovedMade(p, q, cs[1..], shift, c.to, end, you);
      assert Moved(cs, shift, at, end)[1..] == Moved(cs[1..], shift, c.to, end);
    }
  }

  lemma OthersMade(p: string, cs: seq<Change>, author: string, you: string)
    requires you != author
    ensures MadeBy(p, Pick(cs, IsNotBy(author)), you) == MadeBy(p, cs, you)
  {
    if cs != [] {
      OthersMade(p, cs[1..], author, you);
      if IsNotBy(author)(cs[0]) {
        assert Pick(cs, IsNotBy(author)) == [cs[0]] + Pick(cs[1..], IsNotBy(author));
        assert Pick(cs, IsNotBy(author))[1..] == Pick(cs[1..], IsNotBy(author));
      } else {
        assert Pick(cs, IsNotBy(author)) == Pick(cs[1..], IsNotBy(author));
        assert MadeOne(p, cs[0], you) == [];
      }
    }
  }

  lemma {:induction false} SameMade(p: string, xs: seq<Change>, ys: seq<Change>, you: string)
    requires multiset(xs) == multiset(ys)
    ensures multiset(MadeBy(p, xs, you)) == multiset(MadeBy(p, ys, you))
    decreases |xs|
  {
    if xs == [] { assert |ys| == |multiset(ys)| == 0; }
    else {
      var k := SameRest(xs, ys);
      SameMade(p, xs[1..], ys[..k] + ys[k + 1..], you);
      MadeJoin(p, ys[..k], ys[k + 1..], you);
      MadeJoin(p, ys[..k] + [xs[0]], ys[k + 1..], you);
      MadeJoin(p, ys[..k], [xs[0]], you);
      MadeJoin(p, [xs[0]], xs[1..], you);
      assert xs == [xs[0]] + xs[1..];
    }
  }

  // Whoever holds what, each edit makes the same of the same code.
  lemma {:induction false} HeldMade(m: Move, you: string)
    requires IsSpan(m)
    requires multiset(Things(m.p, m.was, m.a, m.b)) == multiset(Things(m.q, m.now, m.a, Finish(m)))
    ensures multiset(MadeBy(m.p, WasHeld(m), you)) == multiset(MadeBy(m.q, NowHeld(m), you))
    ensures multiset(MadeBy(m.p, In(m.was), you)) == multiset(MadeBy(m.q, In(m.now), you))
  {
    var gone := Moved(m.right, |m.q| - |m.p|, m.b, |m.p|);
    TilesMade(m, you);
    RightMade(m, you);
    LeftMade(m.p, m.q, m.left, 0, m.a, you);
    ThreeMade(m.p, m.left, In(m.was), m.right, you);
    ThreeMade(m.q, m.left, In(m.now), gone, you);
  }

  lemma ThreeMade(p: string, xs: seq<Change>, ys: seq<Change>, zs: seq<Change>, you: string)
    ensures MadeBy(p, xs + ys + zs, you) == MadeBy(p, xs, you) + MadeBy(p, ys, you) + MadeBy(p, zs, you)
  {
    MadeJoin(p, xs + ys, zs, you);
    MadeJoin(p, xs, ys, you);
  }

  lemma {:induction false} TilesMade(m: Move, you: string)
    requires IsSpan(m)
    requires multiset(Things(m.p, m.was, m.a, m.b)) == multiset(Things(m.q, m.now, m.a, Finish(m)))
    ensures multiset(MadeBy(m.p, In(m.was), you)) == multiset(MadeBy(m.q, In(m.now), you))
  {
    ThingsMade(m.p, m.was, m.a, m.b, you);
    ThingsMade(m.q, m.now, m.a, Finish(m), you);
    SameEdits(Things(m.p, m.was, m.a, m.b), Things(m.q, m.now, m.a, Finish(m)), you);
  }

  lemma {:induction false} RightMade(m: Move, you: string)
    requires IsSpan(m)
    ensures var gone := Moved(m.right, |m.q| - |m.p|, m.b, |m.p|);
      NowHeld(m) == m.left + In(m.now) + gone && MadeBy(m.q, gone, you) == MadeBy(m.p, m.right, you)
  {
    SameEnd(m.p, m.q, m.b);
    MovedMade(m.p, m.q, m.right, |m.q| - |m.p|, m.b, |m.p|, you);
  }

  lemma {:induction false} LeftMade(p: string, q: string, cs: seq<Change>, at: nat, end: nat, you: string)
    requires Fits(cs, at, end) && end <= |p| && end <= |q| && q[..end] == p[..end]
    ensures MadeBy(p, cs, you) == MadeBy(q, cs, you)
    decreases |cs|
  {
    if cs != [] {
      FitsOrder(cs[1..], cs[0].to, end);
      LeftMade(p, q, cs[1..], cs[0].to, end, you);
      assert p[cs[0].from..cs[0].to] == p[..end][cs[0].from..cs[0].to];
      assert q[cs[0].from..cs[0].to] == q[..end][cs[0].from..cs[0].to];
    }
  }

  // 12e. Nobody else loses an edit that they hold, but to commas and space only. What
  // they hold or is remembered of theirs was, no more times, so none is given back
  // twice or made up.
  lemma {:induction false} ReorderKeepsEdits(
    s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>, you: string
  )
    requires Valid(s) && IsReordered(s, author, m, carried, told) && you != author
    ensures var (p, after) := (s.playing, Reorder(s, author, m, carried, told));
      && multiset(MadeBy(p, s.changes, you)) <= multiset(MadeBy(after.playing, after.changes, you))
      && multiset(MadeBy(after.playing, after.changes, you)) + multiset(MadeBy(after.playing, after.taken, you))
        <= multiset(MadeBy(p, s.changes, you)) + multiset(MadeBy(p, s.taken, you))
  {
    var (p, others, held, still) := (s.playing, Pick(s.changes, IsNotBy(author)), WasHeld(m), Still(s, author, m));
    HeldMade(m, you);
    OthersMade(m.q, told, author, you);
    OthersMade(p, s.changes, author, you);
    NoneIsMade(others, held, s.taken, author, m.a, m.b);
    MadeJoin(p, held, still, you);
    MadeJoin(p, others, s.taken, you);
    SameMade(p, held + still, others + s.taken, you);
    WithKeeps(p, others, held, s.taken, author, m.a, m.b, you);
    StillWas(s, author, m);
    RememberedMade(m, still, carried, you);
  }

  lemma {:induction false} RememberedMade(m: Move, still: seq<Change>, carried: seq<Tiles>, you: string)
    requires IsSpan(m) && (forall c <- still :: c.from <= c.to) && forall x <- carried :: IsMoved(CarryOf(m, x))
    requires multiset(Carries(carried)) <= multiset(still)
    ensures multiset(MadeBy(m.q, Recalled(m, still, carried), you)) <= multiset(MadeBy(m.p, still, you))
  {
    var (gone, rest) := (Carries(carried), WithoutAll(still, Carries(carried)));
    WithoutAllKeeps(still, gone);
    SameMade(m.p, rest + gone, still, you);
    MadeJoin(m.p, rest, gone, you);
    CarriedMade(m, carried, you);
    RestMade(m, rest, you);
    MadeJoin(m.q, Beside(m, rest), Carried(carried), you);
  }

  lemma {:induction false} RestMade(m: Move, rest: seq<Change>, you: string)
    requires IsSpan(m) && forall c <- rest :: c.from <= c.to
    ensures multiset(MadeBy(m.q, Beside(m, rest), you)) <= multiset(MadeBy(m.p, rest, you))
  {
    if m.q != m.p {
      PickIn(rest, OffMove(m));
      OutsideMade(m, Pick(rest, OffMove(m)), you);
      PartedMade(m, m.p, rest, you);
    }
  }

  lemma {:induction false} PartedMade(m: Move, p: string, cs: seq<Change>, you: string)
    ensures multiset(MadeBy(p, Pick(cs, OffMove(m)), you)) + multiset(MadeBy(p, Pick(cs, InMove(m)), you))
      == multiset(MadeBy(p, cs, you))
    decreases |cs|
  {
    if cs != [] {
      var (c, rest) := (cs[0], cs[1..]);
      PartedMade(m, p, rest, you);
      assert cs == [c] + rest;
      PickFirst(c, rest, OffMove(m));
      PickFirst(c, rest, InMove(m));
      MadeJoin(p, [c], rest, you);
      MadeJoin(p, [c], Pick(rest, OffMove(m)), you);
      MadeJoin(p, [c], Pick(rest, InMove(m)), you);
    }
  }

  lemma {:induction false} OutsideMade(m: Move, cs: seq<Change>, you: string)
    requires IsSpan(m) && forall c <- cs :: c.from <= c.to && !IsInside(c, m.a, m.b)
    ensures MadeBy(m.q, MovedTaken(cs, m.a, m.b, |m.q| - |m.p|), you) == MadeBy(m.p, cs, you)
    decreases |cs|
  {
    if cs != [] {
      var (c, shift) := (cs[0], |m.q| - |m.p|);
      var d := if c.to <= m.a then c else Change(c.from + shift, c.to + shift, c.text, c.owner);
      OutsideMade(m, cs[1..], you);
      assert MovedTaken(cs, m.a, m.b, shift) == [d] + MovedTaken(cs[1..], m.a, m.b, shift);
      SameBefore(m, c, d);
      MadeJoin(m.q, [d], MovedTaken(cs[1..], m.a, m.b, shift), you);
      MadeJoin(m.p, [c], cs[1..], you);
      assert cs == [c] + cs[1..];
      assert MadeBy(m.q, [d], you) == MadeOne(m.q, d, you) + [];
      assert MadeBy(m.p, [c], you) == MadeOne(m.p, c, you) + [];
    }
  }

  lemma SameBefore(m: Move, c: Change, d: Change)
    requires IsSpan(m) && c.from <= c.to
    requires (c.to <= m.a && d == c) || (c.from >= m.b && d.from == c.from + |m.q| - |m.p| && d.to == c.to + |m.q| - |m.p|)
    ensures Before(m.q, d) == Before(m.p, c)
  {
    if c.to <= |m.p| {
      if c.to <= m.a && d == c {
        assert m.q[..m.a][c.from..c.to] == m.q[c.from..c.to];
        assert m.p[..m.a][c.from..c.to] == m.p[c.from..c.to];
      } else {
        assert m.q[Finish(m)..][c.from - m.b..c.to - m.b] == m.q[d.from..d.to];
        assert m.p[m.b..][c.from - m.b..c.to - m.b] == m.p[c.from..c.to];
      }
    }
  }

  lemma {:induction false} CarriedMade(m: Move, xs: seq<Tiles>, you: string)
    requires forall x <- xs :: IsMoved(CarryOf(m, x))
    ensures multiset(MadeBy(m.q, Carried(xs), you)) == multiset(MadeBy(m.p, Carries(xs), you))
    decreases |xs|
  {
    if xs != [] {
      CarriedMade(m, xs[1..], you);
      HeldMade(CarryOf(m, xs[0]), you);
      MadeJoin(m.q, In(xs[0].now), Carried(xs[1..]), you);
      MadeJoin(m.p, In(xs[0].was), Carries(xs[1..]), you);
    }
  }

  lemma {:induction false} WithKeeps(
    p: string, cs: seq<Change>, held: seq<Change>, taken: seq<Change>, author: string, a: nat, b: nat, you: string
  )
    requires IsWith(cs, held, taken, author, a, b)
    ensures multiset(MadeBy(p, cs, you)) <= multiset(MadeBy(p, held, you))
    decreases |held|
  {
    if held != [] {
      if cs != [] && cs[0] == held[0] {
        WithKeeps(p, cs[1..], held[1..], taken, author, a, b, you);
      } else {
        WithKeeps(p, cs, held[1..], Without(taken, held[0]), author, a, b, you);
      }
    }
  }
}
