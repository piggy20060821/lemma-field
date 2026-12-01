import Init

/-! Synthetic statements exercise only shape and dependency. They intentionally have no proofs;
  a transport certificate for each must be constructed independently of these axioms. -/
namespace LFShapeTest

axiom treesA (p q : Prop) (x y : Nat) : (p ∧ x = Nat.succ y) ∧ q
axiom treesB (y : Nat) (q : Prop) (x : Nat) (p : Prop) : q ∧ (Nat.succ y = x ∧ p)
axiom changed (y : Nat) (q : Prop) (x : Nat) (p : Prop) : q ∧ (Nat.succ y ≠ x ∧ p)
axiom repeated (p q : Prop) (x y : Nat) : (p ∧ x = Nat.succ y) ∧ p

axiom dependentA (T : Type) (F : T → Type) (a : T) (b c : F a) : b = c
axiom dependentB (U : Type) (z : U) (P : U → Type) (u v : P z) : v = u
axiom dependentC (U : Type) (z : U) (P : U → Type) (u : P z) (v : U) : u = u

axiom shadowA (a : Nat) (p : Nat → Prop) : ∃ b : Nat, p b ∧ b = a
axiom shadowB (q : Nat → Prop) (z : Nat) : ∃ j : Nat, q j ∧ j = z
axiom changedInner (q : Nat → Prop) (z : Nat) : ∃ j : Nat, q z ∧ j = z

axiom manyBinders (_a _b _c _d _e _f _g _h _i : Prop) : False
axiom emptyTel : True
universe u
axiom polyA (T : Type u) (x : T) : x = x
universe v
axiom polyB (V : Type v) (x : V) : x = x

end LFShapeTest
