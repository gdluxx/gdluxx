/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

/** The message goes straight to the browser, so keep secrets and paths out of it. */
export class ClientError extends Error {
  constructor(
    message: string,
    readonly statusCode: 400 | 404 | 409 | 502,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'ClientError';
  }
}
