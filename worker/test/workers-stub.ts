// "cloudflare:workers" for the tests, which run in Node.
export class DurableObject {
  ctx: unknown;
  constructor(ctx: unknown) {
    this.ctx = ctx;
  }
}
