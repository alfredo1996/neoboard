/**
 * The Auth.js id of a provider added in Settings, which its callback URL ends
 * with. Its own module: the settings page needs it too, and the loader imports
 * the database.
 */
export const ssoProviderId = (rowId: string) => `sso-${rowId}`;
