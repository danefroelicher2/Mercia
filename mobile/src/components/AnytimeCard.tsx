import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { RoutineTask } from '../types/routine';
import { TASK_SECTION_COLORS, withAlpha } from '../utils/timeOfDay';
import Checkbox from './Checkbox';
import { byCounter } from '../utils/byCounter';

// The Routine tab's Anytime list (between the notepad and Goals): things to
// do on the day picked in the week calendar, no times. Styled like the old
// Today card's Anytime section — light gray-white, no icon. Works like the goal cards: tap checks off (or counts a
// counter down, or selects in multi-select), hold opens the parent's menu,
// typing on the last line adds one ("Run x3" makes a 3-tap counter), and
// Edit from the hold menu edits in place.

// The old Anytime section's light gray-white, for checkboxes, counters and
// the label (not the part-of-day accent).
const TINT = TASK_SECTION_COLORS.anytime;

interface Props {
  items: RoutineTask[];
  // Cursor color while typing.
  accent: string;
  // Item being edited in place (set by the hold menu's Edit).
  editingId: string | null;
  selectedIds: Set<string>;
  onPress: (item: RoutineTask) => void;
  onHold: (item: RoutineTask) => void;
  onCreate: (text: string) => void;
  onEditDone: (item: RoutineTask, text: string) => void;
}

const AnytimeCard: React.FC<Props> = ({ items, accent, editingId, selectedIds, onPress, onHold, onCreate, onEditDone }) => {
  const doneCount = items.filter(t => t.completed).length;
  const [draft, setDraft] = useState('');
  const [editText, setEditText] = useState('');
  const editCommitted = useRef(false);

  // Seed the inline editor when an item enters edit mode.
  useEffect(() => {
    const item = items.find(t => t.id === editingId);
    if (item) {
      setEditText(item.text);
      editCommitted.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);

  const commitDraft = () => {
    const text = draft.trim();
    if (text) onCreate(text);
    setDraft('');
  };

  // Return on an empty add line closes the keyboard.
  const submitDraft = () => {
    if (!draft.trim()) {
      Keyboard.dismiss();
      return;
    }
    commitDraft();
  };

  const commitEdit = (item: RoutineTask) => {
    // Return and the blur that follows both land here; save once.
    if (editCommitted.current) return;
    editCommitted.current = true;
    onEditDone(item, editText);
  };

  return (
    <View style={styles.card}>
      {/* "Anytime ———— 2 of 5" */}
      <View style={styles.header}>
        <Text style={styles.label}>Anytime</Text>
        <View style={styles.rule} />
        {items.length > 0 && (
          <Text style={[styles.doneText, doneCount === items.length && { color: TINT }]}>
            {doneCount} of {items.length}
          </Text>
        )}
      </View>

      {byCounter(items).map(item => {
        const editing = item.id === editingId;
        const selected = selectedIds.has(item.id);
        const showCount = item.target_count > 1 && item.current_count > 0;
        return (
          <Pressable
            key={item.id}
            onPress={editing ? undefined : () => onPress(item)}
            onLongPress={editing ? undefined : () => onHold(item)}
            delayLongPress={350}
            style={({ pressed }) => [
              styles.row,
              selected && [styles.rowSelected, { backgroundColor: withAlpha(TINT, 0.13) }],
              pressed && !editing && styles.rowPressed,
            ]}
          >
            <View style={styles.checkboxBox}>
              <Checkbox done={item.completed} color={TINT} />
            </View>
            {editing ? (
              <TextInput
                style={styles.input}
                value={editText}
                onChangeText={setEditText}
                onSubmitEditing={() => commitEdit(item)}
                onBlur={() => commitEdit(item)}
                submitBehavior="blurAndSubmit"
                autoFocus
                multiline
                scrollEnabled={false}
                maxLength={500}
                selectionColor={accent}
                keyboardAppearance="dark"
              />
            ) : (
              <Text style={[styles.text, item.completed && styles.textDone]}>{item.text}</Text>
            )}
            {showCount && (
              <View style={[styles.countBadge, { borderColor: TINT }]}>
                <Text style={[styles.countText, { color: TINT }]}>{item.current_count}</Text>
              </View>
            )}
            {selected && <Ionicons name="checkmark-circle" size={18} color={TINT} />}
          </Pressable>
        );
      })}

      {/* Type here to add one */}
      <View style={[styles.row, styles.addRow]}>
        <View style={styles.checkboxBox}>
          <Ionicons name="add" size={16} color="#6A6A6A" />
        </View>
        <TextInput
          style={styles.input}
          value={draft}
          onChangeText={text => {
            // A pasted line break acts like Return.
            if (text.includes('\n')) {
              text.split('\n').map(t => t.trim()).filter(Boolean).forEach(t => onCreate(t));
              setDraft('');
            } else {
              setDraft(text);
            }
          }}
          onSubmitEditing={submitDraft}
          onBlur={commitDraft}
          submitBehavior="submit"
          placeholder="Add to your day… (x3 for a counter)"
          placeholderTextColor="#6A6A6A"
          multiline
          scrollEnabled={false}
          maxLength={500}
          selectionColor={accent}
          keyboardAppearance="dark"
          autoCapitalize="sentences"
        />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#161616',
    borderRadius: 12,
    padding: 16,
    paddingBottom: 8,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#232323',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 2,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    color: TINT,
  },
  rule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
    backgroundColor: withAlpha(TINT, 0.3),
  },
  doneText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#777',
    fontVariant: ['tabular-nums'],
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 8,
  },
  rowSelected: {
    borderRadius: 8,
    marginHorizontal: -8,
    paddingHorizontal: 8,
  },
  rowPressed: {
    opacity: 0.6,
  },
  addRow: {
    borderBottomWidth: 0,
  },
  checkboxBox: {
    width: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: '#E8E8E8',
  },
  textDone: {
    color: '#6A6A6A',
    textDecorationLine: 'line-through',
  },
  input: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    color: '#E8E8E8',
    paddingTop: 0,
    paddingBottom: 0,
    paddingHorizontal: 0,
    minHeight: 20,
  },
  countBadge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  countText: {
    fontSize: 11,
    fontWeight: '600',
  },
});

export default AnytimeCard;
