/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { type Job, jobManager } from '$lib/server/jobs/jobManager';
import type { RequestEvent, RequestHandler } from '@sveltejs/kit';
import { requireUser } from '$lib/server/auth/requireUser';

export const GET: RequestHandler = async ({
  params,
  request,
  locals,
}: RequestEvent): Promise<Response> => {
  requireUser(locals);
  const { jobId } = params;

  if (!jobId) {
    return new Response('Job ID is required', { status: 400 });
  }

  const job: Job | undefined = await jobManager.getJob(jobId);
  if (!job) {
    return new Response('Job not found', { status: 404 });
  }

  let release: () => void = () => undefined;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller): Promise<void> {
      release = () => {
        release = () => undefined;
        request.signal.removeEventListener('abort', onAbort);
        void jobManager.removeSubscriber(jobId, controller);
        try {
          controller.close();
        } catch {
          // Usually closed already
        }
      };
      const onAbort = () => release();
      request.signal.addEventListener('abort', onAbort);
      await jobManager.addSubscriber(jobId, controller);
    },
    // Closing the tab only shows up here, the abort signal doesn't always fire
    cancel(): void {
      release();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
};
