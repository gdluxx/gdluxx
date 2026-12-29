/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { AnsiUp } from 'ansi_up';
import DOMPurify from 'dompurify';
import type { JobOutput } from '$lib/server/jobs/jobManager';

export type FormattedJobOutput =
  | { kind: 'text'; text: string }
  | { kind: 'terminal'; html: string };

export type JobOutputFormatter = (output: Pick<JobOutput, 'type' | 'data'>) => FormattedJobOutput;

/** Use one formatter per displayed job, because ANSI color state carries over between lines. */
export function createJobOutputFormatter(): JobOutputFormatter {
  const ansiConverter = new AnsiUp();
  ansiConverter.use_classes = false;
  ansiConverter.escape_html = true;

  function renderTerminalHtml(data: string): string {
    const html = DOMPurify.sanitize(ansiConverter.ansi_to_html(data), {
      ALLOWED_TAGS: ['span'],
      ALLOWED_ATTR: ['style'],
    });

    // Lines can start with a carriage return, which would hide the marker.
    const trimmedData = data.trim();
    if (trimmedData.startsWith('✔ ')) {
      return `<span style="color: var(--color-success);">${html}</span>`;
    }
    if (trimmedData.startsWith('# ')) {
      return `<span style="color: var(--color-muted-foreground);">${html}</span>`;
    }
    return html;
  }

  return ({ type, data }) => {
    switch (type) {
      case 'stdout':
      case 'stderr':
        return { kind: 'terminal', html: renderTerminalHtml(data) };
      // Other types can carry submitted URLs, so anything unrecognized must stay text.
      default:
        return { kind: 'text', text: data };
    }
  };
}
