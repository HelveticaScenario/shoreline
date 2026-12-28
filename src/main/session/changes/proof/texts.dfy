/** Texts with changes to them: what they read as, whoever's changes are made. */
module Texts {
  /** The playing text from `from` up to `to` reads as `text`, by `owner`. */
  datatype Change = Change(from: nat, to: nat, text: string, owner: string)

  /**
   * What plays, the changes to it since, and those in code that someone else
   * deleted, as they were.
   */
  datatype State = State(playing: string, changes: seq<Change>, taken: seq<Change>)

  /** Holds what plays differently from the text because a control moved. */
  const Nobody: string := ""

  function Min(a: int, b: int): int { if a < b then a else b }

  function Max(a: int, b: int): int { if a < b then b else a }

  /** Whether changes are in order, apart, and between `at` and `end`. */
  predicate Fits(cs: seq<Change>, at: nat, end: nat) {
    if cs == [] then at <= end
    else at <= cs[0].from <= cs[0].to && Fits(cs[1..], cs[0].to, end)
  }

  /** The playing text from `at` up to `end` with changes made. */
  function Read(p: string, cs: seq<Change>, at: nat, end: nat): string
    requires Fits(cs, at, end) && end <= |p|
  {
    if cs == [] then p[at..end]
    else
      FitsOrder(cs[1..], cs[0].to, end);
      p[at..cs[0].from] + cs[0].text + Read(p, cs[1..], cs[0].to, end)
  }

  /** How much longer changes make the text. */
  function Growth(cs: seq<Change>): int {
    if cs == [] then 0
    else |cs[0].text| - (cs[0].to - cs[0].from) + Growth(cs[1..])
  }

  /** Where changes in a row stop, or `at` if there are none. */
  function Stop(cs: seq<Change>, at: nat): nat {
    if cs == [] then at else cs[|cs| - 1].to
  }

  predicate Valid(s: State) {
    Fits(s.changes, 0, |s.playing|) && forall c <- s.taken :: c.from <= c.to
  }

  /** The text everyone sees. */
  function Text(s: State): string requires Valid(s) {
    Read(s.playing, s.changes, 0, |s.playing|)
  }

  /** Where in the text everyone sees change `k` starts and ends. */
  function Start(cs: seq<Change>, k: nat): int requires k < |cs| {
    cs[k].from + Growth(cs[..k])
  }

  function End(cs: seq<Change>, k: nat): int requires k < |cs| {
    Start(cs, k) + |cs[k].text|
  }

  /** A change, unless it reads as what plays. */
  function Unless(p: string, c: Change): (cs: seq<Change>)
    requires c.from <= c.to <= |p|
    ensures forall d <- cs :: d == c
  {
    if c.text == p[c.from..c.to] then [] else [c]
  }

  /** The changes `pick` picks. */
  function Pick(cs: seq<Change>, pick: Change -> bool): seq<Change> {
    if cs == [] then []
    else (if pick(cs[0]) then [cs[0]] else []) + Pick(cs[1..], pick)
  }

  /** What plays with the changes `pick` picks made. */
  function Update(s: State, pick: Change -> bool): string requires Valid(s) {
    PickFits(s.changes, pick, 0, |s.playing|);
    Read(s.playing, Pick(s.changes, pick), 0, |s.playing|)
  }

  /** The changes that `who` holds. */
  function By(who: string -> bool): Change -> bool { (c: Change) => who(c.owner) }

  function IsBy(who: string): Change -> bool { (c: Change) => c.owner == who }

  /** What an update by `who` plays. */
  function UpdateOf(s: State, who: string): string requires Valid(s) {
    Update(s, IsBy(who))
  }

  /** Changes to text that has moved by `shift`, in any order. */
  function Shifted(cs: seq<Change>, shift: int): (r: seq<Change>)
    requires forall c <- cs :: c.from <= c.to && c.from + shift >= 0
    ensures forall c <- r :: c.from <= c.to && exists d <- cs :: d.owner == c.owner && d.text == c.text
  {
    if cs == [] then []
    else [Change(cs[0].from + shift, cs[0].to + shift, cs[0].text, cs[0].owner)] + Shifted(cs[1..], shift)
  }

  /** What of the playing text `cs` replace, and with what. */
  function Swaps(p: string, cs: seq<Change>): seq<(string, string)>
    requires forall c <- cs :: c.from <= c.to <= |p|
  {
    if cs == [] then []
    else [(p[cs[0].from..cs[0].to], cs[0].text)] + Swaps(p, cs[1..])
  }

