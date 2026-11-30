import "server-only";
import { systemRepo } from "@/lib/data";
import type { Repository } from "@/lib/data/repository";
import type { CandidateProfile, JobWithCompany, MatchBreakdown, ProfileVerification } from "@/lib/domain/types";
import { logger } from "@/lib/infra/logger";
import { notify } from "@/lib/services/notifications";
import { scoreMatch, type MatchContext } from "./engine";

/** Matches below this are not stored: they would only add noise to the feed. */
export const STORE_THRESHOLD = 40;
const HIGH_FIT = 85;

const contextFor = (v: ProfileVerification | null | undefined): MatchContext => ({
  verifiedSkills: v?.enrichment.github?.status === "verified" ? v.enrichment.github.verifiedSkills : [],
});

/** Rejected profiles are not matched; every other state is (pending reviews shouldn't stall a job search). */
const matchable = (v: ProfileVerification | null | undefined) => v?.status !== "rejected";

type Scored = { job: JobWithCompany; score: number; breakdown: MatchBreakdown };

function scoreAll(profile: CandidateProfile, jobs: JobWithCompany[], ctx: MatchContext): Scored[] {
  return jobs.map((job) => ({ job, ...scoreMatch(profile, job, job.company, ctx) }));
}

/**
 * Bring one candidate's saved matches for the jobs just scored up to date.
 * - Score of 40 or more: saved. There is one row per candidate and job (unique key + upsert), so
 *   re-running never creates duplicates, and an existing row gets the new score and breakdown.
 * - Below 40 (which includes every ineligible match, capped at 35): an untouched "new" row is deleted.
 *   A row the candidate saved or dismissed, or one for a job they applied to, is kept but re-scored,
 *   so it shows the current score and eligibility instead of a stale one.
 * Jobs not scored in this run (closed, or outside the newest 5,000) are left as they are; closed jobs
 * are already hidden from match lists by listMatches.
 */
async function reconcile(repo: Repository, userId: string, scored: Scored[]) {
  const row = (r: Scored) => ({ userId, jobId: r.job.id, score: r.score, breakdown: r.breakdown, status: "new" as const });
  const keep = scored.filter((r) => r.score >= STORE_THRESHOLD);
  const below = scored.filter((r) => r.score < STORE_THRESHOLD);

  let rescoredBelow: Scored[] = [];
  let removed = 0;
  if (below.length) {
    const [touched, apps] = await Promise.all([repo.listMatches(userId, { status: ["saved", "dismissed"], limit: 2000 }), repo.listApplications(userId)]);
    const protectedIds = new Set([...touched.map((m) => m.jobId), ...apps.map((a) => a.jobId)]);
    const candidates = below.filter((r) => protectedIds.has(r.job.id));
    const existing = await Promise.all(candidates.map((r) => repo.getMatch(userId, r.job.id)));
    rescoredBelow = candidates.filter((_, i) => existing[i] !== null);
    removed = await repo.deleteNewMatches(userId, below.filter((r) => !protectedIds.has(r.job.id)).map((r) => r.job.id));
  }
  const saved = await repo.upsertMatches([...keep, ...rescoredBelow].map(row));
  return { keep, saved, removed, rescoredBelow: rescoredBelow.length };
}

/** Re-score one candidate against every active job (after onboarding or a profile edit). */
export async function matchCandidate(userId: string) {
  const repo = systemRepo();
  const [profile, verification] = await Promise.all([repo.getProfile(userId), repo.getVerification(userId)]);
  if (!profile || !matchable(verification)) return { scored: 0, highFit: 0 };

  const [jobs, existing] = await Promise.all([repo.listJobs({ status: "active", limit: 5000 }), repo.listMatches(userId, { limit: 2000 })]);
  const known = new Set(existing.map((m) => m.jobId));
  // Saved matches for active jobs outside the newest-5,000 window are re-scored too, so an old score
  // or eligibility never stays on show as if it were current. (listMatches only returns active jobs.)
  const inWindow = new Set(jobs.map((j) => j.id));
  const outside = existing.filter((m) => !inWindow.has(m.jobId)).map((m) => m.job);
  const { keep: results, removed } = await reconcile(repo, userId, scoreAll(profile, [...jobs, ...outside], contextFor(verification)));

  const fresh = results.filter((r) => !known.has(r.job.id) && r.score >= HIGH_FIT);
  if (fresh.length) {
    await notify(userId, {
      type: "match",
      title: `${fresh.length} new high-fit ${fresh.length === 1 ? "match" : "matches"}`,
      body: fresh.slice(0, 2).map((r) => r.job.company.name).join(", ") + (fresh.length > 2 ? ` and ${fresh.length - 2} more` : "") + ` scored ${HIGH_FIT}%+.`,
      href: "/jobs",
    });
  }
  logger.info("matching.candidate.done", { userId, scored: results.length, highFit: fresh.length, removed });
  return { scored: results.length, highFit: fresh.length };
}

/** Score newly ingested jobs against every candidate profile. */
export async function matchJobs(jobIds: string[]) {
  const repo = systemRepo();
  const jobs = (await Promise.all(jobIds.map((id) => repo.getJob(id)))).filter((j): j is JobWithCompany => !!j && j.status === "active");
  if (jobs.length === 0) return { scored: 0 };
  const [profiles, verifications] = await Promise.all([repo.listProfiles(), repo.listVerifications()]);
  const byUser = new Map(verifications.map((v) => [v.userId, v]));
  let scored = 0;
  for (const p of profiles) {
    const v = byUser.get(p.userId);
    if (!matchable(v)) continue;
    scored += (await reconcile(repo, p.userId, scoreAll(p, jobs, contextFor(v)))).saved;
  }
  return { scored };
}
