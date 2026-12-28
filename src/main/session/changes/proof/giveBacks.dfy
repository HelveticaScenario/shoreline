include "texts.dfy"
include "edits.dfy"
include "gaps.dfy"
include "marks.dfy"
include "scans.dfy"
include "stretches.dfy"

/** Code that its writer is given back by whoever has it. */
module GiveBacks {
  import opened Texts
  import opened Edits
  import opened Gaps
  import Marks
  import opened Scans
  import opened Stretches

  /** The author, and whoever has something in `held` that they did not hold. */
  function WithGiven(s: State, author: string, held: seq<Change>): string -> bool {
    var given := Owners(Pick(held, (c: Change) => c !in s.changes));
    (who: string) => who == author || who in given
  }

  /**
   * Whether the author's update, with the edits of those given any back, reads the
   * same but for commas and space right in braces, or the author holds nothing.
   */
  predicate IsAuthorsSame(s: State, t: State, author: string, held: seq<Change>)
    requires Valid(s) && Valid(t)
  {
    || ((forall c <- s.changes :: c.owner != author) && forall c <- t.changes :: c.owner != author)
    || (var who := WithGiven(s, author, held); Letters(Update(s, By(who))) == Letters(Update(t, By(who))))
  }

  /** Where the entry that `text` ends in starts. */
  function EntryFrom(text: string): nat
    ensures EntryFrom(text) <= |text|
  {
    if text == "" then 0 else if text[|text| - 1] in ",{" then |text| else EntryFrom(text[..|text| - 1])
  }

  /** Where the entry that `text` starts in ends. */
  function EntryTo(text: string): nat
    ensures EntryTo(text) <= |text|
  {
    if text == "" || text[0] in ",}" then 0 else 1 + EntryTo(text[1..])
  }

  predicate IsIn(p: string, c: Change) { c.from <= c.to <= |p| }

  /** The entry that `c` is in what plays, once it is made. */
  function EntryWith(p: string, c: Change): string
    requires IsIn(p, c)
  {
    p[EntryFrom(p[..c.from])..c.from] + c.text + p[c.to..][..EntryTo(p[c.to..])]
  }

  /** A text cut at its commas and braces. */
  function Pieces(text: string): seq<string>
    ensures Pieces(text) != []
  {
    if text == "" then [""]
    else
      var rest := Pieces(text[1..]);
      if text[0] in ",{}" then [""] + rest else [[text[0]] + rest[0]] + rest[1..]
  }

  /** Whether a text is within one value or name. */
  predicate IsPlain(text: string) { text == "" || (text[0] !in ",:{}" && IsPlain(text[1..])) }

  /**
   * Whether `c` writes the same code as `d` in place of the same, or makes an option
   * that is in it, in place of no more than a value.
   */
  predicate IsAgain(p: string, c: Change, d: Change)
    requires IsIn(p, c)
  {
    && c.owner != Nobody && c.owner == d.owner && Marks.Code(c.text) != ""
    && (|| (Marks.Code(c.text) == Marks.Code(d.text) && if c.from == c.to then d.from == d.to else c.from == d.from && c.to == d.to)
        || (var entry := EntryWith(p, c);
            && IsPlain(p[c.from..c.to])
            && AreOptions(entry) && Marks.Code(entry) != "" && exists each <- Pieces(d.text) :: Marks.Code(each) == Marks.Code(entry)))
  }

  /** Whether the code that `c` writes is in an edit remembered as the same one's. */
  predicate IsRemembered(p: string, c: Change, taken: seq<Change>)
    requires IsIn(p, c)
  {
    exists d <- taken :: IsAgain(p, c, d)
  }

  /** Where the first of `taken` is that `c` makes again, or its length. */
  function FirstAgain(p: string, c: Change, taken: seq<Change>): nat
    requires IsIn(p, c)
    ensures FirstAgain(p, c, taken) <= |taken|
    ensures FirstAgain(p, c, taken) < |taken| ==> IsAgain(p, c, taken[FirstAgain(p, c, taken)])
  {
    if taken == [] || IsAgain(p, c, taken[0]) then 0 else 1 + FirstAgain(p, c, taken[1..])
  }

  /** `taken` without the first that `c` makes again. */
  function Less(p: string, c: Change, taken: seq<Change>): seq<Change>
    requires IsIn(p, c)
  {
    var i := FirstAgain(p, c, taken);
    if i < |taken| then taken[..i] + taken[i + 1..] else taken
  }

  /** Whether `held` is `cs`, with none but edits that are remembered between them, each once. */
  predicate Gains(p: string, cs: seq<Change>, held: seq<Change>, taken: seq<Change>)
    requires forall c <- held :: IsIn(p, c)
    decreases |held|
  {
    if held == [] then cs == []
    else if cs != [] && cs[0] == held[0] then Gains(p, cs[1..], held[1..], taken)
    else FirstAgain(p, held[0], taken) < |taken| && Gains(p, cs, held[1..], Less(p, held[0], taken))
  }

  /** What is remembered still of `taken` once some of it is in `held`. */
  function Ungiven(p: string, cs: seq<Change>, held: seq<Change>, taken: seq<Change>): seq<Change>
    requires forall c <- held :: IsIn(p, c)
    decreases |held|
  {
    if held == [] then taken
    else if cs != [] && cs[0] == held[0] then Ungiven(p, cs[1..], held[1..], taken)
    else Ungiven(p, cs, held[1..], Less(p, held[0], taken))
  }

