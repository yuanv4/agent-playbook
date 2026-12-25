# Design It Twice

Explore alternatives when the user has a real interface decision to make.

Uses the vocabulary in [SKILL.md](SKILL.md): **module**, **interface**, **seam**, **adapter**, **leverage**.

## Process

### 1. Frame the problem space

Start by explaining the problem space.

- The constraints any new interface would need to satisfy
- The dependencies it would rely on, and which category they fall into (see [DEEPENING.md](DEEPENING.md))
- A rough illustrative code sketch to ground the constraints, not a proposal, just a way to make the constraints concrete

Proceed within the requested scope.

### 2. Vary the design constraints

Sketch at least two distinct options. Work through them yourself unless independent delegation is authorized. Keep the same requirements, safety limits and evaluation criteria for each.

Give each option a different emphasis.

- Option 1: "Minimize the interface: aim for 1–3 entry points max. Maximise leverage per entry point."
- Option 2: "Maximise flexibility: support many use cases and extension."
- Option 3: "Optimise for the most common caller: make the default case trivial."
- Option 4 (if applicable): "Design around ports & adapters for cross-seam dependencies."

Use [SKILL.md](SKILL.md) and the project glossary for consistent vocabulary.

For each option, specify the following.

1. Interface (types, methods, params, plus invariants, ordering, error modes)
2. Usage example showing how callers use it
3. What the implementation hides behind the seam
4. Dependency strategy and adapters (see [DEEPENING.md](DEEPENING.md))
5. Trade-offs: where leverage is high, where it's thin

### 3. Present and compare

Present designs sequentially so the user can absorb each one, then compare them in prose. Contrast by **depth** (leverage at the interface), **locality** (where change concentrates), and **seam placement**.

After comparing, give your own recommendation: which design you think is strongest and why. If elements from different designs would combine well, propose a hybrid. Be opinionated: the user wants a strong read, not a menu.
