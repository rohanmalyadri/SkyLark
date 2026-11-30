import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CandidateProfile, Job } from "@/lib/domain/types";

vi.mock("@/lib/pipeline/queue", () => ({ enqueue: vi.fn(async () => ({ created: true })), enqueueAndKick: vi.fn(async () => ({ job: { id: "j" }, created: true })) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: vi.fn(), get: () => undefined, set: vi.fn() }), headers: async () => new Headers() }));

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __autoapplyStore?: unknown }).__autoapplyStore;
});
afterEach(() => vi.unstubAllGlobals());

const now = () => new Date().toISOString();

/** A strong full-stack candidate living in India who wants to move to the Netherlands. */
function profileFor(userId: string, patch: Partial<CandidateProfile> = {}): CandidateProfile {
  return {
    userId,
    headline: "Engineer",
    summary: "",
    location: { city: "Bengaluru", region: "Karnataka", country: "IN" },
    citizenship: ["IN"],
    workAuthorizations: [{ country: "IN", status: "citizen" }],
    requiresSponsorship: true,
    willingToRelocate: true,
    relocationCountries: ["NL"],
    remotePreference: "any",
    preferredRoles: ["Full-Stack Engineer"],
    preferredCountries: ["NL"],
    seniority: "senior",
    yearsExperience: 7,
    skills: [
      { name: "TypeScript", level: 5, years: 6 },
      { name: "React", level: 5, years: 6 },
      { name: "PostgreSQL", level: 4, years: 5 },
    ],
    experience: [],
    education: [],
    salaryExpectation: { min: 85000, currency: "EUR" },
    links: {},
    updatedAt: now(),
    ...patch,
  };
}

async function setup(jobPatch: Partial<Job> = {}, profilePatch: Partial<CandidateProfile> = {}) {
  const { systemRepo } = await import("@/lib/data");
  const repo = systemRepo();
  const user = await repo.createUser({ email: `m${Math.random()}@example.org`, fullName: "Morgan Match", role: "candidate", avatarUrl: null, onboardedAt: now() });
  await repo.upsertProfile(profileFor(user.id, profilePatch));
  const company = await repo.upsertCompany({
    name: "Testco",
    domain: `testco-${Math.random()}.example`,
    industry: "Software",
    size: "200",
    headquarters: { city: "Amsterdam", country: "NL" },
    description: "",
    sponsorshipHistory: "none",
    website: "https://testco.example",
    brandColor: "#000000",
  });
  const [job] = await repo.insertJobs([
    {
      companyId: company.id,
      title: "Senior Full-Stack Engineer",
      department: "Engineering",
      seniority: "senior",
      employmentType: "full_time",
      locations: [{ city: "Amsterdam", country: "NL" }],
      workMode: "hybrid",
      remoteCountries: [],
      salary: { min: 80000, max: 110000, currency: "EUR" },
      description: "",
      responsibilities: [],
      requirements: [],
      requiredSkills: ["TypeScript", "React", "PostgreSQL"],
      niceToHaveSkills: [],
      minYears: 5,
      visaSponsorship: "yes",
      source: "test",
      sourceUrl: "https://testco.example/1",
      externalId: `ext-${Math.random()}`,
      fingerprint: `fp-${Math.random()}`,
      status: "active",
      postedAt: now(),
      lastSeenAt: now(),
      ...jobPatch,
    },
  ]);
  const { matchCandidate } = await import("./service");
  return { repo, user, job: job!, matchCandidate };
}

describe("saving matches (40-point threshold)", () => {
  it("saves an eligible match scoring 40 or more", async () => {
    const { repo, user, job, matchCandidate } = await setup();
    await matchCandidate(user.id);
    const m = await repo.getMatch(user.id, job.id);
    expect(m?.score).toBeGreaterThanOrEqual(40);
    expect(m?.breakdown.eligibility).toBe("needs_sponsorship");
  });

  it("does not save an eligible match scoring below 40", async () => {
    const weak: Partial<Job> = { title: "Mainframe Operator", requiredSkills: ["COBOL", "JCL", "RPG"], minYears: 15, seniority: "lead", workMode: "onsite", salary: { min: 10000, max: 20000, currency: "EUR" }, locations: [{ city: "Rotterdam", country: "NL" }] };
    const { repo, user, job, matchCandidate } = await setup(weak, {
      workAuthorizations: [{ country: "NL", status: "citizen" }],
      remotePreference: "remote",
      preferredCountries: [],
      relocationCountries: [],
      willingToRelocate: false,
      yearsExperience: 1,
      seniority: "entry",
    });
    const { scoreMatch } = await import("./engine");
    const preview = scoreMatch((await repo.getProfile(user.id))!, (await repo.getJob(job.id))!, (await repo.getJob(job.id))!.company);
    expect(preview.breakdown.eligibility).toBe("eligible");
    expect(preview.score).toBeLessThan(40);
    await matchCandidate(user.id);
    expect(await repo.getMatch(user.id, job.id)).toBeNull();
  });

  it("does not save an ineligible match (capped at 35)", async () => {
    const { repo, user, job, matchCandidate } = await setup({ visaSponsorship: "no" });
    await matchCandidate(user.id);
    expect(await repo.getMatch(user.id, job.id)).toBeNull();
    const list = await repo.listMatches(user.id, { limit: 5000 });
    expect(list.some((m) => m.jobId === job.id)).toBe(false);
  });

  it("still explains an ineligible job that is opened directly, scoring it on the fly", async () => {
    const { user, job } = await setup({ visaSponsorship: "no" });
    const { jobDetail } = await import("../jobs");
    const detail = await jobDetail(user, job.id);
    expect(detail.match?.breakdown.eligibility).toBe("ineligible");
    expect(detail.match?.score).toBeLessThanOrEqual(35);
    expect(detail.match?.id).toBeNull();
  });
});

