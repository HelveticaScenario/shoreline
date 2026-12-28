include "texts.dfy"
include "edits.dfy"
include "rebases.dfy"
include "gaps.dfy"
include "scans.dfy"
include "stretches.dfy"
include "giveBacks.dfy"

/**
 * Code that moves past other code, where the order is no matter. Commas and
 * space around it can be others than they were.
 */
module Reorders {
  import opened Texts
  import opened Edits
  import opened Rebases
  import opened Gaps
  import opened Scans
  import opened Stretches
  import opened GiveBacks

  /**
   * Code from `a` up to `b` in what plays, `p`, and as it is in `q`, which plays
   * from then on: `was` and `now` are the same tiles in another order. `left` and
   * `right` are the changes beside them.
   */
  datatype Move = Move(
    p: string, q: string, a: nat, b: nat, left: seq<Change>, was: seq<Tile>, now: seq<Tile>, right: seq<Change>)

  /** What is there beside what moved, with the changes of those that `who` picks. */
  function Outer(p: string, cs: seq<Change>, at: nat, end: nat, who: string -> bool): string
    requires Fits(cs, at, end) && end <= |p|
  {
    PickFits(cs, By(who), at, end);
    Read(p, Pick(cs, By(who)), at, end)
  }

  function Finish(m: Move): int { m.b + |m.q| - |m.p| }

  predicate IsSpan(m: Move) {
    && m.a <= m.b <= |m.p| && m.a <= Finish(m) <= |m.q|
    && m.q[..m.a] == m.p[..m.a] && m.q[Finish(m)..] == m.p[m.b..]
    && Fits(m.left, 0, m.a) && Covers(m.was, m.a, m.b) && Fits(m.right, m.b, |m.p|) && Covers(m.now, m.a, Finish(m))
  }

  function Was(m: Move, who: string -> bool): seq<string> requires IsSpan(m) { Said(m.p, m.was, m.a, m.b, who) }

  function Now(m: Move, who: string -> bool): seq<string> requires IsSpan(m) { Said(m.q, m.now, m.a, Finish(m), who) }

  function Left(m: Move, who: string -> bool): string requires IsSpan(m) { Outer(m.p, m.left, 0, m.a, who) }

  function Right(m: Move, who: string -> bool): string requires IsSpan(m) { Outer(m.p, m.right, m.b, |m.p|, who) }

  /** Whether it is the same tiles in another order, and each is options to anyone. */
  predicate IsMoved(m: Move) {
    && IsSpan(m)
    && multiset(Things(m.p, m.was, m.a, m.b)) == multiset(Things(m.q, m.now, m.a, Finish(m)))
    && AreSound(m.p, m.was, m.a, m.b) && AreSound(m.q, m.now, m.a, Finish(m))
  }

  /**
   * Whether options can be there in what `who` picks, or it is broken before them,
   * as code is where a string has no end.
   */
  predicate IsOpenTo(m: Move, who: string -> bool)
    requires IsSpan(m)
  {
    IsBroken(Left(m, who)) || (IsBefore(Left(m, who)) && IsAfter(Right(m, who)))
  }

  function Only(you: string): string -> bool { (who: string) => who == you }

  /**
   * Whether what plays has a comma between the code of any two tiles, and just one
   * from then on, and options can be there for each of those with something beside them.
   */
  predicate IsApart(m: Move)
    requires IsSpan(m)
  {
    var none := (who: string) => false;
    var (left, some, others, right) := (Left(m, none), Was(m, none), Now(m, none), Right(m, none));
    && IsBefore(left) && IsAfter(right) && AreApart(some, false) && AreApart(others, false)
    && AreEven(others, 0, HasComma(right))
    && forall you <- Owners(m.left + m.right) :: IsOpenTo(m, Only(you))
  }

  function WasHeld(m: Move): seq<Change> { m.left + In(m.was) + m.right }

  function NowHeld(m: Move): seq<Change>
    requires IsSpan(m)
  {
    m.left + In(m.now) + Moved(m.right, |m.q| - |m.p|, m.b, |m.p|)
  }

  /** `cs` without the first that is `c`. */
  function Without(cs: seq<Change>, c: Change): seq<Change> {
    if cs == [] then [] else if cs[0] == c then cs[1..] else [cs[0]] + Without(cs[1..], c)
  }

