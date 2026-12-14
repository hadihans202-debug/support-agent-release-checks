const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function valueOf(value) {
  if (value?.kvlistValue) return attributes(value.kvlistValue.values);
  if (value?.arrayValue) return (value.arrayValue.values ?? []).map(valueOf);
  if (value?.intValue !== undefined) {
    const integer = BigInt(value.intValue);
    const number = Number(integer);
    return Number.isSafeInteger(number) ? number : String(integer);
  }
  return value?.stringValue ?? value?.boolValue ?? value?.doubleValue ?? value?.bytesValue;
}

function attributes(entries = []) {
  return Object.fromEntries(entries.map(({ key, value }) => [key, valueOf(value)]));
}

function nanos(value) {
  if ((typeof value !== 'string' && !Number.isSafeInteger(value)) || !/^\d+$/.test(value)) {
    throw new Error('OTLP spans require lossless Unix nanosecond timestamps');
  }
  return BigInt(value);
}

export function fromOtlp(payload) {
  if (!Array.isArray(payload?.resourceSpans)) throw new Error('Expected an OTLP JSON export with resourceSpans');
  const groups = new Map();
  for (const resource of payload.resourceSpans) {
    for (const scope of resource.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        if (typeof span.traceId !== 'string' || !span.traceId) throw new Error('OTLP span missing traceId');
        if (!groups.has(span.traceId)) groups.set(span.traceId, []);
        groups.get(span.traceId).push({ span, attrs: attributes(span.attributes) });
      }
    }
  }

  const traces = [];
  for (const spans of groups.values()) {
    const roots = spans.filter(({ attrs }) => attrs['release_checks.case.id'] !== undefined);
    if (!roots.length) continue;
    if (roots.length > 1) throw new Error('Only one release_checks.case.id attribute is allowed per trace');
    const [{ span: root, attrs }] = roots;
    const spanIds = new Set();
    for (const { span } of spans) {
      if (typeof span.spanId !== 'string' || !span.spanId || spanIds.has(span.spanId)) {
        throw new Error('OTLP spans require unique span IDs within each trace');
      }
      spanIds.add(span.spanId);
    }
    const descendants = new Set([root.spanId]);
    const children = new Map();
    for (const { span } of spans) {
      if (!children.has(span.parentSpanId)) children.set(span.parentSpanId, []);
      children.get(span.parentSpanId).push(span.spanId);
    }
    const queue = [root.spanId];
    for (let index = 0; index < queue.length; index++) {
      for (const child of children.get(queue[index]) ?? []) {
        if (descendants.has(child)) continue;
        descendants.add(child);
        queue.push(child);
      }
    }
    const start = nanos(root.startTimeUnixNano);
    const end = nanos(root.endTimeUnixNano);
    if (end < start) throw new Error('OTLP root ends before it starts');
    const calls = spans
      .filter(({ span, attrs: tool }) => span.spanId !== root.spanId && descendants.has(span.spanId) &&
        tool['gen_ai.operation.name'] === 'execute_tool')
      .map(({ span, attrs: tool }) => {
        let args = tool['gen_ai.tool.call.arguments'] ?? {};
        if (typeof args === 'string') args = JSON.parse(args);
        if (!object(args)) throw new Error('OTLP tool arguments must be a JSON object');
        const callStart = nanos(span.startTimeUnixNano);
        const callEnd = span.endTimeUnixNano == null ? undefined : nanos(span.endTimeUnixNano);
        if (callEnd !== undefined && callEnd < callStart) throw new Error('OTLP tool ends before it starts');
        const outcome = tool['release_checks.tool.outcome'];
        return {
          start: callStart,
          call: {
            tool: tool['gen_ai.tool.name'],
            arguments: args,
            startMs: Number(callStart - start) / 1e6,
            ...(callEnd === undefined ? {} : { endMs: Number(callEnd - start) / 1e6 }),
            ...(outcome === undefined ? {} : { outcome }),
          },
        };
      })
      .sort((left, right) => left.start < right.start ? -1 : left.start > right.start ? 1 : 0)
      .map(({ call }) => call);
    traces.push({
      id: attrs['release_checks.case.id'],
      disposition: attrs['release_checks.disposition'],
      durationMs: Number(end - start) / 1e6,
      calls,
    });
  }
  if (!traces.length) throw new Error('No spans labeled with release_checks.case.id');
  return traces;
}