describe("keeping saved matches current", () => {
  it("removes a saved match that falls from 70+ to 35 when the candidate loses work rights and the job stops sponsoring", async () => {
    const { repo, user, job, matchCandidate } = await setup({ visaSponsorship: "no" }, { workAuthorizations: [{ country: "NL", status: "citizen" }] });
    await matchCandidate(user.id);
    expect((await repo.getMatch(user.id, job.id))?.score).toBeGreaterThanOrEqual(70);

    // Work-authorisation information changes: the NL entry was a mistake and is removed.
    await repo.upsertProfile(profileFor(user.id));
    await matchCandidate(user.id);
    expect(await repo.getMatch(user.id, job.id)).toBeNull();
  });

  it("keeps a match the candidate saved but re-scores it, so it shows as ineligible instead of stale", async () => {
    const { repo, user, job, matchCandidate } = await setup({ visaSponsorship: "no" }, { workAuthorizations: [{ country: "NL", status: "citizen" }] });
    await matchCandidate(user.id);
    await repo.setMatchStatus(user.id, job.id, "saved");

    await repo.upsertProfile(profileFor(user.id));
    await matchCandidate(user.id);
    const m = await repo.getMatch(user.id, job.id);
    expect(m?.status).toBe("saved");
    expect(m?.breakdown.eligibility).toBe("ineligible");
    expect(m?.score).toBeLessThanOrEqual(35);
  });

  it("keeps and re-scores the match behind an application, even below the threshold", async () => {
    const { repo, user, job, matchCandidate } = await setup({ visaSponsorship: "no" }, { workAuthorizations: [{ country: "NL", status: "citizen" }] });
    await matchCandidate(user.id);
    const before = await repo.getMatch(user.id, job.id);
    await repo.createApplication({ userId: user.id, jobId: job.id, matchId: before!.id, status: "saved", stage: "matched", tailoredDocumentId: null, notes: "", nextStep: null, appliedAt: null });

    await repo.upsertProfile(profileFor(user.id));
    await matchCandidate(user.id);
    const m = await repo.getMatch(user.id, job.id);
    expect(m).not.toBeNull();
    expect(m?.breakdown.eligibility).toBe("ineligible");
  });

  it("hides matches for a job the employer has closed", async () => {
    const { repo, user, job, matchCandidate } = await setup();
    await matchCandidate(user.id);
    expect((await repo.listMatches(user.id, { limit: 5000 })).some((m) => m.jobId === job.id)).toBe(true);
    await repo.updateJob(job.id, { status: "closed" });
    await matchCandidate(user.id);
    expect((await repo.listMatches(user.id, { limit: 5000 })).some((m) => m.jobId === job.id)).toBe(false);
  });

  it("re-scores a saved match whose job is outside the newest-5,000 window", async () => {
    const { repo, user, job, matchCandidate } = await setup({ visaSponsorship: "no" }, { workAuthorizations: [{ country: "NL", status: "citizen" }] });
    await matchCandidate(user.id);
    await repo.setMatchStatus(user.id, job.id, "saved");
    // The job is still active but no longer among the newest listings the matcher loads.
    vi.spyOn(repo, "listJobs").mockResolvedValue([]);
    await repo.upsertProfile(profileFor(user.id));
    await matchCandidate(user.id);
    const m = await repo.getMatch(user.id, job.id);
    expect(m?.breakdown.eligibility).toBe("ineligible");
    expect(m?.score).toBeLessThanOrEqual(35);
  });

  it("never creates duplicates when matching runs several times", async () => {
    const { repo, user, job, matchCandidate } = await setup();
    await matchCandidate(user.id);
    const first = await repo.listMatches(user.id, { limit: 5000 });
    await matchCandidate(user.id);
    await matchCandidate(user.id);
    const after = await repo.listMatches(user.id, { limit: 5000 });
    expect(after.length).toBe(first.length);
    expect(after.filter((m) => m.jobId === job.id)).toHaveLength(1);
  });
});
