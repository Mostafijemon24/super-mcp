export class ManualClock {
  value = Date.parse("2026-10-04T00:00:00.000Z");

  now(): number {
    return this.value;
  }

  iso(): string {
    return new Date(this.value).toISOString();
  }

  advance(ms: number): void {
    this.value += ms;
  }
}
