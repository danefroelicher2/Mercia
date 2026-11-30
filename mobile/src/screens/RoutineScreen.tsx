import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Alert,
  RefreshControl,
  LayoutAnimation,
  Keyboard,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../context/AuthContext';
import { useRoutinePreferences } from '../context/RoutinePreferencesContext';
import api from '../services/api';
import { RoutineGoal, RoutineTask, DayOfWeek } from '../types/routine';
import ActionMenu, { ActionMenuItem } from '../components/ActionMenu';
import RoutineSettingsSheet from '../components/RoutineSettingsSheet';
import GoalCard from '../components/GoalCard';
import NotepadCard from '../components/NotepadCard';
import { byCounter, sameCountNeighbor } from '../utils/byCounter';
import AnytimeCard from '../components/AnytimeCard';
import { parseCountSuffix, textOnColor, withAlpha } from '../utils/timeOfDay';

type GoalType = 'weekly' | 'monthly' | 'yearly';
import QuoteCard from '../components/QuoteCard';
import { QUOTES } from '../data/quotes';
import GymScreen from './GymScreen';
import StreaksScreen from './StreaksScreen';
import ScreenHeader from '../components/ScreenHeader';
import { useDrawer } from '../context/DrawerContext';
import { useTimeOfDayAccent } from '../hooks/useTimeOfDayAccent';
import { Ionicons } from '@expo/vector-icons';
import { getNextMonday, formatTimeLeftLong, shouldShowUrgent } from '../utils/weeklyReset';
import { daysLeftLabel, monthInfo, weekInfo, yearInfo } from '../utils/periodProgress';

const colors = {
  screenBg: '#0D0D0D',
  cardBg: '#161616',
  inputBg: '#1F1F1F',
  textPrimary: '#E8E8E8',
  textSecondary: '#888',
  textTertiary: '#666',
  primary: '#1D9E75',
  border: '#232323',
  success: '#1D9E75',
};

