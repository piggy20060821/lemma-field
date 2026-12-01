import Inherited

namespace IndependentCheck
open Lemmafield.Automata

theorem extend_reset_twice {Q A : Type} (step : Q → A → Q)
    (p q : Q) (u v w : List A) (merge : run step p u = run step q u) :
    run step p ((u ++ v) ++ w) = run step q ((u ++ v) ++ w) := by
  simp only [run_append]
  rw [merge]

end IndependentCheck
