import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { demoSignIn } from "./helpers";

/**
 * A job the candidate cannot legally take: it never reaches the match list (it is capped at 35 and
 * matches below 40 are not saved), but opening it directly still shows why. Demo mode only, because
 * it relies on the deterministic seed ids.
 */

/** Same scheme as seedId() in src/lib/seed/ids.ts. */
function seedId(key: string) {
  const h = createHash("sha1").update(`autoapply:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${h.slice(18, 20)}-${h.slice(20, 32)}`;
}

// "Senior Software Engineer, Detection": remote for the US only, and the listing says it will not
// sponsor. The demo candidate is an Indian citizen with no US work rights.
const INELIGIBLE_JOB = seedId("job:arclight-sfe");

test.describe("eligibility", () => {
  test.skip(!!process.env.E2E_SEED_PASSWORD, "relies on demo-mode seed ids");

  test("keeps a job the candidate cannot take out of the match list", async ({ page }) => {
    await demoSignIn(page, "Candidate");
    await page.goto("/jobs");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(page.locator(`a[href="/jobs/${INELIGIBLE_JOB}"]`)).toHaveCount(0);
  });

  test("still explains that job when it is opened directly", async ({ page }) => {
    await demoSignIn(page, "Candidate");
    await page.goto(`/jobs/${INELIGIBLE_JOB}`);
    await expect(page.getByText("Senior Software Engineer, Detection").first()).toBeVisible();
    await expect(page.getByText("Not eligible").first()).toBeVisible();
    await expect(page.getByText(/Blocked on eligibility/).first()).toBeVisible();
  });
});
