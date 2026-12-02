// "See all" for one genre — now a cached, paged query.
//
// Same change as `[status]` (see `lib/query/browsePages.ts`). The genre is bound
// as a GraphQL VARIABLE rather than interpolated into the document, which is the
// reason this screen's fetcher is the one that takes a string.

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
import { mediaTitle, type MediaItem } from '@/lib/anilist';
import { openIfWatchable } from '@/lib/media/open';
import { updateBrowsing } from '@/lib/presence/discord';
import { prefetchAnime } from '@/lib/query/prefetch';
import { flattenPages, useBrowsePages } from '@/lib/query/browsePages';
import { NavBar } from '@/components/nav/NavBar';
import { GridSkeleton } from '@/components/anime/GridSkeleton';
import { useTabBarClearance } from '@/lib/ui/tabBar';

export default function GenreScreen() {
  const params = useLocalSearchParams<{ genre: string }>();
  const tabBarSpace = useTabBarClearance();
  const { width: screenW } = useWindowDimensions();
  const genre = params.genre;

  const {
    data,
    isPending,
    isError,
    refetch,
    isRefetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useBrowsePages('genre', genre);
  const items = useMemo(() => flattenPages(data), [data]);

  const openMedia = useCallback((m: MediaItem) => {
    openIfWatchable(m, () => {
      prefetchAnime(m.id);
      openAnime(m.id);
    });
  }, []);

  useFocusEffect(
    useCallback(() => {
      updateBrowsing(`Genre: ${genre}`);
    }, [genre])
  );

  if (isPending && genre) {
    // The grid at its real geometry, not a spinner — same policy as home and
    // the detail screen. The NavBar is part of the loading state so the
    // chrome does not jump when the tiles land.
    return (
      <View style={styles.container}>
        <NavBar title={genre} />
        <GridSkeleton columns={3} screenW={screenW} tileStyle="clean" />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <NavBar title={genre} />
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
              <Text style={styles.emptyText}>Couldn’t load {genre}.</Text>
              <Pressable onPress={() => void refetch()} style={styles.retry}>
                <Text style={styles.retryText}>Try again</Text>
              </Pressable>
            </View>
          ) : !isPending ? (
            <View style={styles.empty}>
              <Text style={styles.emptyText}>No anime found for {genre}</Text>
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
