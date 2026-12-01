import Init

namespace LFBridge

universe v

/- This declaration, comment and ordering are independent of the exported statements. -/
def unused : String := "outside the closure"
def carry {S : Type v} (value : S) : S := value
def core (z : Nat) : Nat := z + 1
def layer (j : Nat) : Nat := core (core j)

theorem reverse (k : Nat) (S : Type v) (b : S) :
    True ∧ (b = carry b ∧ core (core k) = layer k) := ⟨trivial, rfl, rfl⟩

theorem transit (k : Nat) : layer k = layer k := rfl

end LFBridge
