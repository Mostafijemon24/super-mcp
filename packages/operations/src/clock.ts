export interface Clock {
  now(): number;
  iso(): string;
}

/** Wall clock for production workers. Tests keep using ManualClock. */
export class SystemClock implements Clock {
  now(): number {
    return Date.now();
  }

  iso(): string {
    return new Date(this.now()).toISOString();
  }
}

export function productionClock(): Clock {
  return new SystemClock();
}

export class ManualClock implements Clock {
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
