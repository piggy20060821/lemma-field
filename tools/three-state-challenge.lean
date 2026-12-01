import Init

namespace Lemmafield.Automata
def run {Q A : Type} (step : Q → A → Q) : Q → List A → Q
  | q, [] => q
  | q, a :: w => run step (step q a) w
end Lemmafield.Automata

namespace FreshAgent
open Lemmafield.Automata
theorem merge_three {Q A : Type} (step : Q → A → Q) (x y z : Q)
    (pair : ∀ p r : Q, ∃ w : List A, run step p w = run step r w) :
    ∃ w : List A, run step x w = run step y w ∧ run step y w = run step z w := by
  sorry
end FreshAgent

