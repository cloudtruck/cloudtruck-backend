import MasterData from '../models/masterData.model.js';
import VehicleRate from '../models/vehicleRate.model.js';
import CityDistance from '../models/cityDistance.model.js';
import LocationService from './location.service.js';
import ApiError from '../utils/ApiError.js';
import cityIndex from '../utils/cityIndex.js';
import truckImageUrl from '../utils/truckImageUrl.js';

const round1 = (value) => Math.round(value * 10) / 10;

// Display fields for a truck type. Missing values are null so the keys always exist.
const specsOf = (type) => ({
  imageUrl: truckImageUrl(type.imageUrl ?? null),
  capacityKg: type.metadata?.capacityKg ?? null,
  lengthFt: type.metadata?.lengthFt ?? null,
  bodyType: type.metadata?.bodyType ?? null,
  displayOrder: type.displayOrder ?? 0
});

class RateEstimateService {
  /**
   * Rates that can actually be quoted, joined with their display names.
   * A rate whose master truck type was deactivated is not quotable.
   */
  static async quotableRates(truckType) {
    const rates = await VehicleRate.findActive(truckType);
    if (!rates.length) return [];

    const types = await MasterData.find({
      category: 'truck-type',
      key: { $in: rates.map((rate) => rate.truckType) },
      isActive: true,
      isDeleted: false
    })
      .sort({ displayOrder: 1 })
      .lean();

    const typeByKey = new Map(types.map((type) => [type.key, type]));

    // typeByKey is built from the displayOrder-sorted types, so iterate it for order.
    const rateByKey = new Map(rates.map((rate) => [rate.truckType, rate]));
    return types
      .filter((type) => rateByKey.has(type.key))
      .map((type) => rateByKey.get(type.key))
      .map((rate) => ({
        truckType: rate.truckType,
        displayName: typeByKey.get(rate.truckType).displayName,
        ratePerKm: rate.ratePerKm,
        // Rows written before the floor existed have no field; 0 keeps their pricing.
        minimumFare: rate.minimumFare ?? 0,
        ...specsOf(typeByKey.get(rate.truckType))
      }));
  }

  /** Active truck types that have no quotable rate, for "Get quote" cards. */
  static async unpricedTypes(pricedKeys) {
    const types = await MasterData.find({
      category: 'truck-type',
      isActive: true,
      isDeleted: false
    })
      .sort({ displayOrder: 1 })
      .lean();

    return types
      .filter((type) => !pricedKeys.has(type.key))
      .map((type) => ({ truckType: type.key, displayName: type.displayName, ...specsOf(type) }));
  }

  /** Truck types a customer can pick for a quote. */
  static async quotableTruckTypes() {
    const rates = await this.quotableRates();
    return rates.map((rate) => ({
      key: rate.truckType,
      displayName: rate.displayName,
      ratePerKm: rate.ratePerKm,
      minimumFare: rate.minimumFare,
      imageUrl: rate.imageUrl
    }));
  }

  /**
   * Road distance for a city pair, from the cache when possible. A Haversine
   * fallback is returned but never stored, so a bad Google day cannot pin a wrong
   * distance on the busiest routes.
   */
  static async distanceFor(from, to) {
    const pairKey = [from.key, to.key].sort().join('::');

    const cached = await CityDistance.findOne({ pairKey }).lean();
    if (cached) {
      return {
        distanceKm: cached.distanceKm,
        durationMinutes: cached.durationMinutes ?? null,
        source: 'google-directions'
      };
    }

    if (typeof from.lat !== 'number' || typeof to.lat !== 'number') {
      throw new ApiError(
        422,
        `No coordinates for ${from.name} or ${to.name}; run scripts/geocode-cities.js`
      );
    }

    const result = await LocationService.roadDistance(
      { latitude: from.lat, longitude: from.lng },
      { latitude: to.lat, longitude: to.lng }
    );

    // Only real road distances are durable — see the model comment.
    if (result.source === 'google-directions') {
      await CityDistance.updateOne(
        { pairKey },
        {
          $setOnInsert: {
            pairKey,
            fromCity: from.name,
            toCity: to.name,
            distanceKm: result.distanceKm,
            durationMinutes: result.durationMinutes,
            resolvedAt: new Date()
          }
        },
        { upsert: true }
      );
    }

    return result;
  }

  /**
   * Fare estimates for a city pair, one Directions lookup for all priced truck types.
   *
   * Same-city (intracity) pairs have no fixed fare: they return no estimates and no
   * distance, and every active truck type is listed in `unpriced` for "Get quote".
   * They never call Google and never 404, even when `truckType` is given.
   *
   * @param {{fromCity: string, toCity: string, truckType?: string}} query
   * @returns {Promise<{fromCity: string, toCity: string, distanceKm: number|null, durationMinutes: number|null, distanceSource: string|null, calculatedAt: string, estimates: Array, unpriced: Array}>}
   */
  static async estimate({ fromCity, toCity, truckType }) {
    const from = cityIndex.resolve(fromCity);
    const to = cityIndex.resolve(toCity);
    const sameCity = from.key === to.key;

    // Same-city skips rate lookup entirely, so it has no priced types and no 404.
    const rates = sameCity ? [] : await this.quotableRates(truckType);
    if (!sameCity && truckType && !rates.length) {
      throw new ApiError(404, `No rate configured for ${truckType}`);
    }

    const calculatedAt = new Date().toISOString();
    const pricedKeys = new Set(rates.map((rate) => rate.truckType));
    // A single-type request is a fare lookup, not a catalogue, so it carries no unpriced list.
    const unpriced = truckType ? [] : await this.unpricedTypes(pricedKeys);

    // Nothing is priced, so do not spend a Directions call to describe it.
    if (!rates.length) {
      return {
        fromCity: from.name,
        toCity: to.name,
        distanceKm: null,
        durationMinutes: null,
        distanceSource: null,
        calculatedAt,
        estimates: [],
        unpriced
      };
    }

    const distance = await this.distanceFor(from, to);
    const distanceKm = round1(distance.distanceKm);

    return {
      fromCity: from.name,
      toCity: to.name,
      distanceKm,
      durationMinutes: distance.durationMinutes == null ? null : Math.round(distance.durationMinutes),
      distanceSource: distance.source,
      calculatedAt,
      estimates: rates.map((rate) => ({
        truckType: rate.truckType,
        displayName: rate.displayName,
        ratePerKm: rate.ratePerKm,
        minimumFare: rate.minimumFare,
        // A floor, not a base fare: long hauls stay exactly distance x rate, so the
        // seeded ₹/km (anchored to MarketRate long-haul prices) does not drift.
        estimatedFare: Math.max(Math.round(distanceKm * rate.ratePerKm), rate.minimumFare),
        imageUrl: rate.imageUrl,
        capacityKg: rate.capacityKg,
        lengthFt: rate.lengthFt,
        bodyType: rate.bodyType,
        displayOrder: rate.displayOrder
      })),
      unpriced
    };
  }
}

export default RateEstimateService;
