import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Synthetic 128×192 RGB PNGs on a grey background. Each colour patch is exactly 8×8:
// outside the map, puck blue at (20, 8) and vehicle teal at (36, 8); the second image also
// has puck blue at (28, 72) and vehicle teal at (64, 120), inside the map (16, 48, 96, 96).
const outsideOnly =
  'iVBORw0KGgoAAAANSUhEUgAAAIAAAADACAIAAABDBPzwAAABzUlEQVR4nO3XoQ2AQBAAwe+AkrE42qIkJA086sWEsJOTJy5ZdeMKNfQBf1cArABYAbACYAXACoAtBRjHPZ23/e3cp7Nyw9cVACsAVgCsAFgBsAJgBcB6xLACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsANgDDheIYUjgemIAAAAASUVORK5CYII=';
const withMapMarkers =
  'iVBORw0KGgoAAAANSUhEUgAAAIAAAADACAIAAABDBPzwAAAB4ElEQVR4nO3csQnDMBBAUW3gkd2m81oZKWUWkMHBhIfwf1yp4uBX12i8Qw29wNMVACsAVgCsAFgBsAJgtwKM12c6Z++3Y5/OnR1WVwCsAFgBsAJgBcAKgBUA6xDDCoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgfwnw64euT1YArABYAbACYAXACoAVAOsQwwqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgywfYjn06eq+rCoAVACsAVgCsAFgBsAJgywdYXQGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgCsAFgBsAJgBcAKgBUAKwBWAKwAWAGwAmAFwAqAFQArAFYArABYAbACYAXACoAVACsAVgDsC0D+A6H+hqttAAAAAElFTkSuQmCC';

describe.skipIf(process.platform !== 'darwin')('navigation PNG map bounds', () => {
  it('ignores status-bar colours, still detects map markers, and preserves unframed captures', () => {
    const directory = mkdtempSync(join(tmpdir(), 'navoss-map-pixels-'));
    try {
      const files = ['outside.png', 'inside.png', 'unframed.png', 'clipped.png'];
      for (const name of files) {
        writeFileSync(
          join(directory, name),
          Buffer.from(name === 'outside.png' ? outsideOnly : withMapMarkers, 'base64'),
        );
      }
      const map = { x: 16, y: 48, width: 96, height: 96 };
      const frames = join(directory, 'map-frames.json');
      writeFileSync(
        frames,
        JSON.stringify({
          'outside.png': map,
          'inside.png': map,
          'clipped.png': { x: 112, y: 176, width: 96, height: 96 },
        }),
      );
      const metrics = JSON.parse(
        execFileSync(
          'swift',
          [
            resolve(import.meta.dirname, '../scripts/analyze-navigation-png.swift'),
            '--map-frames',
            frames,
            ...files.map((name) => join(directory, name)),
          ],
          { encoding: 'utf8', timeout: 120_000 },
        ),
      );
      const byName = new Map(metrics.map((metric) => [basename(metric.path), metric]));
      for (const name of ['outside.png', 'clipped.png']) {
        expect(byName.get(name).mapLibrePuckRatio).toBe(0);
        expect(byName.get(name).vehicleMarkerRatio).toBe(0);
        expect(byName.get(name).vehicleMarkerFrameY).toBe(-1);
      }
      const inside = byName.get('inside.png');
      expect(inside.mapLibrePuckRatio).toBeCloseTo(64 / (96 * 96), 10);
      expect(inside.vehicleMarkerRatio).toBeCloseTo(64 / (96 * 96), 10);
      expect(inside.vehicleMarkerFrameY).toBeCloseTo((123.5 - 48) / 96, 10);
      const unframed = byName.get('unframed.png');
      expect(unframed.mapLibrePuckRatio).toBeCloseTo(128 / (128 * 192), 10);
      expect(unframed.vehicleMarkerRatio).toBeCloseTo(128 / (128 * 192), 10);
      expect(unframed.vehicleMarkerFrameY).toBe(-1);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  }, 180_000);
});
