import { z } from 'zod';

/**
 * A key's schema without the default it fills in when left out (also under a transform, as `.default([]).transform(…)`,
 * or a nullable). A check on the default itself (`.default(x).refine(…)`) would be lost with it, so it is refused.
 */
function withoutDefault(s: z.ZodType): z.ZodType {
  if (s instanceof z.ZodDefault || s instanceof z.ZodPrefault) {
    if ((s._zod.def as { checks?: unknown[] }).checks?.length) throw new Error('changeOf: a check after .default() is not supported');
    return withoutDefault(s.unwrap() as z.ZodType);
  }
  if (s instanceof z.ZodOptional) return withoutDefault(s.unwrap() as z.ZodType);
  if (s instanceof z.ZodNullable) return withoutDefault(s.unwrap() as z.ZodType).nullable();
  if (s instanceof z.ZodPipe) return z.pipe(withoutDefault(s.in as z.ZodType), s.out as z.ZodType);
  return s;
}

/**
 * The schema of a change to an object: every key optional, and a key left out stays out. `.partial()` alone is not that:
 * Zod 4 fills in a key's `.default()` also when the key is optional, so a change that names only some keys would set the
 * others to their defaults – an empty list, an empty text – and overwrite what is stored.
 */
export function changeOf<S extends z.ZodRawShape, C extends z.core.$ZodObjectConfig>(
  schema: z.ZodObject<S, C>,
): z.ZodObject<{ [K in keyof S]: z.ZodOptional<S[K]> }, C> {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, s]) => [k, withoutDefault(s as z.ZodType).optional()]));
  return schema.partial().extend(shape) as unknown as z.ZodObject<{ [K in keyof S]: z.ZodOptional<S[K]> }, C>;
}