  /** `cs` without each of `less` once. */
  function WithoutAll(cs: seq<Change>, less: seq<Change>): seq<Change>
    decreases |less|
  {
    if less == [] then cs else WithoutAll(Without(cs, less[0]), less[1..])
  }

  /**
   * Whether `held` is `cs` with none but some of `taken` from `a` up to `b` that is
   * not `author`'s between them, each once.
   */
  predicate IsWith(cs: seq<Change>, held: seq<Change>, taken: seq<Change>, author: string, a: nat, b: nat) {
    if held == [] then cs == []
    else if cs != [] && cs[0] == held[0] then IsWith(cs[1..], held[1..], taken, author, a, b)
    else
      && held[0].owner != author && a <= held[0].from && held[0].to <= b && held[0] in taken
      && IsWith(cs, held[1..], Without(taken, held[0]), author, a, b)
  }

  /** What is remembered still of `taken` once some of it is in `held`. */
  function StillTaken(cs: seq<Change>, held: seq<Change>, taken: seq<Change>): seq<Change> {
    if held == [] then taken
    else if cs != [] && cs[0] == held[0] then StillTaken(cs[1..], held[1..], taken)
    else StillTaken(cs, held[1..], Without(taken, held[0]))
  }

  /** What is remembered that `author` gives nobody back. */
  function Still(s: State, author: string, m: Move): seq<Change> {
    StillTaken(Pick(s.changes, IsNotBy(author)), WasHeld(m), s.taken)
  }

  /** Whether `c` is in or right beside what is from `a` up to `b`. */
  predicate IsInside(c: Change, a: nat, b: nat) { a <= c.to && c.from <= b }

  function InMove(m: Move): Change -> bool { (c: Change) => IsInside(c, m.a, m.b) }

  function OffMove(m: Move): Change -> bool { (c: Change) => !IsInside(c, m.a, m.b) }

  /** The same move, with only what is remembered in it. */
  function CarryOf(m: Move, x: Tiles): Move { m.(left := [], was := x.was, now := x.now, right := []) }

  function Carries(xs: seq<Tiles>): seq<Change> { if xs == [] then [] else In(xs[0].was) + Carries(xs[1..]) }

  function Carried(xs: seq<Tiles>): seq<Change> { if xs == [] then [] else In(xs[0].now) + Carried(xs[1..]) }

  /**
   * Whether `told` is the same text with `q` playing, which has the same tiles as
   * what plays in another order, and in which others hold the same of each and the
   * author's own code is as it was.
   */
  predicate IsReordered(s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>)
    requires Valid(s)
  {
    && m.p == s.playing && IsMoved(m) && IsApart(m)
    && IsWith(Pick(s.changes, IsNotBy(author)), WasHeld(m), s.taken, author, m.a, m.b)
    && Fits(told, 0, |m.q|) && Read(m.q, told, 0, |m.q|) == Text(s) && Pick(told, IsNotBy(author)) == NowHeld(m)
    && IsAuthorsSame(s, State(m.q, told, []), author, WasHeld(m))
    && (forall x <- carried :: IsMoved(CarryOf(m, x)))
    && (forall c <- Carries(carried) :: IsInside(c, m.a, m.b))
    && multiset(Carries(carried)) <= multiset(Still(s, author, m))
  }

  /** What is remembered in no part of the move: all while what plays is as it was. */
  function Beside(m: Move, rest: seq<Change>): seq<Change>
    requires IsSpan(m) && forall c <- rest :: c.from <= c.to
  {
    PickIn(rest, OffMove(m));
    if m.q == m.p then rest else MovedTaken(Pick(rest, OffMove(m)), m.a, m.b, |m.q| - |m.p|)
  }

  /** What is remembered from then on: what is beside the move, and what goes with it. */
  function Recalled(m: Move, still: seq<Change>, carried: seq<Tiles>): seq<Change>
    requires IsSpan(m) && forall c <- still :: c.from <= c.to
  {
    WithoutAllKeeps(still, Carries(carried));
    Beside(m, WithoutAll(still, Carries(carried))) + Carried(carried)
  }

