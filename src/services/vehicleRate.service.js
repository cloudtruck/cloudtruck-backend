import MasterData from '../models/masterData.model.js';
import VehicleRate from '../models/vehicleRate.model.js';
import ApiError from '../utils/ApiError.js';

class VehicleRateService {
  /**
   * A rate may only exist for a real truck type, and only for a key that already
   * exists in MasterData — the upsert must not be able to invent one.
   */
  static async assertTruckTypeExists(truckType) {
    const exists = await MasterData.exists({
      category: 'truck-type',
      key: truckType,
      isDeleted: false
    });
    if (!exists) {
      throw new ApiError(400, `Unknown truck type: ${truckType}`);
    }
  }

  /**
   * Every truck type in MasterData, joined with its rate when one exists.
   * Unconfigured types come back with ratePerKm: null so the CRM can show
   * "Not configured" instead of inventing a number.
   */
  static async list() {
    const [types, rates] = await Promise.all([
      MasterData.findByCategory('truck-type', true).lean(),
      VehicleRate.find().populate('updatedBy', 'phone email').lean()
    ]);

    const rateByType = new Map(rates.map((rate) => [rate.truckType, rate]));

    return types.map((type) => {
      const rate = rateByType.get(type.key);
      return {
        truckType: type.key,
        displayName: type.displayName,
        description: type.description,
        imageUrl: type.imageUrl,
        displayOrder: type.displayOrder,
        masterDataActive: type.isActive,
        ratePerKm: rate?.ratePerKm ?? null,
        minimumFare: rate?.minimumFare ?? null,
        isActive: rate?.isActive ?? false,
        updatedBy: rate?.updatedBy ?? null,
        updatedAt: rate?.updatedAt ?? null
      };
    });
  }

  static async upsert(truckType, { ratePerKm, minimumFare, isActive = true }, userId) {
    await this.assertTruckTypeExists(truckType);

    const update = { ratePerKm, isActive, updatedBy: userId };
    // Omitted means "leave the floor alone", so a caller that predates the field
    // cannot wipe a configured minimum.
    if (minimumFare !== undefined) update.minimumFare = minimumFare;

    return VehicleRate.findOneAndUpdate(
      { truckType },
      {
        $set: update,
        $setOnInsert: { createdBy: userId }
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
  }
}

export default VehicleRateService;
