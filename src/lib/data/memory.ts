import "server-only";
import { randomUUID } from "node:crypto";
import { APPLICATION_STATUSES } from "@/lib/domain/types";
import type {
  AnswerSection,
  Application,
  ApplicationAnswers,
  ApplicationStatus,
  ApplicationWithJob,
  BackgroundJob,
  DeliveryRunWithContext,
  HumanReviewWithContext,
  JobWithCompany,
  MatchWithJob,
  PlanId,
  UserSettings,
} from "@/lib/domain/types";
import { buildDataset, defaultSettings, emptyAnswers, emptySelfIdentification, type Dataset } from "@/lib/seed/dataset";
import { crmStore, saveCrm } from "./crm-store";
import type { AdminStats, ClientQuery, DeliveryRunQuery, LeadQuery, Repository } from "./repository";

interface Store extends Dataset {
  idempotency: Map<string, unknown>;
  passwords: Map<string, string>;
  blobs: Map<string, { bytes: Uint8Array; mime: string }>;
}

const g = globalThis as unknown as { __autoapplyStore?: Store };

export function memoryStore(): Store {
  if (!g.__autoapplyStore) {
    g.__autoapplyStore = { ...buildDataset(), idempotency: new Map(), passwords: new Map(), blobs: new Map() };
  }
  // Stores created before verification existed (dev hot reload) get the new collection.
  g.__autoapplyStore.verifications ??= [];
  g.__autoapplyStore.skillRequests ??= [];
  g.__autoapplyStore.answers ??= [];
  g.__autoapplyStore.deliveryRuns ??= [];
  g.__autoapplyStore.partners ??= [];
  g.__autoapplyStore.referrals ??= [];
  g.__autoapplyStore.promoCodes ??= [];
  g.__autoapplyStore.leads ??= [];
  return g.__autoapplyStore;
}

const nowIso = () => new Date().toISOString();
const clone = <T>(v: T): T => structuredClone(v);
const day = (iso: string) => iso.slice(0, 10);

export class MemoryRepository implements Repository {
  private get s() {
    return memoryStore();
  }

  private withCompany(jobId: string): JobWithCompany | null {
    const job = this.s.jobs.find((j) => j.id === jobId);
    if (!job) return null;
    const company = this.s.companies.find((c) => c.id === job.companyId)!;
    return clone({ ...job, company });
  }

  private appWithJob(a: Application): ApplicationWithJob {
    const match = a.matchId ? this.s.matches.find((m) => m.id === a.matchId) : this.s.matches.find((m) => m.userId === a.userId && m.jobId === a.jobId);
    return { ...clone(a), job: this.withCompany(a.jobId)!, score: match?.score ?? null };
  }

