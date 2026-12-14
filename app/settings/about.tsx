import { useState } from 'react';
import { Text } from 'react-native';
import { font } from '@/lib/ui/tokens';
import { pushOnce } from '@/lib/nav/pushOnce';
import { useTheme } from '@/lib/ui/useTheme';
import { resetSettings } from '@/lib/settings/useSetting';
import { RowButton, SettingRow, SettingSection } from '@/components/ui/settings';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useBusyAction } from '@/lib/ui/useBusyAction';
import { SettingsPage } from '@/components/settings/SettingsPage';
import {
  checkForUpdate,
  installedVersion,
  openUpdatePrompt,
  previewUpdateCard,
} from '@/lib/updates/store';
import { updateActionLabel, updateStatusLine } from '@/lib/updates/statusLine';
import { useUpdateState } from '@/lib/updates/useUpdate';

export default function AboutSettings() {
  const { color } = useTheme();

  const update = useUpdateState();

  /**
   * "Restore defaults" puts every preference back, including the ones a person
   * set on purpose — theme, player, subtitles. It is one tap from a page nobody
   * opens by accident, so it asks, and the confirm button spins while it runs so
   * a slow write cannot be double-tapped.
   */
  const { busyKey, run } = useBusyAction();
  const [confirming, setConfirming] = useState(false);

  const onPressUpdate = () => {
    // Already know about one → re-open the card; otherwise ask.
    if (update.status === 'available') openUpdatePrompt();
    else void checkForUpdate();
  };

  return (
    <SettingsPage title="About">
      <SettingSection title="About">
        <SettingRow label="Miori" hint="Expo SDK 58 · Android-first · no server, phone talks to sources directly.">
          <Text style={{ color: color.text.muted, fontSize: 13, fontFamily: font.medium }}>
            v{installedVersion()}
          </Text>
        </SettingRow>
        <SettingRow label="Check for updates" hint={updateStatusLine(update)} onPress={onPressUpdate}>
          <RowButton
            label={updateActionLabel(update)}
            variant="prominent"
            onPress={onPressUpdate}
          />
        </SettingRow>
        <SettingRow label="Diagnostics" hint="Legacy account + socket debug page.">
          <RowButton label="Open" variant="neutral" onPress={() => pushOnce('/modal')} />
        </SettingRow>
        {/* Dev only: the card without a published release or a build. Same
            parser, same component — only the payload is fake. */}
        {__DEV__ ? (
          <SettingRow
            label="Preview update card"
            hint="Debug only — renders the popup with a fake release, no network."
            onPress={() => previewUpdateCard()}
          >
            <RowButton label="Preview" variant="neutral" onPress={() => previewUpdateCard()} />
          </SettingRow>
        ) : null}
        {__DEV__ ? (
          <SettingRow
            label="Preview long release notes"
            hint="Debug only — a six-section changelog, to prove it scrolls instead of growing the card."
            onPress={() => previewUpdateCard('long')}
          >
            <RowButton
              label="Preview"
              variant="neutral"
              onPress={() => previewUpdateCard('long')}
            />
          </SettingRow>
        ) : null}
      </SettingSection>
      <SettingSection title="Reset">
        <SettingRow label="Restore defaults" hint="Puts every setting back to how it shipped.">
          <RowButton
            label="Reset"
            variant="danger"
            busy={busyKey === 'reset'}
            onPress={() => setConfirming(true)}
          />
        </SettingRow>
      </SettingSection>

      <ConfirmDialog
        visible={confirming}
        danger
        title="Restore default settings?"
        body="Theme, player, subtitle and layout choices go back to how they shipped. Accounts, downloads and watch progress are not touched."
        confirmLabel="Reset"
        busy={busyKey === 'reset'}
        onConfirm={() => {
          setConfirming(false);
          void run('reset', resetSettings);
        }}
        onCancel={() => setConfirming(false)}
      />
    </SettingsPage>
  );
}
