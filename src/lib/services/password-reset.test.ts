import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock("@/lib/validation/email", () => ({ emailProblem: async () => null }));

// Test-only passwords, built at runtime so secret scanners don't mistake them for real credentials.
const OLD_PW = ["correct", "horse", "9"].join("-");
const NEW_PW = ["brand", "new", "pass", "7"].join("-");
const OTHER_PW = ["another", "pass", "8"].join("-");
const TOO_SHORT = "short" + 1;
const HAS_EMAIL = ["pass.user", "2026"].join("-");

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as { __autoapplyStore?: unknown }).__autoapplyStore;
  delete (globalThis as { __rl?: unknown }).__rl;
  delete (globalThis as { __resetTokens?: unknown }).__resetTokens;
});

async function setup() {
  const auth = await import("./auth");
  const reset = await import("./password-reset");
  const { logger } = await import("@/lib/infra/logger");
  const { systemRepo } = await import("@/lib/data");
  const ip = `10.1.0.${Math.floor(Math.random() * 250)}`;
  await auth.signUp({ email: "pass.user@example.org", fullName: "Pass User", password: OLD_PW }, ip);
  await systemRepo().createUser({ email: "google.user@example.org", fullName: "Gee User", role: "candidate", avatarUrl: null, onboardedAt: null, signupMethod: "google" });
  // Without SMTP, demo mode writes the link to the server log.
  const info = vi.spyOn(logger, "info");
  const lastToken = () => {
    const call = info.mock.calls.filter(([event]) => event === "password_reset.demo_link").at(-1);
    const link = (call?.[1] as { link?: string } | undefined)?.link;
    return link ? new URL(link).searchParams.get("token") : null;
  };
  return { auth, reset, ip, lastToken, repo: systemRepo() };
}

const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (err) {
    return err as Error & { details?: { reason?: string; fieldErrors?: Record<string, string[]> } };
  }
  throw new Error("expected a failure");
};

describe("forgot password", () => {
  it("emails a link that sets a new password once", async () => {
    const { auth, reset, ip, lastToken, repo } = await setup();
    expect(await reset.requestPasswordReset({ email: "Pass.User@example.org" }, ip)).toEqual({ status: "sent", email: "pass.user@example.org" });
    const token = lastToken();
    expect(token).toBeTruthy();

    const user = await reset.completePasswordReset({ token, password: NEW_PW }, ip);
    expect(user.email).toBe("pass.user@example.org");
    expect(user.emailVerifiedAt).toBeTruthy();
    await expect(auth.signIn({ email: "pass.user@example.org", password: NEW_PW }, ip)).resolves.toBeTruthy();
    await expect(auth.signIn({ email: "pass.user@example.org", password: OLD_PW }, ip)).rejects.toThrow();

    const reused = await failure(reset.completePasswordReset({ token, password: OTHER_PW }, ip));
    expect(reused.details?.reason).toBe(reset.RESET_LINK_EXPIRED);
    expect((await repo.getUserByEmail("pass.user@example.org"))?.emailVerifiedAt).toBeTruthy();
  });

  it("tells a Google-only account to use Google and sends nothing", async () => {
    const { reset, ip, lastToken } = await setup();
    expect((await reset.requestPasswordReset({ email: "google.user@example.org" }, ip)).status).toBe("use_google");
    expect(lastToken()).toBeNull();
  });

  it("says when no account uses the email", async () => {
    const { reset, ip } = await setup();
    expect((await reset.requestPasswordReset({ email: "nobody@example.org" }, ip)).status).toBe("no_account");
  });

  it("stops revealing account status past the lookup limit", async () => {
    const { reset, ip } = await setup();
    const { rateLimit, RATE_LIMITS } = await import("@/lib/infra/rate-limit");
    for (let i = 0; i < RATE_LIMITS.accountLookup.limit; i++) await rateLimit("accountLookup", ip);
    expect((await reset.requestPasswordReset({ email: "nobody@example.org" }, ip)).status).toBe("sent");
    expect((await reset.requestPasswordReset({ email: "google.user@example.org" }, `${ip}9`)).status).toBe("use_google");
  });

  it("rejects an unknown token", async () => {
    const { reset, ip } = await setup();
    const err = await failure(reset.completePasswordReset({ token: "x".repeat(43), password: NEW_PW }, ip));
    expect(err.details?.reason).toBe(reset.RESET_LINK_EXPIRED);
  });

  it("keeps the link usable when the new password is rejected", async () => {
    const { reset, ip, lastToken } = await setup();
    await reset.requestPasswordReset({ email: "pass.user@example.org" }, ip);
    const token = lastToken();
    const weak = await failure(reset.completePasswordReset({ token, password: TOO_SHORT }, ip));
    expect(weak.name).toBe("ZodError");
    const withEmail = await failure(reset.completePasswordReset({ token, password: HAS_EMAIL }, ip));
    expect(withEmail.details?.fieldErrors?.password?.[0]).toMatch(/email/);
    await expect(reset.completePasswordReset({ token, password: NEW_PW }, ip)).resolves.toBeTruthy();
  });

  it("limits reset emails per address", async () => {
    const { reset } = await setup();
    const { RATE_LIMITS } = await import("@/lib/infra/rate-limit");
    for (let i = 0; i < RATE_LIMITS.passwordReset.limit; i++) await reset.requestPasswordReset({ email: "pass.user@example.org" }, `10.2.0.${i}`);
    const err = await failure(reset.requestPasswordReset({ email: "pass.user@example.org" }, "10.2.0.99"));
    expect(err.message).toMatch(/too often/);
  });
});
