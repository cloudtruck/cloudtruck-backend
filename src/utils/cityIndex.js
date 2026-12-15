import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import ApiError from './ApiError.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * Google place names differ from the names in cities.json. This maps the spellings
 * customers type onto the entries we hold, so no request ever needs a geocoding call.
 */
const ALIASES = {
  bengaluru: 'bangalore',
  gurgaon: 'gurugram',
  'new delhi': 'delhi',
  bombay: 'mumbai',
  calcutta: 'kolkata',
  madras: 'chennai'
};

const normalize = (value) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/** "Mumbai, Maharashtra" -> { name: 'mumbai', state: 'maharashtra' }. */
const parseInput = (input) => {
  const text = normalize(input).replace(/,\s*india$/, '');
  const lastComma = text.lastIndexOf(',');
  const rawName = lastComma === -1 ? text : text.slice(0, lastComma).trim();
  const rawState = lastComma === -1 ? '' : text.slice(lastComma + 1).trim();
  return {
    name: ALIASES[rawName] || rawName,
    state: rawState || null
  };
};

const toEntry = (city) => {
  const name = normalize(city.name);
  const state = normalize(city.state);
  return {
    key: `${name}|${state}`,
    name: city.name,
    state: city.state,
    lat: city.lat,
    lng: city.lng
  };
};

const RAW = JSON.parse(readFileSync(join(__dirname, 'cities.json'), 'utf-8'));

// cities.json contains exact duplicate rows; keying by name|state collapses them.
const ENTRIES = new Map(RAW.map((city) => {
  const entry = toEntry(city);
  return [entry.key, entry];
}));

const BY_NAME = new Map();
for (const entry of ENTRIES.values()) {
  const name = normalize(entry.name);
  if (!BY_NAME.has(name)) BY_NAME.set(name, []);
  BY_NAME.get(name).push(entry);
}

export const cityIndex = {
  /** Deduped reference list for the city pickers, with coordinates (null when unknown). */
  list() {
    return [...ENTRIES.values()].map(({ name, state, lat, lng }) => ({
      name,
      state,
      lat: lat ?? null,
      lng: lng ?? null
    }));
  },

  /**
   * Resolve user/picker input to a known city. Throws 422 rather than guessing, and
   * never resolves a city by calling Google.
   * @returns {{key: string, name: string, state: string, lat?: number, lng?: number}}
   */
  resolve(input) {
    const { name, state } = parseInput(input);
    if (!name) {
      throw new ApiError(422, 'City is required');
    }

    if (state) {
      const entry = ENTRIES.get(`${name}|${state}`);
      if (!entry) {
        throw new ApiError(422, `Unknown city "${input}"`);
      }
      return entry;
    }

    const matches = BY_NAME.get(name) || [];
    if (matches.length === 0) {
      throw new ApiError(422, `Unknown city "${input}"`);
    }
    if (matches.length > 1) {
      const states = matches.map((entry) => entry.state).join(', ');
      throw new ApiError(422, `Ambiguous city "${input}": specify the state (${states})`);
    }
    return matches[0];
  }
};

export default cityIndex;
