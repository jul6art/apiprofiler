/** How a notification reaches its reader. */
export type NotificationChannel = 'sms' | 'chat' | 'push' | 'email' | 'voice';

interface Provider {
  readonly provider: string;
  readonly channel: NotificationChannel;
  readonly host: RegExp;
  /** The path that sends, when the host serves other things too. */
  readonly path?: RegExp;
}

/** Providers of notifications, recognized by the URL of the call that sends one. */
const PROVIDERS: readonly Provider[] = [
  {
    provider: 'twilio',
    channel: 'sms',
    host: /^api\.twilio\.com$/,
    path: /\/Messages(?:\.json)?$/,
  },
  { provider: 'twilio', channel: 'voice', host: /^api\.twilio\.com$/, path: /\/Calls(?:\.json)?$/ },
  { provider: 'vonage', channel: 'sms', host: /^(?:rest|api)\.nexmo\.com$/, path: /\/sms\// },
  {
    provider: 'vonage',
    channel: 'sms',
    host: /^api\.nexmo\.com$|^api\.vonage\.com$/,
    path: /\/messages$/,
  },
  {
    provider: 'messagebird',
    channel: 'sms',
    host: /^rest\.messagebird\.com$/,
    path: /\/messages$/,
  },
  { provider: 'plivo', channel: 'sms', host: /^api\.plivo\.com$/, path: /\/Message\/?$/ },
  { provider: 'telnyx', channel: 'sms', host: /^api\.telnyx\.com$/, path: /\/messages$/ },
  { provider: 'sinch', channel: 'sms', host: /\.sms\.api\.sinch\.com$/, path: /\/batches$/ },
  { provider: 'slack', channel: 'chat', host: /^hooks\.slack\.com$/ },
  {
    provider: 'slack',
    channel: 'chat',
    host: /^slack\.com$/,
    path: /\/api\/chat\.(?:postMessage|postEphemeral|scheduleMessage)$/,
  },
  {
    provider: 'discord',
    channel: 'chat',
    host: /^(?:discord|discordapp)\.com$/,
    path: /\/webhooks\/|\/channels\/\d+\/messages$/,
  },
  {
    provider: 'telegram',
    channel: 'chat',
    host: /^api\.telegram\.org$/,
    path: /\/bot[^/]+\/send[A-Z]\w*$/,
  },
  {
    provider: 'microsoft-teams',
    channel: 'chat',
    host: /\.webhook\.office\.com$|\.logic\.azure\.com$/,
  },
  {
    provider: 'google-chat',
    channel: 'chat',
    host: /^chat\.googleapis\.com$/,
    path: /\/messages$/,
  },
  { provider: 'firebase', channel: 'push', host: /^fcm\.googleapis\.com$/ },
  {
    provider: 'apns',
    channel: 'push',
    host: /^api(?:\.sandbox|\.development)?\.push\.apple\.com$/,
  },
  {
    provider: 'web-push',
    channel: 'push',
    host: /^updates\.push\.services\.mozilla\.com$|\.notify\.windows\.com$|^web\.push\.apple\.com$/,
  },
  {
    provider: 'onesignal',
    channel: 'push',
    host: /^(?:api\.)?onesignal\.com$/,
    path: /\/notifications/,
  },
  {
    provider: 'expo',
    channel: 'push',
    host: /^(?:exp\.host|api\.expo\.dev)$/,
    path: /\/push\/send$/,
  },
  { provider: 'pushover', channel: 'push', host: /^api\.pushover\.net$/ },
  { provider: 'ntfy', channel: 'push', host: /^ntfy\.sh$/ },
  {
    provider: 'resend',
    channel: 'email',
    host: /^api\.resend\.com$/,
    path: /^\/emails(?:\/batch)?$/,
  },
  { provider: 'sendgrid', channel: 'email', host: /^api\.sendgrid\.com$/, path: /\/mail\/send$/ },
  {
    provider: 'mailgun',
    channel: 'email',
    host: /^api(?:\.eu)?\.mailgun\.net$/,
    path: /\/messages$/,
  },
  { provider: 'postmark', channel: 'email', host: /^api\.postmarkapp\.com$/, path: /^\/email/ },
  {
    provider: 'brevo',
    channel: 'email',
    host: /^api\.(?:brevo|sendinblue)\.com$/,
    path: /\/smtp\/email$/,
  },
  { provider: 'mailjet', channel: 'email', host: /^api\.mailjet\.com$/, path: /\/send$/ },
  { provider: 'amazon-ses', channel: 'email', host: /^email\.[a-z0-9-]+\.amazonaws\.com$/ },
  { provider: 'amazon-sns', channel: 'sms', host: /^sns\.[a-z0-9-]+\.amazonaws\.com$/ },
];

/**
 * The provider and channel of a call that sends a notification; undefined for another call. Only
 * calls that change something are notifications: GET, HEAD and OPTIONS are left out.
 */
export function recognizeNotification(
  method: string,
  url: string,
): { readonly provider: string; readonly channel: NotificationChannel } | undefined {
  if (/^(?:GET|HEAD|OPTIONS)$/i.test(method)) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const found = PROVIDERS.find(
    (entry) =>
      entry.host.test(parsed.hostname) &&
      (entry.path === undefined || entry.path.test(parsed.pathname)),
  );
  return found === undefined ? undefined : { provider: found.provider, channel: found.channel };
}
