/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

import browser from 'webextension-polyfill';

export interface MessageSender {
  id?: string;
  url?: string;
  tab?: { id?: number; url?: string; cookieStoreId?: string };
}

export type MessagePayload = Record<string, unknown> & { action: string };

export interface MessageHandler {
  /** Only extension-owned pages may send this message. */
  extensionPageOnly?: boolean;
  isValid?: (message: MessagePayload) => boolean;
  handle: (message: MessagePayload, sender: MessageSender) => Promise<unknown>;
}

export type SendResponse = (response?: unknown) => void;

function failure(error: string): { success: false; error: string; message: string } {
  return { success: false, error, message: error };
}

function isMessagePayload(message: unknown): message is MessagePayload {
  return (
    typeof message === 'object' &&
    message !== null &&
    typeof (message as { action?: unknown }).action === 'string'
  );
}

// An options page opened in a tab also has sender.tab, so only the URL tells it from a web page
export function isExtensionPage(sender: MessageSender): boolean {
  return sender.url?.startsWith(browser.runtime.getURL('/')) ?? false;
}

export function createMessageListener(handlers: Record<string, MessageHandler>) {
  return (message: unknown, sender: MessageSender, sendResponse: SendResponse) => {
    if (!isMessagePayload(message) || !Object.hasOwn(handlers, message.action)) return undefined;
    const handler = handlers[message.action];

    if (
      sender.id !== browser.runtime.id ||
      (handler.extensionPageOnly && !isExtensionPage(sender))
    ) {
      sendResponse(failure('This action is not allowed from here.'));
      return true;
    }

    if (handler.isValid && !handler.isValid(message)) {
      sendResponse(failure('Invalid request'));
      return true;
    }

    void (async () => {
      try {
        sendResponse(await handler.handle(message, sender));
      } catch (error) {
        console.error(`gdluxx: "${message.action}" failed`, error);
        sendResponse(failure(error instanceof Error ? error.message : 'Unknown error'));
      }
    })();
    return true;
  };
}
