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
import optionsData from '$lib/assets/options.json';
import type { Option, OptionsData } from '$lib/types/options';
import { serverLogger as logger } from '$lib/server/logger';
import {
  assertOptionIdsAllowed,
  assertOptionValueAllowed,
  PROHIBITED_OPTION_IDS,
} from '$lib/server/validation/exec-policy';

const validOptions = new Map<string, Option>();
Object.values(optionsData as OptionsData).forEach((category) => {
  category.options.forEach((option) => {
    validOptions.set(option.id, option as Option);
  });
});

export const optionValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export function validateOptionValue(option: Option, value: unknown): string | null {
  if (option.type === 'boolean') {
    return typeof value === 'boolean' ? String(value) : null;
  }

  if (option.type === 'number') {
    if (typeof value === 'string' && value.trim() === '') {
      return null;
    }
    const num = Number(value);
    return !isNaN(num) && isFinite(num) ? String(num) : null;
  }

  if (option.type === 'range') {
    const str = String(value).trim();
    return str.length > 0 ? str : null;
  }

  if (option.type === 'string') {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
  }

  return null;
}

export function isOptionValueValidForWrite(option: Option, value: unknown): boolean {
  if (option.type === 'boolean') {
    return value === true;
  }

  if (option.type === 'range') {
    return typeof value === 'string' && validateOptionValue(option, value) !== null;
  }
  return validateOptionValue(option, value) !== null;
}

export function validateAndBuildCliArgs(argsMap: Map<string, unknown>): string[] {
  assertOptionIdsAllowed(argsMap.keys());

  const cliArgs: string[] = [];

  for (const [optionId, value] of argsMap) {
    const option = validOptions.get(optionId);
    if (!option) {
      logger.warn(`Unknown option: ${optionId}`);
      continue;
    }

    const validatedValue = validateOptionValue(option, value);
    if (validatedValue === null) {
      logger.warn(`Invalid value for option ${optionId}`);
      continue;
    }

    if (option.type === 'boolean') {
      if (validatedValue === 'true') {
        cliArgs.push(option.command);
      }
    } else {
      assertOptionValueAllowed(optionId, validatedValue);
      cliArgs.push(option.command, validatedValue);
    }
  }

  return cliArgs;
}

export const sensitiveCommands = new Set<string>(
  Array.from(validOptions.values())
    .filter((option) => option.sensitive === true)
    .map((option) => option.command),
);

const prohibitedOptionCommands = new Set<string>(
  Array.from(PROHIBITED_OPTION_IDS)
    .map((optionId) => validOptions.get(optionId)?.command)
    .filter((command): command is string => command !== undefined),
);

export const redactedValueCommands = new Set<string>([
  ...sensitiveCommands,
  ...prohibitedOptionCommands,
]);

export function redactSensitiveArgs(args: string[]): string[] {
  const redacted = [...args];
  for (let i = 0; i < redacted.length; i++) {
    if (redactedValueCommands.has(redacted[i]) && i + 1 < redacted.length) {
      redacted[i + 1] = '[REDACTED]';
    }
  }
  return redacted;
}

export { validOptions };
