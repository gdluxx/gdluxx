/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { z } from 'zod';
import type { JobFilters } from '$lib/types/jobs';
import { MAX_SEARCH_LENGTH, parseSourceFilter } from '$lib/utils/jobFilters';

const JOB_STATUSES = ['waiting', 'running', 'success', 'no_action', 'error'] as const;

const MAX_SOURCE_TOKEN_LENGTH = 300;

const MAX_DELETE_IDS = 500;

const MAX_JOB_LIST_IDS = 100;

const MAX_EXTENSION_JOB_IDS = 100;

function commaSeparatedJobIds(max: number) {
  return z
    .string()
    .min(1)
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string().min(1).max(64)).min(1).max(max));
}

const statusListSchema = z
  .string()
  .optional()
  .transform((value) =>
    value
      ? value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : undefined,
  )
  .pipe(z.array(z.enum(JOB_STATUSES)).optional());

const epochMsSchema = z.coerce.number().int().min(0).optional();

const sourceFilterSchema = z
  .string()
  .max(MAX_SOURCE_TOKEN_LENGTH)
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === '') {
      return undefined;
    }
    const parsed = parseSourceFilter(value);
    if (!parsed) {
      ctx.addIssue({ code: 'custom', message: 'Invalid source filter.' });
      return z.NEVER;
    }
    return parsed;
  });

// Same string-valued shape whether it arrives as query params or a JSON body,
// so the list and the bulk actions parse filters identically.
const jobFilterFields = {
  status: statusListSchema,
  q: z
    .string()
    .trim()
    .max(MAX_SEARCH_LENGTH)
    .optional()
    .transform((value) => value || undefined),
  from: epochMsSchema,
  to: epochMsSchema,
  source: sourceFilterSchema,
  retryable: z
    .enum(['0', '1'])
    .optional()
    .transform((value) => (value === '1' ? true : undefined)),
};

type JobFilterFields = z.infer<z.ZodObject<typeof jobFilterFields>>;

function toJobFilters(fields: JobFilterFields): JobFilters {
  const filters: JobFilters = {};
  if (fields.status?.length) {
    filters.statuses = fields.status;
  }
  if (fields.q) {
    filters.q = fields.q;
  }
  if (fields.from !== undefined) {
    filters.from = fields.from;
  }
  if (fields.to !== undefined) {
    filters.to = fields.to;
  }
  if (fields.source) {
    filters.source = fields.source;
  }
  if (fields.retryable) {
    filters.retryable = true;
  }
  return filters;
}

export const JOB_FILTER_QUERY_KEYS = Object.keys(jobFilterFields);

export const jobFiltersSchema = z.object(jobFilterFields).strict().transform(toJobFilters);

export const jobsQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
    sort: z.enum(['time', 'downloads']).default('time'),
    dir: z.enum(['asc', 'desc']).default('desc'),
    ids: commaSeparatedJobIds(MAX_JOB_LIST_IDS).optional(),
    ...jobFilterFields,
  })
  .transform(({ limit, offset, sort, dir, ids, ...filterFields }) => ({
    limit,
    offset,
    sort,
    dir,
    ids,
    filters: toJobFilters(filterFields),
  }));

export type JobsQuery = z.infer<typeof jobsQuerySchema>;

export const jobsDeleteSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(MAX_DELETE_IDS).optional(),
    all: z.literal(true).optional(),
    filters: jobFiltersSchema.optional(),
  })
  .refine((value) => (value.ids !== undefined) !== (value.all !== undefined), {
    message: 'Provide exactly one of "ids" or "all".',
  })
  .refine((value) => value.filters === undefined || value.all !== undefined, {
    message: '"filters" only applies with "all".',
  });

export type JobsDeletePayload = z.infer<typeof jobsDeleteSchema>;

export const jobsRetryFailedSchema = z
  .object({
    filters: jobFiltersSchema.optional(),
  })
  .strict();

export const extensionJobsQuerySchema = z.object({
  ids: commaSeparatedJobIds(MAX_EXTENSION_JOB_IDS),
});

export type ExtensionJobsQuery = z.infer<typeof extensionJobsQuerySchema>;

export const jobIdParamsSchema = z.object({
  jobId: z.string().min(1).max(64),
});
