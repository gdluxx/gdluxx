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
import { CLIENT_LOG_LIMITS, LOG_LEVELS } from './validation-constants';

const clientLogEntrySchema = z.object({
  timestamp: z.string().max(CLIENT_LOG_LIMITS.TIMESTAMP_LENGTH),
  level: z.string().toLowerCase().pipe(z.enum(LOG_LEVELS)),
  message: z.string().max(CLIENT_LOG_LIMITS.MESSAGE_LENGTH),
  args: z.array(z.unknown()).max(CLIENT_LOG_LIMITS.ARGS).default([]),
  url: z.string().max(CLIENT_LOG_LIMITS.URL_LENGTH).optional(),
  userAgent: z.string().max(CLIENT_LOG_LIMITS.USER_AGENT_LENGTH).optional(),
});

export const clientLogsSchema = z.object({
  // Count first, so a giant batch doesn't get a giant list of errors back.
  logs: z.array(z.unknown()).max(CLIENT_LOG_LIMITS.ENTRIES).pipe(z.array(clientLogEntrySchema)),
});
