/** 提供可控时间源，供涉及超时、同步和日期的测试复用。 */

export class ControllableClock {
  private timeMs: number;

  constructor(initialTime: Date) {
    this.timeMs = initialTime.getTime();
  }

  now(): Date {
    return new Date(this.timeMs);
  }

  setTime(time: Date): void {
    this.timeMs = time.getTime();
  }

  advanceMinutes(minutes: number): void {
    this.timeMs += minutes * 60_000;
  }
}
