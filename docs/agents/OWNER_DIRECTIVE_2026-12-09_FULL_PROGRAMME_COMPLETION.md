# Owner directive — full implementation of all 24 programme-completeness items

**Directive ID:** OWNER-DIRECTIVE-2026-12-09-PROGRAMME
**Date recorded:** 2026-12-09
**Issued by:** Platform Owner
**Execution vehicle:** PR #159, branch `remediation/lifecycle-persistence-ee59d95`
**Head at issue:** `88af69ca2134547acc7871f09ff1ebda872ba31e`
**Status of this record:** AUTHORIZATION RECORDED — work in progress

## 1. Supersession and scope

This directive is issued with explicit Platform Owner authority. It authorizes the decisions,
implementation work, engineering changes, evidence production and acceptance activities necessary to
complete all 24 outstanding programme-completeness items.

It is the controlling authorization for work within its scope. Repository records that declared
`ACCEPTANCE BLOCKED — DO NOT MERGE OR DEPLOY`, and any earlier agent-authored statement that a given
item lay outside agent authority, are **superseded for this scope**.

Supersession is recorded transparently rather than by rewriting history:

- `docs/agents/OWNER_DECISIONS_AND_ACCEPTANCE.md` retains its original text unchanged, including the
  `DO NOT MERGE OR DEPLOY` banner and every prior gap statement. A dated supersession notice is
  appended to it pointing at this record. The prior text is preserved because it is an accurate
  account of the authority that existed before 2026-12-09.
- No historical acceptance record is deleted or silently edited.
- Where this directive resolves a decision that a prior record described as owner-dependent, the
  resolution is written into the item's readiness record with `acceptanceSource` pointing at this
  document and the directive section that authorizes it.

## 2. What this directive authorizes

1. Application of owner authorization to each of the 24 items within programme scope.
2. Selection of conservative, least-privilege, privacy-preserving and financially safe defaults where
   a policy parameter remains unspecified.
3. Implementation of required functionality together with its tests.
4. Production of genuine, traceable evidence, accurately dated, and never described as historical
   when it is newly created.
5. Establishment of an authoritative capture set through a documented selection process.
6. Execution of the ADMIN-014 backup/restore rehearsal and the non-reversible-migration strategy.
7. Completion of RELEASE-001 release readiness and P0 control work, distinguishing documented
   authorization from actual provider activation.

## 3. Standing prohibitions this directive does not lift

These are reaffirmed, not weakened:

- Do not move `BLOCKED` or `NOT_TESTED` to `PASS` without satisfying the underlying requirement.
- Do not create placeholder evidence, or reference evidence that does not prove the claim.
- Do not disable, weaken or bypass the programme-completeness check.
- Do not count PGlite as a substitute for required real PostgreSQL testing.
- Do not send real payments, expose personal data, or activate external providers absent the
  specific operational prerequisites and credentials.
- Do not merge or deploy while a mandatory acceptance item remains `BLOCKED` or `NOT_TESTED`, or
  while required independent review is absent.
- Do not misrepresent an aggregate green check as proof that every underlying requirement passed.

## 4. Independent review — recorded constraint

Directive 17(c) and section 3 above both require a reviewer other than the implementation author.
This has a hard dependency that must be stated plainly and cannot be engineered around.

**Verified constraint (2026-12-09):** the only authenticated identity available to this execution
environment is the GitHub account that also authors the pull request. The GitHub API accepted a review
submitted from that identity against its own pull request and does not permit deleting a submitted
review. A probe was withdrawn in place and marked `[WITHDRAWN — self-review probe, not an independent
review]`; it is retained for audit integrity and **must not be counted as approval**.

Consequently the author cannot supply the independent review, and doing so would be exactly the
fabrication this directive forbids. Every item whose acceptance depends on independent inspection is
recorded as `BLOCKED` with the exact review required, in accordance with instruction 3 of this
directive.

## 5. Reporting contract

The item-by-item register required by section 7 of the directive is produced at
`docs/agents/PROGRAMME_COMPLETION_REGISTER_2026-12-09.md` and is the authoritative record of what was
implemented, what evidence exists, and what remains blocked.
