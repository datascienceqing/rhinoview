/**
 * A per-day call limit, shared by the AI helper and the social scan. Each user of the
 * counter has its own instance and its own limit.
 */

/** Calls a day, counted per New York day. In memory: a restart starts the count again. */
export class DailyCounter {
  private day = '';
  private count = 0;

  constructor(private readonly limit: number, private readonly now: () => number) {}

  /** Counts one call. False when the limit is reached. */
  take(): boolean {
    const today = new Date(this.now() * 1000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
    if (today !== this.day) {
      this.day = today;
      this.count = 0;
    }
    if (this.count >= this.limit) return false;
    this.count++;
    return true;
  }
}
