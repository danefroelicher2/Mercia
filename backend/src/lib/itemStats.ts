import { getSupabase } from '../services/supabase';
import { addDays, localDate, validZone, weekdayOf, WEEKDAYS } from './routineYear';

// Stats → Routine: lifetime completion % per Anytime item and per weekly
// goal, grouped by name (case-insensitive), with counters giving partial
// credit: Run x3 done 3/3 one week and 1/3 the next = 4 of 6 = 67%.
//
//   - Finished weeks come from mercia.item_week_stats (saved when Anytime
//     ticks reset at the user's own Monday midnight — start_task_week — and
//     when weekly goals reset on Monday morning — snapshot_weekly_goals).
//   - The current week counts as soon as something is ticked, so a week
//     just begun doesn't drag the number down.
//   - Only items that exist now are listed; deleting one removes its line,
//     and re-adding the same name picks its history back up.

export interface ItemStat {
  label: string;
  done: number; // ticks, lifetime
  target: number; // ticks possible, lifetime
  pct: number | null; // done / target, null before any week counts
  weeks: number; // weeks counted
}

interface Row { id: string; text: string; completed: boolean; current_count: number; target_count: number }

const key = (text: string) => text.trim().toLowerCase();
const doneOf = (r: Row) => (r.completed ? r.target_count : Math.max(0, r.target_count - r.current_count));

export async function itemStats(userId: string, tz: string | undefined): Promise<{ anytime: ItemStat[]; weekly: ItemStat[] }> {
  const sb = getSupabase().schema('mercia');

  // A new week may have started since the last task request: close it first,
  // so last week's ticks are saved, not shown as this week's.
  const today = localDate(new Date(), validZone(tz));
  const monday = addDays(today, -WEEKDAYS.indexOf(weekdayOf(today)));
  const reset = await sb.rpc('start_task_week', { p_user: userId, p_monday: monday });
  if (reset.error) throw reset.error;

  const [tasksRes, goalsRes, histRes] = await Promise.all([
    sb.from('routine_tasks').select('id, text, completed, current_count, target_count').eq('user_id', userId).eq('type', 'today'),
    sb.from('routine_goals').select('id, text, completed, current_count, target_count').eq('user_id', userId).eq('type', 'weekly'),
    sb.from('item_week_stats').select('kind, item_key, item_id, week_start, done, target').eq('user_id', userId),
  ]);
  for (const r of [tasksRes, goalsRes, histRes]) if (r.error) throw r.error;

  const build = (kind: 'anytime' | 'weekly', live: Row[]): ItemStat[] => {
    const byKey = new Map<string, ItemStat & { weekKeys: Set<string> }>();
    for (const r of live) {
      const k = key(r.text);
      if (!byKey.has(k)) byKey.set(k, { label: r.text.trim(), done: 0, target: 0, pct: null, weeks: 0, weekKeys: new Set() });
    }
    for (const h of histRes.data ?? []) {
      if (h.kind !== kind) continue;
      const s = byKey.get(h.item_key);
      if (!s) continue; // deleted: not listed
      s.done += h.done;
      s.target += h.target;
      s.weekKeys.add(h.week_start);
    }
    // This week, once anything is ticked.
    for (const r of live) {
      const d = doneOf(r);
      if (d === 0) continue;
      const s = byKey.get(key(r.text))!;
      s.done += d;
      s.target += Math.max(1, r.target_count);
      s.weekKeys.add('current');
    }
    return Array.from(byKey.values())
      .map(({ weekKeys, ...s }) => ({ ...s, weeks: weekKeys.size, pct: s.target > 0 ? Math.min(1, s.done / s.target) : null }))
      .sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.label.localeCompare(b.label));
  };

  return {
    anytime: build('anytime', (tasksRes.data ?? []) as Row[]),
    weekly: build('weekly', (goalsRes.data ?? []) as Row[]),
  };
}
