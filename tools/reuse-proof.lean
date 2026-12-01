import Inherited

namespace FreshAgent
open Lemmafield.Automata

/-- Under pairwise mergeability, one word sends three chosen states to the same image. -/
theorem merge_three {Q A : Type} (step : Q → A → Q) (x y z : Q)
    (pair : ∀ p r : Q, ∃ w : List A, run step p w = run step r w) :
    ∃ w : List A, run step x w = run step y w ∧ run step y w = run step z w := by
  obtain ⟨w, h⟩ := synchronize_list step y [x,z] pair
  exact ⟨w, h x (by simp), (h z (by simp)).symm⟩

end FreshAgent

