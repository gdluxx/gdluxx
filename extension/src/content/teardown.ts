/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

export interface Teardown {
  add(step: () => void): void;
  run(): void;
}

function attempt(step: () => void): void {
  try {
    step();
  } catch {
    // Browser APIs can throw once the extension is gone, and the rest still needs cleaning up
  }
}

export function createTeardown(): Teardown {
  let steps: Array<() => void> | null = [];

  return {
    add(step) {
      if (steps) steps.push(step);
      else attempt(step);
    },
    run() {
      const pending = steps ?? [];
      steps = null;
      for (const step of pending.reverse()) attempt(step);
    },
  };
}
