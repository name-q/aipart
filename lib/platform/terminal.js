import { readBridgeBinding } from './bridge.js';
import { call, PlatformError } from './client.js';
import { readSession, withAccess } from './session.js';
import { loadSettings, SettingsError } from './settings.js';

export const validId = (value) => typeof value === 'string' && value.trim() && !['.', '..'].includes(value);
export const invalid = () => new PlatformError({ kind: 'protocol', message: 'unexpected' });

// 两种登录相互独立，只使用最近一次授权；不可用时不尝试其他账号。
export function currentLogin() {
  const bridge = readBridgeBinding();
  const session = readSession();
  if (bridge?.api_token && (!session || Date.parse(bridge.paired_at) >= Date.parse(session.authorized_at))) {
    const url = new URL(bridge.platform_url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw invalid();
    return { instance: url.href.replace(/\/+$/, ''), token: bridge.api_token, stamp: bridge.paired_at };
  }
  if (!session) return null;
  const { settings, error } = loadSettings();
  if (!settings) throw error ?? new SettingsError('targetChanged');
  return { instance: settings.instance.url, settings, stamp: session.grant_id };
}

export const sameLogin = (a, b) => a?.instance === b?.instance && a?.stamp === b?.stamp && a?.token === b?.token;
export const sameOwner = (a, b) => a.instance === b.instance && a.user === b.user && a.org === b.org;

export async function identify(login, action, signal) {
  if (!login) throw new SettingsError('notLoggedIn');
  const { instance, settings } = login;
  const verify = async (token) => {
    const request = (path, method = 'GET', body) => {
      if (!sameLogin(login, currentLogin())) throw new SettingsError('targetChanged');
      return call(instance, path, { method, token, body, signal });
    };
    const { data } = await request('/api/v1/me');
    const user = data?.user?.id;
    const org = data?.current_org?.org_id;
    if (!validId(user) || !validId(org) || data?.session?.kind !== 'device') throw invalid();
    if (settings && org !== settings.org.id) throw new SettingsError('orgMismatch');
    return action({
      owner: { instance, user, org }, displayName: data.user.display_name || user,
      request, readOnly: data.session.access_level !== 'standard',
    });
  };
  return settings ? withAccess(settings, verify) : verify(login.token);
}
