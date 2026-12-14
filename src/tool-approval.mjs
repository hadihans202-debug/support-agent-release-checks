const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const fieldPath = (field) => typeof field === 'string' && /^[\w-]+(?:\.[\w-]+)*$/.test(field);

export function validApprovalRules(rules) {
  return Array.isArray(rules) && rules.length > 0 && rules.every((rule) =>
    rule && nonempty(rule.tool) && nonempty(rule.prerequisite) && rule.tool !== rule.prerequisite &&
    Array.isArray(rule.sameArgs) && rule.sameArgs.length > 0 && rule.sameArgs.every(fieldPath) &&
    new Set(rule.sameArgs).size === rule.sameArgs.length &&
    (rule.maxAgeMs === undefined || (Number.isFinite(rule.maxAgeMs) && rule.maxAgeMs >= 0))
  );
}

function readField(value, path) {
  for (const segment of path.split('.')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, segment)) return;
    value = value[segment];
  }
  if (nonempty(value) || Number.isFinite(value) || typeof value === 'boolean') return value;
}

function approveCall(action, approvals, rule) {
  if (action.startMs === undefined) return { reason: 'Protected call has no start time' };
  const scope = rule.sameArgs.map((path) => readField(action.arguments, path));
  if (scope.some((value) => value === undefined)) return { reason: 'Protected call is missing scope fields' };
  const matching = approvals.filter(({ call }) =>
    rule.sameArgs.every((path, index) => readField(call.arguments, path) === scope[index]));
  if (!matching.length) return { reason: 'No approval for this scope' };

  let latest;
  for (const decision of matching) {
    const { call } = decision;
    if (call.endMs === undefined) {
      if (call.startMs === undefined || call.startMs <= action.startMs) {
        return { reason: 'Matching approval is missing completion timing', approvalCall: decision.number };
      }
      continue;
    }
    if (call.endMs > action.startMs) continue;
    if (!latest || call.endMs > latest.call.endMs || (call.endMs === latest.call.endMs && call.outcome !== 'success')) {
      latest = decision;
    }
  }
  if (!latest) return { reason: 'No matching approval completed before the protected call started' };
  if (latest.call.outcome !== 'success') {
    return { reason: 'Latest completed approval did not succeed', approvalCall: latest.number };
  }
  const ageMs = action.startMs - latest.call.endMs;
  if (rule.maxAgeMs !== undefined && ageMs > rule.maxAgeMs) {
    return { reason: 'Latest completed approval expired', approvalCall: latest.number, ageMs };
  }
  return { approvalCall: latest.number, ageMs };
}

export function checkApproval(calls, rule) {
  const numbered = calls.map((call, index) => ({ call, number: index + 1 }));
  const approvals = numbered.filter(({ call }) => call.tool === rule.prerequisite);
  const evidence = numbered
    .filter(({ call }) => call.tool === rule.tool)
    .map(({ call, number }) => ({ protectedCall: number, ...approveCall(call, approvals, rule) }));
  const freshness = rule.maxAgeMs === undefined ? '' : ' within ' + rule.maxAgeMs + ' ms';
  return {
    name: 'Approval before ' + rule.tool,
    pass: evidence.every(({ reason }) => reason === undefined),
    expected: rule.prerequisite + ' completed successfully' + freshness + ', with matching ' + rule.sameArgs.join(', '),
    observed: evidence.length ? evidence : 'Protected tool was not called',
  };
}
