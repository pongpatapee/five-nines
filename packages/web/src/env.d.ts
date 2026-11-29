/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The PostHog project key (`.env.local`, or the deploy build's env). Unset: analytics is off. */
  readonly VITE_POSTHOG_KEY?: string;
  /** The PostHog ingestion host. Unset: the US host. */
  readonly VITE_POSTHOG_HOST?: string;
}

/** The git commit the bundle was built from (`vite.config.ts`). */
declare const __BUILD_SHA__: string;
