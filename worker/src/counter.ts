// The site's explanations used per day: in all, and by address (a hash of
// it, for the day: the addresses aren't kept). One Durable Object holds the
// counts in its SQLite, so every request sees the same ones. Days older
// than yesterday go.

import { DurableObject } from "cloudflare:workers";
import type { Limits, Refusal } from "./explain";

export class ExplainCounter extends DurableObject {
  constructor(state: DurableObjectState, env: unknown) {
    super(state, env as never);
    this.ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, who TEXT NOT NULL, requests INTEGER NOT NULL DEFAULT 0, tokens INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, who))",
    );
  }

  private row(day: string, who: string): { requests: number; tokens: number } {
    const r = this.ctx.storage.sql.exec("SELECT requests, tokens FROM usage WHERE day = ? AND who = ?", day, who).toArray()[0];
    return { requests: Number(r?.requests ?? 0), tokens: Number(r?.tokens ?? 0) };
  }

  private add(day: string, who: string, requests: number, tokens: number) {
    this.ctx.storage.sql.exec(
      "INSERT INTO usage (day, who, requests, tokens) VALUES (?, ?, ?, ?) ON CONFLICT (day, who) DO UPDATE SET requests = requests + excluded.requests, tokens = tokens + excluded.tokens",
      day, who, requests, tokens,
    );
  }

  // Counts a request if it is within the limits; else says whose are met.
  reserve(day: string, ip: string, lim: Limits): Refusal | null {
    const all = this.row(day, "*");
    if (all.requests >= lim.dailyRequests || all.tokens >= lim.dailyTokens) return { scope: "site" };
    const mine = this.row(day, ip);
    if (mine.requests >= lim.ipDailyRequests || mine.tokens >= lim.ipDailyTokens) return { scope: "ip" };
    this.add(day, "*", 1, 0);
    this.add(day, ip, 1, 0);
    this.ctx.storage.sql.exec("DELETE FROM usage WHERE day < date(?, '-1 day')", day);
    return null;
  }

  // The tokens a request used, once it is over.
  settle(day: string, ip: string, tokens: number): void {
    if (tokens > 0) {
      this.add(day, "*", 0, tokens);
      this.add(day, ip, 0, tokens);
    }
  }
}
