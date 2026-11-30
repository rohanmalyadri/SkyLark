import { describe, expect, it } from "vitest";
import type { CandidateProfile, Company, Job } from "@/lib/domain/types";
import { FACTOR_WEIGHTS, rankMatches, scoreMatch } from "./engine";

const company: Company = {
  id: "c1",
  name: "Acme",
  domain: "acme.example",
  industry: "Fintech",
  size: "200",
  headquarters: { city: "Amsterdam", country: "NL" },
  description: "Payments.",
  sponsorshipHistory: "frequent",
  website: "https://acme.example",
  brandColor: "#fff",
};

const job = (patch: Partial<Job> = {}): Job => ({
  id: "j1",
  companyId: "c1",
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
  niceToHaveSkills: ["Kafka"],
  minYears: 5,
  visaSponsorship: "yes",
  source: "test",
  sourceUrl: "https://acme.example/j1",
  externalId: "j1",
  fingerprint: "fp",
  status: "active",
  postedAt: new Date().toISOString(),
  lastSeenAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  ...patch,
});

const profile = (patch: Partial<CandidateProfile> = {}): CandidateProfile => ({
  userId: "u1",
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
  updatedAt: new Date().toISOString(),
  ...patch,
});

describe("scoreMatch", () => {
  it("weights sum to 1", () => {
    expect(Object.values(FACTOR_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it("scores a strong, sponsorable fit highly with an explanation for every factor", () => {
    const { score, breakdown } = scoreMatch(profile(), job(), company);
    expect(score).toBeGreaterThanOrEqual(80);
    expect(breakdown.eligibility).toBe("needs_sponsorship");
    expect(breakdown.factors.map((f) => f.key)).toEqual(["skills", "experience", "education", "eligibility", "location", "sponsorship", "preferences"]);
    expect(breakdown.factors.every((f) => f.reason.length > 10)).toBe(true);
    expect(breakdown.missingSkills).toEqual([]);
  });

  it("caps the score when the employer will not sponsor and the candidate lacks authorization", () => {
    const { score, breakdown } = scoreMatch(profile(), job({ visaSponsorship: "no" }), company);
    expect(breakdown.eligibility).toBe("ineligible");
    expect(score).toBeLessThanOrEqual(35);
    expect(breakdown.factors.find((f) => f.key === "eligibility")!.rating).toBe("blocked");
  });

  it("treats existing authorization as eligible regardless of sponsorship policy", () => {
    const { breakdown } = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "permanent_resident" }] }), job({ visaSponsorship: "no" }), company);
    expect(breakdown.eligibility).toBe("eligible");
  });

  it("gives partial credit for transferable skills", () => {
    const { breakdown } = scoreMatch(profile(), job({ requiredSkills: ["Vue", "TypeScript"] }), company);
    expect(breakdown.transferableSkills).toEqual(["Vue"]);
    expect(breakdown.missingSkills).toEqual([]);
  });

  it("penalises on-site roles for remote-only candidates", () => {
    const remote = scoreMatch(profile({ remotePreference: "remote" }), job({ workMode: "onsite" }), company);
    const any = scoreMatch(profile(), job({ workMode: "onsite" }), company);
    const loc = (r: typeof remote) => r.breakdown.factors.find((f) => f.key === "location")!.score;
    expect(loc(remote)).toBeLessThan(loc(any));
  });
});

describe("rankMatches", () => {
  it("demotes ineligible roles below eligible ones with similar scores", () => {
    const base = scoreMatch(profile(), job(), company).breakdown;
    const items = [
      { score: 70, breakdown: { ...base, eligibility: "ineligible" as const }, job: { postedAt: "2026-01-02" } },
      { score: 66, breakdown: { ...base, eligibility: "eligible" as const }, job: { postedAt: "2026-01-01" } },
    ];
    expect(rankMatches(items)[0]!.score).toBe(66);
  });
});

