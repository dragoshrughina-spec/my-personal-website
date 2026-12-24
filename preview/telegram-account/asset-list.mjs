// Deliberately small account acceptance package, not a replacement for site Preview.
export const PREVIEW_ORIGIN = 'https://dragosvsegda-account-preview.dragoshrughina.workers.dev';
export const PREVIEW_SUPABASE = 'https://udsvbdusippbtoppkteq.supabase.co';
export const SDK_VERSION = '2.117.2';
export const SOURCE_ASSETS = Object.freeze([
  'account.html', 'favicon.ico', 'favicon.png', 'apple-touch-icon.png',
  ...['style','design-tokens-v4','navigation-v4','public-v4','legal'].map(x=>'css/'+x+'.css'),
  ...['account','account-indicator','account-policy','account-telegram','auth-invite-return',
    'avatar-picker','friend-record','friend-session','legal-ui','my-statistics','policy-state',
    'social-locale','social-ui-copy','telegram-callback-scrub','telegram-link','username-availability'].map(x=>'js/'+x+'.js'),
  ...['ru','en','ro'].map(x=>'legal/'+x+'.html'),
]);
export const ASSET_PATHS = new Set([
  ...SOURCE_ASSETS, 'js/community-session.js', 'js/preview-supabase.js',
  'js/vendor/supabase-preview.mjs', 'index.html', 'THIRD-PARTY-NOTICES.txt',
].map(x=>'/'+x));
