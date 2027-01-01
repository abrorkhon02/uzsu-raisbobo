// What a keyboard, Telegram's Back and a screen reader get: the order in which open layers close, the hold a sheet or
// the menu has on the page behind it, and the one line that is read out.

/** The one writer of the page's live region: one line for one event. */
export const announcer = (node) => (line) => {
  node.textContent = line;
};

/**
 * One step back, for Telegram's Back and for Escape. `layers` lists what can be open, the topmost first: `open()` says
 * whether it is, told `byKey` where Escape asks, `close(byKey)` steps out of it and is left out where nothing may, as for
 * a recording. A `quiet` one does not call up Telegram's Back by itself. Returns the call that shows or hides that button,
 * to be made at every change of what is open; `changed` hears of each.
 */
export function backSteps({ layers, webApp, changed }) {
  const sync = () => {
    try {
      if (layers.some((layer) => layer.quiet !== true && layer.open())) webApp?.BackButton?.show?.();
      else webApp?.BackButton?.hide?.();
    } catch {
      // Older clients lack the calls; Escape and the scrim close it there.
    }
    changed?.();
  };
  /** False when nothing is open to step out of. */
  const step = (byKey) => {
    const top = layers.find((layer) => layer.open(byKey));
    if (top === undefined) return false;
    top.close?.(byKey);
    sync();
    return true;
  };
  try {
    webApp?.BackButton?.onClick?.(() => void step(false));
  } catch {
    // Older clients lack the call.
  }
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape' && !event.isComposing && step(true)) event.preventDefault();
    },
    true,
  );
  return sync;
}

/**
 * While a sheet or the menu is open, what is behind it takes neither taps nor focus, and Tab goes round inside it.
 * `sheet()` and `menu()` give the controls of the open one in order, null while it is closed. `page()` says whether a
 * page stands in the chat's place, which holds the chat but not what stands beside it. Returns the call that
 * brings the page in line with what is open.
 */
export function pageHold({ sheet, menu, page = () => false, behindBoth, behindSheet }) {
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const stops = sheet() ?? menu();
    if (stops === null || stops.length === 0) return;
    event.preventDefault();
    const at = stops.indexOf(document.activeElement);
    const step = event.shiftKey ? -1 : 1;
    // From anything else, such as the sheet's heading, Tab enters at the first control and Shift+Tab at the last.
    const next = at < 0 ? (step > 0 ? 0 : stops.length - 1) : (at + step + stops.length) % stops.length;
    stops[next].focus({ preventScroll: true });
  });
  return () => {
    const overSheet = sheet() !== null;
    const over = overSheet || menu() !== null;
    // A part the page does not have is passed over.
    for (const node of behindBoth) if (node !== null) node.inert = over || page();
    for (const node of behindSheet) if (node !== null) node.inert = overSheet || node.classList.contains('leaving');
  };
}
