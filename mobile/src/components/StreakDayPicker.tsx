import React, { useEffect, useMemo, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { textOnColor, withAlpha } from '../utils/timeOfDay';
import { dayLabel } from '../utils/streakDates';

// Pick the day (and hour) a streak really (re)started, for a restart that
// wasn't logged on the day. A month calendar — tap the day — then an hour
// stepper. Days before `notBefore` (the current run's start) and after
// today are greyed out; the chosen moment is kept between the two.

interface Props {
  visible: boolean;
  title: string;
  accent: string;
  // Earliest allowed moment (ms), or null for no limit.
  notBefore: number | null;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: (iso: string) => void;
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_MS = 86400000;

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const hourLabel = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' });
const timeLabel = (t: number) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

// "4.2 days ago" / "3 hours ago" — to the tenth of a day, like the cards.
function agoLabel(t: number, now: number) {
  const ms = Math.max(0, now - t);
  if (ms < DAY_MS) {
    const h = Math.floor(ms / 3600000);
    return h === 0 ? 'just now' : `${h} hour${h === 1 ? '' : 's'} ago`;
  }
  return `${(Math.floor((ms / DAY_MS) * 10) / 10).toFixed(1)} days ago`;
}

const StreakDayPicker: React.FC<Props> = ({ visible, title, accent, notBefore, confirmLabel, onCancel, onConfirm }) => {
  const [now, setNow] = useState(() => Date.now());
  const [month, setMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [day, setDay] = useState<Date | null>(null);
  const [hour, setHour] = useState(() => new Date().getHours());

  // Fresh each time it opens: this month, nothing picked, the current hour.
  useEffect(() => {
    if (!visible) return;
    const d = new Date();
    setNow(d.getTime());
    setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
    setDay(null);
    setHour(d.getHours());
  }, [visible]);

  const today = startOfDay(new Date(now));
  const minDay = notBefore !== null ? startOfDay(new Date(notBefore)) : null;

  const dayAllowed = (d: Date) => {
    if (d.getTime() > today.getTime()) return false;
    if (notBefore !== null && d.getTime() + DAY_MS <= notBefore) return false;
    return true;
  };

  // The moment the streak will count from: the picked day at the hour,
  // kept within [notBefore, now].
  const at = useMemo(() => {
    if (!day) return null;
    let t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour).getTime();
    if (notBefore !== null) t = Math.max(t, notBefore);
    return Math.min(t, now);
  }, [day, hour, notBefore, now]);

  // Hours the stepper can reach on the picked day.
  const hourOk = (h: number) => {
    if (!day || h < 0 || h > 23) return false;
    const t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h).getTime();
    if (t > now) return false;
    if (notBefore !== null && t + 3600000 <= notBefore) return false;
    return true;
  };

  const pick = (d: Date) => {
    setDay(d);
    // Keep the hour, but pull it inside what that day allows.
    let h = hour;
    const fits = (x: number) => {
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), x).getTime();
      return t <= now && (notBefore === null || t + 3600000 > notBefore);
    };
    if (!fits(h)) {
      const options = Array.from({ length: 24 }, (_, i) => i).filter(fits);
      if (options.length) h = options.reduce((best, x) => (Math.abs(x - hour) < Math.abs(best - hour) ? x : best));
    }
    setHour(h);
  };

  // Calendar cells for the shown month (blanks before the 1st).
  const cells = useMemo(() => {
    const first = month.getDay();
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const out: (Date | null)[] = Array.from({ length: first }, () => null);
    for (let i = 1; i <= count; i++) out.push(new Date(month.getFullYear(), month.getMonth(), i));
    while (out.length % 7) out.push(null);
    return out;
  }, [month]);

  const canPrev = !minDay || month.getTime() > new Date(minDay.getFullYear(), minDay.getMonth(), 1).getTime();
  const canNext = month.getTime() < new Date(today.getFullYear(), today.getMonth(), 1).getTime();
  const shiftMonth = (by: number) => setMonth(m => new Date(m.getFullYear(), m.getMonth() + by, 1));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onCancel}>
      <View style={styles.root}>
        <Pressable style={styles.scrim} onPress={onCancel} />
        <View style={styles.sheet}>
          <View style={styles.grab} />
          <View style={styles.head}>
            <Text style={styles.title} numberOfLines={2}>{title}</Text>
            <Pressable onPress={onCancel} hitSlop={10}>
              <Text style={styles.cancel}>Cancel</Text>
            </Pressable>
          </View>

          <View style={styles.monthRow}>
            <Pressable onPress={() => shiftMonth(-1)} disabled={!canPrev} hitSlop={10} accessibilityLabel="Previous month">
              <Ionicons name="chevron-back" size={22} color={canPrev ? '#E8E8E8' : '#3A3A3A'} />
            </Pressable>
            <Text style={styles.monthLabel}>
              {month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            </Text>
            <Pressable onPress={() => shiftMonth(1)} disabled={!canNext} hitSlop={10} accessibilityLabel="Next month">
              <Ionicons name="chevron-forward" size={22} color={canNext ? '#E8E8E8' : '#3A3A3A'} />
            </Pressable>
          </View>

          <View style={styles.grid}>
            {WEEKDAYS.map((w, i) => (
              <View key={`w${i}`} style={styles.cell}>
                <Text style={styles.weekday}>{w}</Text>
              </View>
            ))}
            {cells.map((d, i) => {
              if (!d) return <View key={`b${i}`} style={styles.cell} />;
              const ok = dayAllowed(d);
              const selected = day !== null && sameDay(d, day);
              const isToday = sameDay(d, today);
              return (
                <View key={d.toISOString()} style={styles.cell}>
                  <Pressable
                    onPress={() => pick(d)}
                    disabled={!ok}
                    accessibilityLabel={d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
                    style={[
                      styles.dayBtn,
                      isToday && !selected && { borderColor: withAlpha(accent, 0.6), borderWidth: 1 },
                      selected && { backgroundColor: accent },
                    ]}
                  >
                    <Text
                      style={[
                        styles.dayText,
                        !ok && styles.dayDisabled,
                        selected && { color: textOnColor(accent), fontWeight: '800' },
                      ]}
                    >
                      {d.getDate()}
                    </Text>
                  </Pressable>
                </View>
              );
            })}
          </View>

          <View style={[styles.timeRow, !day && styles.dim]}>
            <Text style={styles.timeLabel}>Time</Text>
            <View style={styles.stepper}>
              <Pressable
                onPress={() => setHour(h => h - 1)}
                disabled={!hourOk(hour - 1)}
                hitSlop={8}
                style={styles.stepBtn}
                accessibilityLabel="Earlier hour"
              >
                <Ionicons name="remove" size={20} color={hourOk(hour - 1) ? '#E8E8E8' : '#3A3A3A'} />
              </Pressable>
              <Text style={styles.timeValue}>{at !== null ? timeLabel(at) : hourLabel(hour)}</Text>
              <Pressable
                onPress={() => setHour(h => h + 1)}
                disabled={!hourOk(hour + 1)}
                hitSlop={8}
                style={styles.stepBtn}
                accessibilityLabel="Later hour"
              >
                <Ionicons name="add" size={20} color={hourOk(hour + 1) ? '#E8E8E8' : '#3A3A3A'} />
              </Pressable>
            </View>
          </View>

          <Text style={styles.summary}>
            {at !== null
              ? `Counts from ${dayLabel(new Date(at).toISOString())} at ${timeLabel(at)} · ${agoLabel(at, now)}`
              : 'Tap the day it really restarted.'}
          </Text>

          <Pressable
            onPress={() => at !== null && onConfirm(new Date(at).toISOString())}
            disabled={at === null}
            style={({ pressed }) => [
              styles.primary,
              { backgroundColor: accent },
              at === null && styles.dim,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.primaryText, { color: textOnColor(accent) }]}>{confirmLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)' },
  sheet: {
    backgroundColor: '#171717',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    borderColor: '#2A2A2A',
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 34,
    gap: 12,
  },
  grab: { width: 40, height: 5, borderRadius: 3, backgroundColor: '#3A3A3A', alignSelf: 'center' },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  title: { flex: 1, fontSize: 18, fontWeight: '700', color: '#F2F2F2' },
  cancel: { fontSize: 15, color: '#8A8A8A' },
  monthRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  monthLabel: { fontSize: 16, fontWeight: '700', color: '#E8E8E8' },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: { width: `${100 / 7}%`, height: 42, alignItems: 'center', justifyContent: 'center' },
  weekday: { fontSize: 12, fontWeight: '700', color: '#6F6F6F' },
  dayBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  dayText: { fontSize: 16, fontWeight: '600', color: '#E8E8E8', fontVariant: ['tabular-nums'] },
  dayDisabled: { color: '#3A3A3A' },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 8,
    paddingHorizontal: 14,
    backgroundColor: '#111',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#262626',
  },
  timeLabel: { fontSize: 15, color: '#8A8A8A' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stepBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: '#1F1F1F', alignItems: 'center', justifyContent: 'center' },
  timeValue: { minWidth: 86, textAlign: 'center', fontSize: 16, fontWeight: '700', color: '#F2F2F2', fontVariant: ['tabular-nums'] },
  summary: { fontSize: 13, color: '#9A9A9A', textAlign: 'center' },
  primary: { alignSelf: 'stretch', height: 50, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  primaryText: { fontSize: 16, fontWeight: '700' },
  dim: { opacity: 0.35 },
  pressed: { opacity: 0.6 },
});

export default StreakDayPicker;
