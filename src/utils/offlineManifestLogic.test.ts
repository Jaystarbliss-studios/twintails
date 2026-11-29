import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  IDB_MANIFEST_URI,
  buildMangaPageStorageKey,
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
  buildSegmentStorageKey,
  formatOfflineBytes,
  isMasterHlsPlaylist,
  parseIdbMediaUri,
  parseMasterHlsVariants,
  pickPreferredMasterVariant,
  rewriteMediaPlaylistForOffline,
} from './offlineManifestLogic';

describe('offlineManifestLogic', () => {
  it('builds deterministic IndexedDB storage keys for episodes, segments, and manga chapters', () => {
    const epKey = buildOfflineEpisodeKey('frieren', 'frieren-s1-ep1', 'sub');
    assert.equal(epKey, 'ep::frieren::frieren-s1-ep1::sub');
    assert.equal(buildSegmentStorageKey(epKey, 'seg', 4), 'ep::frieren::frieren-s1-ep1::sub::seg::4');

    const chKey = buildOfflineChapterKey('berserk', 'ch-1');
    assert.equal(chKey, 'ch::berserk::ch-1');
    assert.equal(buildMangaPageStorageKey(chKey, 12), 'ch::berserk::ch-1::page::12');
  });

  it('parses master HLS playlists and selects the preferred quality variant', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1920x1080',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F1080.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=1400000,RESOLUTION=1280x720',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F720.m3u8',
      '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=854x480',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2F480.m3u8',
    ].join('\n');

    assert.equal(isMasterHlsPlaylist(master), true);
    const variants = parseMasterHlsVariants(master);
    assert.equal(variants.length, 3);

    const picked720 = pickPreferredMasterVariant(variants, '720p');
    assert.equal(picked720?.height, 720);

    const picked1080 = pickPreferredMasterVariant(variants, '1080p');
    assert.equal(picked1080?.height, 1080);
  });

  it('rewrites media HLS playlists including AES-128 keys, init maps, and segments to twintails-idb:// URIs', () => {
    const media = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-TARGETDURATION:6',
      '#EXT-X-KEY:METHOD=AES-128,URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fenc.key"',
      '#EXT-X-MAP:URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Finit.mp4"',
      '#EXTINF:6.000,',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg0.ts',
      '#EXTINF:6.000,',
      '/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg1.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');

    const extracted = rewriteMediaPlaylistForOffline(media);
    assert.equal(extracted.keyUrls.length, 1);
    assert.equal(extracted.mapUrls.length, 1);
    assert.equal(extracted.segmentUrls.length, 2);
    assert.ok(extracted.offlineManifest.includes('URI="twintails-idb://key/0"'));
    assert.ok(extracted.offlineManifest.includes('URI="twintails-idb://map/0"'));
    assert.ok(extracted.offlineManifest.includes('twintails-idb://seg/0'));
    assert.ok(extracted.offlineManifest.includes('twintails-idb://seg/1'));
  });

  it('parses twintails-idb:// URIs cleanly', () => {
    assert.deepEqual(parseIdbMediaUri(IDB_MANIFEST_URI), { kind: 'manifest', index: 0 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://seg/15'), { kind: 'seg', index: 15 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://key/0'), { kind: 'key', index: 0 });
    assert.deepEqual(parseIdbMediaUri('twintails-idb://map/2'), { kind: 'map', index: 2 });
    assert.equal(parseIdbMediaUri('https://example.com/seg.ts'), null);
  });

  it('formats byte sizes for human-readable storage display', () => {
    assert.equal(formatOfflineBytes(0), '0 B');
    assert.equal(formatOfflineBytes(512), '512 B');
    assert.equal(formatOfflineBytes(2048), '2.0 KB');
    assert.equal(formatOfflineBytes(5 * 1024 * 1024), '5.0 MB');
    assert.equal(formatOfflineBytes(1.5 * 1024 * 1024 * 1024), '1.50 GB');
  });
});
