import { z } from 'zod';

// Both incoming AG-UI activity events and historical cards must match this contract.
export const inventory = z.strictObject({
  asOf: z.iso.datetime(),
  devices: z
    .array(
      z.strictObject({
        asset: z.string().regex(/^(LAP|MOB)-\d{5}$/),
        name: z.string().min(1).max(50),
        warranty: z.iso.date(),
      }),
    )
    .max(10),
});
