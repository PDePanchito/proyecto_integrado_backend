// Escape PostgreSQL LIKE metacharacters before surrounding a literal substring.
export const literalLike = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
