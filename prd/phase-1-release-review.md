# Phase 1 source release review

**Decision: ready for delivery as a clean source snapshot.** The tested application baseline is `e641eb9` on `feature/open-source`. Phase 1.4 adds documentation only. Keep the existing Git history private. No repository visibility change, history rewrite or package publication is part of this review.

## Source and attribution

The project owner confirmed the existing [MIT notice](../LICENSE), including the public name pi-with-rag-memory and year 2027, and rights to redistribute the course-derived code, exercises, corpus, PDF and examples under MIT. This records the owner's confirmation. No separate third-party permission documents were examined.

- [Attribution](../ATTRIBUTION.md) covers the agent, original retrieval prototype, fixture applications, sample memory, bilingual inputs and direct dependencies. The single-page PDF contains draft logout requirements, a creation timestamp and no attached files. The corpus is teaching material. No generated screenshots or model weights are included.
- The npm lockfile has 364 non-root package entries, all with license metadata. The declared identifiers are MIT, Apache-2.0, BSD-3-Clause, Unlicense, ISC, BlueOak-1.0.0, 0BSD and MPL-2.0. The inventory also covers installed direct Python dependency metadata. Python transitive versions are not locked. Recheck applicable notices before bundling third-party code or models.
- [Contributing](../CONTRIBUTING.md) describes local verification and fixture handling. [Security](../SECURITY.md) lists the owner-provided reporting address. That address is intentionally public. Test and demo addresses in the baseline use example domains.

## History and release boundary

At review time, all local refs including remote-tracking refs covered 41 commits. A local pattern scan examined 407 distinct text blobs and commit messages for common credential prefixes, private key markers, credentials in URLs, literal assignments, home paths and email addresses. Reviewed matches were environment lookups, example credentials and test placeholders. No live credential was identified by those checks. This was a targeted review, not exhaustive secret detection.

Historical reports include absolute home paths. Commit metadata includes personal addresses. Ten binary blobs were outside the text scan, including historical recordings. The current source contains only one binary document, the reviewed PDF. Prior screenshots were excluded from release without relying on their contents.

For publication, use the reviewed file set without Git metadata. Start a new public repository from the extracted files with a reviewed author identity. Do not push the existing branch, tags or other refs into it. Keep the original repository private. Never copy the whole working directory into the release. It can contain ignored credentials, user memory, evaluation output, local databases, downloaded assets and earlier recordings.

## Fresh-clone verification

A single-branch local Git clone started without sibling samples or memory. Dependencies were installed independently with npm ci and two new Python environments. The checks ran on macOS with Node 24.14.1 and Python 3.13.13.

| Gate | Result |
|---|---|
| TypeScript suite, check and build | 153 tests passed across 16 files. Both compiler commands passed. |
| Python retrieval and approvals | 5 and 25 tests passed. Both environments passed pip check. Starlette emitted one dependency deprecation warning. |
| README offline CLI | Tool listing and scripted status completed. An approved memory write was recalled by ID in a separate process. |
| Evaluation | Both report formats were created. The repair stopped at its first approval with acceptance false, as required by the [evaluation test](../tests/unit/kg_eval.test.ts). This checks report generation and approval enforcement. The repair was not executed. |
| Repository hygiene | No tracked ignored paths. The fresh clone remained clean after build, memory writes and evaluation. Local documentation targets and the bilingual HTML input were checked. |

The [implementation plan](open-source-implementation-plan.md#regression-commands) lists regression commands. The [README](../README.md#run-the-agent) provides the offline and memory procedures. This review does not certify paid provider responses, other platforms or package installation outside the source tree. The current retrieval backend requires trusted locally built indexes. The installable memory package is Phase 2.
