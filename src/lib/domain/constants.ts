import type { ApplicationStatus, AuthStatus, ClientPaymentStatus, ClientStatus, FactorRating, PaymentSource, PipelineStage, ReviewStatus, Role, Seniority, VerificationStatus } from "./types";

export const COUNTRIES: Record<string, string> = {
  US: "United States",
  CA: "Canada",
  GB: "United Kingdom",
  IE: "Ireland",
  DE: "Germany",
  NL: "Netherlands",
  FR: "France",
  ES: "Spain",
  PT: "Portugal",
  SE: "Sweden",
  CH: "Switzerland",
  AE: "United Arab Emirates",
  SG: "Singapore",
  AU: "Australia",
  NZ: "New Zealand",
  JP: "Japan",
  IN: "India",
  BR: "Brazil",
  MX: "Mexico",
  NG: "Nigeria",
  KE: "Kenya",
  PL: "Poland",
  TW: "Taiwan",
  EG: "Egypt",
  ZA: "South Africa",
  PK: "Pakistan",
  PH: "Philippines",
  VN: "Vietnam",
};

const regionNames = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "region" }) : null;

export const countryName = (code: string) => {
  if (!code) return "";
  if (COUNTRIES[code]) return COUNTRIES[code];
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
};

export const SENIORITY_LABEL: Record<Seniority, string> = {
  entry: "Entry",
  mid: "Mid-level",
  senior: "Senior",
  lead: "Lead / Staff",
  executive: "Executive",
};

export const SENIORITY_RANK: Record<Seniority, number> = {
  entry: 0,
  mid: 1,
  senior: 2,
  lead: 3,
  executive: 4,
};

export const AUTH_STATUS_LABEL: Record<AuthStatus, string> = {
  citizen: "Citizen",
  permanent_resident: "Permanent resident",
  open_work_permit: "Open work permit (any employer)",
  employer_specific_visa: "Work visa tied to an employer or occupation",
  work_visa: "Work visa (type not specified)",
  student_visa: "Student visa",
  none: "No authorization",
};

export const STATUS_META: Record<ApplicationStatus, { label: string; tone: Tone; description: string }> = {
  saved: { label: "Saved", tone: "neutral", description: "Shortlisted for later" },
  preparing: { label: "Preparing", tone: "accent", description: "Tailoring materials" },
  human_review: { label: "Human review", tone: "warning", description: "A specialist is checking it" },
  applied: { label: "Applied", tone: "accent", description: "Submitted to the employer" },
  screening: { label: "Screening", tone: "accent", description: "Recruiter screen in progress" },
  interview: { label: "Interview", tone: "success", description: "Interviewing with the team" },
  offer: { label: "Offer", tone: "success", description: "Offer received" },
  rejected: { label: "Closed", tone: "danger", description: "Not moving forward" },
};

export const STAGE_META: Record<PipelineStage, { label: string; short: string }> = {
  discovered: { label: "AI discovered", short: "Discovered" },
  matched: { label: "AI matched", short: "Matched" },
  tailored: { label: "AI tailored", short: "Tailored" },
  reviewed: { label: "Human reviewed", short: "Reviewed" },
  applied: { label: "Applied", short: "Applied" },
};

export const REVIEW_STATUS_META: Record<ReviewStatus, { label: string; tone: Tone }> = {
  queued: { label: "Queued", tone: "neutral" },
  in_review: { label: "In review", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  changes_requested: { label: "Changes requested", tone: "danger" },
};

export const RATING_META: Record<FactorRating, { label: string; tone: Tone }> = {
  strong: { label: "Strong", tone: "success" },
  moderate: { label: "Moderate", tone: "accent" },
  weak: { label: "Weak", tone: "warning" },
  blocked: { label: "Blocked", tone: "danger" },
};

export type Tone = "neutral" | "accent" | "success" | "warning" | "danger";

export const CLIENT_STATUS_META: Record<ClientStatus, { label: string; tone: Tone }> = {
  lead: { label: "New lead", tone: "neutral" },
  in_discussion: { label: "In discussion", tone: "warning" },
  active: { label: "Active", tone: "success" },
  completed: { label: "Completed", tone: "neutral" },
  on_hold: { label: "On hold", tone: "neutral" },
};

export const CLIENT_PAYMENT_META: Record<ClientPaymentStatus, { label: string; tone: Tone }> = {
  paid: { label: "Paid", tone: "success" },
  pending: { label: "Payment pending", tone: "warning" },
  unpaid: { label: "Not yet paid", tone: "neutral" },
  refunded: { label: "Refunded", tone: "danger" },
};

export const PAYMENT_SOURCE_META: Record<PaymentSource, { label: string; hint: string }> = {
  manual: { label: "Recorded manually", hint: "Entered by staff. Not confirmed by a payment gateway." },
  gateway: { label: "Gateway verified", hint: "Confirmed by the payment provider." },
};

export const DEFAULT_REVIEW_CHECKLIST = [
  { key: "eligibility", label: "Work authorization and sponsorship verified" },
  { key: "resume", label: "Tailored resume is accurate and truthful" },
  { key: "cover_letter", label: "Cover letter is specific to the role" },
  { key: "requirements", label: "Hard requirements met or addressed" },
  { key: "submission", label: "Application portal details confirmed" },
];

export const REVIEW_SLA_HOURS = 24;

/** How each staff role is described in the operations console. */
export const STAFF_ROLE_LABEL: Partial<Record<Role, string>> = {
  admin: "Administrator",
  reviewer: "Reviewer",
  operator: "Application specialist",
};

/**
 * Which moves a candidate may make on their own board. Moving into human review goes
 * through submitForReview (it needs an approved document); human_review → applied is
 * performed by a reviewer once the application is actually submitted.
 */
export const CANDIDATE_TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  saved: ["preparing", "rejected"],
  preparing: ["saved", "applied", "rejected"],
  human_review: ["preparing"],
  applied: ["screening", "interview", "offer", "rejected"],
  screening: ["interview", "offer", "rejected", "applied"],
  interview: ["offer", "rejected", "screening"],
  offer: ["rejected", "interview"],
  rejected: ["saved"],
};

export const VERIFICATION_META: Record<VerificationStatus, { label: string; tone: Tone; description: string }> = {
  pending: { label: "Awaiting review", tone: "warning", description: "A specialist is reviewing your profile." },
  approved: { label: "Verified", tone: "success", description: "A specialist reviewed and approved your profile." },
  changes_requested: { label: "Changes requested", tone: "accent", description: "A specialist asked you to update your profile." },
  rejected: { label: "Not verified", tone: "danger", description: "A specialist couldn't verify your profile." },
};

/** "Berlin, Germany", or just "Germany" when a listing names no city. */
export const formatPlace = (p: { city: string; country: string }) => (p.city ? `${p.city}, ${countryName(p.country)}` : countryName(p.country));
