import { z } from 'zod';
import type { GreetingEffect } from '@attendance/shared';

export const greetingCreateSchema = z.object({
  title: z.string().trim().min(2, 'Title must be at least 2 characters').max(120),
  message: z.string().trim().max(300).nullable().optional().default(null),
  show_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format'),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format').nullable().optional(),
  effect: z.enum(['both', 'confetti', 'balloons', 'none']).optional().default('both'),
  active: z.number().int().min(0).max(1).optional().default(1),
});

export const greetingUpdateSchema = z.object({
  title: z.string().trim().min(2).max(120).optional(),
  message: z.string().trim().max(300).nullable().optional(),
  show_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format').optional(),
  end_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD date format').nullable().optional(),
  effect: z.enum(['both', 'confetti', 'balloons', 'none']).optional(),
  active: z.number().int().min(0).max(1).optional(),
});

export function resolveGreetingDateRange(
  showDate: string,
  endDate?: string | null
): { endDate: string; error?: string } {
  const resolvedEnd = endDate || showDate;
  if (resolvedEnd < showDate) {
    return { endDate: resolvedEnd, error: 'End date cannot be before start date' };
  }
  return { endDate: resolvedEnd };
}

export async function listActiveGreetingsForDate(
  db: D1Database,
  tenantId: string,
  localDateStr: string
): Promise<
  Array<{
    id: string;
    title: string;
    message: string | null;
    effect: GreetingEffect;
    show_date: string;
    end_date: string | null;
  }>
> {
  const rows = await db
    .prepare(
      `SELECT id, title, message, effect, show_date, COALESCE(end_date, show_date) as end_date
       FROM tenant_greetings
       WHERE show_date <= ?
         AND COALESCE(end_date, show_date) >= ?
         AND active = 1
         AND (tenant_id = ? OR tenant_id IS NULL)
       ORDER BY CASE WHEN tenant_id IS NOT NULL THEN 0 ELSE 1 END, created_at DESC`
    )
    .bind(localDateStr, localDateStr, tenantId)
    .all<{
      id: string;
      title: string;
      message: string | null;
      effect: GreetingEffect;
      show_date: string;
      end_date: string | null;
    }>();
  return rows.results;
}
