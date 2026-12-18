// The custom speed card, split out of PlayerScreen (step 4, 18 Dec).
// Same markup, same styles, no behavior change. The styles stay in
// `playerStyles.ts` with the rest of the player's surface language.

import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { styles } from './playerStyles';

export function CustomSpeedCard({
  visible,
  text,
  onChangeText,
  onApply,
  onClose,
}: {
  visible: boolean;
  text: string;
  onChangeText: (t: string) => void;
  onApply: () => void;
  onClose: () => void;
}) {
  if (!visible) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="auto">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <View style={styles.customSpeedCard}>
        <Text style={styles.customSpeedTitle}>Custom speed</Text>
        <Text style={styles.customSpeedHint}>Enter a value between 0.5 and 3.0</Text>
        <TextInput
          value={text}
          onChangeText={onChangeText}
          keyboardType="decimal-pad"
          autoFocus
          style={styles.customSpeedInput}
          onSubmitEditing={onApply}
          returnKeyType="done"
        />
        <View style={styles.customSpeedActions}>
          <Pressable onPress={onClose} style={styles.customSpeedBtn}>
            <Text style={styles.customSpeedBtnText}>Cancel</Text>
          </Pressable>
          <Pressable onPress={onApply} style={[styles.customSpeedBtn, styles.customSpeedBtnPrimary]}>
            <Text style={styles.customSpeedBtnTextPrimary}>Apply</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
