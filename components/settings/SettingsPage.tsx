// Shared settings detail wrapper: back chevron + title + grouped sections.
// Lives outside app/ so it never becomes a route.
//
// The header is a BAR here — a hairline under it, and nothing else. Every page
// below the index uses this, so one edit to the spacing or the title size moves
// all nine of them together, and the list starts at the same height on each.

import type { ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/lib/ui/useTheme';
import { font, spacing } from '@/lib/ui/tokens';
import { BackPlate } from './BackPlate';

export function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  const { color } = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <View style={[styles.container, { backgroundColor: color.bg.primary }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top + spacing.md,
            borderBottomColor: color.border.muted,
          },
        ]}
      >
        <BackPlate label="Back to settings" />
        <Text style={[styles.title, { color: color.text.primary }]} numberOfLines={1}>
          {title}
        </Text>
        <View style={styles.backSpacer} />
      </View>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.giant }}>
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backSpacer: { width: 44 },
  title: { flex: 1, fontSize: 18, fontFamily: font.semibold, textAlign: 'center' },
});
