import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useRoutinePreferences } from '../context/RoutinePreferencesContext';

// The Routine settings body — which cards show. Rendered inside the Routine
// tab's gear sheet.

interface Props {
  // Rendered above Show on Routine tab.
  middle?: React.ReactNode;
  // Switch / link color; the gear sheet passes the current section's color.
  accent?: string;
}

const RoutineSettingsContent: React.FC<Props> = ({ accent = '#1D9E75', middle }) => {
  const prefs = useRoutinePreferences();

  const toggleRow = (
    key: 'showWeekly' | 'showMonthly' | 'showYearly' | 'showNotepad' | 'showLongTermNotepad',
    label: string,
    last?: boolean,
  ) => (
    <View style={[styles.row, last && styles.rowLast]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Switch
        value={prefs[key]}
        onValueChange={v => prefs.setToggle(key, v)}
        trackColor={{ false: '#333333', true: accent }}
        thumbColor="#FFFFFF"
      />
    </View>
  );

  return (
    <View>
      {/* The sheet's Selecting group, above the visibility toggles. */}
      {middle}

      {/* Visibility */}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>SHOW ON ROUTINE TAB</Text>
      </View>
      <View style={styles.group}>
        {toggleRow('showWeekly', 'Weekly Goals')}
        {toggleRow('showMonthly', 'Monthly Goals')}
        {toggleRow('showYearly', 'Yearly Goals')}
        {toggleRow('showNotepad', 'Notepad')}
        {toggleRow('showLongTermNotepad', 'Long-term notepad', true)}
      </View>
      <Text style={styles.footnote}>
        Notepad: one for each day, cleared when a new week starts on Monday.
        {'\n'}Long-term notepad: never cleared, for anything you want to keep.
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
    marginTop: 4,
    paddingHorizontal: 4,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    color: '#777',
  },
  group: {
    backgroundColor: '#161616',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#232323',
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: 1,
    borderBottomColor: '#232323',
    minHeight: 54,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowLabel: {
    fontSize: 15,
    fontWeight: '500',
    color: '#E8E8E8',
  },
  footnote: {
    fontSize: 12,
    color: '#666',
    lineHeight: 17,
    marginTop: 8,
    marginBottom: 24,
    paddingHorizontal: 4,
  },
});

export default RoutineSettingsContent;
