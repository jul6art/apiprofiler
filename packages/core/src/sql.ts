/**
 * Normalizes a query so that two executions of the same query with other values compare equal:
 * literals become `?`, lists of values become a single `?`, and white space is collapsed.
 * Placeholders (`$1`, `?`, `:name`) are kept as they are.
 */
export function normalizeQuery(statement: string): string {
  return statement
    .replace(/'(?:[^'\\]|\\.|'')*'/g, '?')
    .replace(/(?<![\w$:])-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\b/gi, '?')
    .replace(/\b(?:true|false)\b/gi, '?')
    .replace(/\(\s*\?(?:\s*,\s*\?)+\s*\)/g, '(?)')
    .replace(/\(\s*\$\d+(?:\s*,\s*\$\d+)+\s*\)/g, '(?)')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Redacts the parameters bound to sensitive columns: `password = $2`, `token = ?`, and the
 * columns of `INSERT INTO t (a, password) VALUES ($1, $2)`. Positional parameters carry no name,
 * so the statement is the only way to know what they hold.
 */
export function redactQueryParams(
  statement: string,
  params: readonly unknown[],
  isSensitiveKey: (key: string) => boolean,
  replacement: unknown,
): unknown[] {
  const output = [...params];
  for (const index of sensitiveParamPositions(statement, isSensitiveKey)) {
    if (index >= 0 && index < output.length) output[index] = replacement;
  }
  return output;
}

/** The positions, from 0, of the parameters a statement binds to sensitive columns. */
export function sensitiveParamPositions(
  statement: string,
  isSensitiveKey: (key: string) => boolean,
): number[] {
  const positions = new Set<number>();
  let questionMarks = 0;
  const placeholderIndex = (placeholder: string): number => {
    if (placeholder === '?') return questionMarks++;
    return Number(placeholder.slice(1)) - 1;
  };

  // Walk the placeholders in order, so that `?` gets its position.
  const comparison = /([\w."`]+)\s*(?:=|<>|!=|\bLIKE\b|\bIN\b\s*\(?)\s*(\$\d+|\?)|(\$\d+|\?)/gi;
  for (const match of statement.matchAll(comparison)) {
    const column = match[1];
    const placeholder = match[2] ?? match[3];
    if (placeholder === undefined) continue;
    const index = placeholderIndex(placeholder);
    if (column !== undefined && isSensitiveKey(unquote(column))) positions.add(index);
  }

  const insert = /\binsert\s+into\s+[\w."`]+\s*\(([^)]*)\)\s*values\s*\(([^)]*)\)/i.exec(statement);
  if (insert !== null) {
    const columns = (insert[1] ?? '').split(',').map((column) => unquote(column.trim()));
    const values = (insert[2] ?? '').split(',').map((value) => value.trim());
    let questionIndex = statement.slice(0, insert.index).split('?').length - 1;
    values.forEach((value, position) => {
      const column = columns[position];
      let index: number | undefined;
      if (/^\$\d+$/.test(value)) index = Number(value.slice(1)) - 1;
      else if (value === '?') index = questionIndex++;
      if (index !== undefined && column !== undefined && isSensitiveKey(column))
        positions.add(index);
    });
  }
  return [...positions];
}

function unquote(identifier: string): string {
  const last = identifier.split('.').pop() ?? identifier;
  return last.replace(/^["`]|["`]$/g, '');
}
