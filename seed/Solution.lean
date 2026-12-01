import Init

namespace Lemmafield.Automata

/-- Apply the transitions of a word from left to right. -/
def run {Q A : Type} (step : Q → A → Q) : Q → List A → Q
  | q, [] => q
  | q, a :: w => run step (step q a) w

/-- Running a concatenation composes the corresponding word actions. -/
theorem run_append {Q A : Type} (step : Q → A → Q)
    (q : Q) (u v : List A) :
    run step q (u ++ v) = run step (run step q u) v := by
  induction u generalizing q with
  | nil => rfl
  | cons a u ih => exact ih (step q a)

/-- Extend a word that merges a list with an anchor state by one more state. -/
theorem extend_merge {Q A : Type} (step : Q → A → Q)
    (q r : Q) (states : List Q) (u v : List A)
    (merged : ∀ p ∈ states, run step p u = run step q u)
    (joins : run step (run step r u) v = run step (run step q u) v) :
    ∀ p ∈ r :: states, run step p (u ++ v) = run step q (u ++ v) := by
  intro p hp
  rw [run_append, run_append]
  rcases List.mem_cons.mp hp with eq | tail
  · simpa [eq] using joins
  · rw [merged p tail]

/-- Pairwise mergeability implies that any finite list can be merged to one state. -/
theorem synchronize_list {Q A : Type} (step : Q → A → Q)
    (q : Q) (states : List Q)
    (pair : ∀ p r : Q, ∃ w : List A, run step p w = run step r w) :
    ∃ w : List A, ∀ p ∈ states, run step p w = run step q w := by
  induction states with
  | nil => exact ⟨[], fun _ hp => False.elim (List.not_mem_nil hp)⟩
  | cons r states ih =>
    obtain ⟨u, merged⟩ := ih
    obtain ⟨v, joins⟩ := pair (run step r u) (run step q u)
    exact ⟨u ++ v, extend_merge step q r states u v merged joins⟩

end Lemmafield.Automata

namespace Lemmafield.Euclid

/-- One Euclidean reduction preserves the greatest common divisor. -/
theorem gcd_reduction (m n : Nat) :
    Nat.gcd m n = Nat.gcd (n % m) m := Nat.gcd_rec m n

/-- The reverse orientation is useful for rewriting toward the larger pair. -/
theorem gcd_reduction_reverse (m n : Nat) :
    Nat.gcd (n % m) m = Nat.gcd m n := by
  exact (gcd_reduction m n).symm

/-- The two orientations are structurally equivalent via symmetry alone. -/
theorem gcd_orientations (m n : Nat) :
    (Nat.gcd m n = Nat.gcd (n % m) m) ↔
      (Nat.gcd (n % m) m = Nat.gcd m n) := by
  exact ⟨Eq.symm, Eq.symm⟩

end Lemmafield.Euclid
