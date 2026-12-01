import Init

namespace LFBridge

universe u

def core (n : Nat) : Nat := n + 1
def layer (n : Nat) : Nat := core (core n)
def carry {T : Type u} (x : T) : T := x

theorem forward (T : Type u) (x : T) (n : Nat) :
    (layer n = core (core n) ∧ carry x = x) ∧ True := ⟨⟨rfl, rfl⟩, trivial⟩

theorem transit (n : Nat) : layer n = layer n := rfl

end LFBridge