  /** The edits `you` made that do not play yet. */
  function Pending(s: State, you: string): seq<(string, string)> requires Valid(s) {
    ChangesInOrder(s.changes, 0, |s.playing|);
    PickIn(s.changes, IsBy(you));
    Swaps(s.playing, Pick(s.changes, IsBy(you)))
  }

  lemma SwapsFirst(p: string, c: Change, cs: seq<Change>)
    requires c.from <= c.to <= |p| && forall d <- cs :: d.from <= d.to <= |p|
    ensures forall d <- [c] + cs :: d.from <= d.to <= |p|
    ensures Swaps(p, [c] + cs) == [(p[c.from..c.to], c.text)] + Swaps(p, cs)
  {
    assert ([c] + cs)[1..] == cs;
  }

  lemma PickFirst(c: Change, cs: seq<Change>, pick: Change -> bool)
    ensures Pick([c] + cs, pick) == (if pick(c) then [c] + Pick(cs, pick) else Pick(cs, pick))
  {
    assert ([c] + cs)[1..] == cs;
  }

  /** The first of some changes, in two texts, where it replaces the same. */
  lemma SwapsStep(
    p: string, c: Change, cs: seq<Change>, q: string, d: Change, ds: seq<Change>, you: string
  )
    requires c.from <= c.to <= |p| && d.from <= d.to <= |q|
    requires c.text == d.text && c.owner == d.owner && p[c.from..c.to] == q[d.from..d.to]
    requires forall e <- Pick(cs, IsBy(you)) :: e.from <= e.to <= |p|
    requires forall e <- Pick(ds, IsBy(you)) :: e.from <= e.to <= |q|
    requires Swaps(p, Pick(cs, IsBy(you))) == Swaps(q, Pick(ds, IsBy(you)))
    ensures forall e <- Pick([c] + cs, IsBy(you)) :: e.from <= e.to <= |p|
    ensures forall e <- Pick([d] + ds, IsBy(you)) :: e.from <= e.to <= |q|
    ensures Swaps(p, Pick([c] + cs, IsBy(you))) == Swaps(q, Pick([d] + ds, IsBy(you)))
  {
    PickFirst(c, cs, IsBy(you));
    PickFirst(d, ds, IsBy(you));
    if c.owner == you {
      SwapsFirst(p, c, Pick(cs, IsBy(you)));
      SwapsFirst(q, d, Pick(ds, IsBy(you)));
    }
  }

