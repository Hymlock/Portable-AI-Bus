# Reusable cross-project talent playbooks

> **Tell your assistant:** "Write down what Echo learned for my next project. Leave out private details and show me the text before saving."

Talents can accumulate **portable procedural experience**, without copying the private specialist memory of any project. This is a narrow extension of the existing owner-local talent directory, not another agent, score system, model training pipeline or shared project database.

The design adapts [Agent Workflow Memory](https://proceedings.mlr.press/v267/wang25bx.html) (selectively retrieve routines learned from previous tasks), [Voyager](https://arxiv.org/abs/2305.16291) (skills and verification feedback that transfer to new settings), [Agentic Context Engineering](https://arxiv.org/abs/2510.04618) (incremental playbook revisions), and [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence) (separate run-scoped state from durable cross-thread knowledge). Their measured results apply to their own benchmarks; they do not establish this implementation's effectiveness. Voyager's executable skill code is deliberately **not** imported here.

## Approve a reusable lesson

The operator explicitly abstracts a useful procedure from experience, without private project names, files, account or person details, identifiers, prompts, secrets, command snippets, or executable content. Do not copy raw notes, chat logs, task IDs, evidence bodies, or source artifacts. Lessons must have the enrolled talent ID and matching skill tags, a short applicability statement, a bounded plain-prose procedure and limitations or failure modes. The safety checks reject common private path, token, address and script shapes, but cannot prove prose is semantically private. The owner's review of the exact text is essential.

For example, create an approved lesson JSON:

    {"schemaVersion":1,"talentId":"cinema-critic","id":"shot-continuity","skills":["continuity"],"title":"Review adjacent shots","applicability":"When visual continuity is expected between consecutive shots.","procedure":["Compare movement direction across the cut.","Compare stable landmarks and screen position."],"limitations":"Intentional discontinuity can be appropriate; check the approved story intent."}

Calculate the exact file SHA-256 and show the owner the contents. Then explicitly approve:

    node dist/talent-playbooks.js approve --lesson ABSOLUTE_LESSON_JSON --sha256 EXACT_FILE_SHA --previous none --confirm

The default attribution is **owner-curated-unverified**. To optionally link the approved lesson to an independently rewarded talent's actual positive aggregate experience, use the same command with `--reputation-backed`. This checks the existing verified-reputation-derived directory: it requires positive earned credits, assessed and accepted experience, and nonzero measured quality. It stores only the opaque hash of that aggregate, never a source project path, award IDs, memory, or raw observations. This is **owner-curated-reputation-backed**, not proof that the individual procedure was independently tested or worked. When the aggregate changes, including a correction, its historical fingerprint no longer matches current reputation; the older lesson is not represented as current proof. Unsupported experience does not block explicitly approved, unverified knowledge. The operator must not claim a lesson has independent proof solely because the talent earned points for unrelated work.

For intentional improvement use the previous returned revision SHA-256 instead of `none`. Identical content/provenance with the current revision pin is unchanged, not a new revision. A replacement creates a hash-linked immutable logical revision, superseding the prior revision for search while retaining its history. A missing/corrupt store or an interrupted lock fails closed rather than silently resetting. The store resides in the same owner-private talent catalog, as playbooks-v1.json with its initialization marker and exclusive transaction lock; it must never be published. The CLI does not automatically scan projects or export their notes.

## Retrieve approved lessons only when relevant

    node dist/talent-playbooks.js search --id cinema-critic --skills continuity,visual-review

Only latest revisions are eligible; the talent and requested skills must exist. Sort by count of matching skills, then current matching positive reputation fingerprint, then stable lesson ID. Search returns at most 24. `reputationSnapshotMatchesCurrent` distinguishes a current aggregate match from historical attribution, not actual procedure verification.

    node dist/talent-playbooks.js select --id cinema-critic --root ABSOLUTE_NEW_PROJECT_ROOT --profile-id new-critic --skills continuity,visual-review

This returns a fresh project-scoped profile preview with a bounded advisory role containing up to three selected current relevant lessons and their exact revision hashes. It never writes a profile or automatically enrolls, starts, or empowers a specialist. Review the resulting text and explicitly enroll its digest through the existing project-specialists command. Independently approve actual project memory, task permissions and provider use as required. The original raw specialist profile, private memory, credentials, authority, reward ledger and executable scripts never cross project boundaries. An approved advisory lesson has no authority to override local goal, policy, permission or verification requirements. Repeat selection for subsequent projects or when intentionally changing the guidance; existing profiles are not silently altered.
