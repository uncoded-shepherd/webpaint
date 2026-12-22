/** High word of the 64-bit product of two unsigned 32-bit numbers. */
function mulHigh(a: number, b: number): number {
  const aLow = a & 0xffff;
  const aHigh = a >>> 16;
  const bLow = b & 0xffff;
  const bHigh = b >>> 16;
  const middle = aHigh * bLow + ((aLow * bLow) >>> 16);
  const carry = aLow * bHigh + (middle & 0xffff);
  return (aHigh * bHigh + Math.floor(middle / 65536) + Math.floor(carry / 65536)) >>> 0;
}

/**
 * SplitMix64: the same seed always sprays the same dots, or the tool could not
 * be tested. The 64-bit state is kept as two 32-bit halves because BigInt is
 * too slow for thousands of dots per pointer move.
 */
export class SprayRandom {
  private high: number;
  private low: number;
  private outHigh = 0;
  private outLow = 0;

  constructor(seedHigh = 0x5eed1234, seedLow = 0xabcd0f0f) {
    this.high = seedHigh >>> 0;
    this.low = seedLow >>> 0;
  }

  private step(): void {
    const sum = this.low + 0x7f4a7c15;
    this.low = sum >>> 0;
    this.high = (this.high + 0x9e3779b9 + (sum > 0xffffffff ? 1 : 0)) >>> 0;
    this.outHigh = this.high;
    this.outLow = this.low;
    this.shiftXor(30);
    this.multiply(0xbf58476d, 0x1ce4e5b9);
    this.shiftXor(27);
    this.multiply(0x94d049bb, 0x133111eb);
    this.shiftXor(31);
  }

  private shiftXor(bits: number): void {
    const low = (this.outLow >>> bits) | (this.outHigh << (32 - bits));
    this.outLow = (this.outLow ^ low) >>> 0;
    this.outHigh = (this.outHigh ^ (this.outHigh >>> bits)) >>> 0;
  }

  private multiply(high: number, low: number): void {
    const cross = Math.imul(this.outHigh, low) + Math.imul(this.outLow, high);
    this.outHigh = (mulHigh(this.outLow, low) + cross) >>> 0;
    this.outLow = Math.imul(this.outLow, low) >>> 0;
  }

  /** The next 64 bits, high half first. */
  next(): readonly [number, number] {
    this.step();
    return [this.outHigh, this.outLow];
  }

  /** From 0 up to, but not including, 1, with 53 random bits. */
  unitInterval(): number {
    this.step();
    return (this.outHigh * 0x200000 + (this.outLow >>> 11)) / 0x20000000000000;
  }
}
