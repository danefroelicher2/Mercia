import React, { useRef, useState } from 'react';
import { NativeSyntheticEvent, StyleSheet, Text, TextInput, TextLayoutEventData, View } from 'react-native';

// The Routine tab's notepad, typed into right on the page.
//
// The text box grows with what you write, inside the page's scroll view, and
// iOS never scrolls that outer page to the cursor (it only does that for a
// text box that scrolls itself). So this card works out where the cursor is
// and asks the page to keep it in view, like Notes does:
//   - an invisible copy of the text up to the cursor, laid out at the same
//     width and font, gives the cursor's line (its last line);
//   - that line's top/bottom, plus where the card and the text box sit on
//     the page, go to `onCaret` in page (scroll content) coordinates.

interface Props {
  // Card heading; "Notepad" unless given.
  label?: string;
  // Smallest height of the writing area when there's little text.
  minHeight?: number;
  value: string;
  onChangeText: (text: string) => void;
  placeholder: string;
  placeholderTextColor: string;
  // The cursor's line, in scroll-content coordinates, while typing.
  onCaret: (top: number, bottom: number) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

const NotepadCard: React.FC<Props> = ({ label = 'Notepad', minHeight = 100, value, onChangeText, placeholder, placeholderTextColor, onCaret, onFocus, onBlur }) => {
  const cardY = useRef(0);
  const inputY = useRef(0);
  const focused = useRef(false);
  // The cursor's line from the last measure, re-sent on focus.
  const line = useRef<{ top: number; bottom: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [caretAt, setCaretAt] = useState(value.length);

  // Report the cursor's line once the invisible copy is laid out.
  const onMirrorLayout = (e: NativeSyntheticEvent<TextLayoutEventData>) => {
    const lines = e.nativeEvent.lines;
    const last = lines[lines.length - 1];
    if (!last) return;
    const base = cardY.current + inputY.current + styles.input.paddingTop;
    line.current = { top: base + last.y, bottom: base + last.y + last.height };
    if (focused.current) onCaret(line.current.top, line.current.bottom);
  };

  return (
    <View style={styles.card} onLayout={e => { cardY.current = e.nativeEvent.layout.y; }}>
      <Text style={styles.label}>{label}</Text>
      <View onLayout={e => { inputY.current = e.nativeEvent.layout.y; setWidth(e.nativeEvent.layout.width); }}>
        <TextInput
          style={[styles.input, { minHeight }]}
          value={value}
          onChangeText={onChangeText}
          onSelectionChange={e => setCaretAt(e.nativeEvent.selection.end)}
          onFocus={() => {
            focused.current = true;
            onFocus?.();
            if (line.current) onCaret(line.current.top, line.current.bottom);
          }}
          onBlur={() => { focused.current = false; onBlur?.(); }}
          placeholder={placeholder}
          placeholderTextColor={placeholderTextColor}
          multiline
          scrollEnabled={false}
          textAlignVertical="top"
          maxLength={10000}
        />
        {/* Invisible: the text up to the cursor, for measuring. The zero-width
            space keeps a trailing new line as a line of its own. */}
        {width > 0 ? (
          <Text
            style={[styles.input, styles.mirror, { width }]}
            onTextLayout={onMirrorLayout}
            pointerEvents="none"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
          >
            {value.slice(0, caretAt) + '​'}
          </Text>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#161616',
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#232323',
  },
  label: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: '#666',
    marginBottom: 10,
  },
  input: {
    fontSize: 14,
    color: '#E8E8E8',
    minHeight: 100,
    paddingTop: 4,
    paddingBottom: 4,
    lineHeight: 22,
  },
  mirror: {
    position: 'absolute',
    top: 0,
    left: 0,
    opacity: 0,
    minHeight: 0,
  },
});

export default NotepadCard;
