export class TokenBucket {
  constructor(capacity, fillRatePerSec) {
    this.capacity = capacity;
    this.fillRate = fillRatePerSec;
    this.tokens = capacity;
    this.lastRefill = 0;
  }
  consume(count, nowMs) {
    // BUG: does not calculate fractional refill from elapsed time
    if (this.tokens >= count) {
      this.tokens -= count;
      return true;
    }
    return false;
  }
}
