/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { json } from '@sveltejs/kit';
import { serverLogger } from '$lib/server/logger';
import type { RequestHandler } from './$types';
import { requireUser } from '$lib/server/auth/requireUser';
import { parseJson } from '$lib/server/validation/zod';
import { clientLogsSchema } from '$lib/logging';

export const POST: RequestHandler = async ({ request, locals }) => {
  requireUser(locals);
  try {
    const parsed = await parseJson(request, clientLogsSchema);
    if ('errorResponse' in parsed) {
      return parsed.errorResponse;
    }

    const { logs } = parsed.data;
    for (const entry of logs) {
      serverLogger[entry.level](`[CLIENT] ${entry.message}`, {
        clientTimestamp: entry.timestamp,
        url: entry.url,
        userAgent: entry.userAgent,
        clientArgs: entry.args,
      });
    }

    return json({ success: true, processed: logs.length });
  } catch (error) {
    serverLogger.error('Failed to process client logs', { error });
    return json({ error: 'Failed to process logs' }, { status: 500 });
  }
};