  /** `author` moved code, which is no edit: it moves in what plays too. */
  function Reorder(s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>): State
    requires Valid(s)
  {
    if IsReordered(s, author, m, carried, told) then
      StillWas(s, author, m);
      State(m.q, told, Recalled(m, Still(s, author, m), carried))
    else s
  }

  lemma WithoutKeeps(cs: seq<Change>, c: Change)
    ensures forall d <- Without(cs, c) :: d in cs
    ensures c in cs ==> multiset(cs) == multiset(Without(cs, c)) + multiset{c}
  {
    if cs != [] {
      assert cs == [cs[0]] + cs[1..];
      if cs[0] != c { WithoutKeeps(cs[1..], c); }
    }
  }

  lemma WithoutAllKeeps(cs: seq<Change>, less: seq<Change>)
    ensures forall c <- WithoutAll(cs, less) :: c in cs
    ensures multiset(less) <= multiset(cs) ==> multiset(WithoutAll(cs, less) + less) == multiset(cs)
    decreases |less|
  {
    if less != [] {
      var one := less[0];
      var rest := Without(cs, one);
      WithoutKeeps(cs, one);
      WithoutAllKeeps(rest, less[1..]);
      assert less == [one] + less[1..];
      if multiset(less) <= multiset(cs) {
        assert one in multiset(cs);
        LessOne(one, multiset(less[1..]), multiset(rest));
      }
    }
  }

  lemma LessOne<T>(one: T, a: multiset<T>, b: multiset<T>)
    requires multiset{one} + a <= b + multiset{one}
    ensures a <= b
  {
    forall x ensures a[x] <= b[x] {
      assert (multiset{one} + a)[x] <= (b + multiset{one})[x];
    }
  }

  lemma AddOne<T>(one: T, a: multiset<T>, b: multiset<T>, c: multiset<T>, d: multiset<T>)
    requires a + b == c + d
    ensures (multiset{one} + a) + b == (multiset{one} + c) + d
  {
    calc {
      (multiset{one} + a) + b;
      multiset{one} + (a + b);
      multiset{one} + (c + d);
      (multiset{one} + c) + d;
    }
  }

  // Each edit that others hold or that is remembered was one or the other, as many times.
  lemma NoneIsMade(cs: seq<Change>, held: seq<Change>, taken: seq<Change>, author: string, a: nat, b: nat)
    requires IsWith(cs, held, taken, author, a, b)
    ensures multiset(held) + multiset(StillTaken(cs, held, taken)) == multiset(cs) + multiset(taken)
    ensures multiset(cs) <= multiset(held)
    decreases |held|
  {
    if held != [] {
      var one := held[0];
      assert held == [one] + held[1..];
      assert multiset(held) == multiset{one} + multiset(held[1..]);
      if cs != [] && cs[0] == one {
        assert cs == [one] + cs[1..];
        assert multiset(cs) == multiset{one} + multiset(cs[1..]);
        assert StillTaken(cs, held, taken) == StillTaken(cs[1..], held[1..], taken);
        NoneIsMade(cs[1..], held[1..], taken, author, a, b);
        var still := StillTaken(cs, held, taken);
        assert multiset(held[1..]) + multiset(still) == multiset(cs[1..]) + multiset(taken);
        AddOne(one, multiset(held[1..]), multiset(still), multiset(cs[1..]), multiset(taken));
      } else {
        WithoutKeeps(taken, held[0]);
        var (rest, still) := (Without(taken, one), StillTaken(cs, held, taken));
        NoneIsMade(cs, held[1..], rest, author, a, b);
        AddOne(one, multiset(held[1..]), multiset(still), multiset(cs), multiset(rest));
        assert (multiset{one} + multiset(cs)) + multiset(rest) == multiset(cs) + (multiset(rest) + multiset{one});
      }
    }
  }

  lemma StillWas(s: State, author: string, m: Move)
    requires Valid(s) && IsWith(Pick(s.changes, IsNotBy(author)), WasHeld(m), s.taken, author, m.a, m.b)
    ensures forall c <- Still(s, author, m) :: c.from <= c.to
  {
    var others := Pick(s.changes, IsNotBy(author));
    NoneIsMade(others, WasHeld(m), s.taken, author, m.a, m.b);
    PickIn(s.changes, IsNotBy(author));
    ChangesInOrder(s.changes, 0, |s.playing|);
    forall c <- Still(s, author, m) ensures c.from <= c.to {
      assert c in multiset(others) + multiset(s.taken);
    }
  }

