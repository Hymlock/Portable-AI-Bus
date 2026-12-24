# Non-Git artifact digest evidence

The existing mailbox evidence store supports artifact-digest for a point-in-time
SHA-256 observation of an exact project-relative artifact. A task recipient
records subject artifact:media/example.mp4 and statement sha256:<64 lowercase
hex digits> with the current task sequence. Its registered issuing seat (not the
claimant) calls mailbox_promote_evidence with kind artifact-digest and the record
ID. Only a current non-superseded task or handoff can be promoted.

The observer streams a regular file up to 2 GiB, rejects hidden paths, traversal,
private runtime, links and common credential paths, and checks file identity and
metadata before and after. It stores only path, bytes, SHA, reviewer, work and
record IDs and observation time; there is no external transfer or shell command.
Concurrent malicious filesystem manipulation is not a supported trust boundary.
This proves the exact observed bytes, not their quality, ownership, creation
date, story correctness, or meaning. Separate subjective review recommendations
remain untrusted as evaluations. Re-observe current bytes before relying on the
proof for a later payout or publication; do not infer current identity forever.
