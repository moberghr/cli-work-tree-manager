import { lazy, Suspense, useEffect, useState, type ComponentProps, type ComponentType } from 'react';

/**
 * The terminal, loaded on first use: xterm and its addons are a large part
 * of the dashboard's code, and the Inbox, Sessions or Start don't need them.
 * The dashboard preloads it once it has painted (preloadTerminal), so the
 * first terminal opens without a wait. (Not the diff view: `wd --static`
 * inlines the main bundle into one file, which can't fetch more.)
 *
 * Not through `Suspense`: React keeps a placeholder it has shown for 300 ms before it shows what replaced it, so the
 * first terminal of a page mounted 300 ms after its code was there (measured on a reload: code loaded at 39 ms,
 * terminal mounted at 350 ms; terminal-rendering.md, "Opening a terminal"). The code that is loaded is rendered as
 * it is; while it loads, the same placeholder, shown by this component.
 */
type Props = ComponentProps<typeof import('./PtyView.js').PtyView>;

let loaded: ComponentType<Props> | null = null;
const load = () =>
  import('./PtyView.js').then((m) => {
    loaded = m.PtyView;
    return m;
  });
// Only when the load failed: `lazy` throws the failure to the nearest error boundary, as it always did.
const Failed = lazy(() => load().then((m) => ({ default: m.PtyView })));

/** Start loading the terminal's code now. */
export function preloadTerminal(): void {
  void load().catch(() => {
    /* it loads again on first use */
  });
}

export function PtyView(props: Props) {
  const [View, setView] = useState<ComponentType<Props> | null>(() => loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (View) return;
    let gone = false;
    load().then(
      (m) => {
        if (!gone) setView(() => m.PtyView);
      },
      () => {
        if (!gone) setFailed(true);
      },
    );
    return () => {
      gone = true;
    };
  }, [View]);
  if (View) return <View {...props} />;
  const placeholder = <div className="wd-term-loading" aria-busy="true" />;
  if (failed)
    return (
      <Suspense fallback={placeholder}>
        <Failed {...props} />
      </Suspense>
    );
  return placeholder;
}
