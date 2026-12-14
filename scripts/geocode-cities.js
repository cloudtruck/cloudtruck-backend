#!/usr/bin/env node
/**
 * One-off: add `lat`/`lng` to src/utils/cities.json and drop exact duplicate rows.
 *
 *   node scripts/geocode-cities.js --dry-run
 *   node scripts/geocode-cities.js
 *
 * Geocodes with OpenStreetMap Nominatim: no key, no cost, no billing account, and no
 * runtime dependency — once the output is committed, no request ever geocodes.
 * (Google's Geocoding was the original plan, but the only key in the monorepo is
 * referer-restricted and rejects server-side calls.)
 *
 * A city centroid is all a road-distance estimate needs. Nominatim's usage policy is
 * 1 request/second with an identifying User-Agent, which is why this sleeps between calls.
 */
import { readFileSync, writeFileSync, copyFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import axios from 'axios';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CITIES_PATH = join(__dirname, '../src/utils/cities.json');
const BACKUP_PATH = `${CITIES_PATH}.bak`;

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
// Nominatim requires a User-Agent that identifies the application.
const USER_AGENT = 'cloudtruck-city-geocoder/1.0';

const dryRun = process.argv.includes('--dry-run');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Nominatim spells these differently from the names the business uses. Querying the
// alias is still one geocode per city, not a second pass.
const QUERY_ALIASES = {
  'shambhajinagar': 'Chhatrapati Sambhajinagar',
  'robertson pet': 'Robertsonpet',
  'farrukhabad-cum-fatehgarh': 'Farrukhabad',
  'mirzapur-vindhyachal': 'Mirzapur',
  'haldwani-cum-kathgodam': 'Haldwani'
};

const keyOf = (city) => `${city.name}|${city.state}`.toLowerCase();

const hasCoords = (city) => typeof city.lat === 'number' && typeof city.lng === 'number';

async function geocode(city, attempt = 1) {
  const queryName = QUERY_ALIASES[city.name.toLowerCase()] ?? city.name;
  try {
    const response = await axios.get(NOMINATIM_URL, {
      params: {
        q: `${queryName}, ${city.state}, India`,
        format: 'json',
        limit: 1,
        countrycodes: 'in'
      },
      headers: { 'User-Agent': USER_AGENT },
      timeout: 20000
    });

    const result = response.data?.[0];
    if (!result) return null;

    return {
      lat: Number(Number(result.lat).toFixed(5)),
      lng: Number(Number(result.lon).toFixed(5))
    };
  } catch (error) {
    // 429/5xx: one slow retry, then give up on this city rather than hammering the API.
    if (attempt < 3 && error.response?.status !== 404) {
      await sleep(3000);
      return geocode(city, attempt + 1);
    }
    return null;
  }
}

async function main() {
  const cities = JSON.parse(readFileSync(CITIES_PATH, 'utf-8'));

  // Same name+state appears up to 45 times; keep the first occurrence.
  const seen = new Set();
  const unique = cities.filter((city) => {
    const key = keyOf(city);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const missing = unique.filter((city) => !hasCoords(city));
  console.log(`${cities.length} rows -> ${unique.length} unique, ${missing.length} needing coordinates`);

  if (dryRun) {
    console.log('Dry run: first 10 that would be geocoded:');
    missing.slice(0, 10).forEach((city) => console.log(`  ${city.name}, ${city.state}`));
    return;
  }

  if (!missing.length) {
    console.log('Every city already has coordinates; nothing to do.');
    return;
  }

  copyFileSync(CITIES_PATH, BACKUP_PATH);

  let resolved = 0;
  const failed = [];

  for (const [index, city] of missing.entries()) {
    const coords = await geocode(city);
    if (coords) {
      city.lat = coords.lat;
      city.lng = coords.lng;
      resolved += 1;
    } else {
      failed.push(`${city.name}, ${city.state}`);
    }

    if ((index + 1) % 25 === 0) {
      console.log(`  ${index + 1}/${missing.length} (${resolved} resolved, ${failed.length} failed)`);
    }

    // Nominatim policy: at most 1 request per second.
    await sleep(1100);
  }

  // Keep the file's existing one-object-per-line style so the review diff stays readable.
  const format = (city) => {
    const parts = [`"name": ${JSON.stringify(city.name)}`, `"state": ${JSON.stringify(city.state)}`];
    if (hasCoords(city)) parts.push(`"lat": ${city.lat}`, `"lng": ${city.lng}`);
    return `  { ${parts.join(', ')} }`;
  };
  writeFileSync(CITIES_PATH, `[\n${unique.map(format).join(',\n')}\n]\n`, 'utf-8');

  console.log(`Resolved ${resolved}/${missing.length}. Wrote ${CITIES_PATH} (backup: ${BACKUP_PATH})`);
  if (failed.length) {
    console.error(`Could not geocode ${failed.length}:`);
    failed.forEach((entry) => console.error(`  ${entry}`));
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('geocode-cities failed:', error);
  process.exitCode = 1;
});
