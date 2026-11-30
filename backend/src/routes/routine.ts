import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../middleware/auth';
import { validate } from '../middleware/validation';
import { getStorage } from '../services/merciaCore';
import { getSupabase } from '../services/supabase';
import { addDays, adjustDay, ensureDaysClosed, localDate, recountGoalPoints, removeOneActivity, validZone, weekdayOf, WEEKDAYS } from '../lib/routineYear';

const notepadSchema = z.object({
  content: z.string().max(10000),
});

const router = Router();

// All routes require authentication
router.use(authenticateToken);

// Before any change to the routine, close every finished day with the
// routine as it was (so deleting or editing an item never rewrites a past
// day). Never blocks the request if it fails.
router.use(async (req: Request, _res: Response, next) => {
  if (req.method !== 'GET' && req.user) {
    await ensureDaysClosed(req.user.id, req.header('x-timezone') ?? undefined).catch(err =>
      console.error('[Routine] ensureDaysClosed failed:', err));
  }
  next();
});

// Anytime ticks last until the user's own Sunday→Monday midnight. Before any
// task request, start a new week if this request comes from one: every item
// is unticked once (start_task_week moves the account's marker and unticks in
// one statement, so overlapping requests can't reset twice).
router.use('/tasks', async (req: Request, _res: Response, next) => {
  if (req.user) {
    try {
      const today = localDate(new Date(), validZone(req.header('x-timezone')));
      const monday = addDays(today, -WEEKDAYS.indexOf(weekdayOf(today)));
      const { error } = await getSupabase().schema('mercia').rpc('start_task_week', { p_user: req.user.id, p_monday: monday });
      if (error) throw error;
    } catch (err) {
      console.error('[Routine] start_task_week failed:', err);
    }
  }
  next();
});

function getLocalDateString(timezone?: string): string {
  const now = new Date();
  if (!timezone) return now.toISOString().split('T')[0];
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().split('T')[0];
  }
}

// Validation schemas
const SCHEDULED_TIME = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

