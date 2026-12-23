import { test, expect, type Page } from "@playwright/test";

// APP_PATH: the page to test (default the site's /; a version's
// /v/<tag>/web.html before it is made current).
const APP = process.env.APP_PATH || "/";

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /Content Security Policy|Refused to|CORS|Cross-Origin/i.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  return errors;
}

async function open(page: Page, query = "") {
  await page.goto(APP + query);
  await expect(page.locator("#boot")).toBeHidden({ timeout: 90_000 });
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
}

async function newGame(page: Page, lexicon?: string) {
  // A computer has the button; a phone has it in the menu.
  const button = page.getByRole("button", { name: "New game" }).first();
  const menu = page.getByRole("button", { name: "Menu" });
  await expect(button.or(menu).first()).toBeVisible();
  if (await button.isVisible()) await button.click();
  else {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("menuitem", { name: "New game" }).click();
  }
  const dialog = page.getByRole("dialog");
  if (lexicon) {
    const input = dialog.getByLabel("Lexicon");
    const option = page.getByRole("option", { name: new RegExp("^" + lexicon) });
    if (test.info().project.use.hasTouch) await input.tap();
    else await input.click();
    await input.fill(lexicon);
    await option.first().dispatchEvent("click");
    await expect(input).toHaveValue(lexicon);
    await expect(option).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "Start" }).click({ timeout: 15_000 });
  await expect(dialog).toBeHidden();
}

test("smoke: boots isolated, new game, moves", async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  await newGame(page);
  await page.getByRole("button", { name: "Generate moves" }).click();
  await expect(page.getByText(/Equity/).first()).toBeVisible();
  await expect(page.locator("table tbody tr").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("sim runs and stops", async ({ page }) => {
  // A sim's table can come a minute after its first rollouts on a runner
  // testing Chrome and WebKit at once.
  test.setTimeout(300_000);
  await open(page);
  await newGame(page);
  await page.getByRole("button", { name: "Simulate" }).click();
  // The first sim may wait on the lexicon's word map (tens of MB) and, on a
  // busy CI runner, on another test's sim.
  await expect(page.getByText(/[\d,]+ rollouts/).first()).toBeVisible({ timeout: 150_000 });
  await expect(page.getByText("Win %").first()).toBeVisible({ timeout: 120_000 });
});

test("CSW24 game", async ({ page }) => {
  await open(page);
  await newGame(page, "CSW24");
  await expect(page.getByText("CSW24").first()).toBeVisible();
  await page.getByRole("button", { name: "Generate moves" }).click();
  await expect(page.locator("table tbody tr").first()).toBeVisible();
});

test("a Woogles game by its id", async ({ page, request }) => {
  const r = await request.post("/api/game_service.GameMetadataService/GetRecentGames", {
    data: { username: "HastyBot", numGames: 50, offset: 0 },
    headers: { "Content-Type": "application/json" },
  });
  expect(r.ok()).toBe(true);
  // A classic game (not WordSmog or another variant HastyBot plays) played
  // out in a common lexicon (fetched quickly, and over on the board: one
  // lost on time shows its player still to play).
  const games: any[] = (await r.json()).game_info ?? [];
  const g = games.find(
    (g) =>
      g.game_end_reason === "STANDARD" &&
      g.game_request?.rules?.variant_name === "classic" &&
      /^(NWL|CSW)/.test(g.game_request?.lexicon ?? ""),
  );
  const id = g?.game_id;
  expect(id, "a classic NWL/CSW game played out among HastyBot's last 50").toBeTruthy();
  await open(page, (APP.includes("?") ? "&" : "?") + "game=woog:" + id);
  // The players' names (on a phone, in the Game tab).
  await expect(page.getByText("HastyBot").first()).toBeAttached();
  await expect(page.getByText("Game over").or(page.getByText(/won|wins/)).first()).toBeAttached();
});

test("the open game survives a reload", async ({ page }) => {
  await open(page);
  await newGame(page);
  await page.getByRole("button", { name: "Generate moves" }).click();
  await expect(page.locator("table tbody tr").first()).toBeVisible();
  // Kept a moment after each edit (web/board.ts); the page reopens it.
  await page.waitForTimeout(2_000);
  await page.reload();
  await expect(page.locator("#boot")).toBeHidden({ timeout: 90_000 });
  await expect(page.getByRole("button", { name: "Generate moves" })).toBeVisible();
});

test("phone layout doesn't scroll sideways", async ({ page }, info) => {
  test.skip(!info.project.use.isMobile);
  await open(page);
  await newGame(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test("API relays only what it should", async ({ request }) => {
  expect((await request.get("/api/game_service.GameMetadataService/GetGCG")).status()).toBe(405);
  const bad = await request.post("/api/analysis_service.AnalysisQueueService/ClaimJob", { data: {}, headers: { "Content-Type": "application/json" } });
  expect(bad.status()).toBe(404);
  const cross = await request.post("/api/user_service.AutocompleteService/GetCompletion", {
    data: { prefix: "has" },
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
  });
  expect(cross.status()).toBe(403);
});

test("headers", async ({ request }) => {
  const r = await request.get("/");
  const h = r.headers();
  expect(h["cross-origin-opener-policy"]).toBe("same-origin");
  expect(h["cross-origin-embedder-policy"]).toBe("require-corp");
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["strict-transport-security"]).toBeTruthy();
});
