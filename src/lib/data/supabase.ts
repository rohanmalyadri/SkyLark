import "server-only";
import { inferDepartment } from "@/lib/pipeline/department";
import type { SupabaseClient } from "@supabase/supabase-js";
import { APPLICATION_STATUSES } from "@/lib/domain/types";
import type {
  Application,
  ApplicationEvent,
  ApplicationStatus,
  ApplicationWithJob,
  AuditLog,
  BackgroundJob,
  CandidateProfile,
  Client,
  ClientMessage,
  ClientNote,
  Company,
  HumanReview,
  HumanReviewWithContext,
  IngestionRun,
  Job,
  JobWithCompany,
  Match,
  MatchWithJob,
  Notification,
  Payment,
  Plan,
  ProfileVerification,
  Resume,
  AnswerSection,
  ApplicationAnswers,
  DeliveryRun,
  DeliveryRunWithContext,
  Lead,
  Partner,
  PromoCode,
  Referral,
  SkillRequest,
  Subscription,
  TailoredDocument,
  User,
  UserSettings,
} from "@/lib/domain/types";
import { defaultSettings, emptySelfIdentification } from "@/lib/seed/dataset";
import type { AdminStats, ClientQuery, Repository, DeliveryRunQuery, LeadQuery } from "./repository";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

/** PostgREST's default max-rows: larger reads must be paged. */
const PAGE_ROWS = 1000;

function check(res: { data: any; error: { message: string; code?: string } | null }, ctx: string): any {
  if (res.error) throw new Error(`[db:${ctx}] ${res.error.message}`);
  return res.data;
}

/* ---------- mappers ---------- */

const toUser = (r: Row): User => ({ id: r.id, email: r.email, fullName: r.full_name, role: r.role, avatarUrl: r.avatar_url, onboardedAt: r.onboarded_at, createdAt: r.created_at, signupMethod: r.signup_method ?? null, emailVerifiedAt: r.email_verified_at ?? null });

const toProfile = (r: Row): CandidateProfile => ({
  userId: r.user_id,
  headline: r.headline,
  summary: r.summary,
  location: { city: r.location_city, region: r.location_region ?? "", country: r.location_country ?? "" },
  citizenship: r.citizenship,
  workAuthorizations: r.work_authorizations,
  requiresSponsorship: r.requires_sponsorship,
  willingToRelocate: r.willing_to_relocate,
  relocationCountries: r.relocation_countries,
  remotePreference: r.remote_preference,
  preferredRoles: r.preferred_roles,
  preferredCountries: r.preferred_countries,
  seniority: r.seniority,
  yearsExperience: r.years_experience,
  skills: r.skills,
  experience: r.experience,
  education: r.education,
  salaryExpectation: r.salary_min != null ? { min: r.salary_min, currency: r.salary_currency ?? "USD" } : null,
  links: r.links,
  updatedAt: r.updated_at,
});

const fromProfile = (p: CandidateProfile): Row => ({
  user_id: p.userId,
  headline: p.headline,
  summary: p.summary,
  location_city: p.location.city,
  location_region: p.location.region ?? "",
  location_country: p.location.country || null,
  citizenship: p.citizenship,
  work_authorizations: p.workAuthorizations,
  requires_sponsorship: p.requiresSponsorship,
  willing_to_relocate: p.willingToRelocate,
  relocation_countries: p.relocationCountries,
  remote_preference: p.remotePreference,
  preferred_roles: p.preferredRoles,
  preferred_countries: p.preferredCountries,
  seniority: p.seniority,
  years_experience: p.yearsExperience,
  skills: p.skills,
  experience: p.experience,
  education: p.education,
  salary_min: p.salaryExpectation?.min ?? null,
  salary_currency: p.salaryExpectation?.currency ?? null,
  links: p.links,
});

const toVerification = (r: Row): ProfileVerification => ({
  userId: r.user_id,
  status: r.status,
  note: r.note,
  flags: r.flags ?? [],
  enrichment: r.enrichment ?? {},
  submittedAt: r.submitted_at,
  reviewedBy: r.reviewed_by,
  reviewedAt: r.reviewed_at,
  approvedSnapshot: r.approved_snapshot ?? null,
  updatedAt: r.updated_at,
});

const toSkillRequest = (r: Row): SkillRequest => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  context: r.context,
  status: r.status,
  note: r.note,
  reviewedBy: r.reviewed_by,
  reviewedAt: r.reviewed_at,
  createdAt: r.created_at,
});

/**
 * Columns a browser session is allowed to read. `self_identification` is deliberately absent:
 * Postgres revokes it from `authenticated`, so `select *` here would fail outright.
 */
const ANSWER_COLUMNS = "user_id, eligibility, screening, background, delivery, updated_at";

const toAnswers = (r: Row): ApplicationAnswers => ({
  userId: r.user_id,
  eligibility: r.eligibility ?? {},
  screening: r.screening ?? {},
  background: r.background ?? {},
  // Read separately, through the privileged repository, by getSelfIdentification.
  // The column defaults to an empty object, so fill in any field a row is missing.
  selfIdentification: { ...emptySelfIdentification(), ...(r.self_identification ?? {}) },
  delivery: r.delivery ?? {},
  updatedAt: r.updated_at,
});

const toDeliveryRun = (r: Row): DeliveryRun => ({
  id: r.id,
  userId: r.user_id,
  day: typeof r.day === "string" ? r.day.slice(0, 10) : r.day,
  target: r.target,
  submitted: r.submitted,
  status: r.status,
  operatorId: r.operator_id,
  note: r.note,
  startedAt: r.started_at,
  completedAt: r.completed_at,
  createdAt: r.created_at,
});

const toPartner = (r: Row): Partner => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  email: r.email,
  promoCode: r.promo_code,
  linkToken: r.link_token,
  status: r.status,
  payout: r.payout,
  note: r.note,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

const toReferral = (r: Row): Referral => ({
  id: r.id,
  partnerId: r.partner_id,
  userId: r.user_id,
  promoCode: r.promo_code,
  status: r.status,
  planId: r.plan_id,
  amount: Number(r.amount),
  currency: r.currency,
  convertedAt: r.converted_at,
  createdAt: r.created_at,
});

const toPromoCode = (r: Row): PromoCode => ({
  code: r.code,
  kind: r.kind,
  value: Number(r.value),
  currency: r.currency,
  description: r.description,
  partnerId: r.partner_id,
  appliesToPlans: r.applies_to_plans ?? [],
  firstPeriodOnly: r.first_period_only,
  maxRedemptions: r.max_redemptions,
  redemptions: r.redemptions,
  startsAt: r.starts_at,
  expiresAt: r.expires_at,
  active: r.active,
  createdAt: r.created_at,
});

const toClient = (r: Row): Client => ({
  id: r.id,
  name: r.name,
  email: r.email,
  phone: r.phone,
  company: r.company,
  city: r.city,
  status: r.status,
  amount: r.amount == null ? null : Number(r.amount),
  currency: "INR",
  paymentStatus: r.payment_status,
  paymentSource: r.payment_source,
  paidAt: r.paid_at,
  paymentMethod: r.payment_method,
  paymentReference: r.payment_reference,
  userId: r.user_id ?? null,
  lastInteractionAt: r.last_interaction_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toClientMessage = (r: Row): ClientMessage => ({
  id: r.id,
  clientId: r.client_id,
  direction: r.direction,
  authorName: r.author_name,
  authorId: r.author_id,
  body: r.body,
  sample: r.sample,
  readAt: r.read_at,
  createdAt: r.created_at,
});

const toClientNote = (r: Row): ClientNote => ({ id: r.id, clientId: r.client_id, authorId: r.author_id, authorName: r.author_name, body: r.body, createdAt: r.created_at });

const CLIENT_COLUMNS: Record<string, string> = {
  name: "name",
  email: "email",
  phone: "phone",
  company: "company",
  city: "city",
  status: "status",
  amount: "amount",
  paymentStatus: "payment_status",
  paymentSource: "payment_source",
  paidAt: "paid_at",
  paymentMethod: "payment_method",
  paymentReference: "payment_reference",
  userId: "user_id",
  lastInteractionAt: "last_interaction_at",
};

const fromClientPatch = (patch: Record<string, unknown>): Row =>
  Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && CLIENT_COLUMNS[k]).map(([k, v]) => [CLIENT_COLUMNS[k], v]));

