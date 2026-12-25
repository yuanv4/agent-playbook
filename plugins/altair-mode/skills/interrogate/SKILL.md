---
name: interrogate
description: "Use for \"interrogate\", \"adversarial review\", \"multi-model review\", \"challenge this\", \"stress test this code\", \"find blind spots\", or \"tear this apart\". Adversaries try to break a change or design, and only findings proven by a run survive."
disable-model-invocation: true
---

# Interrogate

Read-only by default. State the intended behavior and review only the requested change. Leave fixes to a separately authorized task.

Try to disprove one claim at a time. Exercise the public entry point with a counterexample and a control. Run probes in memory or in a permitted, isolated copy. Do not write files during a read-only review. Delegate only when explicitly allowed. Never present your own second pass as an independent review.

Reproduce each finding. Show the affected location, input, command, observed result and violated requirement. Combine findings with one root cause. Omit style preferences and speculative defects.

When code or permission is missing, report the unresolved claim separately. Give the smallest example that distinguishes a real failure from a valid implementation and state exactly what to check across the whole result. No confirmed findings leaves untested claims open.