const DAYS: DayOfWeek[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const getCalendarDateForDay = (day: DayOfWeek): string => {
  const today = new Date();
  const mondayOffset = today.getDay() === 0 ? -6 : 1 - today.getDay();
  const dayIndex = DAYS.indexOf(day); // DAYS = ['monday','tuesday',...,'sunday']
  const target = new Date(today);
  target.setDate(today.getDate() + mondayOffset + dayIndex);
  const yyyy = target.getFullYear();
  const mm = String(target.getMonth() + 1).padStart(2, '0');
  const dd = String(target.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const DAY_NAMES: Record<DayOfWeek, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
};

// "Wednesday, Sep 23" for a day of the current week.
const headerDateLabel = (day: DayOfWeek): string => {
  const [y, m, d] = getCalendarDateForDay(day).split('-').map(Number);
  const month = new Date(y, m - 1, d).toLocaleString('en-US', { month: 'short' });
  return `${DAY_NAMES[day]}, ${month} ${d}`;
};

// Goal cards remember whether they were left open or folded, so the tab
// opens the way this person uses it. First run: Weekly and Monthly open,
// Yearly folded.
const GOAL_EXPANDED_KEY = 'routine_goal_expanded';
const DEFAULT_GOAL_EXPANDED: Record<GoalType, boolean> = { weekly: true, monthly: true, yearly: false };

const RoutineScreen: React.FC = () => {
  const { user } = useAuth();
  const prefs = useRoutinePreferences();
  const { showWeekly, showMonthly, showYearly, showNotepad, showLongTermNotepad } = prefs;

  // Drawer state
  // Routine / Gym / Streaks, picked from the app-wide side drawer.
  const { section: activeSection } = useDrawer();
  // The header + on Streaks opens its add sheet.
  const [streakAddRequest, setStreakAddRequest] = useState(0);
  // The whole area (Routine, Gym, Streaks) takes the color of the current
  // part of the day.
  const { accent } = useTimeOfDayAccent();
  const themed = useMemo(() => makeThemedStyles(accent), [accent]);

  // State
  // The week calendar's picked day (shown in the header); today on focus.
  const [selectedDay, setSelectedDay] = useState<DayOfWeek>('monday');
  const selectedDayRef = useRef(selectedDay);
  selectedDayRef.current = selectedDay;
  // Anytime items for the picked day (no times; tap to tick, x3 counters).
  const [tasks, setTasks] = useState<RoutineTask[]>([]);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  // Items typed in before the server answered: client id → server id.
  const pendingTaskIds = useRef<Map<string, Promise<string | null>>>(new Map());
  // Per-item queue of ticks waiting on the server (never dropped, in order).
  const tickChains = useRef<Map<string, Promise<void>>>(new Map());
  const queuedTicks = useRef<Map<string, number>>(new Map());
  const [weeklyGoals, setWeeklyGoals] = useState<RoutineGoal[]>([]);
  const [monthlyGoals, setMonthlyGoals] = useState<RoutineGoal[]>([]);
  const [yearlyGoals, setYearlyGoals] = useState<RoutineGoal[]>([]);




  const [settingsVisible, setSettingsVisible] = useState(false);

  // Multi-select (goals): ids picked for a bulk delete; cleared on delete,
  // "Deselect", or turning the mode off.
  const multiSelect = prefs.multiSelect;
  const [selected, setSelected] = useState<Map<string, 'task' | 'goal'>>(new Map());
  const selectedIds = useMemo(() => new Set(selected.keys()), [selected]);
  const [bulkMenuVisible, setBulkMenuVisible] = useState(false);
  useEffect(() => {
    if (!multiSelect) setSelected(new Map());
  }, [multiSelect]);
  const [refreshing, setRefreshing] = useState(false);


  const [goalExpanded, setGoalExpanded] = useState<Record<GoalType, boolean>>(DEFAULT_GOAL_EXPANDED);
  useEffect(() => {
    AsyncStorage.getItem(GOAL_EXPANDED_KEY)
      .then(raw => {
        if (raw) setGoalExpanded(prev => ({ ...prev, ...JSON.parse(raw) }));
      })
      .catch(() => {});
  }, []);
  const toggleGoalExpanded = (type: GoalType) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setGoalExpanded(prev => {
      const next = { ...prev, [type]: !prev[type] };
      AsyncStorage.setItem(GOAL_EXPANDED_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  };

  // Countdown state
  // Weekly reset countdown ("2d 5h left"); also ticks the goal cards'
  // progress bars forward every minute.
  const [weeklyCountdown, setWeeklyCountdown] = useState({ text: '', urgent: false });

  // Quote state - only need disliked IDs for rotation filtering
  const [dislikedQuoteIds, setDislikedQuoteIds] = useState<number[]>([]);

  // Routine preferences (which goal sections to show)

  // Notepad: one per day of this week, keyed by local date (YYYY-MM-DD).
  // The notepad shows the day picked in the week calendar. A new week starts
  // empty — the server drops last week's notes when this week is loaded.
  const [dayNotes, setDayNotes] = useState<Record<string, string>>({});
  // Each day's unsaved text waits a second before saving (per day, so
  // switching days never drops the last few keystrokes).
  const noteSaves = useRef<Map<string, { timer: ReturnType<typeof setTimeout>; text: string }>>(new Map());
  // The long-term notepad (gear toggle, off by default): never reset. Saved
  // as the account's single notepad (the one 2.0/2.1 apps show).
  const [longTermNote, setLongTermNote] = useState('');
  const longTermSave = useRef<{ timer: ReturnType<typeof setTimeout>; text: string } | null>(null);

  // Notepad: keep the cursor in view while typing, like Notes. The notepad
  // grows inside this page's scroll view, which iOS never scrolls to the
  // cursor, so the page does it: NotepadCard reports the cursor's line, and
  // if that line is under the keyboard (or above the top) the page scrolls.
  const pageScroll = useRef<ScrollView>(null);
  const pageScrollY = useRef(0);
  const pageHeight = useRef(0);
  const keyboardOverlap = useRef(0); // how much of the page the keyboard covers
  // Which notepad has the cursor ('day' or 'longTerm'), if either.
  const notepadFocused = useRef<'day' | 'longTerm' | null>(null);
  const notepadCaret = useRef<{ top: number; bottom: number } | null>(null);

  const keepCaretVisible = useCallback(() => {
    const caret = notepadCaret.current;
    if (!notepadFocused.current || !caret || !pageScroll.current) return;
    const margin = 34; // a line and a bit of room, as Notes leaves
    const visible = pageHeight.current - keyboardOverlap.current;
    if (visible <= 0) return;
    let target: number | null = null;
    if (caret.bottom + margin > pageScrollY.current + visible) target = caret.bottom + margin - visible;
    else if (caret.top - margin < pageScrollY.current) target = Math.max(0, caret.top - margin);
    if (target === null) return;
    pageScrollY.current = target;
    pageScroll.current.scrollTo({ y: target, animated: true });
  }, []);

  const onNotepadCaret = useCallback((top: number, bottom: number) => {
    notepadCaret.current = { top, bottom };
    keepCaretVisible();
  }, [keepCaretVisible]);

  // Where the keyboard's top edge is against the page.
  useEffect(() => {
    const measure = (keyboardTop: number) => {
      // ScrollView's type omits it, but the native view has measureInWindow.
      (pageScroll.current as unknown as View | null)?.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        keyboardOverlap.current = Math.max(0, y + h - keyboardTop);
        keepCaretVisible();
      });
    };
    const shown = Keyboard.addListener('keyboardDidShow', e => measure(e.endCoordinates.screenY));
    const changed = Keyboard.addListener('keyboardDidChangeFrame', e => measure(e.endCoordinates.screenY));
    const hidden = Keyboard.addListener('keyboardDidHide', () => { keyboardOverlap.current = 0; });
    return () => { shown.remove(); changed.remove(); hidden.remove(); };
  }, [keepCaretVisible]);
  const tickingGoalIds = useRef<Set<string>>(new Set());
  // Goals: hold menu, in-place editing, and client ids for goals typed in
  // before the server has answered.
  const [editingGoalId, setEditingGoalId] = useState<string | null>(null);
  const [goalMenu, setGoalMenu] = useState<{ title: string; items: ActionMenuItem[] }>({ title: '', items: [] });
  const [goalMenuVisible, setGoalMenuVisible] = useState(false);
  const pendingGoalIds = useRef<Map<string, Promise<string | null>>>(new Map());

  const availableQuotes = useMemo(() => {
    const filtered = QUOTES.filter(q => !dislikedQuoteIds.includes(q.id));
    return filtered.length > 0 ? filtered : QUOTES;
  }, [dislikedQuoteIds]);

  const currentQuote = useMemo(() => {
    const today = new Date();
    const dayOfYear = Math.floor(
      (today.getTime() - new Date(today.getFullYear(), 0, 0).getTime()) / 86400000
    );
    const index = dayOfYear % availableQuotes.length;
    return availableQuotes[index];
  }, [availableQuotes]);

  // Weekly countdown; ticking every minute also re-renders the goal cards'
  // progress and the header date.
  useEffect(() => {
    const updateCountdowns = () => {
      const now = new Date();
      const weeklyMs = getNextMonday().getTime() - now.getTime();
      setWeeklyCountdown({ text: formatTimeLeftLong(weeklyMs), urgent: shouldShowUrgent(weeklyMs) });
    };
    updateCountdowns();
    const interval = setInterval(updateCountdowns, 60000);
    return () => clearInterval(interval);
  }, []);

  // Recompute today's actual day-of-week every time this tab gains focus.
  // Tab screens don't necessarily remount between app sessions (backgrounding,
  // resuming, or just switching tabs and back can all leave this screen's
  // state intact), so a mount-only calculation can go stale — e.g. opening
  // the app on Wednesday after last using it the previous Monday would
  // otherwise keep Monday highlighted.
  useFocusEffect(useCallback(() => {
    const today = new Date().getDay(); // 0 = Sunday, 1 = Monday, etc.
    const dayIndex = today === 0 ? 6 : today - 1; // Convert to Mon=0, Tue=1, ..., Sun=6
    setSelectedDay(DAYS[dayIndex]);
    // Same day as before: still reload, in case a new week unticked things.
    if (DAYS[dayIndex] === selectedDayRef.current) loadTasks(DAYS[dayIndex]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []));

  // Reload this week's notes each time this tab gains focus (a new week
  // comes back empty). Text still waiting to save is kept over the server's.
  useFocusEffect(useCallback(() => {
    api.get('/api/routine/day-notes', { params: { weekStart: getCalendarDateForDay('monday') } })
      .then(res => {
        if (!res.data.success) return;
        const loaded: Record<string, string> = { ...res.data.data };
        noteSaves.current.forEach((pending, date) => { loaded[date] = pending.text; });
        setDayNotes(loaded);
      })
      .catch(() => {});
    api.get('/api/routine/notepad')
      .then(res => {
        if (res.data.success && !longTermSave.current) setLongTermNote(res.data.data.content);
      })
      .catch(() => {});
  }, []));

  // Load disliked quotes on mount
  useEffect(() => {
    const loadDisliked = async () => {
      try {
        const response = await api.get('/api/routine/quotes/user-disliked');
        if (response.data.success) {
          setDislikedQuoteIds(response.data.data);
        }
      } catch (error) {
        console.error('[RoutineScreen] Error loading disliked quotes:', error);
      }
    };
    loadDisliked();
  }, []);

  const saveNote = (date: string, text: string) => {
    noteSaves.current.delete(date);
    api.put(`/api/routine/day-notes/${date}`, { content: text }).catch(() => {});
  };

  const saveLongTermNote = (text: string) => {
    longTermSave.current = null;
    api.put('/api/routine/notepad', { content: text }).catch(() => {});
  };

  const handleLongTermChange = (text: string) => {
    setLongTermNote(text);
    if (longTermSave.current) clearTimeout(longTermSave.current.timer);
    longTermSave.current = { text, timer: setTimeout(() => saveLongTermNote(text), 1000) };
  };

  // Leaving the screen: save anything still waiting.
  useEffect(() => {
    const saves = noteSaves.current;
    return () => {
      saves.forEach((pending, date) => {
        clearTimeout(pending.timer);
        saveNote(date, pending.text);
      });
      const longTerm = longTermSave.current;
      if (longTerm) {
        clearTimeout(longTerm.timer);
        saveLongTermNote(longTerm.text);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedDate = getCalendarDateForDay(selectedDay);
  // A new day's notepad mounts fresh; the old one's focus doesn't carry over.
  useEffect(() => {
    if (notepadFocused.current === 'day') notepadFocused.current = null;
  }, [selectedDate]);

  const handleNotepadChange = (text: string) => {
    const date = selectedDate;
    setDayNotes(prev => ({ ...prev, [date]: text }));
    const pending = noteSaves.current.get(date);
    if (pending) clearTimeout(pending.timer);
    noteSaves.current.set(date, { text, timer: setTimeout(() => saveNote(date, text), 1000) });
  };

  useEffect(() => {
    if (user) loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const loadData = async () => {
    try {
      await Promise.all([
        loadWeeklyGoals(),
        loadMonthlyGoals(),
        loadYearlyGoals(),
      ]);
    } catch (error) {
      console.error('[RoutineScreen] Error loading data:', error);
    }
  };

  // Only applies if that day is still the one showing when it answers.
  const loadTasks = async (day: DayOfWeek = selectedDayRef.current) => {
    try {
      const response = await api.get(`/api/routine/tasks/${day}`);
      if (response.data.success && selectedDayRef.current === day) setTasks(response.data.data);
    } catch (error) {
      console.error('[RoutineScreen] Error loading Anytime items:', error);
    }
  };

  useEffect(() => {
    if (!user) return;
    setEditingTaskId(null);
    loadTasks(selectedDay);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, selectedDay]);

  const loadWeeklyGoals = async () => {
    try {
      const response = await api.get('/api/routine/goals/weekly');
      if (response.data.success) {
        setWeeklyGoals(response.data.data);
      }
    } catch (error) {
      console.error('[RoutineScreen] Error loading weekly goals:', error);
    }
  };

  const loadMonthlyGoals = async () => {
    try {
      const response = await api.get('/api/routine/goals/monthly');
      if (response.data.success) {
        setMonthlyGoals(response.data.data);
      }
    } catch (error) {
      console.error('[RoutineScreen] Error loading monthly goals:', error);
    }
  };

  const loadYearlyGoals = async () => {
    try {
      const response = await api.get('/api/routine/goals/yearly');
      if (response.data.success) {
        setYearlyGoals(response.data.data);
      }
    } catch (error) {
      console.error('[RoutineScreen] Error loading yearly goals:', error);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([loadData(), loadTasks()]);
    setRefreshing(false);
  };

  // ============================================
  // MULTI-SELECT + CLEAR ALL
  // ============================================

  const toggleSelected = (id: string, kind: 'task' | 'goal') => {
    setSelected(prev => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, kind);
      return next;
    });
  };

  // Hold on a selected item: the only action offered is deleting the whole
  // selection (per spec: multi-select is for deletion only).
  const openBulkMenu = () => {
    if (selected.size > 0) setBulkMenuVisible(true);
  };

  // Last chance before a multi-select deletion.
  const confirmDeleteSelected = () => {
    const count = selected.size;
    if (count === 0) return;
    Alert.alert(
      count > 1 ? `Delete ${count} items?` : 'Delete this item?',
      "This can't be undone.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: handleDeleteSelected },
      ],
    );
  };

  const handleDeleteSelected = async () => {
    const entries = Array.from(selected.entries());
    const goalIds = (await Promise.all(entries.filter(([, k]) => k === 'goal').map(([id]) => resolveGoalId(id)))).filter(
      (id): id is string => !!id,
    );
    const taskIds = (await Promise.all(entries.filter(([, k]) => k === 'task').map(([id]) => resolveTaskId(id)))).filter(
      (id): id is string => !!id,
    );
    const doomed = new Set(entries.map(([id]) => id));

    setTasks(prev => prev.filter(t => !doomed.has(t.id)));
    setWeeklyGoals(prev => prev.filter(g => !doomed.has(g.id)));
    setMonthlyGoals(prev => prev.filter(g => !doomed.has(g.id)));
    setYearlyGoals(prev => prev.filter(g => !doomed.has(g.id)));
    setSelected(new Map());

    try {
      await Promise.all([
        goalIds.length > 0 ? api.post('/api/routine/goals/bulk-delete', { ids: goalIds }) : null,
        taskIds.length > 0 ? api.post('/api/routine/tasks/bulk-delete', { ids: taskIds }) : null,
      ]);
    } catch (error) {
      console.error('[RoutineScreen] Bulk delete failed:', error);
      Alert.alert("Couldn't delete", 'Some items may not have been deleted. Your list has been refreshed.');
      loadData();
      loadTasks();
    }
  };

  // Gear → Copy a day: replace each target day's Anytime list with an exact
  // copy of fromDay's (one server call per day, in order) and show the
  // result. Copies start unticked.
  const handleCopyDay = async (fromDay: DayOfWeek, toDays: DayOfWeek[]) => {
    const dayLabel = (d: DayOfWeek) => d.charAt(0).toUpperCase() + d.slice(1);
    const done: DayOfWeek[] = [];
    let currentDayCopy: RoutineTask[] | null = null;
    for (const toDay of toDays) {
      try {
        const response = await api.post('/api/routine/tasks/copy-day', { fromDay, toDay });
        done.push(toDay);
        if (toDay === selectedDayRef.current) currentDayCopy = response.data.data;
      } catch (error) {
        console.error(`[RoutineScreen] Copy ${fromDay} → ${toDay} failed:`, error);
        Alert.alert(
          "Couldn't finish copying",
          done.length > 0
            ? `${done.map(dayLabel).join(', ')} ${done.length === 1 ? 'was' : 'were'} replaced; ${dayLabel(toDay)} and any after it weren't. Try again for the rest.`
            : 'Nothing was changed. Check your connection and try again.',
        );
        if (done.length > 0) loadTasks();
        throw error; // keeps the copy window open
      }
    }
    if (currentDayCopy) {
      // The items that were showing are gone; drop any that were selected.
      const replaced = new Set(tasks.map(t => t.id));
      setSelected(prev => {
        let changed = false;
        const next = new Map(prev);
        replaced.forEach(id => { if (next.delete(id)) changed = true; });
        return changed ? next : prev;
      });
      setTasks(currentDayCopy);
    } else {
      setSelectedDay(toDays[0]); // show the first copied day
    }
  };

  const handleClearAll = async () => {
    try {
      await api.post('/api/routine/clear');
    } catch (error) {
      console.error('[RoutineScreen] Clear all failed:', error);
      Alert.alert("Couldn't clear", 'Nothing was deleted. Check your connection and try again.');
      throw error; // keeps the settings sheet open
    }
    // A pending note save would otherwise write old text back.
    noteSaves.current.forEach(pending => clearTimeout(pending.timer));
    noteSaves.current.clear();
    if (longTermSave.current) clearTimeout(longTermSave.current.timer);
    longTermSave.current = null;
    setLongTermNote('');
    setWeeklyGoals([]);
    setMonthlyGoals([]);
    setYearlyGoals([]);
    setTasks([]);
    setDayNotes({});
    setSelected(new Map());
  };

  // ============================================
  // ANYTIME HANDLERS
  // Every change shows at once, then saves (Render can be slow to wake).
  // ============================================

  const resolveTaskId = async (id: string): Promise<string | null> => {
    const pending = pendingTaskIds.current.get(id);
    return pending ? pending : id;
  };

  const handleCreateTask = (raw: string) => {
    const parsed = parseCountSuffix(raw);
    if (!parsed.text) return;
    const targetCount = parsed.targetCount ?? 1;
    const day = selectedDay;
    const clientId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const optimistic: RoutineTask = {
      id: clientId,
      user_id: user?.id ?? '',
      text: parsed.text,
      type: 'today',
      day_of_week: day,
      completed: false,
      target_count: targetCount,
      current_count: targetCount,
      time_of_day: 'anytime',
      created_at: new Date().toISOString(),
    };
    setTasks(prev => [...prev, optimistic]);

    const request = (async (): Promise<string | null> => {
      try {
        const response = await api.post('/api/routine/tasks', {
          text: parsed.text,
          type: 'today',
          dayOfWeek: day,
          targetCount,
          timeOfDay: 'anytime',
        });
        const saved: RoutineTask = response.data.data;
        // Keep anything changed locally in the meantime; take the real id.
        setTasks(prev => prev.map(t => (t.id === clientId ? { ...t, id: saved.id, user_id: saved.user_id, created_at: saved.created_at } : t)));
        setEditingTaskId(prev => (prev === clientId ? saved.id : prev));
        setSelected(prev => {
          if (!prev.has(clientId)) return prev;
          const next = new Map(prev);
          next.delete(clientId);
          next.set(saved.id, 'task');
          return next;
        });
        return saved.id;
      } catch (error) {
        console.error('[RoutineScreen] Error adding Anytime item:', error);
        setTasks(prev => prev.filter(t => t.id !== clientId));
        Alert.alert("Couldn't save", `"${parsed.text}" wasn't saved. Check your connection and try again.`);
        return null;
      }
    })();
    pendingTaskIds.current.set(clientId, request);
  };

  // Tap: count down to done; tapping a done item steps it back up one (the
  // server's rule). Taps on one item go to the server in order, and its
  // answer is applied once the last queued tap is back, so quick taps never
  // flicker.
  const handleToggleTask = (taskId: string) => {
    setTasks(prev => prev.map(t => {
      if (t.id !== taskId) return t;
      const newCount = t.current_count > 0 ? t.current_count - 1 : Math.min(t.current_count + 1, t.target_count);
      return { ...t, current_count: newCount, completed: newCount === 0 };
    }));
    const day = selectedDay;
    queuedTicks.current.set(taskId, (queuedTicks.current.get(taskId) ?? 0) + 1);
    const previous = tickChains.current.get(taskId) ?? Promise.resolve();
    tickChains.current.set(taskId, previous.then(() => sendTick(taskId, day)));
  };

  const sendTick = async (taskId: string, day: DayOfWeek) => {
    let saved: RoutineTask | null = null;
    let failed = false;
    try {
      const serverId = await resolveTaskId(taskId);
      if (!serverId) return;
      const body: { timezone: string; date?: string } = { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone };
      // A past day of this week is ticked on its own date.
      const date = getCalendarDateForDay(day);
      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (date < today) body.date = date;
      const response = await api.patch(`/api/routine/tasks/${serverId}`, body);
      if (response.data.success) saved = response.data.data;
    } catch (error) {
      console.error('[RoutineScreen] Error ticking Anytime item:', error);
      failed = true;
    } finally {
      const left = (queuedTicks.current.get(taskId) ?? 1) - 1;
      if (left > 0) {
        queuedTicks.current.set(taskId, left);
      } else {
        queuedTicks.current.delete(taskId);
        tickChains.current.delete(taskId);
        if (failed) {
          if (selectedDayRef.current === day) loadTasks(day);
        } else if (saved) {
          const updated = saved;
          setTasks(prev => prev.map(t => (t.id === taskId
            ? { ...t, completed: updated.completed, current_count: updated.current_count, target_count: updated.target_count }
            : t)));
        }
      }
    }
  };

  const handleDeleteTask = async (task: RoutineTask) => {
    setTasks(prev => prev.filter(t => t.id !== task.id));
    setSelected(prev => {
      if (!prev.has(task.id)) return prev;
      const next = new Map(prev);
      next.delete(task.id);
      return next;
    });
    const serverId = await resolveTaskId(task.id);
    if (!serverId) return;
    try {
      await api.delete(`/api/routine/tasks/${serverId}`);
    } catch (error) {
      console.error('[RoutineScreen] Error deleting Anytime item:', error);
      Alert.alert("Couldn't delete", 'Pull down to refresh and try again.');
      loadTasks();
    }
  };

  // Apply a text and/or count change locally, then save it.
  const updateTask = async (task: RoutineTask, changes: { text?: string; targetCount?: number }) => {
    // A new count re-sorts the list (biggest counter first): slide it there.
    if (changes.targetCount !== undefined) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setTasks(prev => prev.map(t => {
      if (t.id !== task.id) return t;
      const next = { ...t };
      if (changes.text !== undefined) next.text = changes.text;
      if (changes.targetCount !== undefined) {
        const tapsDone = t.target_count - t.current_count;
        next.target_count = changes.targetCount;
        next.current_count = Math.max(0, changes.targetCount - tapsDone);
        next.completed = next.current_count === 0;
      }
      return next;
    }));
    const serverId = await resolveTaskId(task.id);
    if (!serverId) return;
    try {
      const response = await api.put(`/api/routine/tasks/${serverId}`, changes);
      const saved: RoutineTask = response.data.data;
      setTasks(prev => prev.map(t => (t.id === task.id
        ? { ...t, target_count: saved.target_count, current_count: saved.current_count, completed: saved.completed }
        : t)));
    } catch (error) {
      console.error('[RoutineScreen] Error updating Anytime item:', error);
      Alert.alert("Couldn't save", "That change didn't save. Pull down to refresh and try again.");
    }
  };

  // Commit an in-place edit. Clearing the text deletes it; "Run x3" sets a
  // 3-tap counter.
  const handleTaskEditDone = (task: RoutineTask, raw: string) => {
    setEditingTaskId(null);
    if (!raw.trim()) {
      handleDeleteTask(task);
      return;
    }
    const parsed = parseCountSuffix(raw);
    const changes: { text?: string; targetCount?: number } = {};
    if (parsed.text !== task.text) changes.text = parsed.text;
    if (parsed.targetCount !== null && parsed.targetCount !== task.target_count) changes.targetCount = parsed.targetCount;
    if (changes.text === undefined && changes.targetCount === undefined) return;
    updateTask(task, changes);
  };

  const promptTaskCount = (task: RoutineTask) => {
    Alert.prompt(
      'How many times?',
      'Each tap counts one down. Set 1 for a regular checkbox.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save',
          onPress: (value?: string) => {
            const parsed = parseInt(value ?? '', 10);
            if (!Number.isFinite(parsed)) return;
            const count = Math.min(999, Math.max(1, parsed));
            if (count !== task.target_count) updateTask(task, { targetCount: count });
          },
        },
      ],
      'plain-text',
      String(task.target_count),
      'number-pad',
    );
  };

  // Swap with the neighbor of the same count (lists are sorted by counter),
  // then save the whole shown order.
  const handleMoveTask = async (task: RoutineTask, direction: -1 | 1) => {
    const list = byCounter(tasks);
    const other = sameCountNeighbor(list, task.id, direction);
    if (!other) return;
    const a = list.findIndex(t => t.id === task.id);
    const b = list.findIndex(t => t.id === other.id);
    [list[a], list[b]] = [list[b], list[a]];
    setTasks(list);
    try {
      const ids = (await Promise.all(list.map(t => resolveTaskId(t.id)))).filter((id): id is string => !!id);
      await api.patch('/api/routine/tasks/reorder', { ids });
    } catch (error) {
      console.error('[RoutineScreen] Anytime reorder failed:', error);
      loadTasks();
    }
  };

  const handleTaskPress = (task: RoutineTask) => {
    if (multiSelect) toggleSelected(task.id, 'task');
    else handleToggleTask(task.id);
  };

  // Hold: Edit / Move / counter / Delete (or delete the whole selection in
  // multi-select).
  const handleTaskHold = (task: RoutineTask) => {
    if (multiSelect && selected.has(task.id) && selected.size > 1) {
      openBulkMenu();
      return;
    }
    const sorted = byCounter(tasks);
    const items: ActionMenuItem[] = [
      { label: 'Edit', icon: 'create-outline', onPress: () => setEditingTaskId(task.id) },
    ];
    if (sameCountNeighbor(sorted, task.id, -1)) items.push({ label: 'Move up', icon: 'arrow-up', onPress: () => handleMoveTask(task, -1) });
    if (sameCountNeighbor(sorted, task.id, 1)) {
      items.push({ label: 'Move down', icon: 'arrow-down', onPress: () => handleMoveTask(task, 1) });
    }
    items.push({
      label: task.target_count > 1 ? `Change count (${task.target_count})` : 'Make it a counter',
      icon: 'repeat',
      onPress: () => promptTaskCount(task),
    });
    items.push({ label: 'Delete', icon: 'trash-outline', destructive: true, onPress: () => handleDeleteTask(task) });
    setGoalMenu({ title: task.text, items });
    setGoalMenuVisible(true);
  };

  // ============================================
  // GOAL HANDLERS
  // Type on a card's last line to add, tap to check off (or select in
  // multi-select), hold for Edit / Move / Delete.
  // ============================================

  const setGoalsOf = (type: GoalType) =>
    type === 'weekly' ? setWeeklyGoals : type === 'monthly' ? setMonthlyGoals : setYearlyGoals;
  const goalsOf = (type: GoalType) =>
    type === 'weekly' ? weeklyGoals : type === 'monthly' ? monthlyGoals : yearlyGoals;

  const resolveGoalId = async (id: string): Promise<string | null> => {
    const pending = pendingGoalIds.current.get(id);
    return pending ? pending : id;
  };

  const handleCreateGoal = (type: GoalType, raw: string) => {
    const parsed = parseCountSuffix(raw);
    if (!parsed.text) return;
    const targetCount = parsed.targetCount ?? 1;
    const clientId = `tmp-goal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const optimistic: RoutineGoal = {
      id: clientId,
      user_id: user?.id ?? '',
      text: parsed.text,
      type,
      week_number: null,
      month: null,
      year: new Date().getFullYear(),
      completed: false,
      completed_at: null,
      target_count: targetCount,
      current_count: targetCount,
      created_at: new Date().toISOString(),
    };
    setGoalsOf(type)(prev => [...prev, optimistic]);

    const request = (async (): Promise<string | null> => {
      try {
        const response = await api.post('/api/routine/goals', { text: parsed.text, type, targetCount });
        const saved: RoutineGoal = response.data.data;
        // Keep anything changed locally in the meantime; take the real id.
        setGoalsOf(type)(prev => prev.map(g => (g.id === clientId ? { ...saved, text: g.text } : g)));
        setEditingGoalId(prev => (prev === clientId ? saved.id : prev));
        setSelected(prev => {
          if (!prev.has(clientId)) return prev;
          const next = new Map(prev);
          next.delete(clientId);
          next.set(saved.id, 'goal');
          return next;
        });
        return saved.id;
      } catch (error) {
        console.error('[RoutineScreen] Error adding goal:', error);
        setGoalsOf(type)(prev => prev.filter(g => g.id !== clientId));
        Alert.alert("Couldn't save", `"${parsed.text}" wasn't saved. Check your connection and try again.`);
        return null;
      }
    })();
    pendingGoalIds.current.set(clientId, request);
  };

  const handleToggleGoal = async (goalId: string, type: GoalType) => {
    if (tickingGoalIds.current.has(goalId)) return;
    tickingGoalIds.current.add(goalId);

    // Same tick rule as the server: count down to done; tapping a done goal
    // steps it back up one.
    setGoalsOf(type)(prev => prev.map(g => {
      if (g.id !== goalId) return g;
      const newCount = g.current_count > 0 ? g.current_count - 1 : Math.min(g.current_count + 1, g.target_count);
      return { ...g, current_count: newCount, completed: newCount === 0 };
    }));

    try {
      const serverId = await resolveGoalId(goalId);
      if (!serverId) return;
      const response = await api.patch(`/api/routine/goals/${serverId}`, {
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (response.data.success) {
        const updated: RoutineGoal = response.data.data;
        setGoalsOf(type)(prev => prev.map(g => (g.id === goalId
          ? {
              ...g,
              completed: updated.completed,
              completed_at: updated.completed_at,
              current_count: updated.current_count,
              target_count: updated.target_count,
            }
          : g)));
      }
    } catch (error) {
      console.error('[RoutineScreen] Error toggling goal:', error);
      loadGoalsOf(type);
    } finally {
      tickingGoalIds.current.delete(goalId);
    }
  };

  const loadGoalsOf = (type: GoalType) => {
    if (type === 'weekly') loadWeeklyGoals();
    else if (type === 'monthly') loadMonthlyGoals();
    else loadYearlyGoals();
  };

  const handleDeleteGoal = async (goal: RoutineGoal) => {
    setGoalsOf(goal.type)(prev => prev.filter(g => g.id !== goal.id));
    setSelected(prev => {
      if (!prev.has(goal.id)) return prev;
      const next = new Map(prev);
      next.delete(goal.id);
      return next;
    });
    const serverId = await resolveGoalId(goal.id);
    if (!serverId) return;
    try {
      await api.delete(`/api/routine/goals/${serverId}`);
    } catch (error) {
      console.error('[RoutineScreen] Error deleting goal:', error);
      Alert.alert('Error', 'Failed to delete goal.');
      loadGoalsOf(goal.type);
    }
  };

  // Commit an in-place edit. Clearing the text deletes the goal; "Run x3"
  // sets a 3-tap countdown.
  const handleGoalEditDone = async (goal: RoutineGoal, raw: string) => {
    setEditingGoalId(null);
    if (!raw.trim()) {
      handleDeleteGoal(goal);
      return;
    }
    const parsed = parseCountSuffix(raw);
    const changes: { text?: string; targetCount?: number } = {};
    if (parsed.text !== goal.text) changes.text = parsed.text;
    if (parsed.targetCount !== null && parsed.targetCount !== goal.target_count) {
      changes.targetCount = parsed.targetCount;
    }
    if (changes.text === undefined && changes.targetCount === undefined) return;
    updateGoal(goal, changes);
  };

  // Apply a text and/or count change locally, then save it.
  const updateGoal = async (goal: RoutineGoal, changes: { text?: string; targetCount?: number }) => {
    // A new count re-sorts the list (biggest counter first): slide it there.
    if (changes.targetCount !== undefined) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setGoalsOf(goal.type)(prev => prev.map(g => {
      if (g.id !== goal.id) return g;
      const next = { ...g };
      if (changes.text !== undefined) next.text = changes.text;
      if (changes.targetCount !== undefined) {
        const tapsDone = g.target_count - g.current_count;
        next.target_count = changes.targetCount;
        next.current_count = Math.max(0, changes.targetCount - tapsDone);
        next.completed = next.current_count === 0;
      }
      return next;
    }));

    const serverId = await resolveGoalId(goal.id);
    if (!serverId) return;
    try {
      const response = await api.put(`/api/routine/goals/${serverId}`, changes);
      const saved: RoutineGoal = response.data.data;
      setGoalsOf(goal.type)(prev => prev.map(g => (g.id === goal.id
        ? { ...g, target_count: saved.target_count, current_count: saved.current_count, completed: saved.completed, completed_at: saved.completed_at }
        : g)));
    } catch (error) {
      console.error('[RoutineScreen] Error updating goal:', error);
      Alert.alert("Couldn't save", "That change didn't save. Pull down to refresh and try again.");
    }
  };

  // "Make it a counter": how many taps until done.
  const promptGoalCount = (goal: RoutineGoal) => {
    Alert.prompt(
      'How many times?',
      'Each tap counts one down. Set 1 for a regular checkbox.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Save',
          onPress: (value?: string) => {
            const parsed = parseInt(value ?? '', 10);
            if (!Number.isFinite(parsed)) return;
            const count = Math.min(999, Math.max(1, parsed));
            if (count !== goal.target_count) updateGoal(goal, { targetCount: count });
          },
        },
      ],
      'plain-text',
      String(goal.target_count),
      'number-pad',
    );
  };

  const handleMoveGoal = async (goal: RoutineGoal, direction: -1 | 1) => {
    const list = byCounter(goalsOf(goal.type));
    const other = sameCountNeighbor(list, goal.id, direction);
    if (!other) return;
    const a = list.findIndex(g => g.id === goal.id);
    const b = list.findIndex(g => g.id === other.id);
    [list[a], list[b]] = [list[b], list[a]];
    setGoalsOf(goal.type)(list);
    try {
      const ids = (await Promise.all(list.map(g => resolveGoalId(g.id)))).filter((id): id is string => !!id);
      await api.patch('/api/routine/goals/reorder', { ids });
    } catch (error) {
      console.error('[RoutineScreen] Goal reorder failed:', error);
      loadGoalsOf(goal.type);
    }
  };

  const handleGoalPress = (goal: RoutineGoal) => {
    if (multiSelect) toggleSelected(goal.id, 'goal');
    else handleToggleGoal(goal.id, goal.type);
  };

  // Hold: in multi-select with several items selected (this one among them)
  // the only option is deleting the selection; otherwise Edit / Move /
  // counter / Delete.
  const handleGoalHold = (goal: RoutineGoal) => {
    if (multiSelect && selected.has(goal.id) && selected.size > 1) {
      openBulkMenu();
      return;
    }
    const sorted = byCounter(goalsOf(goal.type));
    const items: ActionMenuItem[] = [
      { label: 'Edit', icon: 'create-outline', onPress: () => setEditingGoalId(goal.id) },
    ];
    if (sameCountNeighbor(sorted, goal.id, -1)) items.push({ label: 'Move up', icon: 'arrow-up', onPress: () => handleMoveGoal(goal, -1) });
    if (sameCountNeighbor(sorted, goal.id, 1)) {
      items.push({ label: 'Move down', icon: 'arrow-down', onPress: () => handleMoveGoal(goal, 1) });
    }
    items.push({
      label: goal.target_count > 1 ? `Change count (${goal.target_count})` : 'Make it a counter',
      icon: 'repeat',
      onPress: () => promptGoalCount(goal),
    });
    items.push({ label: 'Delete', icon: 'trash-outline', destructive: true, onPress: () => handleDeleteGoal(goal) });
    setGoalMenu({ title: goal.text, items });
    setGoalMenuVisible(true);
  };

  // "Day x of y" for each goal card, on the local calendar (leap-year and
  // month-length aware — see utils/periodProgress).
  const week = weekInfo();
  const month = monthInfo();
  const year = yearInfo();

  const goalCardHandlers = {
    editingId: editingGoalId,
    selectedIds,
    onPress: handleGoalPress,
    onHold: handleGoalHold,
    onCreate: handleCreateGoal,
    onEditDone: handleGoalEditDone,
  };

  // Render helpers
  const renderWeekNavigator = () => {
    const today = new Date();
    const todayIndex = today.getDay() === 0 ? 6 : today.getDay() - 1; // Mon=0 … Sun=6
    const mondayOffset = today.getDay() === 0 ? -6 : 1 - today.getDay();
    const weekDates = DAYS.map((_, index) => {
      const d = new Date(today);
      d.setDate(today.getDate() + mondayOffset + index);
      return d.getDate();
    });

    return (
      <View style={styles.weekNavigator}>
        {DAYS.map((day, index) => {
          const isSelected = selectedDay === day;
          const isPastDay = index < todayIndex;
          return (
            <TouchableOpacity
              key={day}
              onPress={() => setSelectedDay(day)}
              style={[styles.weekDay, isSelected && [styles.weekDaySelected, themed.weekDaySelected]]}
            >
              <Text style={[styles.weekDayLabel, isSelected && themed.weekDayLabelSelected]}>
                {DAY_LABELS[index].toUpperCase()}
              </Text>
              <Text style={[styles.weekDayDate, isSelected && [styles.weekDayDateSelected, themed.weekDayDateSelected]]}>
                {weekDates[index]}
              </Text>
              {/* Past days stay crossed out, selected or not; on the
                  highlight the line takes the text color so it shows. */}
              {isPastDay && (
                <View pointerEvents="none" style={styles.pastDaySlashContainer}>
                  <View style={[styles.pastDaySlash, isSelected && themed.pastDaySlashSelected]} />
                </View>
              )}
            </TouchableOpacity>
          );
        })}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Shared header: menu button in the same spot on every tab */}
      <ScreenHeader
        center={
          activeSection === 'routine' ? (
            <Text style={styles.headerTitle}>{headerDateLabel(selectedDay)}</Text>
          ) : activeSection === 'streaks' ? (
            <Text style={styles.headerTitle}>Streaks</Text>
          ) : undefined
        }
        right={
          activeSection === 'routine' ? (
            <TouchableOpacity
              onPress={() => setSettingsVisible(true)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel="Routine settings"
            >
              {/* Tinted while multi-select is on, as a reminder of the mode */}
              <Ionicons name="settings-outline" size={22} color={multiSelect ? accent : '#FFFFFF'} />
            </TouchableOpacity>
          ) : activeSection === 'streaks' ? (
            <TouchableOpacity
              onPress={() => setStreakAddRequest(n => n + 1)}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              accessibilityLabel="Start a streak"
              style={[styles.streakAdd, { backgroundColor: withAlpha(accent, 0.15) }]}
            >
              <Ionicons name="add" size={20} color={accent} />
            </TouchableOpacity>
          ) : undefined
        }
      />

      {activeSection === 'routine' ? (
        <>
          {/* Week Navigator */}
          {renderWeekNavigator()}

          <ScrollView
        ref={pageScroll}
        onScroll={e => { pageScrollY.current = e.nativeEvent.contentOffset.y; }}
        scrollEventThrottle={16}
        onLayout={e => { pageHeight.current = e.nativeEvent.layout.height; }}
        contentContainerStyle={[styles.scrollContent, multiSelect && { paddingBottom: 96 }]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={accent}
          />
        }
      >
        {/* Notepad */}
        {showNotepad && (
          <NotepadCard
            key={selectedDate}
            minHeight={224} // about 2.2x the long-term notepad, so there is room to write
            value={dayNotes[selectedDate] ?? ''}
            onChangeText={handleNotepadChange}
            placeholder="Write anything..."
            placeholderTextColor={colors.textTertiary}
            onCaret={onNotepadCaret}
            onFocus={() => { notepadFocused.current = 'day'; }}
            onBlur={() => { if (notepadFocused.current === 'day') notepadFocused.current = null; }}
          />
        )}

        {/* Anytime — the picked day's to-dos, no times */}
        <AnytimeCard
          items={tasks}
          accent={accent}
          editingId={editingTaskId}
          selectedIds={selectedIds}
          onPress={handleTaskPress}
          onHold={handleTaskHold}
          onCreate={handleCreateTask}
          onEditDone={handleTaskEditDone}
        />

        {/* Goals */}
        {(showWeekly || showMonthly || showYearly) && (
          <View style={styles.sectionHeader}>
            <View style={[styles.sectionAccent, themed.sectionAccent]} />
            <Text style={styles.sectionTitle}>Goals</Text>
          </View>
        )}
        {showWeekly && (
          <GoalCard
            type="weekly"
            expanded={goalExpanded.weekly}
            onToggleExpanded={() => toggleGoalExpanded('weekly')}
            title="Weekly"
            goals={weeklyGoals}
            accent={accent}
            edgeAlpha={0.6}
            period={{
              progress: week.progress,
              detail: weeklyCountdown.text,
              urgent: weeklyCountdown.urgent,
            }}
            {...goalCardHandlers}
          />
        )}
        {showMonthly && (
          <GoalCard
            type="monthly"
            expanded={goalExpanded.monthly}
            onToggleExpanded={() => toggleGoalExpanded('monthly')}
            title="Monthly"
            goals={monthlyGoals}
            accent={accent}
            edgeAlpha={0.38}
            period={{
              progress: month.progress,
              detail: `Day ${month.day} of ${month.total} · ${daysLeftLabel(month.daysLeft)}`,
              urgent: month.daysLeft === 0,
            }}
            {...goalCardHandlers}
          />
        )}
        {showYearly && (
          <GoalCard
            type="yearly"
            expanded={goalExpanded.yearly}
            onToggleExpanded={() => toggleGoalExpanded('yearly')}
            title="Yearly"
            goals={yearlyGoals}
            accent={accent}
            edgeAlpha={0.2}
            period={{
              progress: year.progress,
              detail: `Day ${year.day} of ${year.total} · ${daysLeftLabel(year.daysLeft)}`,
              urgent: year.daysLeft === 0,
            }}
            {...goalCardHandlers}
          />
        )}

        {/* Long-term notepad — never reset (gear toggle, off by default) */}
        {showLongTermNotepad && (
          <NotepadCard
            label="Long-term notepad"
            value={longTermNote}
            onChangeText={handleLongTermChange}
            placeholder="Anything to keep for later..."
            placeholderTextColor={colors.textTertiary}
            onCaret={onNotepadCaret}
            onFocus={() => { notepadFocused.current = 'longTerm'; }}
            onBlur={() => { if (notepadFocused.current === 'longTerm') notepadFocused.current = null; }}
          />
        )}

        {/* Quote of the day (tap to rate) */}
        <QuoteCard quote={currentQuote} quiet />
      </ScrollView>

        </>
      ) : activeSection === 'gym' ? (
        <GymScreen />
      ) : (
        <StreaksScreen addRequest={streakAddRequest} />
      )}

      {/* Multi-select counter — shown the whole time the mode is on */}
      {activeSection === 'routine' && multiSelect && (
        <View pointerEvents="box-none" style={styles.selectionBarWrap}>
          <View style={[styles.selectionBar, { borderColor: withAlpha(accent, 0.45) }]}>
            <Ionicons name="checkmark-done-outline" size={17} color={accent} />
            <Text style={styles.selectionText}>
              {selected.size === 0
                ? 'Tap items to select'
                : `${selected.size} selected · hold one to delete`}
            </Text>
            {selected.size > 0 && (
              <TouchableOpacity onPress={() => setSelected(new Map())} hitSlop={8}>
                <Text style={[styles.selectionAction, { color: accent }]}>Deselect</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      <ActionMenu
        visible={bulkMenuVisible}
        title={`${selected.size} selected`}
        items={[
          {
            label: selected.size > 1 ? `Delete ${selected.size} items` : 'Delete',
            icon: 'trash-outline',
            destructive: true,
            onPress: confirmDeleteSelected,
          },
        ]}
        accent={accent}
        onClose={() => setBulkMenuVisible(false)}
      />

      <ActionMenu
        visible={goalMenuVisible}
        title={goalMenu.title}
        items={goalMenu.items}
        accent={accent}
        onClose={() => setGoalMenuVisible(false)}
      />

      <RoutineSettingsSheet
        visible={settingsVisible}
        accent={accent}
        onClose={() => setSettingsVisible(false)}
        onClearAll={handleClearAll}
        onCopyDay={handleCopyDay}
      />

    </SafeAreaView>
  );
};

// Accent-colored pieces of the tab, rebuilt when the part of the day changes.
const makeThemedStyles = (accent: string) => {
  const onAccent = textOnColor(accent);
  return StyleSheet.create({
    weekDaySelected: { backgroundColor: accent, shadowColor: accent },
    weekDayLabelSelected: { color: onAccent, opacity: 0.7 },
    weekDayDateSelected: { color: onAccent },
    sectionAccent: { backgroundColor: accent },
    pastDaySlashSelected: { backgroundColor: withAlpha(onAccent === '#FFFFFF' ? '#FFFFFF' : '#0D0D0D', 0.35) },
  });
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0D0D0D',
  },

  // Multi-select
  selectionBarWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 16,
    alignItems: 'center',
  },
  selectionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 24,
    borderWidth: 1,
    backgroundColor: '#1A1A1A',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.45,
    shadowRadius: 14,
    elevation: 8,
  },
  selectionText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#E8E8E8',
  },
  selectionAction: {
    fontSize: 14,
    fontWeight: '600',
    marginLeft: 4,
  },

  streakAdd: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: '#E8E8E8',
  },

  // Week Navigator
  weekNavigator: {
    flexDirection: 'row',
    gap: 4,
    marginHorizontal: 16,
    marginBottom: 16,
    backgroundColor: '#161616',
    borderRadius: 12,
    padding: 4,
  },
  weekDay: {
    flex: 1,
    backgroundColor: 'transparent',
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  weekDaySelected: {
    backgroundColor: '#1D9E75',
    shadowColor: '#1D9E75',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 4,
  },
  weekDayLabel: {
    fontSize: 10,
    color: '#666',
    marginBottom: 2,
    fontWeight: '500',
  },
  weekDayDate: {
    fontSize: 14,
    color: '#888',
    fontWeight: '500',
  },
  weekDayDateSelected: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  pastDaySlashContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 8,
    overflow: 'hidden',
  },
  pastDaySlash: {
    position: 'absolute',
    width: '200%',
    height: 1.5,
    backgroundColor: 'rgba(255, 255, 255, 0.18)',
    top: '50%',
    left: '-50%',
    transform: [{ rotate: '-52deg' }],
  },

  // Scroll content
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 24,
  },

  // Section headers
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
    marginTop: 8,
  },
  sectionAccent: {
    width: 3,
    height: 14,
    backgroundColor: '#1D9E75',
    borderRadius: 2,
  },
  sectionTitle: {
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 1.1,
    color: '#777',
    fontWeight: '500',
  },


});

export default RoutineScreen;
