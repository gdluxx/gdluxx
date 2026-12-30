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
import { API_LIMITS } from '$lib/server/constants';
import {
  optionValueSchema,
  validateOptionValue,
  validOptions,
} from '$lib/server/validation/option-validation';

const URL_PATTERN = /^https?:\/\/.+/;

const optionEntrySchema = z
  .tuple([z.string().min(1), optionValueSchema])
  .superRefine(([optionId, value], ctx) => {
    const option = validOptions.get(optionId);
    if (!option) {
      ctx.addIssue({ code: 'custom', message: `"${optionId}" is not a known option.`, path: [0] });
    } else if (validateOptionValue(option, value) === null) {
      ctx.addIssue({
        code: 'custom',
        message: `"${optionId}" has a value that is not valid for this option.`,
        path: [1],
      });
    }
  });

export const jobStartSchema = z.object({
  urls: z
    .array(z.string().trim())
    .max(API_LIMITS.MAX_BATCH_URLS)
    .transform((urls) => urls.filter((url) => url !== ''))
    .refine((urls) => urls.length > 0, 'At least one URL is required.')
    .refine(
      (urls) => urls.every((url) => URL_PATTERN.test(url)),
      'All URLs must start with http:// or https://',
    ),
  args: z.array(optionEntrySchema).default([]),
  excludedOptions: z.array(z.string()).default([]),
});

export type JobStartPayload = z.infer<typeof jobStartSchema>;
