import posthog from 'posthog-js';

const key = import.meta.env.VITE_POSTHOG_KEY;
const host = import.meta.env.VITE_POSTHOG_HOST;

function reportMissingConfig(variable: string) {
  if (import.meta.env.DEV) {
    console.error(
      new Error(
        `${variable} variable required by PostHog is missing or un-configured, this causes events to be silently missed. This error stops appearing once ${variable} is configured`,
      ),
    );
  }
}

if (!key) reportMissingConfig('VITE_POSTHOG_KEY');
if (!host) reportMissingConfig('VITE_POSTHOG_HOST');

if (key && host) {
  posthog.init(key, {
    api_host: host,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    logs: {
      serviceName: 'five-nines-web',
      environment: import.meta.env.MODE,
    },
  });
}

export { posthog };
