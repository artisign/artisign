import { z } from "zod";
import {
  ACKNOWLEDGEMENT_REASON_MAX,
  SPEC_PART_LENGTH,
  VALIDATION_APP_VERSION_MAX,
  VALIDATION_CAPTURE_MAX,
  VALIDATION_NOTE_MAX,
} from "../analysis/constants.js";
import { idSchema, isValidId, personaSchema, uniqueIds } from "./schema.js";

export const stageSchema = z.strictObject({
  id: idSchema,
  title: z.string(),
  description: z.string().optional(),
  use_case: idSchema.optional(),
  branch: idSchema.optional(),
  first_value: z.boolean().optional(),
});

export const transitionSchema = z.strictObject({
  to: idSchema,
  kind: z.enum(["sequence", "alternative", "loop", "wait", "merge"]),
  label: z.string().optional(),
});

export const meetingSchema = z.strictObject({
  journey: personaSchema.shape.id,
  visit: idSchema,
  kind: z.enum(["invitation", "request", "answer", "joint"]),
  label: z.string().optional(),
});

export const visitSchema = z.strictObject({
  id: idSchema,
  stage: idSchema,
  variant: idSchema.optional(),
  start: z.enum(["self", "handoff"]).optional(),
  end: z.boolean().optional(),
  next: z.array(transitionSchema).optional(),
  meets: z.array(meetingSchema).optional(),
  note: z.string().optional(),
});

export const journeySchema = z.strictObject({
  id: personaSchema.shape.id,
  description: z.string().optional(),
  visits: z.array(visitSchema).min(1),
});

/** `usecases/stages.json`; each journey is its own file, a bare `journeySchema`. */
export const stagesDocSchema = z.strictObject({
  stages: z.array(stageSchema).default([]).superRefine((items, ctx) => uniqueIds(items, ctx, "stage")),
});

const attribution = { by: z.string(), at: z.iso.datetime() };

export const acknowledgementSchema = z.strictObject({
  id: z.string().min(1),
  reason: z
    .string()
    .max(ACKNOWLEDGEMENT_REASON_MAX, `must have at most ${ACKNOWLEDGEMENT_REASON_MAX} characters`)
    .regex(/\S/, "must not be blank"),
  ...attribution,
});

/** `usecases/acknowledgements.json`. */
export const acknowledgementsDocSchema = z.strictObject({
  acknowledgements: z.array(acknowledgementSchema).default([]).superRefine((items, ctx) => uniqueIds(items, ctx, "acknowledgement")),
});

const stepRefSchema = z.string().refine((ref) => {
  const match = /^use_case:([^#/]+)(?:#([^/]+))?\/(.+)$/.exec(ref);
  return match !== null && match.slice(1).every((id) => id === undefined || isValidId(id));
}, { message: "expected use_case:<id>[#<variant>]/<step-id>" });

const specPart = `[0-9a-f]{${SPEC_PART_LENGTH}}`;

export const validationResultSchema = z.strictObject({
  id: stepRefSchema,
  result: z.enum(["pass", "fail", "blocked"]),
  spec: z.string().regex(new RegExp(`^${specPart}(-${specPart})?$`)),
  note: z.string().max(VALIDATION_NOTE_MAX).optional(),
  capture: z.string().max(VALIDATION_CAPTURE_MAX).optional(),
  app_version: z.string().max(VALIDATION_APP_VERSION_MAX).optional(),
  ...attribution,
});

/** `usecases/validations/<use-case-id>.json`: the last result per step of one case. */
export const validationsDocSchema = z.strictObject({ results: z.array(validationResultSchema) });

export type Stage = z.infer<typeof stageSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type Meeting = z.infer<typeof meetingSchema>;
export type Visit = z.infer<typeof visitSchema>;
export type Journey = z.infer<typeof journeySchema>;
export type Acknowledgement = z.infer<typeof acknowledgementSchema>;
export type ValidationResult = z.infer<typeof validationResultSchema>;