const createTaskSchema = z.object({
  text: z.string().min(1).max(500),
  type: z.enum(['today']),
  dayOfWeek: z.enum(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']),
  targetCount: z.number().int().min(1).max(999).optional(),
  timeOfDay: z.enum(['morning', 'afternoon', 'night', 'anytime']).optional(),
  scheduledTime: z.string().regex(SCHEDULED_TIME).nullable().optional(),
});

const updateTaskSchema = z
  .object({
    text: z.string().trim().min(1).max(500).optional(),
    timeOfDay: z.enum(['morning', 'afternoon', 'night', 'anytime']).optional(),
    targetCount: z.number().int().min(1).max(999).optional(),
    // 24h "HH:MM"; null removes the time (item goes back to Anytime)
    scheduledTime: z.string().regex(SCHEDULED_TIME).nullable().optional(),
  })
  .refine(
    b => b.text !== undefined || b.timeOfDay !== undefined || b.targetCount !== undefined || b.scheduledTime !== undefined,
    { message: 'Nothing to update' },
  );

const createGoalSchema = z.object({
  text: z.string().min(1).max(500),
  type: z.enum(['weekly', 'monthly', 'yearly']),
  targetCount: z.number().int().min(1).max(999).optional(),
});

const toggleCompletionSchema = z.object({
  timezone: z.string().optional(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const updateGoalSchema = z
  .object({
    text: z.string().trim().min(1).max(500).optional(),
    targetCount: z.number().int().min(1).max(999).optional(),
  })
  .refine(b => b.text !== undefined || b.targetCount !== undefined, { message: 'Nothing to update' });

const toggleGoalSchema = z.object({
  timezone: z.string().optional(),
});

const reorderSchema = z.object({
  ids: z.array(z.string().min(1)),
});

const quoteInteractionSchema = z.object({
  interaction_type: z.enum(['like', 'dislike', 'none']),
});

// ============================================
// TASK ENDPOINTS (Daily, per-day tasks)
// ============================================

/**
 * POST /api/routine/tasks
 * Create a new task for a specific day
 */
router.post(
  '/tasks',
  validate(createTaskSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { text, type, dayOfWeek } = req.body;

      const { targetCount, timeOfDay, scheduledTime } = req.body;
      const storage = getStorage();
      const task = await storage.createRoutineTask(userId, text, type, dayOfWeek, targetCount, timeOfDay, scheduledTime);

      res.status(201).json({
        success: true,
        data: task,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * GET /api/routine/tasks/:day
 * Get all tasks for a specific day
 */
router.get('/tasks/:day', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const { day } = req.params;

    const validDays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    if (!validDays.includes(day.toLowerCase())) {
      res.status(400).json({
        success: false,
        error: 'Invalid day of week',
      });
      return;
    }

    const storage = getStorage();
    const tasks = await storage.getRoutineTasksForDay(userId, day.toLowerCase());

    res.json({
      success: true,
      data: tasks,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * PATCH /api/routine/tasks/reorder
 * Reorder tasks by providing an ordered array of IDs
 */
router.patch(
  '/tasks/reorder',
  validate(reorderSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      console.log('[Routine] Reorder request body:', JSON.stringify(req.body));
      const userId = req.user!.id;
      const { ids } = req.body;

      const storage = getStorage();
      await storage.reorderRoutineTasks(userId, ids);

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

/**
 * PATCH /api/routine/tasks/:id
 * Toggle task completion
 */
router.patch(
  '/tasks/:id',
  validate(toggleCompletionSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { id } = req.params;
      const { timezone, date } = req.body;
      const today = getLocalDateString(timezone);

      if (date && date > today) {
        res.status(400).json({ success: false, error: 'Cannot log activity for a future date' });
        return;
      }

      const activityDate = date ?? today;

      const storage = getStorage();
      // Countdown tick: decrements current_count, completing at 0. Side-effects
      // below fire only on the completion transition, mirroring the goal endpoint.
      const { task, becameCompleted, becameUncompleted } = await storage.tickRoutineTask(id, userId);

      // Log activity for stats (only on the completion transition)
      if (becameCompleted) {
        try {
          const supabase = getSupabase();

          console.log('[Routine] Inserting activity log for task completion, user:', userId);
          const { error: logError } = await supabase
            .schema('mercia')
            .from('user_activity_log')
            .insert({
              user_id: userId,
              activity_type: 'task_completed',
              activity_date: activityDate,
            });

          if (logError) {
            console.error('[Routine] FAILED to insert task activity log:', logError);
          } else {
            console.log('[Routine] Task activity log inserted successfully');
          }

          // Completion history (daily summaries, yearly stats). Awaited so a
          // past day's stats can be re-counted right after.
          await supabase
            .schema('mercia')
            .from('task_completion_history')
            .upsert(
              {
                user_id: userId,
                task_id: task.id,
                task_text: task.text,
                task_type: task.type,
                day_of_week: task.day_of_week,
                completed: true,
                snapshot_date: activityDate,
              },
              { onConflict: 'user_id,task_id,snapshot_date' }
            )
            .then(({ error }) => {
              if (error) console.error('[Routine] task_completion_history upsert failed:', error);
            });
        } catch (err) {
          console.error('Failed to log task activity:', err);
        }
      } else if (becameUncompleted) {
        // Take back the action logged when it was checked off.
        await removeOneActivity(userId, 'task_completed', activityDate).catch(err =>
          console.error('[Routine] removeOneActivity failed:', err));
        // Remove the history entry when a task is unchecked (awaited, as above).
        const supabase = getSupabase();
        await supabase
          .schema('mercia')
          .from('task_completion_history')
          .delete()
          .eq('user_id', userId)
          .eq('task_id', task.id)
          .eq('snapshot_date', activityDate)
          .then(({ error }) => {
            if (error) console.error('[Routine] task_completion_history delete failed:', error);
          });
      }

      // A past day checked off or un-checked: adjust that closed day by this one item.
      if ((becameCompleted || becameUncompleted) && activityDate < today) {
        await adjustDay(userId, activityDate, task.id, becameCompleted ? 1 : -1).catch(err =>
          console.error('[Routine] adjustDay failed:', err));
      }

      res.json({
        success: true,
        data: task,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * PUT /api/routine/tasks/:id
 * Edit a task's text, time-of-day section, and/or countdown target
 */
router.put(
  '/tasks/:id',
  validate(updateTaskSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { id } = req.params;
      const { text, timeOfDay, targetCount, scheduledTime } = req.body;

      const storage = getStorage();
      const task = await storage.updateRoutineTask(id, userId, {
        text: text?.trim(),
        timeOfDay,
        targetCount,
        scheduledTime,
      });

      res.json({ success: true, data: task });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Fire-and-forget cleanup after tasks are deleted (one or many): drop their
// completion history and remove them from stored summaries' missed lists.
function cleanupDeletedTasks(userId: string, ids: string[]): void {
  const supabase = getSupabase();
  const deleted = new Set(ids);

  supabase
    .schema('mercia')
    .from('task_completion_history')
    .delete()
    .eq('user_id', userId)
    .in('task_id', ids)
    .then(({ error }) => {
      if (error) console.error('[Routine] task_completion_history cleanup failed:', error);
    });

  supabase
    .schema('mercia')
    .from('weekly_summaries')
    .select('id, tasks_missed_frequently')
    .eq('user_id', userId)
    .not('tasks_missed_frequently', 'is', null)
    .then(async ({ data: summaries, error }) => {
      if (error || !summaries) return;
      for (const summary of summaries) {
        const missed = summary.tasks_missed_frequently as any[];
        if (!Array.isArray(missed) || missed.length === 0) continue;
        const filtered = missed.filter((m: any) => !deleted.has(m.task_id));
        if (filtered.length !== missed.length) {
          await supabase
            .schema('mercia')
            .from('weekly_summaries')
            .update({ tasks_missed_frequently: filtered })
            .eq('id', summary.id);
        }
      }
    });
}

const bulkIdsSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(1000),
});

/**
 * POST /api/routine/tasks/bulk-delete
 * Delete many tasks at once (multi-select). Same cleanup as a single delete.
 */
router.post(
  '/tasks/bulk-delete',
  validate(bulkIdsSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { ids } = req.body as { ids: string[] };

      await getStorage().deleteRoutineTasks(ids, userId);
      res.json({ success: true, deleted: ids.length });

      cleanupDeletedTasks(userId, ids);
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

/**
 * POST /api/routine/goals/bulk-delete
 * Delete many goals at once (multi-select). Same as deleting each one.
 */
router.post(
  '/goals/bulk-delete',
  validate(bulkIdsSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { ids } = req.body as { ids: string[] };

      await getStorage().deleteRoutineGoals(ids, userId);
      res.json({ success: true, deleted: ids.length });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

const DAYS_OF_WEEK = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] as const;
const copyDaySchema = z
  .object({ fromDay: z.enum(DAYS_OF_WEEK), toDay: z.enum(DAYS_OF_WEEK) })
  .refine(b => b.fromDay !== b.toDay, { message: 'Pick two different days' });

/**
 * POST /api/routine/tasks/copy-day
 * Replace everything on toDay with an exact copy of fromDay (text, section,
 * time, counter, order; copies start unchecked). The replaced tasks get the
 * same cleanup as a delete.
 */
router.post(
  '/tasks/copy-day',
  validate(copyDaySchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { fromDay, toDay } = req.body;

      const { deletedIds, tasks } = await getStorage().copyRoutineDay(userId, fromDay, toDay);
      res.json({ success: true, data: tasks });

      if (deletedIds.length > 0) cleanupDeletedTasks(userId, deletedIds);
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

/**
 * POST /api/routine/clear
 * Wipe the Routine tab: all tasks on every day, all goals, and the notepads.
 * Completion history (stats, streaks, yearly reviews) is kept. Gym untouched.
 */
router.post('/clear', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    await getStorage().clearRoutine(userId);
    const { error } = await getSupabase().schema('mercia').from('routine_day_notes').delete().eq('user_id', userId);
    if (error) throw error;
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * DELETE /api/routine/tasks/:id
 * Delete a task
 */
router.delete('/tasks/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const storage = getStorage();
    await storage.deleteRoutineTask(id, userId);

    res.json({ success: true, message: 'Task deleted' });

    cleanupDeletedTasks(userId, [id]);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ============================================
// GOAL ENDPOINTS (Weekly/Monthly, shared)
// ============================================

/**
 * POST /api/routine/goals
 * Create a new goal (weekly or monthly)
 */
router.post(
  '/goals',
  validate(createGoalSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { text, type, targetCount } = req.body;

      const storage = getStorage();
      const goal = await storage.createRoutineGoal(userId, text, type, targetCount);

      res.status(201).json({
        success: true,
        data: goal,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * GET /api/routine/goals/weekly
 * Get current week's goals
 */
router.get('/goals/weekly', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;

    const storage = getStorage();
    const goals = await storage.getWeeklyGoals(userId);

    res.json({
      success: true,
      data: goals,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * GET /api/routine/goals/monthly
 * Get current month's goals
 */
router.get('/goals/monthly', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;

    const storage = getStorage();
    const goals = await storage.getMonthlyGoals(userId);

    res.json({
      success: true,
      data: goals,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * GET /api/routine/goals/yearly
 * Get all yearly goals (no reset — persist indefinitely)
 */
router.get('/goals/yearly', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const storage = getStorage();
    const goals = await storage.getYearlyGoals(userId);
    res.json({ success: true, data: goals });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PATCH /api/routine/goals/reorder
 * Reorder goals by providing an ordered array of IDs
 */
router.patch(
  '/goals/reorder',
  validate(reorderSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { ids } = req.body;

      const storage = getStorage();
      await storage.reorderRoutineGoals(userId, ids);

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

/**
 * PATCH /api/routine/goals/:id
 * Toggle goal completion
 */
router.patch(
  '/goals/:id',
  validate(toggleGoalSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { id } = req.params;
      const { timezone } = req.body;

      const storage = getStorage();
      const { goal, becameCompleted, becameUncompleted } = await storage.tickRoutineGoal(id, userId);

      // Log activity for stats (only on the false -> true transition)
      if (becameCompleted) {
        try {
          const supabase = getSupabase();

          // Record the completion BY NAME so reviews and the
          // LLM can reference specific goals ("Run 4x" not "a weekly goal").
          // Mirrors task_completion_history; keyed per goal per local day.
          // Awaited so an immediate un-check finds it.
          await supabase
            .schema('mercia')
            .from('goal_completion_history')
            .upsert(
              {
                user_id: userId,
                goal_id: goal.id,
                goal_text: goal.text,
                goal_type: goal.type,
                completed_date: getLocalDateString(timezone),
              },
              { onConflict: 'user_id,goal_id,completed_date' }
            )
            .then(({ error }) => {
              if (error) console.error('[Routine] goal_completion_history upsert failed:', error);
            });

          console.log('[Routine] Inserting activity log for goal completion, user:', userId);
          // Log the activity
          const { error: logError } = await supabase
            .schema('mercia')
            .from('user_activity_log')
            .insert({
              user_id: userId,
              activity_type: 'goal_completed',
              activity_date: getLocalDateString(timezone),
            });

          if (logError) {
            console.error('[Routine] FAILED to insert goal activity log:', logError);
          } else {
            console.log('[Routine] Goal activity log inserted successfully');
          }

        } catch (err) {
          console.error('Failed to log goal activity:', err);
        }
      } else if (becameUncompleted) {
        // Un-checked: take back its most recent completion — whichever day that
        // was — along with the action it logged, and re-count that day's goal
        // points if the day has already closed.
        try {
          const supabase = getSupabase();
          const { data: last } = await supabase
            .schema('mercia')
            .from('goal_completion_history')
            .select('completed_date')
            .eq('user_id', userId)
            .eq('goal_id', goal.id)
            .order('completed_date', { ascending: false })
            .limit(1);
          const date = last?.[0]?.completed_date as string | undefined;
          if (date) {
            const { error: delErr } = await supabase
              .schema('mercia')
              .from('goal_completion_history')
              .delete()
              .eq('user_id', userId)
              .eq('goal_id', goal.id)
              .eq('completed_date', date);
            if (delErr) console.error('[Routine] goal_completion_history delete failed:', delErr);
            await removeOneActivity(userId, 'goal_completed', date);
            if (date < getLocalDateString(timezone)) await recountGoalPoints(userId, date);
          }
        } catch (err) {
          console.error('[Routine] goal un-complete cleanup failed:', err);
        }
      }

      res.json({
        success: true,
        data: goal,
      });
    } catch (error: any) {
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * DELETE /api/routine/goals/:id
 * Delete a goal
 */
/**
 * PUT /api/routine/goals/:id
 * Edit a goal's text and/or countdown target
 */
router.put(
  '/goals/:id',
  validate(updateGoalSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { id } = req.params;
      const { text, targetCount } = req.body;

      const goal = await getStorage().updateRoutineGoal(id, userId, { text: text?.trim(), targetCount });
      res.json({ success: true, data: goal });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

router.delete('/goals/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const { id } = req.params;

    const storage = getStorage();
    await storage.deleteRoutineGoal(id, userId);

    res.json({
      success: true,
      message: 'Goal deleted',
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// ============================================
// QUOTE INTERACTION ENDPOINTS
// ============================================

/**
 * GET /api/routine/quotes/like-counts
 * Get like counts for all quotes
 */
router.get('/quotes/like-counts', async (req: Request, res: Response): Promise<void> => {
  try {
    const storage = getStorage();
    const likeCounts = await storage.getAllQuoteLikeCounts();

    res.json({
      success: true,
      data: likeCounts,
    });
  } catch (error: any) {
    console.error('[Quote Like Counts] Error:', error);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * GET /api/routine/quotes/user-disliked
 * Get array of quote IDs the user has disliked
 */
router.get('/quotes/user-disliked', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;

    const storage = getStorage();
    const dislikedQuoteIds = await storage.getUserDislikedQuotes(userId);

    res.json({
      success: true,
      data: dislikedQuoteIds,
    });
  } catch (error: any) {
    console.error('[User Disliked Quotes] Error:', error);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

/**
 * POST /api/routine/quotes/:quoteId/interact
 * Create or update user's interaction with a quote
 */
router.post(
  '/quotes/:quoteId/interact',
  validate(quoteInteractionSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const quoteId = parseInt(req.params.quoteId);
      const { interaction_type } = req.body;

      const storage = getStorage();

      // Upsert interaction
      await storage.upsertQuoteInteraction(userId, quoteId, interaction_type);

      // Get updated like count
      const likeCount = await storage.getQuoteLikeCount(quoteId);

      res.json({
        success: true,
        data: {
          quoteId,
          interaction_type,
          likeCount,
        },
      });
    } catch (error: any) {
      console.error('[Quote Interaction] Error:', error);
      res.status(500).json({
        success: false,
        error: error.message,
      });
    }
  }
);

/**
 * GET /api/routine/quotes/:quoteId/user-interaction
 * Get current user's interaction with a specific quote
 */
router.get('/quotes/:quoteId/user-interaction', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const quoteId = parseInt(req.params.quoteId);

    const storage = getStorage();
    const interaction = await storage.getUserQuoteInteraction(userId, quoteId);

    res.json({
      success: true,
      data: {
        quoteId,
        interaction_type: interaction || 'none',
      },
    });
  } catch (error: any) {
    console.error('[User Quote Interaction] Error:', error);
    res.status(500).json({
      success: false,
      error: error.message,
    });
  }
});

// ============================================
// NOTEPAD ENDPOINTS
// ============================================

/**
 * GET /api/routine/notepad
 * Fetch the user's persistent notepad content
 */
router.get('/notepad', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const supabase = getSupabase();

    const { data, error } = await supabase
      .schema('mercia')
      .from('routine_notepad')
      .select('content')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) throw error;

    res.json({ success: true, data: { content: data?.content ?? '' } });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/routine/notepad
 * Upsert the user's notepad content
 */
router.put(
  '/notepad',
  validate(notepadSchema),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const userId = req.user!.id;
      const { content } = req.body;
      const supabase = getSupabase();

      const { error } = await supabase
        .schema('mercia')
        .from('routine_notepad')
        .upsert({ user_id: userId, content, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });

      if (error) throw error;

      res.json({ success: true });
    } catch (error: any) {
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// ============================================
// DAY NOTES — one notepad per day of the current week
// ============================================
// The Routine tab's notepad belongs to the day picked in its week calendar.
// A new week starts empty: loading a week deletes every note from before its
// Monday. Dates are the user's local calendar dates (YYYY-MM-DD), sent by the
// app. (The old single notepad above stays for 2.0/2.1 apps.)

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dayNoteSchema = z.object({ content: z.string().max(10000) });

// A week start the app could really send: a Monday within 8 days of now.
// Stops a bad clock from deleting notes it shouldn't.
function plausibleWeekStart(date: string): boolean {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.getUTCDay() !== 1) return false;
  return Math.abs(d.getTime() - Date.now()) <= 8 * 86400_000;
}

function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * GET /api/routine/day-notes?weekStart=YYYY-MM-DD
 * This week's notes as { "YYYY-MM-DD": content }. Deletes older weeks' notes.
 */
router.get('/day-notes', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const weekStart = String(req.query.weekStart ?? '');
    if (!isoDate.safeParse(weekStart).success || !plausibleWeekStart(weekStart)) {
      res.status(400).json({ success: false, error: 'weekStart must be this week\'s Monday (YYYY-MM-DD)' });
      return;
    }
    const sb = getSupabase().schema('mercia');
    const { error: delError } = await sb.from('routine_day_notes').delete().eq('user_id', userId).lt('note_date', weekStart);
    if (delError) throw delError;
    const { data, error } = await sb
      .from('routine_day_notes')
      .select('note_date, content')
      .eq('user_id', userId)
      .gte('note_date', weekStart)
      .lte('note_date', addDaysIso(weekStart, 6));
    if (error) throw error;
    const notes: Record<string, string> = {};
    for (const row of data ?? []) notes[row.note_date] = row.content;
    res.json({ success: true, data: notes });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * PUT /api/routine/day-notes/:date
 * Save one day's note. Empty text removes it.
 */
router.put('/day-notes/:date', validate(dayNoteSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const date = req.params.date;
    if (!isoDate.safeParse(date).success) {
      res.status(400).json({ success: false, error: 'date must be YYYY-MM-DD' });
      return;
    }
    const { content } = req.body as { content: string };
    const sb = getSupabase().schema('mercia');
    const { error } = content.length === 0
      ? await sb.from('routine_day_notes').delete().eq('user_id', userId).eq('note_date', date)
      : await sb
          .from('routine_day_notes')
          .upsert({ user_id: userId, note_date: date, content, updated_at: new Date().toISOString() }, { onConflict: 'user_id,note_date' });
    if (error) throw error;
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// ============================================
// SUMMARY DATA ENDPOINT
// ============================================

/**
 * GET /api/routine/summary-data
 * Returns the current week's Today item completion stats.
 * total_possible = full Mon–Sun week (all 7 days).
 * total_completed = completions recorded from Mon through today only.
 * "Today items" = tasks with type 'today'.
 */
router.get('/summary-data', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user!.id;
    const supabase = getSupabase();

    const timezone = typeof req.query.timezone === 'string' ? req.query.timezone : undefined;
    const todayStr = getLocalDateString(timezone);
    const fullWeekDates = getFullWeekDates(todayStr);       // Mon–Sun
    const datesUpToToday = getWeekDatesUpToToday(todayStr); // Mon–today

    // Current month start (based on this week's Monday)
    const thisMonday = new Date(fullWeekDates[0] + 'T12:00:00Z');
    const currentMonthStart = `${thisMonday.getUTCFullYear()}-${String(thisMonday.getUTCMonth() + 1).padStart(2, '0')}-01`;

    const [
      { data: allTasks, error: tasksError },
      { data: completions, error: compError },
      { data: weeklyRows },
      { data: monthlyRows },
    ] = await Promise.all([
      supabase
        .schema('mercia')
        .from('routine_tasks')
        .select('id, day_of_week')
        .eq('user_id', userId)
        .eq('type', 'today'),
      supabase
        .schema('mercia')
        .from('task_completion_history')
        .select('task_id, snapshot_date')
        .eq('user_id', userId)
        .gte('snapshot_date', datesUpToToday[0])
        .lte('snapshot_date', datesUpToToday[datesUpToToday.length - 1])
        .eq('completed', true),
      supabase
        .schema('mercia')
        .from('weekly_routine_stats')
        .select('week_start, week_end, total_possible, total_completed, percentage')
        .eq('user_id', userId)
        .gte('week_start', currentMonthStart)
        .order('week_start', { ascending: false }),
      supabase
        .schema('mercia')
        .from('monthly_routine_stats')
        .select('year, month, total_possible, total_completed, percentage')
        .eq('user_id', userId)
        .order('year', { ascending: false })
        .order('month', { ascending: false }),
    ]);

    if (tasksError) throw tasksError;
    if (compError) throw compError;

    const completedSet = new Set(
      (completions || []).map((c: any) => `${c.task_id}::${c.snapshot_date}`)
    );

    const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    let totalPossible = 0;
    let totalCompleted = 0;

    for (const dateStr of fullWeekDates) {
      const d = new Date(dateStr + 'T12:00:00Z');
      const dowName = DAY_NAMES[d.getUTCDay()];
      const tasksForDay = (allTasks || []).filter((t: any) => t.day_of_week === dowName);
      totalPossible += tasksForDay.length;
      for (const task of tasksForDay as any[]) {
        if (completedSet.has(`${task.id}::${dateStr}`)) {
          totalCompleted++;
        }
      }
    }

    const percentage = totalPossible > 0 ? Math.round((totalCompleted / totalPossible) * 100) : 0;

    res.json({
      success: true,
      data: {
        current_week: {
          total_possible: totalPossible,
          total_completed: totalCompleted,
          percentage,
          week_start: fullWeekDates[0],
          week_end: fullWeekDates[fullWeekDates.length - 1],
        },
        weeks: weeklyRows || [],
        months: monthlyRows || [],
      },
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Returns all 7 dates for the Mon–Sun week containing todayStr
function getFullWeekDates(todayStr: string): string[] {
  const ref = new Date(todayStr + 'T12:00:00Z');
  const utcDay = ref.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const daysFromMonday = utcDay === 0 ? 6 : utcDay - 1;
  const monday = new Date(ref);
  monday.setUTCDate(ref.getUTCDate() - daysFromMonday);
  const dates: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday);
    d.setUTCDate(monday.getUTCDate() + i);
    dates.push(d.toISOString().split('T')[0]);
  }
  return dates;
}

// Returns all dates from Monday of the current week through today (inclusive)
function getWeekDatesUpToToday(todayStr: string): string[] {
  const end = new Date(todayStr + 'T12:00:00Z');
  const utcDay = end.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const daysFromMonday = utcDay === 0 ? 6 : utcDay - 1;
  const dates: string[] = [];
  for (let i = daysFromMonday; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    dates.push(d.toISOString().split('T')[0]);
  }
  return dates;
}

export default router;
