import type { FieldRuleIssue } from './field-rules';
import type { NewFieldContext } from './new-field-checks';
import type { NewFieldSpec } from './new-field-registry';

// The contract check of one new field value: shape first (D55), then its write check (D53).
const shapeIssue = (field: string, message: string): FieldRuleIssue => ({ code: 'CONTRACT_SHAPE', field, severity: 'REJECT', message });

export function checkNewFieldValue(spec: NewFieldSpec, value: unknown, ctx: NewFieldContext = {}): FieldRuleIssue[] {
  if (spec.shape === 'list' && !Array.isArray(value)) return [shapeIssue(spec.key, `${spec.key}: a list is expected`)];
  const items = spec.shape === 'list' ? (value as unknown[]) : [value];
  if (items.length === 0) return [shapeIssue(spec.key, `${spec.key}: the list is empty`)];
  const parsed: unknown[] = [];
  const issues: FieldRuleIssue[] = [];
  items.forEach((item, i) => {
    const result = spec.schema.safeParse(item);
    if (result.success) parsed.push(result.data);
    else {
      const where = spec.shape === 'list' ? `${spec.key}[${i}]` : spec.key;
      issues.push(shapeIssue(spec.key, `${where}: ${result.error.issues.map((x) => `${x.path.join('.')} ${x.message}`.trim()).join('; ')}`));
    }
  });
  if (issues.length) return issues;
  return spec.check(spec.shape === 'list' ? parsed : parsed[0], ctx);
}