describe("education and evidence", () => {
  it("scores degree requirements against completed education", () => {
    const listing = job({ requirements: ["Bachelor's degree in Computer Science or similar"] });
    const without = scoreMatch(profile(), listing, company).breakdown.factors.find((f) => f.key === "education")!;
    const withDegree = scoreMatch(profile({ education: [{ id: "e", school: "NIT Karnataka", degree: "Bachelor's", field: "Computer Science", year: 2017 }] }), listing, company).breakdown.factors.find((f) => f.key === "education")!;
    expect(without.score).toBeLessThan(withDegree.score);
    expect(withDegree.reason).toMatch(/bachelor/i);
  });

  it("is neutral when a listing names no skills", () => {
    const f = scoreMatch(profile(), job({ requiredSkills: [], niceToHaveSkills: [] }), company).breakdown.factors.find((x) => x.key === "skills")!;
    expect(f.score).toBe(60);
    expect(f.reason).toMatch(/doesn't name specific skills/);
  });

  it("never treats GitHub-only skills as claimed skills", () => {
    const listing = job({ requiredSkills: ["Rust"] });
    const plain = scoreMatch(profile(), listing, company);
    const withEvidence = scoreMatch(profile(), listing, company, { verifiedSkills: ["Rust"] });
    expect(withEvidence.score).toBe(plain.score);
    expect(withEvidence.breakdown.missingSkills).toEqual(["Rust"]);
  });

  it("annotates claimed skills that public repositories support", () => {
    const res = scoreMatch(profile(), job(), company, { verifiedSkills: ["TypeScript"] });
    expect(res.breakdown.verifiedSkills).toEqual(["TypeScript"]);
    expect(res.breakdown.factors[0]!.reason).toMatch(/not a verified credential/);
  });
});

describe("work authorisation types and missing sponsorship information", () => {
  const elig = (r: ReturnType<typeof scoreMatch>) => r.breakdown.factors.find((f) => f.key === "eligibility")!;
  const spon = (r: ReturnType<typeof scoreMatch>) => r.breakdown.factors.find((f) => f.key === "sponsorship")!;

  it("treats a listing that does not state sponsorship as needing sponsorship, scored from company history", () => {
    const none = scoreMatch(profile(), job({ visaSponsorship: "unknown" }), { ...company, sponsorshipHistory: "none" });
    expect(none.breakdown.eligibility).toBe("needs_sponsorship");
    expect(elig(none).score).toBe(55);
    expect(spon(none).score).toBe(30);
    const frequent = scoreMatch(profile(), job({ visaSponsorship: "unknown" }), company);
    expect(spon(frequent).score).toBe(68);
  });

  it("treats an open work permit as eligible even when the employer will not sponsor", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "open_work_permit" }] }), job({ visaSponsorship: "no" }), company);
    expect(r.breakdown.eligibility).toBe("eligible");
    expect(elig(r).score).toBe(100);
  });

  it("does not give a visa tied to another employer full eligibility: a sponsoring job needs a new sponsorship", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "employer_specific_visa" }] }), job({ visaSponsorship: "yes" }), company);
    expect(r.breakdown.eligibility).toBe("needs_sponsorship");
    expect(elig(r).score).toBeLessThan(100);
    expect(elig(r).reason).toMatch(/tied to an employer or occupation/);
  });

  it("caps a visa tied to another employer when the new employer will not sponsor", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "employer_specific_visa" }] }), job({ visaSponsorship: "no" }), company);
    expect(r.breakdown.eligibility).toBe("ineligible");
    expect(r.score).toBeLessThanOrEqual(35);
  });

  it("marks a work visa of unknown type as uncertain: never eligible, never capped, and asks for the visa type", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "work_visa" }] }), job({ visaSponsorship: "no" }), company);
    expect(r.breakdown.eligibility).toBe("needs_sponsorship");
    expect(r.score).toBeGreaterThan(35);
    expect(elig(r).rating).not.toBe("strong");
    expect(elig(r).reason).toMatch(/type isn't recorded/);
    expect(spon(r).reason).toMatch(/only works if your visa already lets you change employer/);
  });

  it("shows a part-time role for a student-visa holder as uncertain, not capped", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "student_visa" }] }), job({ visaSponsorship: "no", employmentType: "part_time" }), company);
    expect(r.breakdown.eligibility).toBe("needs_sponsorship");
    expect(r.score).toBeGreaterThan(35);
    expect(elig(r).reason).toMatch(/limited part-time work/);
  });

  it("explains that a full-time role normally needs a different permission than a student visa", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "student_visa" }] }), job({ visaSponsorship: "yes" }), company);
    expect(r.breakdown.eligibility).toBe("needs_sponsorship");
    expect(elig(r).reason).toMatch(/usually limits working hours/);
  });

  it("does not treat a student visa as work authorisation", () => {
    const r = scoreMatch(profile({ workAuthorizations: [{ country: "NL", status: "student_visa" }] }), job({ visaSponsorship: "no" }), company);
    expect(r.breakdown.eligibility).toBe("ineligible");
  });
});