const toLead = (r: Row): Lead => ({
  id: r.id,
  name: r.name,
  email: r.email,
  phone: r.phone,
  city: r.city,
  country: r.country,
  message: r.message,
  source: r.source,
  promoCode: r.promo_code,
  status: r.status,
  ownerId: r.owner_id,
  note: r.note,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toResume = (r: Row): Resume => ({ id: r.id, userId: r.user_id, name: r.name, fileName: r.file_name, storagePath: r.storage_path, mimeType: r.mime_type, sizeBytes: r.size_bytes, isPrimary: r.is_primary, parsedText: r.parsed_text, createdAt: r.created_at });

const toCompany = (r: Row): Company => ({
  id: r.id,
  name: r.name,
  domain: r.domain,
  industry: r.industry,
  size: r.size,
  headquarters: { city: r.hq_city, country: r.hq_country ?? "" },
  description: r.description,
  sponsorshipHistory: r.sponsorship_history,
  website: r.website,
  brandColor: r.brand_color,
});

const fromCompany = (c: Partial<Company>): Row => ({
  ...(c.id ? { id: c.id } : {}),
  name: c.name,
  domain: c.domain,
  industry: c.industry,
  size: c.size,
  hq_city: c.headquarters?.city,
  hq_country: c.headquarters?.country || null,
  description: c.description,
  sponsorship_history: c.sponsorshipHistory,
  website: c.website,
  brand_color: c.brandColor,
});

const toJob = (r: Row): Job => ({
  id: r.id,
  companyId: r.company_id,
  title: r.title,
  department: r.department || inferDepartment(r.title, r.required_skills ?? []),
  seniority: r.seniority,
  employmentType: r.employment_type,
  locations: r.locations,
  workMode: r.work_mode,
  remoteCountries: r.remote_countries,
  salary: r.salary_min != null && r.salary_max != null ? { min: r.salary_min, max: r.salary_max, currency: r.salary_currency } : null,
  description: r.description,
  responsibilities: r.responsibilities,
  requirements: r.requirements,
  requiredSkills: r.required_skills,
  niceToHaveSkills: r.nice_to_have_skills,
  minYears: r.min_years,
  visaSponsorship: r.visa_sponsorship,
  source: r.source,
  sourceUrl: r.source_url,
  externalId: r.external_id,
  fingerprint: r.fingerprint,
  status: r.status,
  postedAt: r.posted_at,
  lastSeenAt: r.last_seen_at ?? r.created_at,
  createdAt: r.created_at,
});

const fromJob = (j: Partial<Job>): Row => ({
  ...(j.id ? { id: j.id } : {}),
  company_id: j.companyId,
  title: j.title,
  department: j.department,
  seniority: j.seniority,
  employment_type: j.employmentType,
  locations: j.locations,
  work_mode: j.workMode,
  remote_countries: j.remoteCountries,
  salary_min: j.salary?.min ?? null,
  salary_max: j.salary?.max ?? null,
  salary_currency: j.salary?.currency ?? null,
  description: j.description,
  responsibilities: j.responsibilities,
  requirements: j.requirements,
  required_skills: j.requiredSkills,
  nice_to_have_skills: j.niceToHaveSkills,
  min_years: j.minYears,
  visa_sponsorship: j.visaSponsorship,
  source: j.source,
  source_url: j.sourceUrl,
  external_id: j.externalId,
  fingerprint: j.fingerprint,
  status: j.status,
  posted_at: j.postedAt,
  ...(j.lastSeenAt ? { last_seen_at: j.lastSeenAt } : {}),
  ...(j.createdAt ? { created_at: j.createdAt } : {}),
});

const toJobWithCompany = (r: Row): JobWithCompany => ({ ...toJob(r), company: toCompany(r.company) });

const toMatch = (r: Row): Match => ({ id: r.id, userId: r.user_id, jobId: r.job_id, score: r.score, breakdown: r.breakdown, status: r.status, createdAt: r.created_at, updatedAt: r.updated_at });

const toApplication = (r: Row): Application => ({
  id: r.id,
  userId: r.user_id,
  jobId: r.job_id,
  matchId: r.match_id,
  status: r.status,
  stage: r.stage,
  tailoredDocumentId: r.tailored_document_id,
  notes: r.notes,
  nextStep: r.next_step_label && r.next_step_at ? { label: r.next_step_label, at: r.next_step_at } : null,
  appliedAt: r.applied_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const fromApplicationPatch = (p: Partial<Application>): Row => {
  const out: Row = {};
  if (p.status !== undefined) out.status = p.status;
  if (p.stage !== undefined) out.stage = p.stage;
  if (p.notes !== undefined) out.notes = p.notes;
  if (p.tailoredDocumentId !== undefined) out.tailored_document_id = p.tailoredDocumentId;
  if (p.matchId !== undefined) out.match_id = p.matchId;
  if (p.appliedAt !== undefined) out.applied_at = p.appliedAt;
  if (p.nextStep !== undefined) {
    out.next_step_label = p.nextStep?.label ?? null;
    out.next_step_at = p.nextStep?.at ?? null;
  }
  return out;
};

const toAppWithJob = (r: Row): ApplicationWithJob => ({ ...toApplication(r), job: toJobWithCompany(r.job), score: r.match?.score ?? null });

const toEvent = (r: Row): ApplicationEvent => ({ id: r.id, applicationId: r.application_id, type: r.type, actor: r.actor, message: r.message, meta: r.meta, createdAt: r.created_at });

const toTailored = (r: Row): TailoredDocument => ({
  id: r.id,
  userId: r.user_id,
  jobId: r.job_id,
  applicationId: r.application_id,
  resumeId: r.resume_id,
  version: r.version,
  summary: r.summary,
  bullets: r.bullets,
  coverLetter: r.cover_letter,
  skillAlignment: r.skill_alignment,
  recommendations: r.recommendations,
  provider: r.provider,
  model: r.model,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const toReview = (r: Row): HumanReview => ({
  id: r.id,
  applicationId: r.application_id,
  reviewerId: r.reviewer_id,
  status: r.status,
  priority: r.priority,
  checklist: r.checklist,
  notes: r.notes,
  slaDueAt: r.sla_due_at,
  createdAt: r.created_at,
  completedAt: r.completed_at,
});

const toPlan = (r: Row): Plan => ({
  id: r.id,
  name: r.name,
  tagline: r.tagline,
  priceMonthly: Number(r.price_monthly),
  priceYearly: Number(r.price_yearly),
  currency: r.currency,
  features: r.features,
  limits: r.limits,
  highlighted: r.highlighted,
  sortOrder: r.sort_order,
  active: r.active,
});

const toSubscription = (r: Row): Subscription => ({ id: r.id, userId: r.user_id, planId: r.plan_id, status: r.status, interval: r.interval, currentPeriodEnd: r.current_period_end, cancelAtPeriodEnd: r.cancel_at_period_end, providerRef: r.provider_ref ?? null, createdAt: r.created_at });
const toPayment = (r: Row): Payment => ({ id: r.id, userId: r.user_id, subscriptionId: r.subscription_id, amount: Number(r.amount), currency: r.currency, status: r.status, provider: r.provider, providerRef: r.provider_ref, description: r.description, createdAt: r.created_at });
const toNotification = (r: Row): Notification => ({ id: r.id, userId: r.user_id, type: r.type, title: r.title, body: r.body, href: r.href, readAt: r.read_at, createdAt: r.created_at });
const toSettings = (r: Row): UserSettings => ({ userId: r.user_id, emailDigest: r.email_digest, notifyNewMatches: r.notify_new_matches, notifyReviewComplete: r.notify_review_complete, notifyApplicationUpdates: r.notify_application_updates, minMatchScore: r.min_match_score, timezone: r.timezone });
const toAudit = (r: Row): AuditLog => ({ id: r.id, actorId: r.actor_id, actorRole: r.actor_role, action: r.action, entityType: r.entity_type, entityId: r.entity_id, meta: r.meta, ip: r.ip, createdAt: r.created_at });
const toBgJob = (r: Row): BackgroundJob => ({ id: r.id, type: r.type, payload: r.payload, status: r.status, attempts: r.attempts, maxAttempts: r.max_attempts, lastError: r.last_error, idempotencyKey: r.idempotency_key, runAfter: r.run_after, startedAt: r.started_at, finishedAt: r.finished_at, createdAt: r.created_at });
const toRun = (r: Row): IngestionRun => ({ id: r.id, source: r.source, status: r.status, fetched: r.fetched, normalized: r.normalized, duplicates: r.duplicates, inserted: r.inserted, error: r.error, startedAt: r.started_at, finishedAt: r.finished_at });

const JOB_SELECT = "*, company:companies(*)";
const APP_SELECT = "*, job:jobs(*, company:companies(*)), match:matches(score)";

export class SupabaseRepository implements Repository {
  constructor(private db: SupabaseClient) {}

  /* users */
  async getUser(id: string) {
    const r = check(await this.db.from("users").select("*").eq("id", id).maybeSingle(), "getUser");
    return r ? toUser(r) : null;
  }
  async getUserByEmail(email: string) {
    const r = check(await this.db.from("users").select("*").ilike("email", email).maybeSingle(), "getUserByEmail");
    return r ? toUser(r) : null;
  }
  async listUsers(opts: { role?: string; search?: string; limit?: number } = {}) {
    let q = this.db.from("users").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 200);
    if (opts.role) q = q.eq("role", opts.role);
    if (opts.search) {
      // Characters with meaning in PostgREST filter syntax are stripped so a search term can never alter the filter.
      const term = opts.search.replace(/[%,()*\\"]/g, "").slice(0, 80);
      q = q.or(`full_name.ilike.%${term}%,email.ilike.%${term}%`);
    }
    return check(await q, "listUsers").map(toUser);
  }
  async createUser(user: Parameters<Repository["createUser"]>[0]) {
    const r = check(
      await this.db.from("users").insert({ id: user.id, email: user.email, full_name: user.fullName, role: user.role, avatar_url: user.avatarUrl, onboarded_at: user.onboardedAt, ...(user.signupMethod ? { signup_method: user.signupMethod } : {}) }).select().single(),
      "createUser",
    );
    return toUser(r);
  }
  async updateUser(id: string, patch: Parameters<Repository["updateUser"]>[1]) {
    const row: Row = {};
    if (patch.fullName !== undefined) row.full_name = patch.fullName;
    if (patch.avatarUrl !== undefined) row.avatar_url = patch.avatarUrl;
    if (patch.onboardedAt !== undefined) row.onboarded_at = patch.onboardedAt;
    if (patch.role !== undefined) row.role = patch.role;
    // Only the service-role client may write this column (see the email verification migration).
    if (patch.emailVerifiedAt !== undefined) row.email_verified_at = patch.emailVerifiedAt;
    return toUser(check(await this.db.from("users").update(row).eq("id", id).select().single(), "updateUser"));
  }

  async deleteUserData(id: string) {
    // Requires the service-role client. Deleting the auth user cascades to every owned row.
    check(await this.db.from("audit_logs").update({ ip: null }).eq("actor_id", id), "anonymiseAudit");
    const { error } = await this.db.auth.admin.deleteUser(id);
    if (error) throw new Error(`[db:deleteUser] ${error.message}`);
  }

  /* profiles */
  async getProfile(userId: string) {
    const r = check(await this.db.from("candidate_profiles").select("*").eq("user_id", userId).maybeSingle(), "getProfile");
    return r ? toProfile(r) : null;
  }
  async upsertProfile(profile: CandidateProfile) {
    return toProfile(check(await this.db.from("candidate_profiles").upsert(fromProfile(profile)).select().single(), "upsertProfile"));
  }

  async listProfiles(limit = 1000) {
    return check(await this.db.from("candidate_profiles").select("*").limit(limit), "listProfiles").map(toProfile);
  }

  /* profile verification */
  async getVerification(userId: string) {
    const r = check(await this.db.from("profile_verifications").select("*").eq("user_id", userId).maybeSingle(), "getVerification");
    return r ? toVerification(r) : null;
  }
  async upsertVerification(v: Parameters<Repository["upsertVerification"]>[0]) {
    const row = { user_id: v.userId, status: v.status, note: v.note, flags: v.flags, enrichment: v.enrichment, submitted_at: v.submittedAt, reviewed_by: v.reviewedBy, reviewed_at: v.reviewedAt, approved_snapshot: v.approvedSnapshot };
    return toVerification(check(await this.db.from("profile_verifications").upsert(row).select().single(), "upsertVerification"));
  }
  /* skill review requests */
  async createSkillRequest(r: Parameters<Repository["createSkillRequest"]>[0]) {
    const row = { ...(r.id ? { id: r.id } : {}), user_id: r.userId, name: r.name, context: r.context, status: r.status, note: r.note, reviewed_by: r.reviewedBy, reviewed_at: r.reviewedAt };
    return toSkillRequest(check(await this.db.from("skill_requests").insert(row).select().single(), "createSkillRequest"));
  }
  async getSkillRequest(id: string) {
    const r = check(await this.db.from("skill_requests").select("*").eq("id", id).maybeSingle(), "getSkillRequest");
    return r ? toSkillRequest(r) : null;
  }
  async listSkillRequests(opts: Parameters<Repository["listSkillRequests"]>[0] = {}) {
    let q = this.db.from("skill_requests").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 500);
    if (opts.status) q = q.in("status", opts.status);
    if (opts.userId) q = q.eq("user_id", opts.userId);
    return check(await q, "listSkillRequests").map(toSkillRequest);
  }
  async updateSkillRequest(id: string, patch: Parameters<Repository["updateSkillRequest"]>[1]) {
    const row: Row = {};
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.note !== undefined) row.note = patch.note;
    if (patch.reviewedBy !== undefined) row.reviewed_by = patch.reviewedBy;
    if (patch.reviewedAt !== undefined) row.reviewed_at = patch.reviewedAt;
    return toSkillRequest(check(await this.db.from("skill_requests").update(row).eq("id", id).select().single(), "updateSkillRequest"));
  }
  async listVerifications(opts: Parameters<Repository["listVerifications"]>[0] = {}) {
    let q = this.db.from("profile_verifications").select("*").order("submitted_at", { ascending: false }).limit(opts.limit ?? 1000);
    if (opts.status) q = q.in("status", opts.status);
    return check(await q, "listVerifications").map(toVerification);
  }

  /* resumes */
  async listResumes(userId: string) {
    return check(
      await this.db.from("resumes").select("*").eq("user_id", userId).order("is_primary", { ascending: false }).order("created_at", { ascending: false }),
      "listResumes",
    ).map(toResume);
  }
  async getResume(userId: string, id: string) {
    const r = check(await this.db.from("resumes").select("*").eq("user_id", userId).eq("id", id).maybeSingle(), "getResume");
    return r ? toResume(r) : null;
  }
  async createResume(resume: Parameters<Repository["createResume"]>[0]) {
    if (resume.isPrimary) check(await this.db.from("resumes").update({ is_primary: false }).eq("user_id", resume.userId), "clearPrimary");
    const r = check(
      await this.db
        .from("resumes")
        .insert({ id: resume.id, user_id: resume.userId, name: resume.name, file_name: resume.fileName, storage_path: resume.storagePath, mime_type: resume.mimeType, size_bytes: resume.sizeBytes, is_primary: resume.isPrimary, parsed_text: resume.parsedText })
        .select()
        .single(),
      "createResume",
    );
    return toResume(r);
  }
  async deleteResume(userId: string, id: string) {
    check(await this.db.from("resumes").delete().eq("user_id", userId).eq("id", id), "deleteResume");
  }
  async setPrimaryResume(userId: string, id: string) {
    check(await this.db.from("resumes").update({ is_primary: false }).eq("user_id", userId), "clearPrimary");
    check(await this.db.from("resumes").update({ is_primary: true }).eq("user_id", userId).eq("id", id), "setPrimary");
  }

  /* companies & jobs */
  async listCompanies() {
    return check(await this.db.from("companies").select("*").order("name"), "listCompanies").map(toCompany);
  }
  async upsertCompany(company: Parameters<Repository["upsertCompany"]>[0]) {
    return toCompany(check(await this.db.from("companies").upsert(fromCompany(company), { onConflict: "domain" }).select().single(), "upsertCompany"));
  }
  async listJobs(opts: { status?: "active" | "closed"; limit?: number; search?: string } = {}) {
    // PostgREST returns at most 1000 rows per request, so read larger limits a page at a time.
    const limit = opts.limit ?? 500;
    const rows: Row[] = [];
    while (rows.length < limit) {
      const size = Math.min(PAGE_ROWS, limit - rows.length);
      let q = this.db.from("jobs").select(JOB_SELECT).order("posted_at", { ascending: false }).order("id").range(rows.length, rows.length + size - 1);
      if (opts.status) q = q.eq("status", opts.status);
      if (opts.search) q = q.textSearch("search", opts.search, { type: "websearch" });
      const page: Row[] = check(await q, "listJobs");
      rows.push(...page);
      if (page.length < size) break;
    }
    return rows.map(toJobWithCompany);
  }
  async listJobLocations() {
    // Fetch every page at once: one page after another (12+ round trips to the database) made the
    // home page's prerender pass Next's "use cache" time limit and fail the build.
    const total = await this.countJobs({ status: "active" });
    const fetchPage = async (from: number) =>
      check(await this.db.from("jobs").select("id, company_id, locations").eq("status", "active").order("id").range(from, from + PAGE_ROWS - 1), "listJobLocations") as Row[];
    const pages = await Promise.all(Array.from({ length: Math.ceil(total / PAGE_ROWS) + 1 }, (_, i) => fetchPage(i * PAGE_ROWS)));
    // Listings added between the count and the pages land past the last one: keep reading.
    while (pages.at(-1)!.length === PAGE_ROWS) pages.push(await fetchPage(pages.length * PAGE_ROWS));
    return pages.flat().map((r) => ({ companyId: r.company_id as string, locations: (r.locations ?? []) as Job["locations"] }));
  }
  async getJob(id: string) {
    const r = check(await this.db.from("jobs").select(JOB_SELECT).eq("id", id).maybeSingle(), "getJob");
    return r ? toJobWithCompany(r) : null;
  }
  async countJobs(opts: { status?: "active" | "closed"; source?: string }) {
    // A plain select is capped by PostgREST's max-rows (1000), so ask for the count instead.
    let q = this.db.from("jobs").select("id", { count: "exact", head: true });
    if (opts.status) q = q.eq("status", opts.status);
    if (opts.source) q = q.eq("source", opts.source);
    const { count, error } = await q;
    if (error) throw new Error(`[db:countJobs] ${error.message}`);
    return count ?? 0;
  }
  async findJobsByFingerprint(fingerprints: string[]) {
    // Chunked: a feed holds hundreds of listings and `.in()` goes in the URL, which PostgREST caps.
    const found: string[] = [];
    for (let i = 0; i < fingerprints.length; i += 100) {
      const rows = check(await this.db.from("jobs").select("fingerprint").in("fingerprint", fingerprints.slice(i, i + 100)), "findFingerprints");
      found.push(...rows.map((r: Row) => r.fingerprint as string));
    }
    return found;
  }
  async findJobsByExternalId(source: string, externalIds: string[]) {
    const found: { externalId: string; fingerprint: string }[] = [];
    for (let i = 0; i < externalIds.length; i += 100) {
      const rows = check(await this.db.from("jobs").select("external_id, fingerprint").eq("source", source).in("external_id", externalIds.slice(i, i + 100)), "findExternalIds");
      found.push(...rows.map((r: Row) => ({ externalId: r.external_id as string, fingerprint: r.fingerprint as string })));
    }
    return found;
  }
  async insertJobs(jobs: Parameters<Repository["insertJobs"]>[0]) {
    // Batched: a first import of a large board is thousands of listings with full descriptions.
    const out: Job[] = [];
    for (let i = 0; i < jobs.length; i += 250) {
      const rows = check(
        await this.db.from("jobs").upsert(jobs.slice(i, i + 250).map((j) => fromJob(j as Partial<Job>)), { onConflict: "fingerprint", ignoreDuplicates: true }).select(),
        "insertJobs",
      );
      out.push(...rows.map(toJob));
    }
    return out;
  }
  async updateJob(id: string, patch: { status?: "active" | "closed" }) {
    check(await this.db.from("jobs").update(patch).eq("id", id), "updateJob");
  }
  async touchJobs(fingerprints: string[], seenAt: string) {
    let n = 0;
    for (let i = 0; i < fingerprints.length; i += 100) {
      const rows = check(await this.db.from("jobs").update({ last_seen_at: seenAt, status: "active" }).in("fingerprint", fingerprints.slice(i, i + 100)).select("id"), "touchJobs");
      n += rows.length;
    }
    return n;
  }
  async closeStaleJobs(opts: Parameters<Repository["closeStaleJobs"]>[0]) {
    if (!opts.seenBefore && !opts.postedBefore) return 0;
    let q = this.db.from("jobs").update({ status: "closed" }).eq("status", "active");
    if (opts.source) q = q.eq("source", opts.source);
    if (opts.seenBefore && opts.postedBefore) q = q.or(`last_seen_at.lt."${opts.seenBefore}",posted_at.lt."${opts.postedBefore}"`);
    else if (opts.seenBefore) q = q.lt("last_seen_at", opts.seenBefore);
    else q = q.lt("posted_at", opts.postedBefore!);
    return check(await q.select("id"), "closeStaleJobs").length;
  }

  /* matches */
  async listMatches(userId: string, query: Parameters<Repository["listMatches"]>[1] = {}) {
    let q = this.db
      .from("matches")
      .select("*, job:jobs!inner(*, company:companies(*))")
      .eq("user_id", userId)
      .eq("job.status", "active")
      .order("score", { ascending: false })
      .limit(query.limit ?? 500);
    if (query.minScore) q = q.gte("score", query.minScore);
    if (query.status) q = q.in("status", query.status);
    return check(await q, "listMatches").map((r: Row): MatchWithJob => ({ ...toMatch(r), job: toJobWithCompany(r.job) }));
  }
  async getMatch(userId: string, jobId: string) {
    const r = check(await this.db.from("matches").select("*").eq("user_id", userId).eq("job_id", jobId).maybeSingle(), "getMatch");
    return r ? toMatch(r) : null;
  }
  async upsertMatches(matches: Parameters<Repository["upsertMatches"]>[0]) {
    if (!matches.length) return 0;
    const rows = matches.map((m) => ({
      ...(m.id ? { id: m.id } : {}),
      user_id: m.userId,
      job_id: m.jobId,
      score: m.score,
      breakdown: m.breakdown,
      model_version: m.breakdown.modelVersion,
      ...(m.createdAt ? { created_at: m.createdAt } : {}),
    }));
    for (let i = 0; i < rows.length; i += 500) {
      check(await this.db.from("matches").upsert(rows.slice(i, i + 500), { onConflict: "user_id,job_id" }), "upsertMatches");
    }
    return rows.length;
  }
  async deleteNewMatches(userId: string, jobIds: string[]) {
    let n = 0;
    // Chunked so the job-id list stays well inside URL limits.
    for (let i = 0; i < jobIds.length; i += 200) {
      const rows = check(
        await this.db.from("matches").delete().eq("user_id", userId).eq("status", "new").in("job_id", jobIds.slice(i, i + 200)).select("id"),
        "deleteNewMatches",
      );
      n += rows.length;
    }
    return n;
  }
  async setMatchStatus(userId: string, jobId: string, status: Match["status"]) {
    check(await this.db.from("matches").update({ status }).eq("user_id", userId).eq("job_id", jobId), "setMatchStatus");
  }

  /* applications */
  async listApplications(userId: string) {
    return check(await this.db.from("applications").select(APP_SELECT).eq("user_id", userId).order("updated_at", { ascending: false }), "listApplications").map(toAppWithJob);
  }
  async listAllApplications(opts: { status?: ApplicationStatus; limit?: number } = {}) {
    let q = this.db.from("applications").select(`${APP_SELECT}, user:users(full_name)`).order("updated_at", { ascending: false }).limit(opts.limit ?? 200);
    if (opts.status) q = q.eq("status", opts.status);
    return check(await q, "listAllApplications").map((r: Row) => ({ ...toAppWithJob(r), candidateName: r.user?.full_name ?? "Unknown" }));
  }
  async getApplication(id: string) {
    const r = check(await this.db.from("applications").select(APP_SELECT).eq("id", id).maybeSingle(), "getApplication");
    return r ? toAppWithJob(r) : null;
  }
  async getApplicationForJob(userId: string, jobId: string) {
    const r = check(await this.db.from("applications").select("*").eq("user_id", userId).eq("job_id", jobId).maybeSingle(), "getApplicationForJob");
    return r ? toApplication(r) : null;
  }
  async createApplication(app: Parameters<Repository["createApplication"]>[0]) {
    const r = check(
      await this.db
        .from("applications")
        .insert({ id: app.id, user_id: app.userId, job_id: app.jobId, ...fromApplicationPatch(app as Partial<Application>), ...(app.createdAt ? { created_at: app.createdAt } : {}) })
        .select()
        .single(),
      "createApplication",
    );
    return toApplication(r);
  }
  async updateApplication(id: string, patch: Parameters<Repository["updateApplication"]>[1]) {
    return toApplication(check(await this.db.from("applications").update(fromApplicationPatch(patch)).eq("id", id).select().single(), "updateApplication"));
  }
  async listEvents(applicationId: string) {
    return check(await this.db.from("application_events").select("*").eq("application_id", applicationId).order("created_at", { ascending: false }), "listEvents").map(toEvent);
  }
  async addEvent(event: Parameters<Repository["addEvent"]>[0]) {
    const r = check(
      await this.db
        .from("application_events")
        .insert({ id: event.id, application_id: event.applicationId, type: event.type, actor: event.actor, message: event.message, meta: event.meta, ...(event.createdAt ? { created_at: event.createdAt } : {}) })
        .select()
        .single(),
      "addEvent",
    );
    return toEvent(r);
  }
  async listRecentActivity(userId: string, limit: number) {
    const rows = check(
      await this.db
        .from("application_events")
        .select("*, application:applications!inner(user_id, job:jobs(title, company:companies(name)))")
        .eq("application.user_id", userId)
        .order("created_at", { ascending: false })
        .limit(limit),
      "listRecentActivity",
    );
    return rows.map((r: Row) => ({ ...toEvent(r), jobTitle: r.application.job.title, companyName: r.application.job.company.name }));
  }

  /* tailoring */
  async getTailoredDocument(id: string) {
    const r = check(await this.db.from("tailored_documents").select("*").eq("id", id).maybeSingle(), "getTailored");
    return r ? toTailored(r) : null;
  }
  async getLatestTailored(userId: string, jobId: string) {
    const r = check(
      await this.db.from("tailored_documents").select("*").eq("user_id", userId).eq("job_id", jobId).order("version", { ascending: false }).limit(1).maybeSingle(),
      "getLatestTailored",
    );
    return r ? toTailored(r) : null;
  }
  async createTailoredDocument(doc: Parameters<Repository["createTailoredDocument"]>[0]) {
    const r = check(
      await this.db
        .from("tailored_documents")
        .insert({
          id: doc.id,
          user_id: doc.userId,
          job_id: doc.jobId,
          application_id: doc.applicationId,
          resume_id: doc.resumeId,
          version: doc.version,
          summary: doc.summary,
          bullets: doc.bullets,
          cover_letter: doc.coverLetter,
          skill_alignment: doc.skillAlignment,
          recommendations: doc.recommendations,
          provider: doc.provider,
          model: doc.model,
          status: doc.status,
        })
        .select()
        .single(),
      "createTailored",
    );
    return toTailored(r);
  }
  async countTailoredSince(userId: string, since: string) {
    const { count, error } = await this.db.from("tailored_documents").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("created_at", since);
    if (error) throw new Error(`[db:countTailored] ${error.message}`);
    return count ?? 0;
  }
  async countReviewsSince(userId: string, since: string) {
    const { count, error } = await this.db
      .from("human_reviews")
      .select("id, application:applications!inner(user_id)", { count: "exact", head: true })
      .eq("application.user_id", userId)
      .gte("created_at", since);
    if (error) throw new Error(`[db:countReviews] ${error.message}`);
    return count ?? 0;
  }
  async updateTailoredDocument(id: string, patch: Parameters<Repository["updateTailoredDocument"]>[1]) {
    const row: Row = {};
    if (patch.bullets) row.bullets = patch.bullets;
    if (patch.coverLetter !== undefined) row.cover_letter = patch.coverLetter;
    if (patch.summary !== undefined) row.summary = patch.summary;
    if (patch.status) row.status = patch.status;
    return toTailored(check(await this.db.from("tailored_documents").update(row).eq("id", id).select().single(), "updateTailored"));
  }

  /* reviews */
  private toReviewContext = (r: Row): HumanReviewWithContext => ({
    ...toReview(r),
    application: toAppWithJob(r.application),
    candidate: { id: r.application.user.id, fullName: r.application.user.full_name, email: r.application.user.email },
    reviewerName: r.reviewer?.full_name ?? null,
  });
  private REVIEW_SELECT = `*, reviewer:users!human_reviews_reviewer_id_fkey(full_name), application:applications!inner(${APP_SELECT}, user:users!applications_user_id_fkey(id, full_name, email))`;

  async listReviews(opts: { status?: HumanReview["status"][]; limit?: number } = {}) {
    let q = this.db.from("human_reviews").select(this.REVIEW_SELECT).order("priority", { ascending: true }).order("sla_due_at", { ascending: true }).limit(opts.limit ?? 200);
    if (opts.status) q = q.in("status", opts.status);
    return check(await q, "listReviews").map(this.toReviewContext);
  }
  async getReview(id: string) {
    const r = check(await this.db.from("human_reviews").select(this.REVIEW_SELECT).eq("id", id).maybeSingle(), "getReview");
    return r ? this.toReviewContext(r) : null;
  }
  async getReviewForApplication(applicationId: string) {
    const r = check(
      await this.db.from("human_reviews").select("*").eq("application_id", applicationId).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      "getReviewForApplication",
    );
    return r ? toReview(r) : null;
  }
  async createReview(review: Parameters<Repository["createReview"]>[0]) {
    const r = check(
      await this.db
        .from("human_reviews")
        .insert({ id: review.id, application_id: review.applicationId, reviewer_id: review.reviewerId, status: review.status, priority: review.priority, checklist: review.checklist, notes: review.notes, sla_due_at: review.slaDueAt, completed_at: review.completedAt })
        .select()
        .single(),
      "createReview",
    );
    return toReview(r);
  }
  async updateReview(id: string, patch: Parameters<Repository["updateReview"]>[1]) {
    const row: Row = {};
    if (patch.reviewerId !== undefined) row.reviewer_id = patch.reviewerId;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.checklist !== undefined) row.checklist = patch.checklist;
    if (patch.notes !== undefined) row.notes = patch.notes;
    if (patch.completedAt !== undefined) row.completed_at = patch.completedAt;
    if (patch.priority !== undefined) row.priority = patch.priority;
    return toReview(check(await this.db.from("human_reviews").update(row).eq("id", id).select().single(), "updateReview"));
  }

  /* billing */
  async listPlans(opts: { includeInactive?: boolean } = {}) {
    let q = this.db.from("plans").select("*").order("sort_order");
    if (!opts.includeInactive) q = q.eq("active", true);
    return check(await q, "listPlans").map(toPlan);
  }
  async updatePlan(id: Plan["id"], patch: Partial<Omit<Plan, "id">>) {
    const row: Row = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.tagline !== undefined) row.tagline = patch.tagline;
    if (patch.priceMonthly !== undefined) row.price_monthly = patch.priceMonthly;
    if (patch.priceYearly !== undefined) row.price_yearly = patch.priceYearly;
    if (patch.features !== undefined) row.features = patch.features;
    if (patch.highlighted !== undefined) row.highlighted = patch.highlighted;
    if (patch.active !== undefined) row.active = patch.active;
    if (patch.limits !== undefined) row.limits = patch.limits;
    return toPlan(check(await this.db.from("plans").update(row).eq("id", id).select().single(), "updatePlan"));
  }
  async getSubscription(userId: string) {
    const r = check(await this.db.from("subscriptions").select("*").eq("user_id", userId).neq("status", "canceled").maybeSingle(), "getSubscription");
    return r ? toSubscription(r) : null;
  }
  async upsertSubscription(sub: Parameters<Repository["upsertSubscription"]>[0]) {
    const r = check(
      await this.db
        .from("subscriptions")
        .upsert(
          {
            user_id: sub.userId,
            plan_id: sub.planId,
            status: sub.status,
            interval: sub.interval,
            current_period_end: sub.currentPeriodEnd,
            cancel_at_period_end: sub.cancelAtPeriodEnd,
            // Only sent when known, so databases without the column yet keep working for demo plans.
            ...(sub.providerRef !== undefined ? { provider_ref: sub.providerRef } : {}),
          },
          { onConflict: "user_id" },
        )
        .select()
        .single(),
      "upsertSubscription",
    );
    return toSubscription(r);
  }
  async listPayments(userId: string) {
    return check(await this.db.from("payments").select("*").eq("user_id", userId).order("created_at", { ascending: false }), "listPayments").map(toPayment);
  }
  async createPayment(p: Parameters<Repository["createPayment"]>[0]) {
    const r = check(
      await this.db
        .from("payments")
        .insert({ user_id: p.userId, subscription_id: p.subscriptionId, amount: p.amount, currency: p.currency, status: p.status, provider: p.provider, provider_ref: p.providerRef, description: p.description })
        .select()
        .single(),
      "createPayment",
    );
    return toPayment(r);
  }
  async getPaymentByRef(providerRef: string) {
    const r = check(await this.db.from("payments").select("*").eq("provider_ref", providerRef).maybeSingle(), "getPaymentByRef");
    return r ? toPayment(r) : null;
  }

  /* notifications & settings */
  async listNotifications(userId: string, limit = 30) {
    return check(await this.db.from("notifications").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(limit), "listNotifications").map(toNotification);
  }
  async createNotification(n: Parameters<Repository["createNotification"]>[0]) {
    const r = check(
      await this.db.from("notifications").insert({ user_id: n.userId, type: n.type, title: n.title, body: n.body, href: n.href, read_at: n.readAt }).select().single(),
      "createNotification",
    );
    return toNotification(r);
  }
  async markNotificationsRead(userId: string, ids?: string[]) {
    let q = this.db.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", userId).is("read_at", null);
    if (ids) q = q.in("id", ids);
    check(await q, "markRead");
  }
  async getSettings(userId: string) {
    const r = check(await this.db.from("user_settings").select("*").eq("user_id", userId).maybeSingle(), "getSettings");
    return r ? toSettings(r) : defaultSettings(userId);
  }
  async upsertSettings(s: UserSettings) {
    const r = check(
      await this.db
        .from("user_settings")
        .upsert({
          user_id: s.userId,
          email_digest: s.emailDigest,
          notify_new_matches: s.notifyNewMatches,
          notify_review_complete: s.notifyReviewComplete,
          notify_application_updates: s.notifyApplicationUpdates,
          min_match_score: s.minMatchScore,
          timezone: s.timezone,
        })
        .select()
        .single(),
      "upsertSettings",
    );
    return toSettings(r);
  }

  /* audit */
  async addAudit(e: Parameters<Repository["addAudit"]>[0]) {
    check(
      await this.db.from("audit_logs").insert({ actor_id: e.actorId, actor_role: e.actorRole, action: e.action, entity_type: e.entityType, entity_id: e.entityId, meta: e.meta, ip: e.ip }),
      "addAudit",
    );
  }
  async listAudit(opts: { limit?: number; entityType?: string; entityId?: string; actorId?: string } = {}) {
    let q = this.db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 100);
    if (opts.entityType) q = q.eq("entity_type", opts.entityType);
    if (opts.entityId) q = q.eq("entity_id", opts.entityId);
    if (opts.actorId) q = q.eq("actor_id", opts.actorId);
    return check(await q, "listAudit").map(toAudit);
  }

  /* background jobs */
  async enqueue(job: Parameters<Repository["enqueue"]>[0]) {
    const insert = await this.db
      .from("background_jobs")
      .insert({ type: job.type, payload: job.payload, idempotency_key: job.idempotencyKey ?? null, run_after: job.runAfter ?? new Date().toISOString(), max_attempts: job.maxAttempts ?? 3 })
      .select()
      .single();
    if (insert.error?.code === "23505" && job.idempotencyKey) {
      const existing = check(await this.db.from("background_jobs").select("*").eq("idempotency_key", job.idempotencyKey).single(), "enqueueExisting");
      return { job: toBgJob(existing), created: false };
    }
    return { job: toBgJob(check(insert, "enqueue")), created: true };
  }
  async claimJobs(limit: number) {
    return (check(await this.db.rpc("claim_background_jobs", { p_limit: limit }), "claimJobs") as Row[]).map(toBgJob);
  }
  async completeJob(id: string) {
    check(await this.db.from("background_jobs").update({ status: "succeeded", finished_at: new Date().toISOString(), last_error: null }).eq("id", id), "completeJob");
  }
  async failJob(id: string, error: string, retryAt: string | null) {
    const row: Row = { status: retryAt ? "failed" : "dead", last_error: error.slice(0, 500), finished_at: new Date().toISOString() };
    if (retryAt) row.run_after = retryAt;
    check(await this.db.from("background_jobs").update(row).eq("id", id), "failJob");
  }
  async retryJob(id: string) {
    check(await this.db.from("background_jobs").update({ status: "queued", attempts: 0, run_after: new Date().toISOString(), last_error: null }).eq("id", id), "retryJob");
  }
  async listBackgroundJobs(opts: { status?: BackgroundJob["status"][]; limit?: number } = {}) {
    let q = this.db.from("background_jobs").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 100);
    if (opts.status) q = q.in("status", opts.status);
    return check(await q, "listBackgroundJobs").map(toBgJob);
  }
  async createIngestionRun(run: Parameters<Repository["createIngestionRun"]>[0]) {
    return toRun(
      check(
        await this.db.from("ingestion_runs").insert({ source: run.source, status: run.status, fetched: run.fetched, normalized: run.normalized, duplicates: run.duplicates, inserted: run.inserted, error: run.error, started_at: run.startedAt, finished_at: run.finishedAt }).select().single(),
        "createRun",
      ),
    );
  }
  async updateIngestionRun(id: string, patch: Parameters<Repository["updateIngestionRun"]>[1]) {
    const row: Row = {};
    for (const [k, v] of Object.entries(patch)) row[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = v;
    check(await this.db.from("ingestion_runs").update(row).eq("id", id), "updateRun");
  }
  async listIngestionRuns(limit = 20) {
    return check(await this.db.from("ingestion_runs").select("*").order("started_at", { ascending: false }).limit(limit), "listRuns").map(toRun);
  }

  /* application answers */
  async getAnswers(userId: string) {
    const r = check(await this.db.from("application_answers").select(ANSWER_COLUMNS).eq("user_id", userId).maybeSingle(), "getAnswers");
    return r ? toAnswers(r) : null;
  }
  async getSelfIdentification(userId: string) {
    // Only reachable with the service role; a session client is refused by the column grant.
    const r = check(await this.db.from("application_answers").select("self_identification").eq("user_id", userId).maybeSingle(), "getSelfIdentification");
    return r ? { ...emptySelfIdentification(), ...(r.self_identification ?? {}) } : null;
  }
  async upsertAnswers(answers: Omit<ApplicationAnswers, "updatedAt">) {
    const row = {
      user_id: answers.userId,
      eligibility: answers.eligibility,
      screening: answers.screening,
      background: answers.background,
      self_identification: answers.selfIdentification,
      delivery: answers.delivery,
      updated_at: new Date().toISOString(),
    };
    return toAnswers(check(await this.db.from("application_answers").upsert(row).select(ANSWER_COLUMNS).single(), "upsertAnswers"));
  }
  async patchAnswerSection<K extends AnswerSection>(userId: string, section: K, value: ApplicationAnswers[K]) {
    const column = { eligibility: "eligibility", screening: "screening", background: "background", selfIdentification: "self_identification", delivery: "delivery" }[section];
    const row = { user_id: userId, [column]: value, updated_at: new Date().toISOString() };
    return toAnswers(check(await this.db.from("application_answers").upsert(row).select(ANSWER_COLUMNS).single(), "patchAnswerSection"));
  }

  /* managed delivery */
  async getDeliveryRun(userId: string, day: string) {
    const r = check(await this.db.from("delivery_runs").select("*").eq("user_id", userId).eq("day", day).maybeSingle(), "getDeliveryRun");
    return r ? toDeliveryRun(r) : null;
  }
  async getDeliveryRunById(id: string) {
    const r = check(
      await this.db
        .from("delivery_runs")
        .select("*, candidate:users!delivery_runs_user_id_fkey(full_name, email), operator:users!delivery_runs_operator_id_fkey(full_name)")
        .eq("id", id)
        .maybeSingle(),
      "getDeliveryRunById",
    );
    if (!r) return null;
    return { ...toDeliveryRun(r), candidateName: r.candidate?.full_name ?? "Unknown", candidateEmail: r.candidate?.email ?? "", operatorName: r.operator?.full_name ?? null };
  }
  async createDeliveryRun(run: Parameters<Repository["createDeliveryRun"]>[0]) {
    const row = {
      ...(run.id ? { id: run.id } : {}),
      user_id: run.userId,
      day: run.day,
      target: run.target,
      submitted: run.submitted,
      status: run.status,
      operator_id: run.operatorId,
      note: run.note,
      started_at: run.startedAt,
      completed_at: run.completedAt,
      ...(run.createdAt ? { created_at: run.createdAt } : {}),
    };
    return toDeliveryRun(check(await this.db.from("delivery_runs").insert(row).select().single(), "createDeliveryRun"));
  }
  async updateDeliveryRun(id: string, patch: Parameters<Repository["updateDeliveryRun"]>[1]) {
    const row: Row = {};
    if (patch.target !== undefined) row.target = patch.target;
    if (patch.submitted !== undefined) row.submitted = patch.submitted;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.operatorId !== undefined) row.operator_id = patch.operatorId;
    if (patch.note !== undefined) row.note = patch.note;
    if (patch.startedAt !== undefined) row.started_at = patch.startedAt;
    if (patch.completedAt !== undefined) row.completed_at = patch.completedAt;
    return toDeliveryRun(check(await this.db.from("delivery_runs").update(row).eq("id", id).select().single(), "updateDeliveryRun"));
  }
  async listDeliveryRuns(query: DeliveryRunQuery = {}) {
    let q = this.db.from("delivery_runs").select("*, candidate:users!delivery_runs_user_id_fkey(full_name, email), operator:users!delivery_runs_operator_id_fkey(full_name)").order("day", { ascending: false });
    if (query.userId) q = q.eq("user_id", query.userId);
    if (query.day) q = q.eq("day", query.day);
    if (query.since) q = q.gte("day", query.since);
    if (query.status?.length) q = q.in("status", query.status);
    if (query.operatorId) q = q.eq("operator_id", query.operatorId);
    q = q.limit(query.limit ?? 500);
    return check(await q, "listDeliveryRuns").map(
      (r: Row): DeliveryRunWithContext => ({
        ...toDeliveryRun(r),
        candidateName: r.candidate?.full_name ?? "Unknown",
        candidateEmail: r.candidate?.email ?? "",
        operatorName: r.operator?.full_name ?? null,
      }),
    );
  }
  async candidatesNeedingDelivery(day: string, limit: number) {
    const scheduled = new Set<string>(check(await this.db.from("delivery_runs").select("user_id").eq("day", day), "candidatesNeedingDelivery.scheduled").map((r: Row) => r.user_id));
    const subs = check(await this.db.from("subscriptions").select("user_id, plan_id").in("status", ["active", "trialing"]), "candidatesNeedingDelivery.subs");
    const eligible = subs.filter((r: Row) => !scheduled.has(r.user_id)).slice(0, limit * 2);
    if (eligible.length === 0) return [];
    // Honour a candidate's pause before scheduling a day of work for them.
    const paused = new Set<string>(
      check(
        await this.db
          .from("application_answers")
          .select("user_id, delivery")
          .in("user_id", eligible.map((r: Row) => r.user_id)),
        "candidatesNeedingDelivery.paused",
      )
        .filter((r: Row) => r.delivery?.paused)
        .map((r: Row) => r.user_id),
    );
    return eligible
      .filter((r: Row) => !paused.has(r.user_id))
      .slice(0, limit)
      .map((r: Row) => ({ userId: r.user_id, planId: r.plan_id }));
  }

  /* partners & referrals */
  async getPartner(id: string) {
    const r = check(await this.db.from("partners").select("*").eq("id", id).maybeSingle(), "getPartner");
    return r ? toPartner(r) : null;
  }
  async getPartnerByPromoCode(code: string) {
    const r = check(await this.db.from("partners").select("*").eq("promo_code", code.toUpperCase()).maybeSingle(), "getPartnerByPromoCode");
    return r ? toPartner(r) : null;
  }
  async getPartnerByLinkToken(token: string) {
    const r = check(await this.db.from("partners").select("*").eq("link_token", token).maybeSingle(), "getPartnerByLinkToken");
    return r ? toPartner(r) : null;
  }
  async getPartnerForUser(userId: string) {
    const r = check(await this.db.from("partners").select("*").eq("user_id", userId).maybeSingle(), "getPartnerForUser");
    return r ? toPartner(r) : null;
  }
  async listPartners(opts: Parameters<Repository["listPartners"]>[0] = {}) {
    let q = this.db.from("partners").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 200);
    if (opts.status) q = q.eq("status", opts.status);
    return check(await q, "listPartners").map(toPartner);
  }
  async createPartner(partner: Parameters<Repository["createPartner"]>[0]) {
    const row = {
      ...(partner.id ? { id: partner.id } : {}),
      user_id: partner.userId,
      name: partner.name,
      email: partner.email,
      promo_code: partner.promoCode,
      link_token: partner.linkToken,
      status: partner.status,
      payout: partner.payout,
      note: partner.note,
      created_by: partner.createdBy,
      ...(partner.createdAt ? { created_at: partner.createdAt } : {}),
    };
    return toPartner(check(await this.db.from("partners").insert(row).select().single(), "createPartner"));
  }
  async updatePartner(id: string, patch: Parameters<Repository["updatePartner"]>[1]) {
    const row: Row = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.email !== undefined) row.email = patch.email;
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.payout !== undefined) row.payout = patch.payout;
    if (patch.note !== undefined) row.note = patch.note;
    if (patch.userId !== undefined) row.user_id = patch.userId;
    return toPartner(check(await this.db.from("partners").update(row).eq("id", id).select().single(), "updatePartner"));
  }
  async createReferral(referral: Parameters<Repository["createReferral"]>[0]) {
    const row = {
      ...(referral.id ? { id: referral.id } : {}),
      partner_id: referral.partnerId,
      user_id: referral.userId,
      promo_code: referral.promoCode,
      status: referral.status,
      plan_id: referral.planId,
      amount: referral.amount,
      currency: referral.currency,
      converted_at: referral.convertedAt,
      ...(referral.createdAt ? { created_at: referral.createdAt } : {}),
    };
    return toReferral(check(await this.db.from("referrals").insert(row).select().single(), "createReferral"));
  }
  async getReferral(partnerId: string, userId: string) {
    const r = check(await this.db.from("referrals").select("*").eq("partner_id", partnerId).eq("user_id", userId).maybeSingle(), "getReferral");
    return r ? toReferral(r) : null;
  }
  async listReferrals(opts: Parameters<Repository["listReferrals"]>[0] = {}) {
    let q = this.db.from("referrals").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 1000);
    if (opts.partnerId) q = q.eq("partner_id", opts.partnerId);
    if (opts.userId) q = q.eq("user_id", opts.userId);
    if (opts.status?.length) q = q.in("status", opts.status);
    return check(await q, "listReferrals").map(toReferral);
  }
  async updateReferral(id: string, patch: Parameters<Repository["updateReferral"]>[1]) {
    const row: Row = {};
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.userId !== undefined) row.user_id = patch.userId;
    if (patch.planId !== undefined) row.plan_id = patch.planId;
    if (patch.amount !== undefined) row.amount = patch.amount;
    if (patch.currency !== undefined) row.currency = patch.currency;
    if (patch.convertedAt !== undefined) row.converted_at = patch.convertedAt;
    return toReferral(check(await this.db.from("referrals").update(row).eq("id", id).select().single(), "updateReferral"));
  }

  /* promo codes */
  async getPromoCode(code: string) {
    const r = check(await this.db.from("promo_codes").select("*").eq("code", code.toUpperCase()).maybeSingle(), "getPromoCode");
    return r ? toPromoCode(r) : null;
  }
  async listPromoCodes(opts: Parameters<Repository["listPromoCodes"]>[0] = {}) {
    let q = this.db.from("promo_codes").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 200);
    if (opts.activeOnly) q = q.eq("active", true);
    return check(await q, "listPromoCodes").map(toPromoCode);
  }
  async upsertPromoCode(code: Parameters<Repository["upsertPromoCode"]>[0]) {
    const row = {
      code: code.code.toUpperCase(),
      kind: code.kind,
      value: code.value,
      currency: code.currency,
      description: code.description,
      partner_id: code.partnerId,
      applies_to_plans: code.appliesToPlans,
      first_period_only: code.firstPeriodOnly,
      max_redemptions: code.maxRedemptions,
      starts_at: code.startsAt,
      expires_at: code.expiresAt,
      active: code.active,
    };
    return toPromoCode(check(await this.db.from("promo_codes").upsert(row, { onConflict: "code" }).select().single(), "upsertPromoCode"));
  }
  async redeemPromoCode(code: string) {
    // Counted in the database so two concurrent checkouts cannot both take the last redemption.
    const res = await this.db.rpc("redeem_promo_code", { p_code: code.toUpperCase() });
    if (res.error) throw new Error(`redeemPromoCode: ${res.error.message}`);
    return res.data === true;
  }

  /* leads */
  async createLead(lead: Parameters<Repository["createLead"]>[0]) {
    const row = {
      ...(lead.id ? { id: lead.id } : {}),
      name: lead.name,
      email: lead.email,
      phone: lead.phone,
      city: lead.city,
      country: lead.country,
      message: lead.message,
      source: lead.source,
      promo_code: lead.promoCode,
      status: lead.status,
      owner_id: lead.ownerId,
      note: lead.note,
      ...(lead.createdAt ? { created_at: lead.createdAt } : {}),
    };
    return toLead(check(await this.db.from("leads").insert(row).select().single(), "createLead"));
  }
  async listLeads(query: LeadQuery = {}) {
    let q = this.db.from("leads").select("*").order("created_at", { ascending: false }).limit(query.limit ?? 200);
    if (query.status?.length) q = q.in("status", query.status);
    const term = query.search?.trim();
    if (term) q = q.or(`name.ilike.%${term}%,email.ilike.%${term}%,city.ilike.%${term}%`);
    return check(await q, "listLeads").map(toLead);
  }
  async updateLead(id: string, patch: Parameters<Repository["updateLead"]>[1]) {
    const row: Row = { updated_at: new Date().toISOString() };
    if (patch.status !== undefined) row.status = patch.status;
    if (patch.ownerId !== undefined) row.owner_id = patch.ownerId;
    if (patch.note !== undefined) row.note = patch.note;
    return toLead(check(await this.db.from("leads").update(row).eq("id", id).select().single(), "updateLead"));
  }

  /* clients (CRM) */
  async listClients(query: ClientQuery = {}) {
    let q = this.db.from("clients").select("*").order("last_interaction_at", { ascending: false, nullsFirst: false }).limit(query.limit ?? 500);
    if (query.status?.length) q = q.in("status", query.status);
    if (query.paymentStatus?.length) q = q.in("payment_status", query.paymentStatus);
    // Strip PostgREST filter syntax so a search term can't add conditions of its own.
    const term = query.search?.replace(/[%,().*\\]/g, " ").trim();
    if (term) q = q.or(`name.ilike.%${term}%,email.ilike.%${term}%,phone.ilike.%${term}%,company.ilike.%${term}%,city.ilike.%${term}%`);
    return check(await q, "listClients").map(toClient);
  }
  async getClient(id: string) {
    const r = check(await this.db.from("clients").select("*").eq("id", id).maybeSingle(), "getClient");
    return r ? toClient(r) : null;
  }
  async createClient(client: Parameters<Repository["createClient"]>[0]) {
    const row: Row = { ...fromClientPatch(client), ...(client.id ? { id: client.id } : {}), ...(client.createdAt ? { created_at: client.createdAt } : {}) };
    return toClient(check(await this.db.from("clients").insert(row).select().single(), "createClient"));
  }
  async updateClient(id: string, patch: Parameters<Repository["updateClient"]>[1]) {
    return toClient(check(await this.db.from("clients").update(fromClientPatch(patch)).eq("id", id).select().single(), "updateClient"));
  }
  async getClientByUserId(userId: string) {
    const r = check(await this.db.from("clients").select("*").eq("user_id", userId).maybeSingle(), "getClientByUserId");
    return r ? toClient(r) : null;
  }
  async deleteClient(id: string) {
    // Messages and notes go with it (on delete cascade).
    check(await this.db.from("clients").delete().eq("id", id), "deleteClient");
  }
  async listClientMessages(opts: { clientId?: string; limit?: number } = {}) {
    let q = this.db.from("client_messages").select("*").order("created_at", { ascending: false }).limit(opts.limit ?? 2000);
    if (opts.clientId) q = q.eq("client_id", opts.clientId);
    return (check(await q, "listClientMessages") as Row[]).map(toClientMessage).reverse();
  }
  async addClientMessage(message: Parameters<Repository["addClientMessage"]>[0]) {
    const row: Row = {
      ...(message.id ? { id: message.id } : {}),
      client_id: message.clientId,
      direction: message.direction,
      author_name: message.authorName,
      author_id: message.authorId,
      body: message.body,
      sample: message.sample,
      read_at: message.readAt,
      ...(message.createdAt ? { created_at: message.createdAt } : {}),
    };
    const saved = toClientMessage(check(await this.db.from("client_messages").insert(row).select().single(), "addClientMessage"));
    check(await this.db.from("clients").update({ last_interaction_at: saved.createdAt }).eq("id", saved.clientId), "touchClient");
    return saved;
  }
  async markClientMessagesRead(clientId: string, at: string, direction: "inbound" | "outbound" = "inbound") {
    const rows = check(
      await this.db.from("client_messages").update({ read_at: at }).eq("client_id", clientId).eq("direction", direction).is("read_at", null).select("id"),
      "markClientMessagesRead",
    );
    return (rows ?? []).length;
  }
  async listClientNotes(clientId: string) {
    return check(await this.db.from("client_notes").select("*").eq("client_id", clientId).order("created_at", { ascending: false }), "listClientNotes").map(toClientNote);
  }
  async addClientNote(note: Parameters<Repository["addClientNote"]>[0]) {
    const row: Row = { client_id: note.clientId, author_id: note.authorId, author_name: note.authorName, body: note.body, ...(note.createdAt ? { created_at: note.createdAt } : {}) };
    return toClientNote(check(await this.db.from("client_notes").insert(row).select().single(), "addClientNote"));
  }

  /* idempotency & analytics */
  async getIdempotentResponse(key: string) {
    const r = check(await this.db.from("idempotency_keys").select("response").eq("key", key).maybeSingle(), "getIdem");
    return r?.response ?? null;
  }
  async saveIdempotentResponse(key: string, response: unknown) {
    check(await this.db.from("idempotency_keys").upsert({ key, response }), "saveIdem");
  }
  async adminStats(now: string): Promise<AdminStats> {
    const since = new Date(new Date(now).getTime() - 13 * 86_400_000).toISOString().slice(0, 10);
    const head = { count: "exact" as const, head: true };
    const [candidates, activeJobs, applications, reviewQueue, overdue, failed, apps, recentApps, recentMatches, runs, newLeads] = await Promise.all([
      this.db.from("users").select("id", head).eq("role", "candidate"),
      this.db.from("jobs").select("id", head).eq("status", "active"),
      this.db.from("applications").select("id", head),
      this.db.from("human_reviews").select("id", head).in("status", ["queued", "in_review"]),
      this.db.from("human_reviews").select("id", head).in("status", ["queued", "in_review"]).lt("sla_due_at", now),
      this.db.from("background_jobs").select("id", head).in("status", ["failed", "dead"]),
      this.db.from("applications").select("status"),
      this.db.from("applications").select("created_at").gte("created_at", since),
      this.db.from("matches").select("created_at").gte("created_at", since),
      this.db.from("delivery_runs").select("status, submitted, target").eq("day", now.slice(0, 10)),
      this.db.from("leads").select("id", head).eq("status", "new"),
    ]);
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<ApplicationStatus, number>;
    (apps.data ?? []).forEach((r: Row) => byStatus[r.status as ApplicationStatus]++);
    const days = Array.from({ length: 14 }, (_, i) => new Date(new Date(now).getTime() - (13 - i) * 86_400_000).toISOString().slice(0, 10));
    const perDay = (rows: Row[] | null) => days.map((d) => ({ date: d, count: (rows ?? []).filter((r) => String(r.created_at).slice(0, 10) === d).length }));
    return {
      candidates: candidates.count ?? 0,
      activeJobs: activeJobs.count ?? 0,
      applications: applications.count ?? 0,
      reviewQueue: reviewQueue.count ?? 0,
      reviewsOverdue: overdue.count ?? 0,
      failedJobs: failed.count ?? 0,
      applicationsByStatus: byStatus,
      applicationsPerDay: perDay(recentApps.data),
      matchesPerDay: perDay(recentMatches.data),
      delivery: (runs.data ?? []).reduce(
        (acc: AdminStats["delivery"], r: Row) => ({
          runs: acc.runs + 1,
          delivered: acc.delivered + (r.status === "delivered" ? 1 : 0),
          short: acc.short + (r.status === "short" ? 1 : 0),
          submitted: acc.submitted + (r.submitted ?? 0),
          target: acc.target + (r.target ?? 0),
        }),
        { runs: 0, delivered: 0, short: 0, submitted: 0, target: 0 },
      ),
      newLeads: newLeads.count ?? 0,
    };
  }
}
