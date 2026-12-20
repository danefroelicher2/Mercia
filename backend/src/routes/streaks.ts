import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { getSupabase } from '../services/supabase';

// Streaks: a clock the user names and starts, which counts until they stop
// it. Each run is one row in mercia.streaks (running while ended_at is null);
// restarting ends the current run and starts a new one under the same name.
// "Best" is the longest run ever recorded under that name (case-insensitive),
// the current one included.
// Start and restart take an optional past moment ("at"), for a restart the
// user forgot to log on the day: the old run ends there and the new one
// starts there. It can't be in the future or overlap an earlier run.

const router = Router();
router.use(authenticateToken);

const atField = z.string().datetime({ offset: true }).optional();

const nameSchema = z.object({
  name: z.string().trim().min(1).max(60),
  at: atField,
});

// Optional body: the shipped app restarts with no body at all.
const restartSchema = z.object({ at: atField }).optional();

// A little slack for phone clocks running slightly ahead of the server.
const FUTURE_SLACK_MS = 2 * 60 * 1000;

// The moment to use: "at" if given (checked against now and the earliest
// allowed moment), otherwise now. Returns an error message when invalid.
function resolveAt(at: string | undefined, notBefore: number | null): { iso: string } | { error: string } {
  const now = Date.now();
  if (!at) return { iso: new Date(now).toISOString() };
  const t = Date.parse(at);
  if (Number.isNaN(t)) return { error: 'Invalid date' };
  if (t > now + FUTURE_SLACK_MS) return { error: "That day hasn't happened yet" };
  if (notBefore !== null && t < notBefore) return { error: 'Pick a moment after the current run started' };
  return { iso: new Date(Math.min(t, now)).toISOString() };
}

interface StreakRow {
  id: string;
  name: string;
  started_at: string;
  ended_at: string | null;
}

const runSeconds = (row: StreakRow, now: number) =>
  Math.max(0, Math.floor(((row.ended_at ? Date.parse(row.ended_at) : now) - Date.parse(row.started_at)) / 1000));

async function loadRows(userId: string): Promise<StreakRow[]> {
  const { data, error } = await getSupabase()
    .schema('mercia')
    .from('streaks')
    .select('id, name, started_at, ended_at')
    .eq('user_id', userId)
    .order('started_at', { ascending: true });
  if (error) throw error;
  return (data ?? []) as StreakRow[];
}

// Best run per name, in seconds (the running one counts up to now).
function bestByName(rows: StreakRow[], now: number): Map<string, number> {
  const best = new Map<string, number>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    best.set(key, Math.max(best.get(key) ?? 0, runSeconds(row, now)));
  }
  return best;
}

const withBest = (row: StreakRow, best: Map<string, number>) => ({
  ...row,
  best_seconds: best.get(row.name.trim().toLowerCase()) ?? 0,
});

/**
 * GET /api/streaks
 * Running streaks (longest first) and past runs (most recent first).
 */
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const rows = await loadRows(req.user!.id);
    const now = Date.now();
    const best = bestByName(rows, now);
    const active = rows
      .filter(r => !r.ended_at)
      .sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
      .map(r => withBest(r, best));
    const past = rows
      .filter(r => r.ended_at)
      .sort((a, b) => Date.parse(b.ended_at!) - Date.parse(a.ended_at!))
      .map(r => withBest(r, best));
    res.json({ success: true, data: { active, past, server_time: new Date(now).toISOString() } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/streaks  { name, at? }
 * Start a new streak now, or from a past moment (not before the last run
 * under the same name ended).
 */
router.post('/', validate(nameSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const name: string = req.body.name.trim();
    let notBefore: number | null = null;
    if (req.body.at) {
      const key = name.toLowerCase();
      const same = (await loadRows(userId)).filter(r => r.name.trim().toLowerCase() === key);
      for (const r of same) {
        const end = r.ended_at ? Date.parse(r.ended_at) : Date.now();
        notBefore = Math.max(notBefore ?? 0, end);
      }
    }
    const at = resolveAt(req.body.at, notBefore);
    if ('error' in at) {
      res.status(400).json({ success: false, error: at.error });
      return;
    }
    const { data, error } = await getSupabase()
      .schema('mercia')
      .from('streaks')
      .insert({ user_id: userId, name, started_at: at.iso })
      .select('id, name, started_at, ended_at')
      .single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// End a running streak; returns the ended row, or null if it wasn't running.
async function endRun(userId: string, id: string, atIso?: string): Promise<StreakRow | null> {
  const { data, error } = await getSupabase()
    .schema('mercia')
    .from('streaks')
    .update({ ended_at: atIso ?? new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', userId)
    .is('ended_at', null)
    .select('id, name, started_at, ended_at')
    .maybeSingle();
  if (error) throw error;
  return (data as StreakRow) ?? null;
}

/**
 * POST /api/streaks/:id/stop
 * Stop the clock; the run stays in history.
 */
router.post('/:id/stop', async (req: Request, res: Response): Promise<void> => {
  try {
    const ended = await endRun(req.user!.id, req.params.id);
    if (!ended) {
      res.status(404).json({ success: false, error: 'Streak not found or already stopped' });
      return;
    }
    res.json({ success: true, data: ended });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/streaks/:id/restart  { at? }
 * End the current run and start a fresh one under the same name — now, or
 * at a past moment after the current run started (a restart the user forgot
 * to log on the day).
 */
router.post('/:id/restart', validate(restartSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const { data: run, error: runError } = await getSupabase()
      .schema('mercia')
      .from('streaks')
      .select('id, name, started_at, ended_at')
      .eq('id', req.params.id)
      .eq('user_id', userId)
      .is('ended_at', null)
      .maybeSingle();
    if (runError) throw runError;
    if (!run) {
      res.status(404).json({ success: false, error: 'Streak not found or already stopped' });
      return;
    }
    const at = resolveAt(req.body?.at, Date.parse((run as StreakRow).started_at));
    if ('error' in at) {
      res.status(400).json({ success: false, error: at.error });
      return;
    }
    const ended = await endRun(userId, req.params.id, at.iso);
    if (!ended) {
      res.status(404).json({ success: false, error: 'Streak not found or already stopped' });
      return;
    }
    const { data, error } = await getSupabase()
      .schema('mercia')
      .from('streaks')
      .insert({ user_id: userId, name: ended.name, started_at: at.iso })
      .select('id, name, started_at, ended_at')
      .single();
    if (error) throw error;
    res.json({ success: true, data });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * DELETE /api/streaks/:id
 * Remove a run entirely (for mistakes).
 */
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { error } = await getSupabase()
      .schema('mercia')
      .from('streaks')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) throw error;
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
