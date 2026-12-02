// "See all" for one format — now a cached, paged query.
//
// Same change as `[status]`: the hand-rolled effect is gone (see
// `lib/query/browsePages.ts`), so this grid is cached, persisted, de-duplicated
// and has an error state that can retry instead of claiming the catalogue is
// empty.

import { useCallback, useMemo } from 'react';
import { font } from '@/lib/ui/tokens';
import {
  FlatList,
  Image,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { openAnime } from '@/lib/nav/pushOnce';
import { mediaTitle, type MediaFormat, type MediaItem } from '@/lib/anilist';
import { openIfWatchable } from '@/lib/media/open';
import { updateBrowsing } from '@/lib/presence/discord';
import { prefetchAnime } from '@/lib/query/prefetch';
import { flattenPages, useBrowsePages } from '@/lib/query/browsePages';
import { NavBar } from '@/components/nav/NavBar';
import { GridSkeleton } from '@/components/anime/GridSkeleton';
import { useTabBarClearance } from '@/lib/ui/tabBar';

const FORMAT_LABELS: Record<MediaFormat, string> = {
  TV: 'TV Series',
  TV_SHORT: 'TV Shorts',
  MOVIE: 'Movies',
  SPECIAL: 'Specials',
  OVA: 'OVAs',
  ONA: 'ONAs',
  MUSIC: 'Music',
};

export default function FormatScreen() {
  const params = useLocalSearchParams<{ format: MediaFormat }>();
  const tabBarSpace = useTabBarClearance();
  const { width: screenW } = useWindowDimensions();
  const format = params.format;
  const label = FORMAT_LABELS[format] ?? format;

  const {
    data,
    isPending,
    isError,
    refetch,
    isRefetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useBrowsePages('format', format);
  const items = useMemo(() => flattenPages(data), [data]);

  const openMedia = useCallback((m: MediaItem) => {
    openIfWatchable(m, () => {
      prefetchAnime(m.id);
      openAnime(m.id);
    });
  }, []);

  useFocusEffect(
    useCallback(() => {
      updateBrowsing(`Format: ${label}`);
    }, [label])
  );

  if (isPending && format) {
    // The grid at its real geometry, not a spinner — same policy as home and
    // the detail screen. The NavBar is part of the loading state so the
    // chrome does not jump when the tiles land.
    return (
      <View style={styles.container}>
        <NavBar title={label} />
        <GridSkeleton columns={3} screenW={screenW} tileStyle="clean" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <NavBar title={label} />
      <FlatList
        data={items}
        keyExtractor={(m) => String(m.id)}
        numColumns={3}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.grid, { paddingBottom: tabBarSpace }]}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching && !isFetchingNextPage}
            onRefresh={() => void refetch()}
            tintColor="#fff"
          />
        }
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }}
        onEndReachedThreshold={0.3}
        ListEmptyComponent={
          isError ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>Couldn’t load {label}.</Text>
              <Pressable onPress={() => void refetch()} style={styles.retry}>
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            </View>
          ) : !isPending ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No anime found for {label}</Text>
            </View>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Pressable style={styles.card} onPress={() => openMedia(item)}>
            <Image
              source={{ uri: item.coverImage.large ?? item.coverImage.extraLarge }}
              style={styles.cover}
              resizeMode="cover"
            />
            <Text style={styles.title} numberOfLines={2}>
              {mediaTitle(item.title)}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0b0b10' },
  grid: { paddingHorizontal: 8, paddingTop: 8, paddingBottom: 24 },
  card: { flex: 1 / 3, margin: 4, maxWidth: '33%' },
  cover: { width: '100%', aspectRatio: 2 / 3, borderRadius: 8, backgroundColor: '#1a1a22' },
  title: { color: '#eee', fontFamily: font.regular, fontSize: 11, marginTop: 4 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  emptyText: { color: '#666', fontSize: 14, fontFamily: font.regular, textAlign: 'center' },
  retry: {
    marginTop: 14,
    paddingHorizontal: 18,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
  },
  retryText: { color: '#eee', fontFamily: font.medium, fontSize: 13 },
});