  /* users */
  async getUser(id: string) {
    return clone(this.s.users.find((u) => u.id === id) ?? null);
  }
  async getUserByEmail(email: string) {
    return clone(this.s.users.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null);
  }
  async listUsers(opts: { role?: string; search?: string; limit?: number } = {}) {
    const q = opts.search?.toLowerCase();
    return clone(
      this.s.users
        .filter((u) => (!opts.role || u.role === opts.role) && (!q || u.fullName.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 200),
    );
  }
  async createUser(user: Parameters<Repository["createUser"]>[0]) {
    const row = { ...user, id: user.id ?? randomUUID(), createdAt: user.createdAt ?? nowIso() };
    this.s.users.push(row);
    this.s.settings.push(defaultSettings(row.id));
    return clone(row);
  }
  async updateUser(id: string, patch: Parameters<Repository["updateUser"]>[1]) {
    const u = this.s.users.find((x) => x.id === id);
    if (!u) throw new Error("user not found");
    Object.assign(u, patch);
    return clone(u);
  }

  async deleteUserData(id: string) {
    const s = this.s;
    const appIds = new Set(s.applications.filter((a) => a.userId === id).map((a) => a.id));
    s.users = s.users.filter((u) => u.id !== id);
    s.profiles = s.profiles.filter((p) => p.userId !== id);
    s.resumes = s.resumes.filter((r) => r.userId !== id);
    s.matches = s.matches.filter((m) => m.userId !== id);
    s.applications = s.applications.filter((a) => a.userId !== id);
    s.events = s.events.filter((e) => !appIds.has(e.applicationId));
    s.reviews = s.reviews.filter((r) => !appIds.has(r.applicationId));
    s.tailored = s.tailored.filter((t) => t.userId !== id);
    s.subscriptions = s.subscriptions.filter((x) => x.userId !== id);
    s.payments = s.payments.filter((x) => x.userId !== id);
    s.notifications = s.notifications.filter((n) => n.userId !== id);
    s.settings = s.settings.filter((x) => x.userId !== id);
    s.verifications = s.verifications.filter((v) => v.userId !== id);
    s.skillRequests = s.skillRequests.filter((r) => r.userId !== id);
    s.answers = s.answers.filter((a) => a.userId !== id);
    s.deliveryRuns = s.deliveryRuns.filter((r) => r.userId !== id);
    s.leads = s.leads.map((l) => (l.ownerId === id ? { ...l, ownerId: null } : l));
    // A referral is the partner's record of their own work: keep it, forget who it was.
    s.referrals = s.referrals.map((r) => (r.userId === id ? { ...r, userId: null } : r));
    s.partners = s.partners.map((pt) => (pt.userId === id ? { ...pt, userId: null } : pt));
    s.reviews.forEach((r) => r.reviewerId === id && (r.reviewerId = null));
    s.audit.forEach((a) => {
      if (a.actorId === id) {
        a.actorId = null;
        a.ip = null;
      }
    });
    s.passwords.delete(id);
    // The client record is the business's own (what was agreed and paid); it stays, unlinked.
    const crm = crmStore();
    if (crm.clients.some((c) => c.userId === id)) {
      crm.clients.forEach((c) => c.userId === id && (c.userId = null));
      saveCrm();
    }
  }

  /* profiles */
  async getProfile(userId: string) {
    return clone(this.s.profiles.find((p) => p.userId === userId) ?? null);
  }
  async upsertProfile(profile: Parameters<Repository["upsertProfile"]>[0]) {
    const i = this.s.profiles.findIndex((p) => p.userId === profile.userId);
    const row = { ...clone(profile), updatedAt: nowIso() };
    if (i >= 0) this.s.profiles[i] = row;
    else this.s.profiles.push(row);
    return clone(row);
  }

  async listProfiles(limit = 1000) {
    return clone(this.s.profiles.slice(0, limit));
  }

  /* profile verification */
  async getVerification(userId: string) {
    return clone(this.s.verifications.find((v) => v.userId === userId) ?? null);
  }
  async upsertVerification(v: Parameters<Repository["upsertVerification"]>[0]) {
    const row = { ...clone(v), updatedAt: nowIso() };
    const i = this.s.verifications.findIndex((x) => x.userId === v.userId);
    if (i >= 0) this.s.verifications[i] = row;
    else this.s.verifications.push(row);
    return clone(row);
  }
  /* skill review requests */
  async createSkillRequest(r: Parameters<Repository["createSkillRequest"]>[0]) {
    const row = { ...r, id: r.id ?? randomUUID(), createdAt: r.createdAt ?? nowIso() };
    this.s.skillRequests.push(row);
    return clone(row);
  }
  async getSkillRequest(id: string) {
    return clone(this.s.skillRequests.find((r) => r.id === id) ?? null);
  }
  async listSkillRequests(opts: Parameters<Repository["listSkillRequests"]>[0] = {}) {
    return clone(
      this.s.skillRequests
        .filter((r) => (!opts.status || opts.status.includes(r.status)) && (!opts.userId || r.userId === opts.userId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 500),
    );
  }
  async updateSkillRequest(id: string, patch: Parameters<Repository["updateSkillRequest"]>[1]) {
    const r = this.s.skillRequests.find((x) => x.id === id);
    if (!r) throw new Error("skill request not found");
    Object.assign(r, patch);
    return clone(r);
  }
  async listVerifications(opts: Parameters<Repository["listVerifications"]>[0] = {}) {
    return clone(
      this.s.verifications
        .filter((v) => !opts.status || opts.status.includes(v.status))
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
        .slice(0, opts.limit ?? 1000),
    );
  }

  /* resumes */
  async listResumes(userId: string) {
    return clone(this.s.resumes.filter((r) => r.userId === userId).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.createdAt.localeCompare(a.createdAt)));
  }
  async getResume(userId: string, id: string) {
    return clone(this.s.resumes.find((r) => r.userId === userId && r.id === id) ?? null);
  }
  async createResume(resume: Parameters<Repository["createResume"]>[0]) {
    const row = { ...resume, id: resume.id ?? randomUUID(), createdAt: resume.createdAt ?? nowIso() };
    if (row.isPrimary) this.s.resumes.forEach((r) => r.userId === row.userId && (r.isPrimary = false));
    this.s.resumes.push(row);
    return clone(row);
  }
  async deleteResume(userId: string, id: string) {
    this.s.resumes = this.s.resumes.filter((r) => !(r.userId === userId && r.id === id));
  }
  async setPrimaryResume(userId: string, id: string) {
    this.s.resumes.forEach((r) => r.userId === userId && (r.isPrimary = r.id === id));
  }

  /* companies & jobs */
  async listCompanies() {
    return clone(this.s.companies);
  }
  async upsertCompany(company: Parameters<Repository["upsertCompany"]>[0]) {
    const existing = this.s.companies.find((c) => c.domain === company.domain);
    if (existing) return clone(existing);
    const row = { ...company, id: company.id ?? randomUUID() };
    this.s.companies.push(row);
    return clone(row);
  }
  async listJobs(opts: { status?: "active" | "closed"; limit?: number; search?: string } = {}) {
    const q = opts.search?.toLowerCase();
    return this.s.jobs
      .filter((j) => (!opts.status || j.status === opts.status) && (!q || j.title.toLowerCase().includes(q)))
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt))
      .slice(0, opts.limit ?? 500)
      .map((j) => this.withCompany(j.id)!);
  }
  async getJob(id: string) {
    return this.withCompany(id);
  }
  async listJobLocations() {
    return this.s.jobs.filter((j) => j.status === "active").map((j) => ({ companyId: j.companyId, locations: clone(j.locations) }));
  }
  async countJobs(opts: { status?: "active" | "closed"; source?: string }) {
    return this.s.jobs.filter((j) => (!opts.status || j.status === opts.status) && (!opts.source || j.source === opts.source)).length;
  }
  async findJobsByFingerprint(fingerprints: string[]) {
    const set = new Set(fingerprints);
    return this.s.jobs.filter((j) => set.has(j.fingerprint)).map((j) => j.fingerprint);
  }
  async findJobsByExternalId(source: string, externalIds: string[]) {
    const set = new Set(externalIds);
    return this.s.jobs.filter((j) => j.source === source && set.has(j.externalId)).map((j) => ({ externalId: j.externalId, fingerprint: j.fingerprint }));
  }
  async insertJobs(jobs: Parameters<Repository["insertJobs"]>[0]) {
    const rows = jobs.map((j) => ({ ...j, id: j.id ?? randomUUID(), createdAt: j.createdAt ?? nowIso() }));
    this.s.jobs.push(...rows);
    return clone(rows);
  }
  async updateJob(id: string, patch: { status?: "active" | "closed" }) {
    const j = this.s.jobs.find((x) => x.id === id);
    if (j) Object.assign(j, patch);
  }
  async touchJobs(fingerprints: string[], seenAt: string) {
    const set = new Set(fingerprints);
    let n = 0;
    for (const j of this.s.jobs) {
      if (!set.has(j.fingerprint)) continue;
      j.lastSeenAt = seenAt;
      j.status = "active";
      n++;
    }
    return n;
  }
  async closeStaleJobs(opts: Parameters<Repository["closeStaleJobs"]>[0]) {
    let n = 0;
    for (const j of this.s.jobs) {
      if (j.status !== "active" || (opts.source && j.source !== opts.source)) continue;
      const unseen = opts.seenBefore && j.lastSeenAt < opts.seenBefore;
      const old = opts.postedBefore && j.postedAt < opts.postedBefore;
      if (unseen || old) {
        j.status = "closed";
        n++;
      }
    }
    return n;
  }

  /* matches */
  async listMatches(userId: string, query: Parameters<Repository["listMatches"]>[1] = {}) {
    const rows: MatchWithJob[] = this.s.matches
      .filter((m) => m.userId === userId && m.score >= (query.minScore ?? 0) && (!query.status || query.status.includes(m.status)))
      .map((m) => ({ ...clone(m), job: this.withCompany(m.jobId)! }))
      .filter((m) => m.job && m.job.status === "active")
      .sort((a, b) => b.score - a.score);
    return rows.slice(0, query.limit ?? 500);
  }
  async getMatch(userId: string, jobId: string) {
    return clone(this.s.matches.find((m) => m.userId === userId && m.jobId === jobId) ?? null);
  }
  async deleteNewMatches(userId: string, jobIds: string[]) {
    const ids = new Set(jobIds);
    const before = this.s.matches.length;
    this.s.matches = this.s.matches.filter((m) => !(m.userId === userId && m.status === "new" && ids.has(m.jobId)));
    return before - this.s.matches.length;
  }
  async upsertMatches(matches: Parameters<Repository["upsertMatches"]>[0]) {
    let n = 0;
    for (const m of matches) {
      const existing = this.s.matches.find((x) => x.userId === m.userId && x.jobId === m.jobId);
      if (existing) {
        existing.score = m.score;
        existing.breakdown = m.breakdown;
        existing.updatedAt = nowIso();
      } else {
        const t = m.createdAt ?? nowIso();
        this.s.matches.push({ ...m, id: m.id ?? randomUUID(), createdAt: t, updatedAt: t });
      }
      n++;
    }
    return n;
  }
  async setMatchStatus(userId: string, jobId: string, status: MatchWithJob["status"]) {
    const m = this.s.matches.find((x) => x.userId === userId && x.jobId === jobId);
    if (m) {
      m.status = status;
      m.updatedAt = nowIso();
    }
  }

  /* applications */
  async listApplications(userId: string) {
    return this.s.applications.filter((a) => a.userId === userId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((a) => this.appWithJob(a));
  }
  async listAllApplications(opts: { status?: ApplicationStatus; limit?: number } = {}) {
    return this.s.applications
      .filter((a) => !opts.status || a.status === opts.status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, opts.limit ?? 200)
      .map((a) => ({ ...this.appWithJob(a), candidateName: this.s.users.find((u) => u.id === a.userId)?.fullName ?? "Unknown" }));
  }
  async getApplication(id: string) {
    const a = this.s.applications.find((x) => x.id === id);
    return a ? this.appWithJob(a) : null;
  }
  async getApplicationForJob(userId: string, jobId: string) {
    return clone(this.s.applications.find((a) => a.userId === userId && a.jobId === jobId) ?? null);
  }
  async createApplication(app: Parameters<Repository["createApplication"]>[0]) {
    if (this.s.applications.some((a) => a.userId === app.userId && a.jobId === app.jobId)) throw new Error("duplicate application");
    const t = app.createdAt ?? nowIso();
    const row: Application = { ...app, id: app.id ?? randomUUID(), createdAt: t, updatedAt: t };
    this.s.applications.push(row);
    return clone(row);
  }
  async updateApplication(id: string, patch: Parameters<Repository["updateApplication"]>[1]) {
    const a = this.s.applications.find((x) => x.id === id);
    if (!a) throw new Error("application not found");
    Object.assign(a, patch, { updatedAt: nowIso() });
    return clone(a);
  }
  async listEvents(applicationId: string) {
    return clone(this.s.events.filter((e) => e.applicationId === applicationId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  async addEvent(event: Parameters<Repository["addEvent"]>[0]) {
    const row = { ...event, id: event.id ?? randomUUID(), createdAt: event.createdAt ?? nowIso() };
    this.s.events.push(row);
    return clone(row);
  }
  async listRecentActivity(userId: string, limit: number) {
    const apps = new Map(this.s.applications.filter((a) => a.userId === userId).map((a) => [a.id, a]));
    return this.s.events
      .filter((e) => apps.has(e.applicationId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((e) => {
        const job = this.withCompany(apps.get(e.applicationId)!.jobId)!;
        return { ...clone(e), jobTitle: job.title, companyName: job.company.name };
      });
  }

  /* tailoring */
  async getTailoredDocument(id: string) {
    return clone(this.s.tailored.find((t) => t.id === id) ?? null);
  }
  async getLatestTailored(userId: string, jobId: string) {
    return clone(
      this.s.tailored.filter((t) => t.userId === userId && t.jobId === jobId).sort((a, b) => b.version - a.version)[0] ?? null,
    );
  }
  async createTailoredDocument(doc: Parameters<Repository["createTailoredDocument"]>[0]) {
    const t = doc.createdAt ?? nowIso();
    const row = { ...doc, id: doc.id ?? randomUUID(), createdAt: t, updatedAt: t };
    this.s.tailored.push(row);
    return clone(row);
  }
  async countTailoredSince(userId: string, since: string) {
    return this.s.tailored.filter((t) => t.userId === userId && t.createdAt >= since).length;
  }
  async countReviewsSince(userId: string, since: string) {
    const apps = new Set(this.s.applications.filter((a) => a.userId === userId).map((a) => a.id));
    return this.s.reviews.filter((r) => apps.has(r.applicationId) && r.createdAt >= since).length;
  }
  async updateTailoredDocument(id: string, patch: Parameters<Repository["updateTailoredDocument"]>[1]) {
    const d = this.s.tailored.find((x) => x.id === id);
    if (!d) throw new Error("document not found");
    Object.assign(d, patch, { updatedAt: nowIso() });
    return clone(d);
  }

  /* reviews */
  private reviewContext(r: (typeof this.s.reviews)[number]): HumanReviewWithContext | null {
    const app = this.s.applications.find((a) => a.id === r.applicationId);
    if (!app) return null;
    const candidate = this.s.users.find((u) => u.id === app.userId)!;
    const reviewer = r.reviewerId ? this.s.users.find((u) => u.id === r.reviewerId) : null;
    return { ...clone(r), application: this.appWithJob(app), candidate: { id: candidate.id, fullName: candidate.fullName, email: candidate.email }, reviewerName: reviewer?.fullName ?? null };
  }
  async listReviews(opts: { status?: HumanReviewWithContext["status"][]; limit?: number } = {}) {
    return this.s.reviews
      .filter((r) => !opts.status || opts.status.includes(r.status))
      .sort((a, b) => (a.priority === b.priority ? a.slaDueAt.localeCompare(b.slaDueAt) : a.priority === "high" ? -1 : 1))
      .slice(0, opts.limit ?? 200)
      .map((r) => this.reviewContext(r))
      .filter((r): r is HumanReviewWithContext => r !== null);
  }
  async getReview(id: string) {
    const r = this.s.reviews.find((x) => x.id === id);
    return r ? this.reviewContext(r) : null;
  }
  async getReviewForApplication(applicationId: string) {
    return clone(this.s.reviews.filter((r) => r.applicationId === applicationId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null);
  }
  async createReview(review: Parameters<Repository["createReview"]>[0]) {
    const row = { ...review, id: review.id ?? randomUUID(), createdAt: review.createdAt ?? nowIso() };
    this.s.reviews.push(row);
    return clone(row);
  }
  async updateReview(id: string, patch: Parameters<Repository["updateReview"]>[1]) {
    const r = this.s.reviews.find((x) => x.id === id);
    if (!r) throw new Error("review not found");
    Object.assign(r, patch);
    return clone(r);
  }

  /* billing */
  async listPlans(opts: { includeInactive?: boolean } = {}) {
    return clone(this.s.plans.filter((p) => opts.includeInactive || p.active).sort((a, b) => a.sortOrder - b.sortOrder));
  }
  async updatePlan(id: Parameters<Repository["updatePlan"]>[0], patch: Parameters<Repository["updatePlan"]>[1]) {
    const p = this.s.plans.find((x) => x.id === id);
    if (!p) throw new Error("plan not found");
    Object.assign(p, patch);
    return clone(p);
  }
  async getSubscription(userId: string) {
    return clone(this.s.subscriptions.find((s) => s.userId === userId && s.status !== "canceled") ?? null);
  }
  async upsertSubscription(sub: Parameters<Repository["upsertSubscription"]>[0]) {
    const existing = this.s.subscriptions.find((s) => s.userId === sub.userId);
    if (existing) {
      Object.assign(existing, sub, { id: existing.id, createdAt: existing.createdAt });
      return clone(existing);
    }
    const row = { ...sub, id: sub.id ?? randomUUID(), createdAt: sub.createdAt ?? nowIso() };
    this.s.subscriptions.push(row);
    return clone(row);
  }
  async listPayments(userId: string) {
    return clone(this.s.payments.filter((p) => p.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  }
  async createPayment(payment: Parameters<Repository["createPayment"]>[0]) {
    // Mirrors the unique constraint on payments.provider_ref.
    if (this.s.payments.some((p) => p.providerRef === payment.providerRef)) throw new Error(`[db:createPayment] duplicate provider_ref ${payment.providerRef}`);
    const row = { ...payment, id: payment.id ?? randomUUID(), createdAt: payment.createdAt ?? nowIso() };
    this.s.payments.push(row);
    return clone(row);
  }
  async getPaymentByRef(providerRef: string) {
    return clone(this.s.payments.find((p) => p.providerRef === providerRef) ?? null);
  }

  /* notifications & settings */
  async listNotifications(userId: string, limit = 30) {
    return clone(this.s.notifications.filter((n) => n.userId === userId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit));
  }
  async createNotification(n: Parameters<Repository["createNotification"]>[0]) {
    const row = { ...n, id: n.id ?? randomUUID(), createdAt: n.createdAt ?? nowIso() };
    this.s.notifications.push(row);
    return clone(row);
  }
  async markNotificationsRead(userId: string, ids?: string[]) {
    const t = nowIso();
    this.s.notifications.forEach((n) => {
      if (n.userId === userId && !n.readAt && (!ids || ids.includes(n.id))) n.readAt = t;
    });
  }
  async getSettings(userId: string) {
    return clone(this.s.settings.find((s) => s.userId === userId) ?? defaultSettings(userId));
  }
  async upsertSettings(settings: UserSettings) {
    const i = this.s.settings.findIndex((s) => s.userId === settings.userId);
    if (i >= 0) this.s.settings[i] = clone(settings);
    else this.s.settings.push(clone(settings));
    return clone(settings);
  }

  /* audit */
  async addAudit(entry: Parameters<Repository["addAudit"]>[0]) {
    this.s.audit.push({ ...entry, id: entry.id ?? randomUUID(), createdAt: entry.createdAt ?? nowIso() });
  }
  async listAudit(opts: { limit?: number; entityType?: string; entityId?: string; actorId?: string } = {}) {
    return clone(
      this.s.audit
        .filter((a) => (!opts.entityType || a.entityType === opts.entityType) && (!opts.entityId || a.entityId === opts.entityId) && (!opts.actorId || a.actorId === opts.actorId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 100),
    );
  }

  /* background jobs */
  async enqueue(job: Parameters<Repository["enqueue"]>[0]) {
    if (job.idempotencyKey) {
      const existing = this.s.backgroundJobs.find((j) => j.idempotencyKey === job.idempotencyKey);
      if (existing) return { job: clone(existing), created: false };
    }
    const t = nowIso();
    const row: BackgroundJob = {
      id: randomUUID(),
      type: job.type,
      payload: job.payload,
      status: "queued",
      attempts: 0,
      maxAttempts: job.maxAttempts ?? 3,
      lastError: null,
      idempotencyKey: job.idempotencyKey ?? null,
      runAfter: job.runAfter ?? t,
      startedAt: null,
      finishedAt: null,
      createdAt: t,
    };
    this.s.backgroundJobs.push(row);
    return { job: clone(row), created: true };
  }
  async claimJobs(limit: number, now: string) {
    const claimable = this.s.backgroundJobs
      .filter((j) => (j.status === "queued" || j.status === "failed") && j.runAfter <= now && j.attempts < j.maxAttempts)
      .sort((a, b) => a.runAfter.localeCompare(b.runAfter))
      .slice(0, limit);
    for (const j of claimable) {
      j.status = "running";
      j.attempts += 1;
      j.startedAt = now;
    }
    return clone(claimable);
  }
  async completeJob(id: string) {
    const j = this.s.backgroundJobs.find((x) => x.id === id);
    if (j) Object.assign(j, { status: "succeeded", finishedAt: nowIso(), lastError: null });
  }
  async failJob(id: string, error: string, retryAt: string | null) {
    const j = this.s.backgroundJobs.find((x) => x.id === id);
    if (j) Object.assign(j, { status: retryAt ? "failed" : "dead", lastError: error.slice(0, 500), runAfter: retryAt ?? j.runAfter, finishedAt: nowIso() });
  }
  async retryJob(id: string) {
    const j = this.s.backgroundJobs.find((x) => x.id === id);
    if (j) Object.assign(j, { status: "queued", attempts: 0, runAfter: nowIso(), lastError: null });
  }
  async listBackgroundJobs(opts: { status?: BackgroundJob["status"][]; limit?: number } = {}) {
    return clone(
      this.s.backgroundJobs
        .filter((j) => !opts.status || opts.status.includes(j.status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 100),
    );
  }
  async createIngestionRun(run: Parameters<Repository["createIngestionRun"]>[0]) {
    const row = { ...run, id: run.id ?? randomUUID() };
    this.s.ingestionRuns.push(row);
    return clone(row);
  }
  async updateIngestionRun(id: string, patch: Parameters<Repository["updateIngestionRun"]>[1]) {
    const r = this.s.ingestionRuns.find((x) => x.id === id);
    if (r) Object.assign(r, patch);
  }
  async listIngestionRuns(limit = 20) {
    return clone([...this.s.ingestionRuns].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit));
  }

  /* application answers */
  async getAnswers(userId: string) {
    const row = this.s.answers.find((a) => a.userId === userId);
    // Mirrors the column grant Postgres enforces: a plain read never carries EEO answers,
    // so demo mode cannot accidentally be more permissive than production.
    return row ? clone({ ...row, selfIdentification: emptySelfIdentification() }) : null;
  }
  async getSelfIdentification(userId: string) {
    return clone(this.s.answers.find((a) => a.userId === userId)?.selfIdentification ?? null);
  }
  async upsertAnswers(answers: Omit<ApplicationAnswers, "updatedAt">) {
    const row: ApplicationAnswers = { ...clone(answers), updatedAt: nowIso() };
    const i = this.s.answers.findIndex((a) => a.userId === answers.userId);
    if (i >= 0) this.s.answers[i] = row;
    else this.s.answers.push(row);
    // Writes read back through the same redacted shape as getAnswers, so no caller can come
    // to depend on EEO answers arriving from a save.
    return clone({ ...row, selfIdentification: emptySelfIdentification() });
  }
  async patchAnswerSection<K extends AnswerSection>(userId: string, section: K, value: ApplicationAnswers[K]) {
    const current = this.s.answers.find((a) => a.userId === userId) ?? emptyAnswers(userId);
    return this.upsertAnswers({ ...clone(current), [section]: clone(value) });
  }

  /* managed delivery */
  async getDeliveryRun(userId: string, day: string) {
    return clone(this.s.deliveryRuns.find((r) => r.userId === userId && r.day === day) ?? null);
  }
  async getDeliveryRunById(id: string) {
    return (await this.listDeliveryRuns({ limit: 10_000 })).find((r) => r.id === id) ?? null;
  }
  async createDeliveryRun(run: Parameters<Repository["createDeliveryRun"]>[0]) {
    const row = { ...clone(run), id: run.id ?? randomUUID(), createdAt: run.createdAt ?? nowIso() };
    this.s.deliveryRuns.push(row);
    return clone(row);
  }
  async updateDeliveryRun(id: string, patch: Parameters<Repository["updateDeliveryRun"]>[1]) {
    const run = this.s.deliveryRuns.find((r) => r.id === id);
    if (!run) throw new Error("delivery run not found");
    Object.assign(run, patch);
    return clone(run);
  }
  async listDeliveryRuns(query: DeliveryRunQuery = {}) {
    const names = new Map(this.s.users.map((u) => [u.id, u]));
    return this.s.deliveryRuns
      .filter(
        (r) =>
          (!query.userId || r.userId === query.userId) &&
          (!query.day || r.day === query.day) &&
          (!query.since || r.day >= query.since) &&
          (!query.status || query.status.includes(r.status)) &&
          (!query.operatorId || r.operatorId === query.operatorId),
      )
      .sort((a, b) => b.day.localeCompare(a.day) || a.userId.localeCompare(b.userId))
      .slice(0, query.limit ?? 500)
      .map((r): DeliveryRunWithContext => {
        const candidate = names.get(r.userId);
        return {
          ...clone(r),
          candidateName: candidate?.fullName ?? "Unknown",
          candidateEmail: candidate?.email ?? "",
          operatorName: r.operatorId ? names.get(r.operatorId)?.fullName ?? null : null,
        };
      });
  }
  async candidatesNeedingDelivery(day: string, limit: number) {
    const scheduled = new Set(this.s.deliveryRuns.filter((r) => r.day === day).map((r) => r.userId));
    const out: { userId: string; planId: PlanId }[] = [];
    for (const u of this.s.users) {
      if (u.role !== "candidate" || scheduled.has(u.id) || out.length >= limit) continue;
      const sub = this.s.subscriptions.find((x) => x.userId === u.id && (x.status === "active" || x.status === "trialing"));
      if (!sub) continue;
      if (this.s.answers.find((a) => a.userId === u.id)?.delivery.paused) continue;
      out.push({ userId: u.id, planId: sub.planId });
    }
    return out;
  }

  /* partners & referrals */
  async getPartner(id: string) {
    return clone(this.s.partners.find((p) => p.id === id) ?? null);
  }
  async getPartnerByPromoCode(code: string) {
    const c = code.toUpperCase();
    return clone(this.s.partners.find((p) => p.promoCode === c) ?? null);
  }
  async getPartnerByLinkToken(token: string) {
    return clone(this.s.partners.find((p) => p.linkToken === token) ?? null);
  }
  async getPartnerForUser(userId: string) {
    return clone(this.s.partners.find((p) => p.userId === userId) ?? null);
  }
  async listPartners(opts: Parameters<Repository["listPartners"]>[0] = {}) {
    return clone(
      this.s.partners
        .filter((p) => !opts.status || p.status === opts.status)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 200),
    );
  }
  async createPartner(partner: Parameters<Repository["createPartner"]>[0]) {
    const row = { ...clone(partner), id: partner.id ?? randomUUID(), createdAt: partner.createdAt ?? nowIso() };
    if (this.s.partners.some((p) => p.promoCode === row.promoCode)) throw new Error("promo code already in use");
    this.s.partners.push(row);
    return clone(row);
  }
  async updatePartner(id: string, patch: Parameters<Repository["updatePartner"]>[1]) {
    const p = this.s.partners.find((x) => x.id === id);
    if (!p) throw new Error("partner not found");
    Object.assign(p, clone(patch));
    return clone(p);
  }
  async createReferral(referral: Parameters<Repository["createReferral"]>[0]) {
    const row = { ...clone(referral), id: referral.id ?? randomUUID(), createdAt: referral.createdAt ?? nowIso() };
    this.s.referrals.push(row);
    return clone(row);
  }
  async getReferral(partnerId: string, userId: string) {
    return clone(this.s.referrals.find((r) => r.partnerId === partnerId && r.userId === userId) ?? null);
  }
  async listReferrals(opts: Parameters<Repository["listReferrals"]>[0] = {}) {
    return clone(
      this.s.referrals
        .filter((r) => (!opts.partnerId || r.partnerId === opts.partnerId) && (!opts.userId || r.userId === opts.userId) && (!opts.status || opts.status.includes(r.status)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 1000),
    );
  }
  async updateReferral(id: string, patch: Parameters<Repository["updateReferral"]>[1]) {
    const r = this.s.referrals.find((x) => x.id === id);
    if (!r) throw new Error("referral not found");
    Object.assign(r, clone(patch));
    return clone(r);
  }

  /* promo codes */
  async getPromoCode(code: string) {
    return clone(this.s.promoCodes.find((c) => c.code === code.toUpperCase()) ?? null);
  }
  async listPromoCodes(opts: Parameters<Repository["listPromoCodes"]>[0] = {}) {
    const now = nowIso();
    return clone(
      this.s.promoCodes
        .filter((c) => !opts.activeOnly || (c.active && c.startsAt <= now && (!c.expiresAt || c.expiresAt > now)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, opts.limit ?? 200),
    );
  }
  async upsertPromoCode(code: Parameters<Repository["upsertPromoCode"]>[0]) {
    const row = { redemptions: 0, createdAt: nowIso(), ...clone(code), code: code.code.toUpperCase() };
    const i = this.s.promoCodes.findIndex((c) => c.code === row.code);
    if (i >= 0) this.s.promoCodes[i] = { ...this.s.promoCodes[i]!, ...row, redemptions: this.s.promoCodes[i]!.redemptions };
    else this.s.promoCodes.push(row);
    return clone(this.s.promoCodes.find((c) => c.code === row.code)!);
  }
  async redeemPromoCode(code: string) {
    const c = this.s.promoCodes.find((x) => x.code === code.toUpperCase());
    if (!c) return false;
    if (c.maxRedemptions !== null && c.redemptions >= c.maxRedemptions) return false;
    c.redemptions += 1;
    return true;
  }

  /* leads */
  async createLead(lead: Parameters<Repository["createLead"]>[0]) {
    const at = lead.createdAt ?? nowIso();
    const row = { ...clone(lead), id: lead.id ?? randomUUID(), createdAt: at, updatedAt: at };
    this.s.leads.push(row);
    return clone(row);
  }
  async listLeads(query: LeadQuery = {}) {
    const q = query.search?.trim().toLowerCase();
    return clone(
      this.s.leads
        .filter((l) => (!query.status || query.status.includes(l.status)) && (!q || `${l.name} ${l.email} ${l.city}`.toLowerCase().includes(q)))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, query.limit ?? 200),
    );
  }
  async updateLead(id: string, patch: Parameters<Repository["updateLead"]>[1]) {
    const l = this.s.leads.find((x) => x.id === id);
    if (!l) throw new Error("lead not found");
    Object.assign(l, clone(patch), { updatedAt: nowIso() });
    return clone(l);
  }

  /* clients (CRM): file-backed so demo edits survive restarts */
  async listClients(query: ClientQuery = {}) {
    const q = query.search?.trim().toLowerCase();
    return clone(
      crmStore()
        .clients.filter(
          (c) =>
            (!query.status?.length || query.status.includes(c.status)) &&
            (!query.paymentStatus?.length || query.paymentStatus.includes(c.paymentStatus)) &&
            (!q || [c.name, c.email, c.phone, c.company, c.city].some((f) => f.toLowerCase().includes(q))),
        )
        .sort((a, b) => (b.lastInteractionAt ?? b.createdAt).localeCompare(a.lastInteractionAt ?? a.createdAt))
        .slice(0, query.limit ?? 500),
    );
  }
  async getClient(id: string) {
    return clone(crmStore().clients.find((c) => c.id === id) ?? null);
  }
  async getClientByUserId(userId: string) {
    return clone(crmStore().clients.find((c) => c.userId === userId) ?? null);
  }
  async createClient(client: Parameters<Repository["createClient"]>[0]) {
    const createdAt = client.createdAt ?? nowIso();
    const row = { ...client, id: client.id ?? randomUUID(), createdAt, updatedAt: createdAt };
    crmStore().clients.push(row);
    saveCrm();
    return clone(row);
  }
  async updateClient(id: string, patch: Parameters<Repository["updateClient"]>[1]) {
    const c = crmStore().clients.find((x) => x.id === id);
    if (!c) throw new Error("client not found");
    Object.assign(c, patch, { updatedAt: nowIso() });
    saveCrm();
    return clone(c);
  }
  async deleteClient(id: string) {
    const s = crmStore();
    s.clients = s.clients.filter((c) => c.id !== id);
    s.messages = s.messages.filter((m) => m.clientId !== id);
    s.notes = s.notes.filter((n) => n.clientId !== id);
    saveCrm();
  }
  async listClientMessages(opts: { clientId?: string; limit?: number } = {}) {
    const rows = crmStore()
      .messages.filter((m) => !opts.clientId || m.clientId === opts.clientId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return clone(opts.limit ? rows.slice(-opts.limit) : rows);
  }
  async addClientMessage(message: Parameters<Repository["addClientMessage"]>[0]) {
    const s = crmStore();
    const row = { ...message, id: message.id ?? randomUUID(), createdAt: message.createdAt ?? nowIso() };
    s.messages.push(row);
    const c = s.clients.find((x) => x.id === row.clientId);
    if (c) c.lastInteractionAt = row.createdAt;
    saveCrm();
    return clone(row);
  }
  async markClientMessagesRead(clientId: string, at: string, direction: "inbound" | "outbound" = "inbound") {
    let changed = 0;
    for (const m of crmStore().messages) {
      if (m.clientId === clientId && m.direction === direction && !m.readAt) {
        m.readAt = at;
        changed++;
      }
    }
    if (changed) saveCrm();
    return changed;
  }
  async listClientNotes(clientId: string) {
    return clone(
      crmStore()
        .notes.filter((n) => n.clientId === clientId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    );
  }
  async addClientNote(note: Parameters<Repository["addClientNote"]>[0]) {
    const row = { ...note, id: note.id ?? randomUUID(), createdAt: note.createdAt ?? nowIso() };
    crmStore().notes.push(row);
    saveCrm();
    return clone(row);
  }

  /* idempotency & analytics */
  async getIdempotentResponse(key: string) {
    return this.s.idempotency.get(key) ?? null;
  }
  async saveIdempotentResponse(key: string, response: unknown) {
    this.s.idempotency.set(key, response);
  }
  async adminStats(now: string): Promise<AdminStats> {
    const byStatus = Object.fromEntries(APPLICATION_STATUSES.map((s) => [s, 0])) as Record<ApplicationStatus, number>;
    this.s.applications.forEach((a) => byStatus[a.status]++);
    const days = Array.from({ length: 14 }, (_, i) => day(new Date(new Date(now).getTime() - (13 - i) * 86_400_000).toISOString()));
    const count = (dates: string[]) => days.map((d) => ({ date: d, count: dates.filter((x) => day(x) === d).length }));
    const openReviews = this.s.reviews.filter((r) => r.status === "queued" || r.status === "in_review");
    return {
      candidates: this.s.users.filter((u) => u.role === "candidate").length,
      activeJobs: this.s.jobs.filter((j) => j.status === "active").length,
      applications: this.s.applications.length,
      reviewQueue: openReviews.length,
      reviewsOverdue: openReviews.filter((r) => r.slaDueAt < now).length,
      failedJobs: this.s.backgroundJobs.filter((j) => j.status === "failed" || j.status === "dead").length,
      applicationsByStatus: byStatus,
      applicationsPerDay: count(this.s.applications.map((a) => a.createdAt)),
      matchesPerDay: count(this.s.matches.map((m) => m.createdAt)),
      delivery: this.s.deliveryRuns
        .filter((r) => r.day === day(now))
        .reduce(
          (acc, r) => ({
            runs: acc.runs + 1,
            delivered: acc.delivered + (r.status === "delivered" ? 1 : 0),
            short: acc.short + (r.status === "short" ? 1 : 0),
            submitted: acc.submitted + r.submitted,
            target: acc.target + r.target,
          }),
          { runs: 0, delivered: 0, short: 0, submitted: 0, target: 0 },
        ),
      newLeads: this.s.leads.filter((l) => l.status === "new").length,
    };
  }
}
