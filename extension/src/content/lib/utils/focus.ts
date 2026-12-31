/*
 * Copyright (C) 2025 jsouthgb
 *
 * This file is part of gdluxx.
 *
 * gdluxx is free software; you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 2 (GPL-2.0),
 * as published by the Free Software Foundation.
 */

/** Inside our shadow roots, document.activeElement is only ever the host. */
export function getFocusedElement(node: Node): Element | null {
  return (node.getRootNode() as Document | ShadowRoot).activeElement;
}
