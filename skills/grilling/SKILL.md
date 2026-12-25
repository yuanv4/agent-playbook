---
name: grilling
description: Ask focused questions to resolve open product or design decisions. Skip settled choices, delegated implementation details and facts you can look up.
---

Identify choices that need the user’s judgment. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Group independent, consequential questions in a round that fits the user’s request: number each question and give your recommended answer. Then wait for the user's answers before the next round.

An optional format for a round

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

Explain the consequences of each choice and why you recommend one. Let the user accept the recommendation easily. Silence never grants permission.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Look up facts yourself using the available project files and tools. Delegate only when authorized. Do not ask the user to look up something you can verify.

Stop once the decisions that affect the requested outcome are settled. Continue authorized work that does not depend on an answer. Respect discussion-only requests.