  // 12a. The text is as it was, and a move that is refused does nothing.
  lemma ReorderKeepsText(s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>)
    requires Valid(s)
    ensures var t := Reorder(s, author, m, carried, told);
      Valid(t) && Text(t) == Text(s) && (!IsReordered(s, author, m, carried, told) ==> t == s)
  {
    if IsReordered(s, author, m, carried, told) {
      StillWas(s, author, m);
      WithoutAllKeeps(Still(s, author, m), Carries(carried));
      CarriedInOrder(m, carried);
    }
  }

  lemma CarriedInOrder(m: Move, xs: seq<Tiles>)
    requires forall x <- xs :: IsMoved(CarryOf(m, x))
    ensures forall c <- Carried(xs) :: c.from <= c.to
  {
    if xs != [] {
      CarriedInOrder(m, xs[1..]);
      assert IsMoved(CarryOf(m, xs[0]));
      CoversOne(xs[0].now, m.a, Finish(m));
      ChangesInOrder(In(xs[0].now), m.a, Finish(m));
    }
  }

  lemma {:induction false} ThreeSay(
    p: string, left: seq<Change>, tiles: seq<Tile>, right: seq<Change>, a: nat, b: nat, who: string -> bool
  )
    requires a <= b <= |p| && Fits(left, 0, a) && Covers(tiles, a, b) && Fits(right, b, |p|)
    ensures var cs := Pick(left + In(tiles) + right, By(who));
      Fits(cs, 0, |p|) && Read(p, cs, 0, |p|)
        == Outer(p, left, 0, a, who) + Join(Said(p, tiles, a, b, who)) + Outer(p, right, b, |p|, who)
  {
    SaidOfCover(p, tiles, a, b, who);
    PickFits(left, By(who), 0, a);
    PickFits(right, By(who), b, |p|);
    PickThreeWays(left, In(tiles), right, By(who));
    ThreeRead(p, Pick(left, By(who)), Pick(In(tiles), By(who)), Pick(right, By(who)), a, b);
  }

  lemma SameEnd(p: string, q: string, b: nat)
    requires b <= |p| && b + |q| - |p| >= 0 && q[b + |q| - |p|..] == p[b..]
    ensures q[b + |q| - |p|..|q|] == p[b..|p|]
  {}

  /**
   * Whether `some` are `others` in another order, between the same text: the same
   * but for commas and space around each, and each options or no code. No comment,
   * string or bracket goes on from one into another.
   */
  ghost predicate IsReorderOf(left: string, some: seq<string>, others: seq<string>) {
    && AreSameThings(some, others)
    && (forall text <- some + others :: AreOptions(text))
    && (IsInCode(left) ==> AreEachInCode(left, some) && AreEachInCode(left, others))
  }

  ghost predicate IsInCode(text: string) { !Run(Clean, text).bad && Run(Clean, text).mode == Code }

  /** Whether each of `texts` starts and ends in code, with the same brackets open as after `left`. */
  ghost predicate AreEachInCode(left: string, texts: seq<string>) {
    forall i | 0 <= i <= |texts| ::
      var (s, t) := (Run(Clean, left), Run(Clean, left + Join(texts[..i])));
      !t.bad && t.mode == Code && t.open == s.open
  }

  lemma InCodeAll(left: string, texts: seq<string>)
    requires IsInCode(left) && forall text <- texts :: AreOptions(text)
    ensures AreEachInCode(left, texts)
  {
    forall i | 0 <= i <= |texts|
      ensures var (s, t) := (Run(Clean, left), Run(Clean, left + Join(texts[..i])));
        !t.bad && t.mode == Code && t.open == s.open
    {
      OptionsStay(left, texts, i);
      JoinIsJoined(texts[..i]);
    }
  }

  lemma JoinIsJoined(texts: seq<string>) ensures Join(texts) == Joined(texts) {}

  /** Whether two texts are the same code, but for the order of some options. */
  ghost predicate IsSameCode(before: string, after: string) {
    exists left: string, some: seq<string>, others: seq<string>, right: string ::
      before == left + Join(some) + right && after == left + Join(others) + right && IsReorderOf(left, some, others)
  }

