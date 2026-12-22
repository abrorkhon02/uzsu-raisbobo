// Stands in for https://telegram.org/js/telegram-web-app.js: the part of Telegram.WebApp that Rais uses, read from the
// launch data in the address. lab/front.ts serves it in place of the real script and fills in the lab page's address.
(() => {
  const LAB = '__LAB_ADDRESS__';
  const KEY = 'lab.launch';
  const fromHash = new URLSearchParams(location.hash.slice(1));
  // Telegram's script keeps the launch data for the session, so a page opened inside the app is signed in as well.
  if (fromHash.has('tgWebAppData')) sessionStorage.setItem(KEY, location.hash.slice(1));
  const launch = new URLSearchParams(sessionStorage.getItem(KEY) ?? '');
  const initData = launch.get('tgWebAppData') ?? '';
  const signed = new URLSearchParams(initData);
  const unsafe = Object.fromEntries(signed);
  if (unsafe.user !== undefined) unsafe.user = JSON.parse(unsafe.user);

  const listeners = new Map();
  const onEvent = (name, call) => listeners.set(name, [...(listeners.get(name) ?? []), call]);
  const offEvent = (name, call) => listeners.set(name, (listeners.get(name) ?? []).filter((each) => each !== call));
  const emit = (name) => (listeners.get(name) ?? []).forEach((call) => call());
  const dark = matchMedia('(prefers-color-scheme: dark)');
  dark.addEventListener('change', () => emit('themeChanged'));
  addEventListener('resize', () => emit('viewportChanged'));

  // Every address goes through the lab page: links into Rais open there as this person, all others are only shown.
  const open = (url) => window.open(`${LAB}/open?${new URLSearchParams({ as: String(unsafe.user?.id ?? ''), url: String(url) })}`, '_blank', 'noopener');
  const BackButton = {
    isVisible: false,
    show() {
      this.isVisible = true;
      return this;
    },
    hide() {
      this.isVisible = false;
      return this;
    },
    onClick(call) {
      onEvent('backButtonClicked', call);
      return this;
    },
    offClick(call) {
      offEvent('backButtonClicked', call);
      return this;
    },
  };
  globalThis.Telegram = {
    WebApp: {
      initData,
      initDataUnsafe: unsafe,
      version: launch.get('tgWebAppVersion') ?? '9.1',
      platform: launch.get('tgWebAppPlatform') ?? 'ios',
      isActive: true,
      isExpanded: true,
      get colorScheme() {
        return dark.matches ? 'dark' : 'light';
      },
      themeParams: {},
      get viewportHeight() {
        return innerHeight;
      },
      get viewportStableHeight() {
        return innerHeight;
      },
      BackButton,
      ready() {},
      expand() {},
      close: () => window.close(),
      setHeaderColor() {},
      setBackgroundColor() {},
      onEvent,
      offEvent,
      openLink: open,
      openTelegramLink: open,
      /** Presses the Back button Telegram draws above the page. */
      labBack: () => emit('backButtonClicked'),
    },
  };
})();
