import { DefaultTracer, extractTraceContext } from '../src/index';

describe('W3C traceparent propagation (#825)', () => {
  it('header follows W3C format and round-trips', () => {
    const tracer = new DefaultTracer();
    const span = tracer.startSpan('op');
    const header = tracer.injectContext({ traceId: span.traceId, spanId: span.spanId });
    expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
    const ctx = extractTraceContext({ traceparent: header });
    expect(ctx).toEqual({ traceId: span.traceId, spanId: span.spanId, sampled: true });
    const child = tracer.startSpan('child', ctx);
    expect(child.traceId).toBe(span.traceId);
  });

  it('can be disabled (no header extracted)', () => {
    expect(extractTraceContext({})).toBeUndefined();
    expect(extractTraceContext({ traceparent: 'bogus' })).toBeUndefined();
  });

  it('parses the sampled flag from traceparent trace-flags', () => {
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const spanId = 'b7ad6b7169203331';

    const sampledCtx = extractTraceContext({
      traceparent: `00-${traceId}-${spanId}-01`,
    });
    expect(sampledCtx).toEqual({ traceId, spanId, sampled: true });

    const unsampledCtx = extractTraceContext({
      traceparent: `00-${traceId}-${spanId}-00`,
    });
    expect(unsampledCtx).toEqual({ traceId, spanId, sampled: false });
  });

  it('propagates trace id for sampled contexts and keeps unsampled children unsampled', () => {
    const tracer = new DefaultTracer();
    const traceId = '0af7651916cd43dd8448eb211c80319c';
    const spanId = 'b7ad6b7169203331';

    const sampledCtx = extractTraceContext({
      traceparent: `00-${traceId}-${spanId}-01`,
    });
    expect(sampledCtx).toBeDefined();
    const sampledChild = tracer.startSpan('sampled-child', sampledCtx);
    expect(sampledChild.traceId).toBe(traceId);
    expect(sampledChild.sampled).toBe(true);

    const unsampledCtx = extractTraceContext({
      traceparent: `00-${traceId}-${spanId}-00`,
    });
    expect(unsampledCtx).toBeDefined();
    const unsampledChild = tracer.startSpan('unsampled-child', unsampledCtx);
    expect(unsampledChild.traceId).toBe(traceId);
    expect(unsampledChild.sampled).toBe(false);
  });
});