  /** Whether they are so with a comma between any two options, in both. */
  ghost predicate IsSameOptions(before: string, after: string) {
    exists left: string, some: seq<string>, others: seq<string>, right: string ::
      && before == left + Join(some) + right && after == left + Join(others) + right
      && IsReorderOf(left, some, others) && AreApart(some, false) && AreApart(others, false)
      && IsBefore(left) && IsAfter(right)
  }

  lemma {:induction false} NowReads(m: Move, who: string -> bool)
    requires IsSpan(m)
    ensures Fits(Pick(NowHeld(m), By(who)), 0, |m.q|)
    ensures Read(m.q, Pick(NowHeld(m), By(who)), 0, |m.q|) == Left(m, who) + Join(Now(m, who)) + Right(m, who)
  {
    var (p, q, shift) := (m.p, m.q, |m.q| - |m.p|);
    var gone := Moved(m.right, shift, m.b, |p|);
    SameEnd(p, q, m.b);
    MovedReads(p, q, m.right, shift, m.b, |p|);
    ThreeSay(q, m.left, m.now, gone, m.a, Finish(m), who);
    PickFits(m.left, By(who), 0, m.a);
    assert q[0..m.a] == p[0..m.a];
    SameReads(p, q, Pick(m.left, By(who)), 0, m.a);
    PickFits(m.right, By(who), m.b, |p|);
    PickMoved(m.right, shift, m.b, |p|, who, m.b);
    MovedReads(p, q, Pick(m.right, By(who)), shift, m.b, |p|);
  }

  lemma PickThreeWays(xs: seq<Change>, ys: seq<Change>, zs: seq<Change>, pick: Change -> bool)
    ensures Pick(xs + ys + zs, pick) == Pick(xs, pick) + Pick(ys, pick) + Pick(zs, pick)
  {
    PickJoin(xs + ys, zs, pick);
    PickJoin(xs, ys, pick);
  }

  // A move is the same to anyone, and to any people together.
  lemma {:induction false} MoveIsSame(m: Move, who: string -> bool)
    requires IsMoved(m)
    ensures Fits(Pick(WasHeld(m), By(who)), 0, |m.p|) && Fits(Pick(NowHeld(m), By(who)), 0, |m.q|)
    ensures Read(m.p, Pick(WasHeld(m), By(who)), 0, |m.p|) == Left(m, who) + Join(Was(m, who)) + Right(m, who)
    ensures Read(m.q, Pick(NowHeld(m), By(who)), 0, |m.q|) == Left(m, who) + Join(Now(m, who)) + Right(m, who)
    ensures IsReorderOf(Left(m, who), Was(m, who), Now(m, who))
  {
    ThreeSay(m.p, m.left, m.was, m.right, m.a, m.b, who);
    NowReads(m, who);
    ThingsSay(m.p, m.was, m.a, m.b, who);
    ThingsSay(m.q, m.now, m.a, Finish(m), who);
    SameCores(Things(m.p, m.was, m.a, m.b), Things(m.q, m.now, m.a, Finish(m)), who);
    SoundToAll(m.p, m.was, m.a, m.b, who);
    SoundToAll(m.q, m.now, m.a, Finish(m), who);
    if IsInCode(Left(m, who)) {
      InCodeAll(Left(m, who), Was(m, who));
      InCodeAll(Left(m, who), Now(m, who));
    }
  }

  // 12b. What plays is the same options in another order.
  lemma {:induction false} ReorderPlaysTheSame(
    s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>
  )
    requires Valid(s) && IsReordered(s, author, m, carried, told)
    ensures IsSameOptions(s.playing, m.q)
  {
    var none := (who: string) => false;
    MoveIsSame(m, none);
    PickNone(WasHeld(m), By(none));
    PickNone(NowHeld(m), By(none));
    assert Read(m.p, [], 0, |m.p|) == m.p[0..|m.p|] == m.p;
    assert Read(m.q, [], 0, |m.q|) == m.q[0..|m.q|] == m.q;
    assert IsBefore(Left(m, none)) && IsAfter(Right(m, none));
  }

