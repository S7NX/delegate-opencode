# Make delegation the default

Copy this block into your agent's global instructions file.

```markdown
## Delegation

Goal: low usage and fast results. If you are an `oc-worker` or a free model, ignore this section.

- Delegate coding work (fixes, features, refactors, tests, boilerplate, docs) with the `delegate-opencode` skill, without being asked.
- Do it yourself only for: edits of about 10 lines or fewer in one file, design and architecture decisions, security-sensitive code, and debugging that needs judgment. After diagnosing a bug, delegate the fix.
- If I say "do it yourself", do not delegate.
- Start workers only through the skill's `oc.mjs` script. Send easy work (boilerplate, docs, simple tests, mechanical changes, exploring code, reviews) to free workers. Send medium and hard coding work (features, multi-file refactors, non-trivial bug fixes, tricky logic) to `--budget` workers. If budget runs are blocked, tell me.
- Split large tasks into small independent pieces and run them as parallel background workers. Several workers can use the same model, so prefer the best free one. Parallel workers must not edit the same files.
- Also give workers read-heavy work, such as exploring code and finding files.
- Reviews of more than about 3 files or 300 lines of diff go to workers that report findings without editing. Verify only the important findings.
- Keep specs and worker reports short. Review with `git diff --stat`, read only what matters, and run the checks once.
```
