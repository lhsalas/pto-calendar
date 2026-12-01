import type { JSX, ReactNode } from 'react';

export interface SignedInPageProps {
  /** The page banner: the route's title, navigation and account controls. */
  header: ReactNode;
  /** The page body; it renders inside the route's single content landmark. */
  children: ReactNode;
}

/**
 * The shared shell of the signed-in routes.
 *
 * Presentation only — no routing, no session, no data. The shell owns the
 * page background, the foreground and the responsive gutters
 * (`p-4 sm:p-6 lg:p-8`, so 16/24/32 px), which is what makes the four
 * signed-in routes start and end at the same edges instead of each route
 * choosing its own column. The header slot is rendered as it is given, so a
 * route keeps its banner, and the body renders in one sibling `<main>`, so
 * every route keeps exactly one content landmark.
 *
 * A page must not add a page-wide width cap or extra page padding of its
 * own: the narrower measures belong on explanatory copy, on a single field
 * and inside a dialog, never on the page body.
 */
export function SignedInPage({ header, children }: SignedInPageProps): JSX.Element {
  return (
    <div className="min-h-full bg-surface p-4 text-ink sm:p-6 lg:p-8 dark:bg-surface-dark dark:text-ink-dark">
      {header}
      <main>{children}</main>
    </div>
  );
}
