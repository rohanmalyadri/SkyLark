import type { CandidateProfile } from "./types";

export interface CompletenessItem {
  key: string;
  label: string;
  done: boolean;
  weight: number;
  href: string;
}

export function profileCompleteness(profile: CandidateProfile | null, hasResume: boolean) {
  const p = profile;
  const items: CompletenessItem[] = [
    { key: "resume", label: "Upload a resume", done: hasResume, weight: 20, href: "/profile#documents" },
    { key: "headline", label: "Add a headline and summary", done: !!p?.headline && (p?.summary.length ?? 0) > 40, weight: 10, href: "/profile#basics" },
    { key: "skills", label: "List at least 6 skills", done: (p?.skills.length ?? 0) >= 6, weight: 15, href: "/profile#skills" },
    { key: "experience", label: "Add your work history", done: (p?.experience.length ?? 0) >= 1, weight: 15, href: "/profile#experience" },
    { key: "authorization", label: "Confirm work authorization", done: (p?.workAuthorizations.length ?? 0) >= 1, weight: 15, href: "/profile#eligibility" },
    { key: "roles", label: "Choose preferred roles", done: (p?.preferredRoles.length ?? 0) >= 1, weight: 10, href: "/profile#preferences" },
    { key: "countries", label: "Pick target countries", done: (p?.preferredCountries.length ?? 0) >= 1, weight: 10, href: "/profile#preferences" },
    { key: "salary", label: "Set salary expectations", done: !!p?.salaryExpectation, weight: 5, href: "/profile#preferences" },
  ];
  const score = items.reduce((acc, i) => acc + (i.done ? i.weight : 0), 0);
  return { score, items, missing: items.filter((i) => !i.done) };
}

/** Countries where the candidate can work for any employer without a new sponsorship or approval. */
export function authorizedCountries(profile: CandidateProfile) {
  return new Set(
    profile.workAuthorizations
      .filter((a) => a.status === "citizen" || a.status === "permanent_resident" || a.status === "open_work_permit")
      .map((a) => a.country),
  );
}

/**
 * Countries where the candidate holds a work visa that may not cover a new employer: one tied to an
 * employer or occupation, or one whose type was not recorded. Matching treats these as uncertain.
 */
export function conditionalAuthorizations(profile: CandidateProfile) {
  const out = new Map<string, "employer_specific_visa" | "work_visa">();
  for (const a of profile.workAuthorizations) {
    if (a.status === "employer_specific_visa" || a.status === "work_visa") out.set(a.country, a.status);
  }
  return out;
}
