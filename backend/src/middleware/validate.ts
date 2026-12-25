import type { ZodType } from 'zod';
import { badRequest } from '../lib/errors.js';

export function parse<T>(schema: ZodType<T>, data: unknown, what = 'данные запроса'): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw badRequest(`Некорректные ${what}`, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

export function parseId(value: unknown, what = 'идентификатор'): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw badRequest(`Некорректный ${what}`);
  }
  return num;
}

export function parseOptionalId(value: unknown, what = 'идентификатор'): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return parseId(value, what);
}