  lemma ToldIsIn(s: State, author: string, told: seq<Change>)
    requires Fits(told, 0, |s.playing|)
    ensures forall c <- Pick(told, IsNotBy(author)) :: IsIn(s.playing, c)
  {
    ChangesInOrder(told, 0, |s.playing|);
    PickIn(told, IsNotBy(author));
  }

  /** Whether others hold in `told` what they held, and edits of theirs that are remembered. */
  predicate IsGivenBack(s: State, author: string, told: seq<Change>)
    requires Valid(s)
  {
    var held := Pick(told, IsNotBy(author));
    && Fits(told, 0, |s.playing|) && Read(s.playing, told, 0, |s.playing|) == Text(s)
    && (ToldIsIn(s, author, told); Gains(s.playing, Pick(s.changes, IsNotBy(author)), held, s.taken))
    && IsAuthorsSame(s, s.(changes := told), author, held)
  }

  /** `author` has code that others wrote, who are given it back. */
  function GiveBack(s: State, author: string, told: seq<Change>): (t: State)
    requires Valid(s)
    ensures Valid(t) && Text(t) == Text(s)
  {
    if IsGivenBack(s, author, told) then
      ToldIsIn(s, author, told);
      var (cs, held) := (Pick(s.changes, IsNotBy(author)), Pick(told, IsNotBy(author)));
      GainsKeep(s.playing, cs, held, s.taken, author);
      State(s.playing, told, Ungiven(s.playing, cs, held, s.taken))
    else s
  }

  lemma LessKeeps(p: string, c: Change, taken: seq<Change>, you: string)
    requires IsIn(p, c)
    ensures forall d <- Less(p, c, taken) :: d in taken
    ensures FirstAgain(p, c, taken) < |taken| ==>
      |Pick(Less(p, c, taken), IsBy(you))| + (if c.owner == you then 1 else 0) == |Pick(taken, IsBy(you))|
  {
    var i := FirstAgain(p, c, taken);
    if i < |taken| {
      assert taken == taken[..i] + ([taken[i]] + taken[i + 1..]);
      PickJoin(taken[..i], [taken[i]] + taken[i + 1..], IsBy(you));
      PickJoin([taken[i]], taken[i + 1..], IsBy(you));
      PickJoin(taken[..i], taken[i + 1..], IsBy(you));
    }
  }

  // Each edit that is given to `you` is remembered no more, so none is given twice.
  lemma GainsKeep(p: string, cs: seq<Change>, held: seq<Change>, taken: seq<Change>, you: string)
    requires (forall c <- held :: IsIn(p, c)) && Gains(p, cs, held, taken)
    ensures multiset(cs) <= multiset(held)
    ensures forall c <- held :: c in cs || IsRemembered(p, c, taken)
    ensures forall c <- Ungiven(p, cs, held, taken) :: c in taken
    ensures |Pick(held, IsBy(you))| + |Pick(Ungiven(p, cs, held, taken), IsBy(you))|
      == |Pick(cs, IsBy(you))| + |Pick(taken, IsBy(you))|
    decreases |held|
  {
    if held != [] {
      assert held == [held[0]] + held[1..];
      PickJoin([held[0]], held[1..], IsBy(you));
      if cs != [] && cs[0] == held[0] {
        assert cs == [cs[0]] + cs[1..];
        PickJoin([cs[0]], cs[1..], IsBy(you));
        GainsKeep(p, cs[1..], held[1..], taken, you);
      } else {
        var less := Less(p, held[0], taken);
        LessKeeps(p, held[0], taken, you);
        GainsKeep(p, cs, held[1..], less, you);
        assert IsAgain(p, held[0], taken[FirstAgain(p, held[0], taken)]);
        forall c <- held[1..] | c !in cs ensures IsRemembered(p, c, taken) {
          var d :| d in less && IsAgain(p, c, d);
          assert d in taken;
        }
      }
    }
  }

  // 13a. Nothing that others hold is lost, and what they gain is edits that are
  // remembered as theirs, each once.
  lemma GiveBackKeepsHeld(s: State, author: string, told: seq<Change>, you: string)
    requires Valid(s) && you != author
    ensures var (t, others) := (GiveBack(s, author, told), IsNotBy(author));
      && t.playing == s.playing && (forall c <- t.taken :: c in s.taken) && (forall c <- t.changes :: IsIn(s.playing, c))
      && multiset(Pick(s.changes, others)) <= multiset(Pick(t.changes, others))
      && (forall c <- t.changes :: c.owner != author ==> c in s.changes || IsRemembered(s.playing, c, s.taken))
      && |Pick(t.changes, IsBy(you))| + |Pick(t.taken, IsBy(you))| == |Pick(s.changes, IsBy(you))| + |Pick(s.taken, IsBy(you))|
  {
    PickIn(s.changes, IsNotBy(author));
    PickIn(told, IsNotBy(author));
    ChangesInOrder(s.changes, 0, |s.playing|);
    if IsGivenBack(s, author, told) {
      ToldIsIn(s, author, told);
      ChangesInOrder(told, 0, |s.playing|);
      GainsKeep(s.playing, Pick(s.changes, IsNotBy(author)), Pick(told, IsNotBy(author)), s.taken, you);
      YoursOfOthers(s.changes, author, you);
      YoursOfOthers(told, author, you);
    }
  }

  lemma YoursOfOthers(cs: seq<Change>, author: string, you: string)
    requires you != author
    ensures Pick(Pick(cs, IsNotBy(author)), IsBy(you)) == Pick(cs, IsBy(you))
  {
    PickPick(cs, IsNotBy(author), IsBy(you));
    PickAgree(cs, IsBy(you), (c: Change) => IsNotBy(author)(c) && IsBy(you)(c));
  }
}