  // 12c. So is every update without the author's changes, of one or of more people,
  // once they are given back what they are.
  lemma {:induction false} ReorderKeepsUpdates(
    s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>, who: string -> bool
  )
    requires Valid(s) && IsReordered(s, author, m, carried, told) && !who(author)
    ensures var (t, held) := (Reorder(s, author, m, carried, told), Pick(WasHeld(m), By(who)));
      && Valid(t) && Fits(held, 0, |s.playing|)
      && IsSameCode(Read(s.playing, held, 0, |s.playing|), Update(t, By(who)))
      && (held == Pick(s.changes, By(who)) ==> IsSameCode(Update(s, By(who)), Update(t, By(who))))
  {
    ReorderKeepsText(s, author, m, carried, told);
    MoveIsSame(m, who);
    PickPick(told, IsNotBy(author), By(who));
    PickAgree(told, By(who), (c: Change) => IsNotBy(author)(c) && By(who)(c));
  }

  /** Whether they are so where options can be, or where code is broken before them. */
  ghost predicate IsSameFor(before: string, after: string) {
    exists left: string, some: seq<string>, others: seq<string>, right: string ::
      && before == left + Join(some) + right && after == left + Join(others) + right
      && IsReorderOf(left, some, others) && (IsBroken(left) || (IsBefore(left) && IsAfter(right)))
  }

  lemma {:induction false} OpenToAll(m: Move, you: string)
    requires IsSpan(m) && IsApart(m)
    ensures IsOpenTo(m, Only(you))
  {
    var (cs, none) := (m.left + m.right, (who: string) => false);
    if you !in Owners(cs) {
      OwnersHave(cs);
      forall c <- m.left ensures !By(Only(you))(c) { assert c in cs; }
      forall c <- m.right ensures !By(Only(you))(c) { assert c in cs; }
      PickNone(m.left, By(Only(you)));
      PickNone(m.right, By(Only(you)));
      PickNone(m.left, By(none));
      PickNone(m.right, By(none));
    }
  }

  lemma {:induction false} MoveIsOpen(m: Move, you: string)
    requires IsMoved(m) && IsApart(m)
    ensures var (left, some, others, right) := (Left(m, Only(you)), Was(m, Only(you)), Now(m, Only(you)), Right(m, Only(you)));
      IsSameFor(left + Join(some) + right, left + Join(others) + right)
  {
    MoveIsSame(m, Only(you));
    OpenToAll(m, you);
    hide Left, Right, Was, Now;
  }

  // 12c, for one person: their options are where options can be, or their own code
  // is broken before them.
  lemma {:induction false} ReorderKeepsYours(
    s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>, you: string
  )
    requires Valid(s) && IsReordered(s, author, m, carried, told) && you != author
    ensures var (t, held) := (Reorder(s, author, m, carried, told), Pick(WasHeld(m), By(Only(you))));
      && Valid(t) && Fits(held, 0, |s.playing|)
      && IsSameFor(Read(s.playing, held, 0, |s.playing|), Update(t, By(Only(you))))
  {
    var (t, who) := (Reorder(s, author, m, carried, told), Only(you));
    ReorderKeepsText(s, author, m, carried, told);
    PickPick(told, IsNotBy(author), By(who));
    PickAgree(told, By(who), (c: Change) => IsNotBy(author)(c) && By(who)(c));
    assert Pick(t.changes, By(who)) == Pick(NowHeld(m), By(who));
    MoveIsSame(m, who);
    MoveIsOpen(m, you);
  }

  // 12d. So is what anyone would be given back of what is remembered in the code
  // that moved, alone or with others' that goes with it.
  lemma {:induction false} ReorderCarriesTheSame(
    s: State, author: string, m: Move, carried: seq<Tiles>, told: seq<Change>, x: Tiles, who: string -> bool
  )
    requires Valid(s) && IsReordered(s, author, m, carried, told) && x in carried
    ensures var (was, now) := (Pick(WasHeld(CarryOf(m, x)), By(who)), Pick(NowHeld(CarryOf(m, x)), By(who)));
      && Fits(was, 0, |m.p|) && Fits(now, 0, |m.q|)
      && IsSameCode(Read(m.p, was, 0, |m.p|), Read(m.q, now, 0, |m.q|))
  {
    MoveIsSame(CarryOf(m, x), who);
  }
}
