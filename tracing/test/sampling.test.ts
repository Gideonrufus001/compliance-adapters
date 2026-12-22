import { DefaultTracer } from '../src/index';

describe('configurable sampling (#827)', () => {
  it('respects sampleRate statistically', () => {
    const tracer = new DefaultTracer({ sampleRate: 0.5 });
    let live = 0;
    const N = 1000;
    for (let i = 0; i < N; i++) {
      const s = tracer.startSpan('op');
      if (s.traceId !== '') live++;
    }
    expect(live).toBeGreaterThan(300);
    expect(live).toBeLessThan(700);
  });

  it('sampleRate 0/1 boundaries', () => {
    expect(new DefaultTracer({ sampleRate: 0 }).startSpan('a').traceId).toBe('');
    expect(new DefaultTracer({ sampleRate: 1 }).startSpan('a').traceId).not.toBe('');
  });

  it('child spans inherit parent decision', () => {
    const tracer = new DefaultTracer({ sampleRate: 1 });
    const unsampledParent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: false };
    expect(tracer.startSpan('child', unsampledParent).traceId).toBe('');
    const sampledParent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true };
    const child = tracer.startSpan('child', sampledParent);
    expect(child.traceId).toBe(sampledParent.traceId);
  });
});

describe('ratio-based sampling (#1066)', () => {
  it('honours sampleRatio statistically at 0.5', () => {
    const tracer = new DefaultTracer({ sampleRatio: 0.5 });
    let live = 0;
    const N = 1000;
    for (let i = 0; i < N; i++) {
      const s = tracer.startSpan('op');
      if (s.traceId !== '') live++;
    }
    expect(live).toBeGreaterThan(300);
    expect(live).toBeLessThan(700);
  });

  it('sampleRatio 0/1 boundaries', () => {
    expect(new DefaultTracer({ sampleRatio: 0 }).startSpan('a').traceId).toBe('');
    expect(new DefaultTracer({ sampleRatio: 1 }).startSpan('a').traceId).not.toBe('');
  });

  it('makes deterministic decisions for the same trace id', () => {
    const tracer = new DefaultTracer({ sampleRatio: 0.5 });
    const parent = { traceId: 'c'.repeat(32), spanId: 'd'.repeat(16), sampled: true };
    const first = tracer.startSpan('op', parent).traceId;
    for (let i = 0; i < 10; i++) {
      expect(tracer.startSpan('op', parent).traceId).toBe(first);
    }
  });

  it('respects incoming sampled=false parent regardless of sampleRatio', () => {
    const tracer = new DefaultTracer({ sampleRatio: 1 });
    const unsampledParent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: false };
    expect(tracer.startSpan('child', unsampledParent).traceId).toBe('');
  });

  it('respects incoming sampled=true parent regardless of sampleRatio', () => {
    const tracer = new DefaultTracer({ sampleRatio: 0 });
    const sampledParent = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true };
    const child = tracer.startSpan('child', sampledParent);
    expect(child.traceId).toBe(sampledParent.traceId);
  });
});