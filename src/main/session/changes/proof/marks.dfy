include "texts.dfy"

/** The space, commas and braces around code, which are no one's in particular. */
module Marks {
  import opened Texts

  predicate IsLoose(c: char) { c in " \t\r\n,{}" }

  /** A text without the space, commas and braces around its code. */
  function Code(text: string): string {
    if text == "" then ""
    else (if IsLoose(text[0]) then "" else [text[0]]) + Code(text[1..])
  }

  /** Whether a change only adds, takes out or replaces such marks. */
  predicate IsMark(p: string, c: Change) {
    c.from <= c.to <= |p| && Code(c.text) == "" && Code(p[c.from..c.to]) == ""
  }

  /** Whether someone else's update can play a change without asking. */
  predicate IsUnasked(s: State, c: Change) { c.owner == Nobody || IsMark(s.playing, c) }

  /** `source`, if only its marks differ from what plays with the changes `pick` picks made. */
  function Marked(s: State, pick: Change -> bool, source: string): string requires Valid(s) {
    if Code(source) == Code(Update(s, pick)) then source else Update(s, pick)
  }

  lemma CodeJoin(a: string, b: string)
    ensures Code(a + b) == Code(a) + Code(b)
  {
    if a == "" { assert a + b == b; }
    else { assert (a + b)[1..] == a[1..] + b; CodeJoin(a[1..], b); }
  }

  // Changes that are only marks leave the code as it is.
  lemma MarksAreNoCode(p: string, cs: seq<Change>, pick: Change -> bool, code: Change -> bool, at: nat, end: nat)
    requires Fits(cs, at, end) && end <= |p|
    requires forall c <- cs :: code(c) ==> pick(c)
    requires forall c <- cs :: pick(c) ==> code(c) || IsMark(p, c)
    ensures Fits(Pick(cs, pick), at, end) && Fits(Pick(cs, code), at, end)
    ensures Code(Read(p, Pick(cs, pick), at, end)) == Code(Read(p, Pick(cs, code), at, end))
    decreases |cs|
  {
    PickFits(cs, pick, at, end);
    PickFits(cs, code, at, end);
    if cs != [] {
      var (c, rest) := (cs[0], cs[1..]);
      assert cs == [c] + rest;
      FitsOrder(rest, c.to, end);
      PickFirst(c, rest, pick);
      PickFirst(c, rest, code);
      MarksAreNoCode(p, rest, pick, code, c.to, end);
      var (all, some) := (Pick(rest, pick), Pick(rest, code));
      if !pick(c) {
        ReadFrom(p, all, at, c.to, end);
        ReadFrom(p, some, at, c.to, end);
        CodeJoin(p[at..c.to], Read(p, all, c.to, end));
        CodeJoin(p[at..c.to], Read(p, some, c.to, end));
      } else {
        ReadWith(p, c, all, at, end);
        CodeJoin(p[at..c.from] + c.text, Read(p, all, c.to, end));
        CodeJoin(p[at..c.from], c.text);
        if code(c) {
          ReadWith(p, c, some, at, end);
          CodeJoin(p[at..c.from] + c.text, Read(p, some, c.to, end));
        } else {
          ReadFrom(p, some, at, c.to, end);
          CodeJoin(p[at..c.to], Read(p, some, c.to, end));
          assert p[at..c.to] == p[at..c.from] + p[c.from..c.to];
          CodeJoin(p[at..c.from], p[c.from..c.to]);
        }
      }
    }
  }

  lemma ReadWith(p: string, c: Change, cs: seq<Change>, at: nat, end: nat)
    requires at <= c.from <= c.to && Fits(cs, c.to, end) && end <= |p|
    ensures Fits([c] + cs, at, end) && c.to <= end
    ensures Read(p, [c] + cs, at, end) == p[at..c.from] + c.text + Read(p, cs, c.to, end)
  {
    FitsOrder(cs, c.to, end);
    assert ([c] + cs)[1..] == cs;
  }
}
