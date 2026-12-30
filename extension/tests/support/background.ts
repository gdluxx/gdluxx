/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import { messageHandlers } from '#src/background/messageHandlers';
import { createMessageListener } from '#src/background/messageRouter';
import { contentSender, getMockBrowser } from './mockBrowser';

const listener = createMessageListener(messageHandlers);

export function connectBackground(): void {
  getMockBrowser().runtime.sendMessage.mockImplementation(
    (message: unknown) =>
      new Promise((resolve) => {
        const sender = contentSender('https://example.com/');
        if (!listener(structuredClone(message), sender, resolve)) resolve(undefined);
      }),
  );
}
