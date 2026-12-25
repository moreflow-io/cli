import type { CliIo } from '../io.js';
import type { OAuthCredential } from '../profiles.js';
import {
  deviceCodeGrantType,
  discoverAuthorizationServer,
  OAuthError,
  pollDeviceToken,
  registerDeviceClient,
  requestDeviceAuthorization,
} from './authorization-server.js';

const slowDownIncrementSeconds = 5;

/**
 * Logs in via OAuth 2.0 Device Authorization Grant (RFC 8628): no loopback
 * listener and no local browser required. Suitable for remote servers, VPSes,
 * SSH sessions, and headless agents.
 */
export async function loginWithDeviceCode(
  io: CliIo,
  baseUrl: string,
  options: { cliVersion: string }
): Promise<OAuthCredential> {
  const server = await discoverAuthorizationServer(io, baseUrl);
  if (server.deviceAuthorizationEndpoint === undefined || !server.grantTypesSupported.includes(deviceCodeGrantType)) {
    throw new OAuthError(
      'unsupported_grant_type',
      `${server.issuer} does not support the OAuth device authorization grant (RFC 8628).`
    );
  }

  const oauthClientId = await registerDeviceClient(io, server, options.cliVersion);
  const scope = [...new Set([...server.scopes, 'offline_access'])].join(' ');
  const authorization = await requestDeviceAuthorization(io, server, { oauthClientId, scope });

  io.err({
    type: 'notice',
    code: 'OAUTH_DEVICE_AUTHORIZE',
    message:
      'Open the verification URL in a browser on any device, sign in to Moreflow, check that it shows this code, and approve the connection.',
    userCode: authorization.userCode,
    verificationUri: authorization.verificationUri,
    ...(authorization.verificationUriComplete !== undefined
      ? { verificationUriComplete: authorization.verificationUriComplete }
      : {}),
    expiresIn: authorization.expiresIn,
  });

  let intervalSeconds = authorization.interval;
  const deadlineMs = io.now() + authorization.expiresIn * 1000;

  while (true) {
    const remainingMs = deadlineMs - io.now();
    if (remainingMs <= 0) {
      throw new OAuthError(
        'expired_token',
        'The device authorization code expired before it was approved. Run the login again.'
      );
    }
    await io.sleep(Math.min(intervalSeconds * 1000, remainingMs));
    if (io.now() >= deadlineMs) {
      throw new OAuthError(
        'expired_token',
        'The device authorization code expired before it was approved. Run the login again.'
      );
    }
    try {
      const tokens = await pollDeviceToken(io, server, {
        oauthClientId,
        deviceCode: authorization.deviceCode,
      });
      return {
        grant: 'device_code',
        issuer: server.issuer,
        oauthClientId,
        tokenEndpoint: server.tokenEndpoint,
        ...(server.revocationEndpoint !== undefined ? { revocationEndpoint: server.revocationEndpoint } : {}),
        ...tokens,
      };
    } catch (error) {
      if (error instanceof OAuthError) {
        // The approval can take minutes; one dropped connection must not end the login, so poll again until the code expires.
        if (error.code === 'authorization_pending' || error.code === 'network_error') continue;
        if (error.code === 'slow_down') {
          intervalSeconds += slowDownIncrementSeconds;
          continue;
        }
      }
      throw error;
    }
  }
}
