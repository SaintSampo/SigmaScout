/**
 * District alliance selection points, eight alliance events only:
 * captain and first pick `17 - allianceNumber`, second pick `allianceNumber`,
 * backup 0. The second pick form is checked against the corpus; it is not
 * `9 - allianceNumber`, whatever the manual's prose suggests.
 *
 * `pickSlot` is the zero based index into TBA's `picks`; `allianceNumber` is
 * its 1 based seed. Four alliance events use a different model. Browser safe.
 */
import { maxEventPoints, type DistrictTier } from "./pointModel.js";
import { districtTierWeight } from "./qualPoints.js";

/** Thrown for an impossible pick slot or alliance number, never a silent 0. */
export class InvalidPickSlotError extends Error {
  constructor(message: string) {
    super(`selectionPoints: ${message}`);
    this.name = "InvalidPickSlotError";
  }
}

/** Slot 3 is the backup robot. */
const MAX_PICK_SLOT = 3;
const MAX_ALLIANCE_NUMBER = 8;
/** Captain points plus second pick points, at every alliance number. */
const PAIR_SUM = 17;

/** Base (unweighted) selection points for `pickSlot` on alliance `allianceNumber`. */
export function selectionPoints(pickSlot: number, allianceNumber: number): number {
  if (!Number.isInteger(pickSlot)) throw new InvalidPickSlotError(`pickSlot must be an integer, got ${pickSlot}`);
  if (pickSlot < 0 || pickSlot > MAX_PICK_SLOT) {
    throw new InvalidPickSlotError(`pickSlot must be 0 through ${MAX_PICK_SLOT} (TBA's picks array), got ${pickSlot}`);
  }
  if (!Number.isInteger(allianceNumber)) {
    throw new InvalidPickSlotError(`allianceNumber must be an integer, got ${allianceNumber}`);
  }
  if (allianceNumber < 1 || allianceNumber > MAX_ALLIANCE_NUMBER) {
    throw new InvalidPickSlotError(
      `allianceNumber must be 1 through ${MAX_ALLIANCE_NUMBER} (this model is scoped to the eight-alliance field), got ${allianceNumber}`
    );
  }

  if (pickSlot === 0 || pickSlot === 1) return PAIR_SUM - allianceNumber;
  if (pickSlot === 2) return allianceNumber;
  return 0;
}

/** `selectionPoints` at the tier's weight, as TBA reports `alliance_points`. */
export function districtSelectionPoints(
  season: number,
  tier: DistrictTier,
  pickSlot: number,
  allianceNumber: number
): number {
  const value = selectionPoints(pickSlot, allianceNumber) * districtTierWeight(season, tier);
  const ceiling = maxEventPoints(season, tier).alliance;
  if (value > ceiling) {
    throw new InvalidPickSlotError(
      `season ${season} ${tier} slot ${pickSlot} alliance ${allianceNumber} yields ${value}, above pointModel.ts's declared alliance ceiling ${ceiling}`
    );
  }
  return value;
}
