'use strict';

// 传输速度计：用最近 windowMs 的字节差值算平均速度，避免瞬时抖动
class SpeedMeter {
  constructor({ windowMs = 2500, minSpanSec = 0.3 } = {}) {
    this.windowMs = windowMs;
    this.minSpanSec = minSpanSec;
    this.samples = [];
    this.value = 0;
  }

  reset(bytes = 0, now = Date.now()) {
    this.samples = [{ t: now, bytes }];
    this.value = 0;
    return this.value;
  }

  sample(bytes, now = Date.now()) {
    if (!this.samples.length) this.reset(bytes, now);
    this.samples.push({ t: now, bytes });
    const cutoff = now - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].t < cutoff) {
      this.samples.shift();
    }
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const seconds = Math.max(this.minSpanSec, (last.t - first.t) / 1000);
    this.value = Math.max(0, (last.bytes - first.bytes) / seconds);
    return this.value;
  }

  get speed() {
    return this.value;
  }
}

module.exports = { SpeedMeter };