  lemma SwapsJoin(p: string, xs: seq<Change>, ys: seq<Change>)
    requires forall c <- xs + ys :: c.from <= c.to <= |p|
    ensures (forall c <- xs :: c in xs + ys) && (forall c <- ys :: c in xs + ys)
    ensures Swaps(p, xs + ys) == Swaps(p, xs) + Swaps(p, ys)
  {
    assert forall c <- ys :: c in xs + ys;
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; SwapsJoin(p, xs[1..], ys); }
  }

  lemma FitsOrder(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures at <= end
  {}

  lemma ReadLength(p: string, cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end) && end <= |p|
    ensures |Read(p, cs, at, end)| == end - at + Growth(cs)
  {
    if cs != [] { FitsOrder(cs[1..], cs[0].to, end); ReadLength(p, cs[1..], cs[0].to, end); }
  }

  lemma GrowthJoin(xs: seq<Change>, ys: seq<Change>)
    ensures Growth(xs + ys) == Growth(xs) + Growth(ys)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; GrowthJoin(xs[1..], ys); }
  }

  lemma FitsJoin(xs: seq<Change>, ys: seq<Change>, at: nat, m: nat, end: nat)
    requires Fits(xs, at, m) && Fits(ys, m, end)
    ensures Fits(xs + ys, at, end)
  {
    if xs == [] { assert xs + ys == ys; FitsWiden(ys, m, end, at, end); }
    else { assert (xs + ys)[1..] == xs[1..] + ys; FitsJoin(xs[1..], ys, xs[0].to, m, end); }
  }

  lemma FitsWiden(cs: seq<Change>, at: nat, end: nat, at': nat, end': nat)
    requires Fits(cs, at, end) && at' <= at && end <= end'
    ensures Fits(cs, at', end')
  {
    if cs != [] { FitsWiden(cs[1..], cs[0].to, end, cs[0].to, end'); }
  }

  lemma StopIsLast(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures at <= Stop(cs, at) && (cs != [] ==> cs[0].from <= Stop(cs, at))
  {
    if cs != [] {
      assert Stop(cs[1..], cs[0].to) == Stop(cs, at);
      StopIsLast(cs[1..], cs[0].to, end);
    }
  }

  lemma FitsSplit(xs: seq<Change>, ys: seq<Change>, at: nat, end: nat)
    requires Fits(xs + ys, at, end)
    ensures at <= Stop(xs, at) <= end
    ensures Fits(xs, at, Stop(xs, at)) && Fits(ys, Stop(xs, at), end)
  {
    if xs == [] { assert xs + ys == ys; FitsOrder(ys, at, end); }
    else {
      assert (xs + ys)[1..] == xs[1..] + ys;
      FitsSplit(xs[1..], ys, xs[0].to, end);
      assert Stop(xs[1..], xs[0].to) == Stop(xs, at);
    }
  }

  lemma FitsFrom(cs: seq<Change>, at: nat, end: nat, m: nat)
    requires Fits(cs, at, end) && at <= m && (cs == [] ==> m <= end) && (cs != [] ==> m <= cs[0].from)
    ensures Fits(cs, m, end)
  {}

  lemma FitsTo(cs: seq<Change>, at: nat, end: nat, m: nat)
    requires Fits(cs, at, end) && Stop(cs, at) <= m
    ensures Fits(cs, at, m)
  {
    if cs != [] { assert Stop(cs[1..], cs[0].to) == Stop(cs, at); FitsTo(cs[1..], cs[0].to, end, m); }
  }

  lemma ReadJoin(p: string, xs: seq<Change>, ys: seq<Change>, at: nat, m: nat, end: nat)
    requires Fits(xs, at, m) && Fits(ys, m, end) && end <= |p|
    ensures Fits(xs + ys, at, end) && m <= end
    ensures Read(p, xs + ys, at, end) == Read(p, xs, at, m) + Read(p, ys, m, end)
  {
    FitsJoin(xs, ys, at, m, end);
    FitsOrder(ys, m, end);
    if xs == [] {
      assert xs + ys == ys;
      if ys != [] {
        FitsOrder(ys[1..], ys[0].to, end);
        assert p[at..ys[0].from] == p[at..m] + p[m..ys[0].from];
      } else { assert p[at..end] == p[at..m] + p[m..end]; }
    } else {
      assert (xs + ys)[1..] == xs[1..] + ys;
      ReadJoin(p, xs[1..], ys, xs[0].to, m, end);
      FitsOrder(xs[1..], xs[0].to, m);
    }
  }

  lemma ThreeRead(p: string, xs: seq<Change>, ys: seq<Change>, zs: seq<Change>, from: nat, to: nat)
    requires Fits(xs, 0, from) && Fits(ys, from, to) && Fits(zs, to, |p|)
    ensures from <= to <= |p| && Fits(xs + ys + zs, 0, |p|)
    ensures Read(p, xs + ys + zs, 0, |p|) == Read(p, xs, 0, from) + Read(p, ys, from, to) + Read(p, zs, to, |p|)
  {
    FitsOrder(ys, from, to);
    FitsOrder(zs, to, |p|);
    ReadJoin(p, xs, ys, 0, from, to);
    ReadJoin(p, xs + ys, zs, 0, to, |p|);
  }

  lemma ReadFrom(p: string, cs: seq<Change>, at: nat, m: nat, end: nat)
    requires at <= m && Fits(cs, m, end) && end <= |p|
    ensures Fits(cs, at, end) && m <= end
    ensures Read(p, cs, at, end) == p[at..m] + Read(p, cs, m, end)
  {
    ReadJoin(p, [], cs, at, m, end);
    assert [] + cs == cs;
  }

  lemma SameReads(p: string, q: string, cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end) && at <= end <= |p| && end <= |q| && q[at..end] == p[at..end]
    ensures Read(q, cs, at, end) == Read(p, cs, at, end)
  {
    if cs != [] {
      var c := cs[0];
      FitsOrder(cs[1..], c.to, end);
      assert q[c.to..end] == q[at..end][c.to - at..] && p[c.to..end] == p[at..end][c.to - at..];
      assert q[at..c.from] == q[at..end][..c.from - at] && p[at..c.from] == p[at..end][..c.from - at];
      SameReads(p, q, cs[1..], c.to, end);
    }
  }

  /** Changes take out no more than there is. */
  lemma GrowthBound(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures at <= end + Growth(cs)
  {
    if cs != [] { GrowthBound(cs[1..], cs[0].to, end); }
  }

  lemma UnlessReads(p: string, c: Change)
    requires c.from <= c.to <= |p|
    ensures Fits(Unless(p, c), c.from, c.to)
    ensures Read(p, Unless(p, c), c.from, c.to) == c.text
  {
    if c.text != p[c.from..c.to] {
      assert Unless(p, c) == [c] && [c][1..] == [];
      assert Read(p, [c], c.from, c.to) == p[c.from..c.from] + c.text + p[c.to..c.to];
    }
  }

  lemma EndIsStop(cs: seq<Change>, k: nat)
    requires k < |cs|
    ensures End(cs, k) == cs[k].to + Growth(cs[..k + 1])
  {
    assert cs[..k + 1] == cs[..k] + [cs[k]];
    GrowthJoin(cs[..k], [cs[k]]);
  }

  lemma ChangesInOrder(cs: seq<Change>, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures forall c <- cs :: at <= c.from <= c.to <= end
  {
    if cs != [] { FitsOrder(cs[1..], cs[0].to, end); ChangesInOrder(cs[1..], cs[0].to, end); }
  }

  lemma PickFits(cs: seq<Change>, pick: Change -> bool, at: nat, end: nat)
    requires Fits(cs, at, end)
    ensures Fits(Pick(cs, pick), at, end)
  {
    if cs != [] {
      PickFits(cs[1..], pick, cs[0].to, end);
      if pick(cs[0]) { assert Pick(cs, pick)[1..] == Pick(cs[1..], pick); }
      else {
        assert Pick(cs, pick) == Pick(cs[1..], pick);
        FitsWiden(Pick(cs[1..], pick), cs[0].to, end, at, end);
      }
    }
  }

  lemma PickJoin(xs: seq<Change>, ys: seq<Change>, pick: Change -> bool)
    ensures Pick(xs + ys, pick) == Pick(xs, pick) + Pick(ys, pick)
  {
    if xs == [] { assert xs + ys == ys; }
    else { assert (xs + ys)[1..] == xs[1..] + ys; PickJoin(xs[1..], ys, pick); }
  }

  lemma PickNone(cs: seq<Change>, pick: Change -> bool)
    requires forall c <- cs :: !pick(c)
    ensures Pick(cs, pick) == []
  {}

  lemma PickAll(cs: seq<Change>, pick: Change -> bool)
    requires forall c <- cs :: pick(c)
    ensures Pick(cs, pick) == cs
  {}

  lemma PickPick(cs: seq<Change>, a: Change -> bool, b: Change -> bool)
    ensures Pick(Pick(cs, a), b) == Pick(cs, (c: Change) => a(c) && b(c))
  {
    if cs != [] {
      var rest := Pick(cs[1..], a);
      PickPick(cs[1..], a, b);
      if a(cs[0]) {
        assert Pick(cs, a) == [cs[0]] + rest;
        assert ([cs[0]] + rest)[0] == cs[0] && ([cs[0]] + rest)[1..] == rest;
      } else {
        assert Pick(cs, a) == rest;
      }
    }
  }

  /** Two picks that agree on every change there is pick the same. */
  lemma PickAgree(cs: seq<Change>, a: Change -> bool, b: Change -> bool)
    requires forall c <- cs :: a(c) == b(c)
    ensures Pick(cs, a) == Pick(cs, b)
  {}

  lemma PickIn(cs: seq<Change>, pick: Change -> bool)
    ensures forall c <- Pick(cs, pick) :: c in cs && pick(c)
    ensures forall c <- cs :: pick(c) ==> c in Pick(cs, pick)
  {}

  lemma PickSwap(left: seq<Change>, mid: seq<Change>, right: seq<Change>, added: seq<Change>, pick: Change -> bool)
    requires forall c <- mid :: !pick(c)
    requires forall c <- added :: !pick(c)
    ensures Pick(left + added + right, pick) == Pick(left + mid + right, pick)
  {
    PickJoin(left + mid, right, pick);
    PickJoin(left, mid, pick);
    PickJoin(left + added, right, pick);
    PickJoin(left, added, pick);
    PickNone(mid, pick);
    PickNone(added, pick);
  }

  lemma SliceOfSlice(p: string, from: nat, to: nat, f: nat, t: nat)
    requires from <= f <= t <= to <= |p|
    ensures p[from..to][f - from..t - from] == p[f..t]
  {
    var (part, i, j) := (p[from..to], f - from, t - from);
    assert |part[i..j]| == |p[f..t]|;
    forall n | 0 <= n < j - i ensures part[i..j][n] == p[f..t][n] {
      assert part[i..j][n] == part[i + n] == p[from + i + n];
    }
  }
}
